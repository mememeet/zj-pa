BEGIN;
CREATE TABLE soulmate_web.runner(
 owner_id text PRIMARY KEY REFERENCES soulmate_web.account,
 public_key text NOT NULL, label text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE soulmate_web.runner_nonce(owner_id text NOT NULL REFERENCES soulmate_web.account,nonce uuid NOT NULL,expires_at timestamptz NOT NULL,PRIMARY KEY(owner_id,nonce));
CREATE TABLE soulmate_web.agent_job(
 id uuid PRIMARY KEY,owner_id text NOT NULL REFERENCES soulmate_web.account,
 assistant_id uuid NOT NULL REFERENCES soulmate_web.assistant,
 source text NOT NULL CHECK(source IN('chat','journey')),source_schema text NOT NULL DEFAULT 'anjia',kind text NOT NULL DEFAULT 'chat',
 status text NOT NULL DEFAULT 'pending' CHECK(status IN('pending','running','completed','failed','cancelled')),
 lease_token uuid,lease_until timestamptz,attempts integer NOT NULL DEFAULT 0,
 checkpoint text, result jsonb,error text,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX agent_job_ready ON soulmate_web.agent_job(owner_id,status,lease_until);
CREATE TABLE soulmate_web.tool_step(
 job_id uuid NOT NULL REFERENCES soulmate_web.agent_job,execution_id text NOT NULL CHECK(length(execution_id) BETWEEN 1 AND 256),
 tool_name text NOT NULL,arguments jsonb NOT NULL,status text NOT NULL DEFAULT 'running',result jsonb,
 created_at timestamptz NOT NULL DEFAULT now(),finished_at timestamptz,PRIMARY KEY(job_id,execution_id)
);
CREATE TABLE soulmate_web.proposal(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),assistant_id uuid NOT NULL REFERENCES soulmate_web.assistant,
 job_id uuid NOT NULL REFERENCES soulmate_web.agent_job,execution_id text NOT NULL,
 channel text NOT NULL CHECK(channel IN('business','journey','memory')),action text NOT NULL,input jsonb NOT NULL,label text NOT NULL,summary jsonb NOT NULL DEFAULT '{}',
 status text NOT NULL DEFAULT 'pending' CHECK(status IN('pending','confirmed','rejected','expired')),result jsonb,
 created_at timestamptz NOT NULL DEFAULT now(),decided_at timestamptz,UNIQUE(job_id,execution_id)
);
CREATE TABLE public.soulmate_web_signal(
 key text PRIMARY KEY,owner_id text NOT NULL REFERENCES soulmate_web.account,
 revision bigint NOT NULL DEFAULT 1,changed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.soulmate_web_signal ENABLE ROW LEVEL SECURITY;
CREATE POLICY soulmate_signal_own ON public.soulmate_web_signal FOR SELECT TO authenticated USING(owner_id=auth.uid());
GRANT SELECT ON public.soulmate_web_signal TO authenticated;
REVOKE ALL ON public.soulmate_web_signal FROM PUBLIC,anon;
DO $rls$ DECLARE tbl text; BEGIN
 FOREACH tbl IN ARRAY ARRAY['runner','runner_nonce','agent_job','tool_step','proposal'] LOOP
  EXECUTE format('ALTER TABLE soulmate_web.%I ENABLE ROW LEVEL SECURITY',tbl);
  EXECUTE format('REVOKE ALL ON soulmate_web.%I FROM PUBLIC,anon,authenticated,service_role',tbl);
 END LOOP;
END $rls$;
CREATE FUNCTION soulmate_web.signal(owner_key text) RETURNS void LANGUAGE sql SET search_path=pg_catalog AS $fn$
 INSERT INTO public.soulmate_web_signal(key,owner_id) VALUES(md5(owner_key),owner_key)
 ON CONFLICT(key) DO UPDATE SET revision=soulmate_web_signal.revision+1,changed_at=now()
$fn$;
CREATE FUNCTION soulmate_web.on_assistant_change() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE owner_key text;
BEGIN
 SELECT owner_id INTO owner_key FROM assistant WHERE id=NEW.assistant_id;
 IF owner_key IS NOT NULL THEN PERFORM soulmate_web.signal(owner_key); END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER sm_message_signal AFTER INSERT ON soulmate_web.message FOR EACH ROW EXECUTE FUNCTION soulmate_web.on_assistant_change();
CREATE TRIGGER sm_proposal_signal AFTER INSERT OR UPDATE ON soulmate_web.proposal FOR EACH ROW EXECUTE FUNCTION soulmate_web.on_assistant_change();
CREATE FUNCTION soulmate_web.sync_chat_job() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE owner_key text;
BEGIN
 SELECT owner_id INTO owner_key FROM assistant WHERE id=NEW.assistant_id;
 INSERT INTO agent_job(id,owner_id,assistant_id,source,status,lease_token,lease_until,error)
 VALUES(NEW.id,owner_key,NEW.assistant_id,'chat',NEW.status,NEW.attempt_id,NEW.lease_until,NEW.error)
 ON CONFLICT(id) DO UPDATE SET status=excluded.status,lease_token=excluded.lease_token,lease_until=excluded.lease_until,error=excluded.error,updated_at=now();
 PERFORM soulmate_web.signal(owner_key);
 RETURN NEW;
END $fn$;
CREATE TRIGGER sm_run_jobs AFTER INSERT OR UPDATE ON soulmate_web.run FOR EACH ROW EXECUTE FUNCTION soulmate_web.sync_chat_job();
INSERT INTO soulmate_web.agent_job(id,owner_id,assistant_id,source,status,lease_token,lease_until,error)
 SELECT r.id,a.owner_id,r.assistant_id,'chat',r.status,r.attempt_id,r.lease_until,r.error FROM soulmate_web.run r JOIN soulmate_web.assistant a ON a.id=r.assistant_id;
CREATE FUNCTION soulmate_web.enrich_state(value jsonb) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE bot_key uuid=(value->'assistant'->>'id')::uuid;
BEGIN
 IF bot_key IS NULL THEN RETURN value; END IF;
 RETURN value||jsonb_build_object(
  'proposals',coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.created_at) FROM proposal p WHERE p.assistant_id=bot_key AND (p.status='pending' OR p.decided_at>now()-interval '7 days')),'[]'),
  'jobs',coalesce((SELECT jsonb_agg(jsonb_build_object('id',j.id,'kind',j.kind,'status',j.status,'error',j.error,'attempts',j.attempts,'lease_until',j.lease_until,'created_at',j.created_at) ORDER BY j.created_at DESC) FROM (SELECT * FROM agent_job WHERE assistant_id=bot_key ORDER BY created_at DESC LIMIT 30) j),'[]'),
  'steps',coalesce((SELECT jsonb_agg(jsonb_build_object('job_id',s.job_id,'execution_id',s.execution_id,'tool_name',s.tool_name,'status',s.status,'created_at',s.created_at,'finished_at',s.finished_at) ORDER BY s.created_at) FROM tool_step s JOIN agent_job j ON j.id=s.job_id WHERE j.assistant_id=bot_key AND j.created_at>now()-interval '7 days'),'[]'));
END $fn$;
CREATE FUNCTION soulmate_web.execution_mode(owner_key text,bot_key uuid) RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
 SELECT coalesce((SELECT settings->>'execution' FROM connection WHERE owner_id=owner_key AND bot_key=ANY(assistant_ids) ORDER BY updated_at DESC,id LIMIT 1),'cloud')
$fn$;
REVOKE ALL ON FUNCTION soulmate_web.execution_mode(text,uuid) FROM PUBLIC;
CREATE FUNCTION soulmate_web.agent_call(owner_key text,op text,arg jsonb,request_key uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE j agent_job; p proposal; s tool_step; a assistant; value jsonb;
BEGIN
 IF op='registerRunner' THEN
  INSERT INTO runner(owner_id,public_key,label) VALUES(owner_key,arg->>'publicKey',arg->>'label') ON CONFLICT(owner_id) DO UPDATE SET public_key=excluded.public_key,label=excluded.label,updated_at=now();
  RETURN jsonb_build_object('registered',true);
 ELSIF op='runnerInfo' THEN RETURN (SELECT to_jsonb(r) FROM runner r WHERE r.owner_id=owner_key);
 ELSIF op='runnerNonce' THEN
  IF (arg->>'expiresAt')::timestamptz<=now() OR (arg->>'expiresAt')::timestamptz>now()+interval '2 minutes' THEN RAISE EXCEPTION '执行器签名已过期。'; END IF;
  DELETE FROM runner_nonce WHERE expires_at<now()-interval '1 minute';
  INSERT INTO runner_nonce VALUES(owner_key,(arg->>'nonce')::uuid,(arg->>'expiresAt')::timestamptz) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RAISE EXCEPTION '执行器请求已处理。'; END IF;
  RETURN jsonb_build_object('ok',true);
 ELSIF op='runtimeReady' THEN
  SELECT to_jsonb(x) INTO value FROM (
   SELECT q.id,q.assistant_id,q.source,q.kind FROM agent_job q
    WHERE q.owner_id=owner_key AND (q.status='pending' OR (q.status='running' AND q.lease_until<now()))
     AND (arg->>'mode' IS DISTINCT FROM 'local' OR soulmate_web.execution_mode(owner_key,q.assistant_id)='local')
     AND (arg->>'mode' IS DISTINCT FROM 'cloud' OR soulmate_web.execution_mode(owner_key,q.assistant_id)='cloud')
    ORDER BY q.created_at,q.id LIMIT 1
  ) x;
  RETURN coalesce(value,jsonb_build_object('idle',true,'wakeAt',(SELECT min(lease_until)+interval '2 seconds' FROM agent_job WHERE owner_id=owner_key AND status='running')));
 END IF;
 SELECT * INTO a FROM assistant WHERE id=(arg->>'assistantId')::uuid AND owner_id=owner_key;
 IF NOT FOUND THEN RAISE EXCEPTION '没有访问这位助理的权限。'; END IF;
 IF op IN('proposalInfo','rejectProposal','commitProposal') THEN
  SELECT * INTO p FROM proposal WHERE id=(arg->>'id')::uuid AND assistant_id=a.id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '建议不属于当前助理。'; END IF;
  IF op='proposalInfo' THEN RETURN to_jsonb(p); END IF;
  IF p.status<>'pending' THEN
   IF op='commitProposal' AND p.status='confirmed' THEN RETURN p.result; END IF;
   RAISE EXCEPTION '这条建议已处理，请刷新查看。';
  END IF;
  IF op='rejectProposal' THEN UPDATE proposal SET status='rejected',decided_at=now() WHERE id=p.id; RETURN soulmate_web.enrich_state(soulmate_web.snapshot(owner_key,a.id)); END IF;
  IF arg->>'agreed' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '请核对内容并确认本次操作。'; END IF;
  -- Only the normalized input supplied by the trusted host reaches the existing business gate.
  IF p.channel='memory' THEN
   value=public.soulmate_web_call_internal(owner_key,'saveMemory',jsonb_build_object('assistantId',a.id,'text',p.input->>'text'),p.id);
  ELSE
   IF arg->'business'->>'assistantId' IS DISTINCT FROM a.id::text OR arg->'business'->>'channel' IS DISTINCT FROM p.channel OR arg->'business'->>'action' IS DISTINCT FROM p.action THEN RAISE EXCEPTION '确认内容与原建议不一致。'; END IF;
   value=public.soulmate_web_call_internal(owner_key,'business',arg->'business',p.id);
  END IF;
  UPDATE proposal SET status='confirmed',decided_at=now(),result=value WHERE id=p.id;
  RETURN value;
 END IF;
 SELECT * INTO j FROM agent_job WHERE id=(arg->>'jobId')::uuid AND owner_id=owner_key AND assistant_id=a.id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION '任务不属于当前助理。'; END IF;
 IF op='jobClaim' THEN
  IF arg ? 'mode' AND arg->>'mode' IS DISTINCT FROM soulmate_web.execution_mode(owner_key,a.id) THEN RETURN jsonb_build_object('claimed',false); END IF;
  IF j.status NOT IN('pending','running') OR (j.status='running' AND j.lease_until>now()) THEN RETURN jsonb_build_object('claimed',false); END IF;
  IF j.attempts>=3 THEN
   UPDATE agent_job SET status='failed',error='任务多次中断，请检查连接后手动重试。' WHERE id=j.id;
   IF j.source='chat' THEN UPDATE run SET status='failed',error='任务多次中断，请检查连接后手动重试。',lease_until=NULL WHERE id=j.id; END IF;
   RETURN jsonb_build_object('claimed',false);
  END IF;
  UPDATE agent_job SET status='running',lease_token=(arg->>'attemptId')::uuid,lease_until=now()+interval '3 minutes',attempts=attempts+1,error=NULL,updated_at=now() WHERE id=j.id RETURNING * INTO j;
  IF j.source='chat' THEN UPDATE run SET status='running',attempt_id=j.lease_token,lease_until=j.lease_until,updated_at=now() WHERE id=j.id; END IF;
  RETURN jsonb_build_object('claimed',true,'job',to_jsonb(j));
 ELSIF op='jobRetry' THEN
  IF j.status NOT IN('failed','cancelled') THEN RAISE EXCEPTION '当前任务不需要重试。'; END IF;
  UPDATE agent_job SET status='pending',attempts=0,error=NULL,lease_until=NULL,lease_token=NULL WHERE id=j.id;
  IF j.source='chat' THEN UPDATE run SET status='pending',error=NULL,lease_until=NULL WHERE id=j.id; END IF;
  PERFORM soulmate_web.signal(owner_key);
  RETURN soulmate_web.enrich_state(soulmate_web.snapshot(owner_key,a.id));
 END IF;
 IF j.status<>'running' OR j.lease_token IS DISTINCT FROM (arg->>'attemptId')::uuid OR j.lease_until<now() THEN RAISE EXCEPTION '任务已停止或由新的执行接续。'; END IF;
 IF op='jobContext' THEN
  value=public.soulmate_web_call_internal(owner_key,'runtimeContext',jsonb_build_object('assistantId',a.id),NULL);
  RETURN jsonb_build_object('job',to_jsonb(j),'context',value);
 ELSIF op='jobCheckpoint' THEN
  IF length(arg->>'checkpoint')>250000 THEN RAISE EXCEPTION '当前上下文较长，请整理后再继续。'; END IF;
  UPDATE agent_job SET checkpoint=arg->>'checkpoint',lease_until=now()+interval '3 minutes',updated_at=now() WHERE id=j.id;
  RETURN jsonb_build_object('saved',true);
 ELSIF op='stepStart' THEN
  IF NOT EXISTS(SELECT FROM connection WHERE owner_id=owner_key AND a.id=ANY(assistant_ids)) THEN RAISE EXCEPTION '当前助理的连接授权已撤回。'; END IF;
  SELECT * INTO s FROM tool_step WHERE job_id=j.id AND execution_id=arg->>'executionId';
  IF FOUND THEN
   IF s.tool_name<>arg->>'name' OR s.arguments IS DISTINCT FROM arg->'input' THEN RAISE EXCEPTION '工具调用编号已用于其他内容。'; END IF;
   RETURN jsonb_build_object('cached',s.status='completed','result',s.result);
  END IF;
  INSERT INTO tool_step(job_id,execution_id,tool_name,arguments) VALUES(j.id,arg->>'executionId',arg->>'name',arg->'input');
  RETURN jsonb_build_object('cached',false);
 ELSIF op='stepFinish' THEN
  UPDATE tool_step SET status='completed',result=arg->'result',finished_at=now() WHERE job_id=j.id AND execution_id=arg->>'executionId';
  PERFORM soulmate_web.signal(owner_key); RETURN jsonb_build_object('saved',true);
 ELSIF op='makeProposal' THEN
  INSERT INTO proposal(assistant_id,job_id,execution_id,channel,action,input,label,summary) VALUES(a.id,j.id,arg->>'executionId',arg->>'channel',arg->>'action',arg->'input',arg->>'label',coalesce(arg->'summary','{}')) ON CONFLICT(job_id,execution_id) DO NOTHING RETURNING * INTO p;
  IF p.id IS NULL THEN SELECT * INTO p FROM proposal WHERE job_id=j.id AND execution_id=arg->>'executionId'; END IF;
  RETURN jsonb_build_object('proposalId',p.id,'status',p.status,'label',p.label,'requiresConfirmation',true);
 ELSIF op IN('jobFinish','jobFail') THEN
  IF j.source<>'chat' THEN RAISE EXCEPTION '事项任务需要校验业务版本后提交。'; END IF;
  IF op='jobFinish' THEN value=public.soulmate_web_call_internal(owner_key,'finishRun',jsonb_build_object('assistantId',a.id,'runId',j.id,'attemptId',j.lease_token,'text',arg->>'text','title',arg->>'title'),request_key);
  ELSE value=public.soulmate_web_call_internal(owner_key,'failRun',jsonb_build_object('assistantId',a.id,'runId',j.id,'attemptId',j.lease_token,'error',arg->>'error'),request_key);
  END IF;
  RETURN soulmate_web.enrich_state(value);
 END IF;
 RAISE EXCEPTION '未知的执行操作。';
END $fn$;
REVOKE ALL ON FUNCTION soulmate_web.signal(text),soulmate_web.on_assistant_change(),soulmate_web.sync_chat_job(),soulmate_web.enrich_state(jsonb),soulmate_web.agent_call(text,text,jsonb,uuid) FROM PUBLIC;
CREATE OR REPLACE FUNCTION public.soulmate_web_call(owner_key text,op text,arg jsonb DEFAULT '{}',request_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE answer jsonb;
BEGIN
 IF owner_key IS NULL OR length(owner_key)<3 OR length(owner_key)>200 THEN RAISE EXCEPTION '请先登录。'; END IF;
 IF op IN('registerRunner','runnerInfo','runnerNonce','runtimeReady','proposalInfo','rejectProposal','commitProposal','jobClaim','jobRetry','jobContext','jobCheckpoint','stepStart','stepFinish','makeProposal','jobFinish','jobFail') THEN
  answer=soulmate_web.agent_call(owner_key,op,arg,request_key);
 ELSE answer=public.soulmate_web_call_internal(owner_key,op,arg,request_key);
 END IF;
 IF op='bootstrap' THEN answer=answer||jsonb_build_object('signalKey',md5(owner_key),'localRunner',EXISTS(SELECT FROM soulmate_web.runner WHERE owner_id=owner_key)); END IF;
 IF answer ? 'assistant' THEN answer=soulmate_web.enrich_state(answer); END IF;
 IF answer ? 'state' THEN answer=jsonb_set(answer,'{state}',soulmate_web.enrich_state(answer->'state')); END IF;
 RETURN answer;
EXCEPTION WHEN SQLSTATE 'P0001' THEN RETURN jsonb_build_object('_soulmate_error',SQLERRM);
END $fn$;
COMMIT;
