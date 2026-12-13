-- Additive: this schema does not alter Rakazo's database or the existing Anjia schemas.
BEGIN;
CREATE SCHEMA IF NOT EXISTS soulmate_web;
CREATE TABLE soulmate_web.account (
  owner_id text PRIMARY KEY,
  preferences jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE soulmate_web.assistant (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL REFERENCES soulmate_web.account,
  role text NOT NULL CHECK(role IN ('buyer','seller','broker')),
  name text NOT NULL,
  facts jsonb NOT NULL DEFAULT '{}',
  draft text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX soulmate_assistant_owner ON soulmate_web.assistant(owner_id,updated_at DESC,id);
CREATE TABLE soulmate_web.message (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assistant_id uuid NOT NULL REFERENCES soulmate_web.assistant ON DELETE CASCADE,
  kind text NOT NULL CHECK(kind IN ('user','assistant','event')),
  body text NOT NULL,
  parts jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX soulmate_message_thread ON soulmate_web.message(assistant_id,created_at,id);
CREATE TABLE soulmate_web.run (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assistant_id uuid NOT NULL REFERENCES soulmate_web.assistant ON DELETE CASCADE,
  message_id uuid NOT NULL UNIQUE REFERENCES soulmate_web.message,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','running','completed','failed','cancelled')),
  error text,
  lease_until timestamptz,
  attempt_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE soulmate_web.memory (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL REFERENCES soulmate_web.account,
  assistant_id uuid REFERENCES soulmate_web.assistant ON DELETE CASCADE,
  body text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE soulmate_web.connection (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL REFERENCES soulmate_web.account,
  label text NOT NULL,
  family text NOT NULL CHECK(family IN ('openai-compatible')),
  settings jsonb NOT NULL,
  secret text NOT NULL,
  assistant_ids uuid[] NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE soulmate_web.asset (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assistant_id uuid NOT NULL REFERENCES soulmate_web.assistant ON DELETE CASCADE,
  cloud_path text NOT NULL UNIQUE,
  file_id text,
  name text NOT NULL,
  mime text NOT NULL,
  size_bytes integer NOT NULL CHECK(size_bytes>0 AND size_bytes<=10485760),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE soulmate_web.operation (
  owner_id text NOT NULL REFERENCES soulmate_web.account,
  request_id uuid NOT NULL,
  fingerprint text NOT NULL,
  result jsonb NOT NULL,
  PRIMARY KEY(owner_id,request_id)
);
ALTER TABLE soulmate_web.account ENABLE ROW LEVEL SECURITY;
ALTER TABLE soulmate_web.assistant ENABLE ROW LEVEL SECURITY;
ALTER TABLE soulmate_web.message ENABLE ROW LEVEL SECURITY;
ALTER TABLE soulmate_web.run ENABLE ROW LEVEL SECURITY;
ALTER TABLE soulmate_web.memory ENABLE ROW LEVEL SECURITY;
ALTER TABLE soulmate_web.connection ENABLE ROW LEVEL SECURITY;
ALTER TABLE soulmate_web.asset ENABLE ROW LEVEL SECURITY;
ALTER TABLE soulmate_web.operation ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION soulmate_web.bootstrap(owner_key text) RETURNS jsonb
LANGUAGE sql SET search_path=pg_catalog,soulmate_web AS $fn$
 SELECT jsonb_build_object(
  'assistants',coalesce((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.updated_at DESC,a.id) FROM assistant a WHERE a.owner_id=owner_key),'[]'),
  'preferences',coalesce((SELECT preferences FROM account WHERE owner_id=owner_key),'{}'),
  'memories',coalesce((SELECT jsonb_agg(to_jsonb(m) ORDER BY m.updated_at DESC) FROM memory m WHERE m.owner_id=owner_key),'[]'),
  'connections',coalesce((SELECT jsonb_agg(to_jsonb(c)-'secret'-'owner_id' ORDER BY c.updated_at DESC) FROM connection c WHERE c.owner_id=owner_key),'[]'))
$fn$;

CREATE FUNCTION soulmate_web.snapshot(owner_key text, bot_key uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE a assistant; business jsonb; journeys jsonb;
BEGIN
 SELECT * INTO a FROM assistant WHERE id=bot_key AND owner_id=owner_key;
 IF NOT FOUND THEN RAISE EXCEPTION '没有访问这位助理的权限。'; END IF;
 business=public.anjia_business('soulmate-web',a.id::text,CASE WHEN a.role='seller' THEN 'sellerHome' ELSE 'home' END,'{}',NULL);
 journeys=public.anjia_journey('soulmate-web',a.id::text,'home','{}',NULL);
 RETURN jsonb_build_object('assistant',to_jsonb(a)-'owner_id',
  'messages',coalesce((SELECT jsonb_agg(to_jsonb(m) ORDER BY m.created_at,m.id) FROM
    (SELECT * FROM message WHERE assistant_id=a.id ORDER BY created_at DESC,id DESC LIMIT 250) m),'[]'),
  'runs',coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.created_at DESC) FROM
    (SELECT * FROM run WHERE assistant_id=a.id ORDER BY created_at DESC LIMIT 30) r),'[]'),
  'assets',coalesce((SELECT jsonb_agg(to_jsonb(f) ORDER BY f.created_at) FROM asset f WHERE f.assistant_id=a.id AND f.file_id IS NOT NULL),'[]'),
  'business',business,'journeys',journeys);
END $fn$;

CREATE FUNCTION public.soulmate_web_call(owner_key text,op text,arg jsonb DEFAULT '{}',request_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE a assistant; r run; c connection; f asset; old operation; answer jsonb; business jsonb;
 bot_key uuid=(arg->>'assistantId')::uuid; fingerprint text=coalesce(arg->>'_fingerprint',md5(op||':'||arg::text)); write_op boolean;
BEGIN
 arg=arg-'_fingerprint';
 IF owner_key IS NULL OR length(owner_key)<3 OR length(owner_key)>200 THEN RAISE EXCEPTION '请先登录。'; END IF;
 INSERT INTO account(owner_id) VALUES(owner_key) ON CONFLICT DO NOTHING;
 write_op=op NOT IN ('bootstrap','state','runtimeContext','businessRead');
 IF write_op THEN
  IF request_key IS NULL THEN RAISE EXCEPTION '缺少操作编号。'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(owner_key||':'||request_key,0));
  SELECT * INTO old FROM operation WHERE owner_id=owner_key AND request_id=request_key;
  IF FOUND THEN
   IF old.fingerprint<>fingerprint THEN RAISE EXCEPTION '操作编号已用于其他内容。'; END IF;
   RETURN old.result;
  END IF;
 END IF;
 IF bot_key IS NOT NULL THEN
  SELECT * INTO a FROM assistant WHERE id=bot_key AND owner_id=owner_key FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '没有访问这位助理的权限。'; END IF;
 END IF;
 IF op='bootstrap' THEN answer=soulmate_web.bootstrap(owner_key);
 ELSIF op='createAssistant' THEN
  IF coalesce(arg->>'role','') NOT IN ('buyer','seller','broker') THEN RAISE EXCEPTION '请选择助理身份。'; END IF;
  INSERT INTO assistant(owner_id,role,name) VALUES(owner_key,arg->>'role',CASE arg->>'role' WHEN 'buyer' THEN '买房助理' WHEN 'seller' THEN '卖房助理' ELSE '经纪助理' END) RETURNING * INTO a;
  INSERT INTO message(assistant_id,kind,body) VALUES(a.id,'assistant',CASE a.role
   WHEN 'buyer' THEN '你好，我是小安，会陪你一起找房。你想在哪个城市买房？'
   WHEN 'seller' THEN '你好，我是小安。我们先把房子的情况聊清楚。这套房在哪个城市？'
   ELSE '你好，我是小安，会帮你整理客户事项和服务进展。你主要在哪个城市提供服务？' END);
  UPDATE account SET preferences=preferences||jsonb_build_object('lastAssistant',a.id) WHERE owner_id=owner_key;
  answer=soulmate_web.snapshot(owner_key,a.id);
 ELSIF op='preferences' THEN
  IF arg ? 'lastAssistant' AND NOT EXISTS(SELECT 1 FROM assistant WHERE id=(arg->>'lastAssistant')::uuid AND owner_id=owner_key) THEN RAISE EXCEPTION '没有访问这位助理的权限。'; END IF;
  UPDATE account SET preferences=preferences||arg WHERE owner_id=owner_key;
  answer=soulmate_web.bootstrap(owner_key);
 ELSIF op='state' AND a.id IS NOT NULL THEN answer=soulmate_web.snapshot(owner_key,a.id);
 ELSIF op='draft' AND a.id IS NOT NULL THEN
  UPDATE assistant SET draft=coalesce(arg->>'text','') WHERE id=a.id;
  answer=jsonb_build_object('saved',true);
 ELSIF op='send' AND a.id IS NOT NULL THEN
  PERFORM pg_advisory_xact_lock(hashtextextended('soulmate-turn:'||a.id,0));
  IF EXISTS(SELECT 1 FROM run WHERE assistant_id=a.id AND (status='pending' OR (status='running' AND lease_until>now()))) THEN RAISE EXCEPTION '这位助理还在回复，可以稍后继续。'; END IF;
  IF length(btrim(coalesce(arg->>'text','')))=0 AND jsonb_array_length(coalesce(arg->'assets','[]'))=0 THEN RAISE EXCEPTION '请先填写消息。'; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements_text(coalesce(arg->'assets','[]')) AS x(id)
    WHERE NOT EXISTS(SELECT 1 FROM asset WHERE id=x.id::uuid AND assistant_id=a.id AND file_id IS NOT NULL)) THEN RAISE EXCEPTION '素材不属于当前助理。'; END IF;
  INSERT INTO message(assistant_id,kind,body,parts) VALUES(a.id,'user',coalesce(arg->>'text',''),coalesce(arg->'assets','[]')) RETURNING id INTO bot_key;
  INSERT INTO run(assistant_id,message_id) VALUES(a.id,bot_key) RETURNING * INTO r;
  UPDATE assistant SET draft='',updated_at=now() WHERE id=a.id;
  answer=jsonb_build_object('runId',r.id,'state',soulmate_web.snapshot(owner_key,a.id));
 ELSIF op IN ('claimRun','finishRun','failRun','retryRun','cancelRun') AND a.id IS NOT NULL THEN
  SELECT * INTO r FROM run WHERE id=(arg->>'runId')::uuid AND assistant_id=a.id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '没有访问这次任务的权限。'; END IF;
  IF op='claimRun' THEN
   IF r.status<>'pending' AND NOT(r.status='running' AND r.lease_until<now()) THEN answer=jsonb_build_object('claimed',false);
   ELSE
    UPDATE run SET status='running',lease_until=now()+interval '90 seconds',attempt_id=(arg->>'attemptId')::uuid,updated_at=now(),error=NULL WHERE id=r.id;
    answer=jsonb_build_object('claimed',true,'state',soulmate_web.snapshot(owner_key,a.id));
   END IF;
  ELSIF op='finishRun' THEN
   IF r.status='running' AND r.attempt_id=(arg->>'attemptId')::uuid THEN
    INSERT INTO message(assistant_id,kind,body) VALUES(a.id,'assistant',arg->>'text');
    UPDATE run SET status='completed',lease_until=NULL,updated_at=now() WHERE id=r.id;
    UPDATE assistant SET name=CASE WHEN length(btrim(coalesce(arg->>'title',''))) BETWEEN 1 AND 24 THEN btrim(arg->>'title') ELSE name END,updated_at=now() WHERE id=a.id;
   END IF;
   answer=soulmate_web.snapshot(owner_key,a.id);
  ELSIF op='failRun' THEN
   UPDATE run SET status='failed',error=arg->>'error',lease_until=NULL,updated_at=now() WHERE id=r.id AND status='running' AND attempt_id=(arg->>'attemptId')::uuid;
   answer=soulmate_web.snapshot(owner_key,a.id);
  ELSIF op='cancelRun' THEN
   UPDATE run SET status='cancelled',lease_until=NULL,updated_at=now() WHERE id=r.id AND status IN ('pending','running');
   answer=soulmate_web.snapshot(owner_key,a.id);
  ELSE
   IF r.status NOT IN ('failed','cancelled') AND NOT(r.status='running' AND r.lease_until<now()) THEN RAISE EXCEPTION '这次任务暂不需要重试。'; END IF;
   IF EXISTS(SELECT 1 FROM run WHERE assistant_id=a.id AND id<>r.id AND (status='pending' OR (status='running' AND lease_until>now()))) THEN RAISE EXCEPTION '这位助理还在回复，可以稍后继续。'; END IF;
   UPDATE run SET status='pending',error=NULL,lease_until=NULL,updated_at=now() WHERE id=r.id;
   answer=jsonb_build_object('runId',r.id,'state',soulmate_web.snapshot(owner_key,a.id));
  END IF;
 ELSIF op='runtimeContext' AND a.id IS NOT NULL THEN
  SELECT * INTO c FROM connection WHERE owner_id=owner_key AND a.id=ANY(assistant_ids) ORDER BY updated_at DESC LIMIT 1;
  answer=jsonb_build_object('state',soulmate_web.snapshot(owner_key,a.id),'connection',CASE WHEN c.id IS NOT NULL THEN to_jsonb(c) ELSE NULL END,
   'memories',coalesce((SELECT jsonb_agg(to_jsonb(m)-'owner_id') FROM memory m WHERE m.owner_id=owner_key AND (m.assistant_id IS NULL OR m.assistant_id=a.id)),'[]'));
 ELSIF op='saveMemory' THEN
  IF length(btrim(arg->>'text')) NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION '请填写一条有效记忆。'; END IF;
  IF arg->>'id' IS NULL THEN INSERT INTO memory(owner_id,assistant_id,body) VALUES(owner_key,a.id,btrim(arg->>'text'));
  ELSE
   UPDATE memory SET body=btrim(arg->>'text'),assistant_id=a.id,updated_at=now() WHERE id=(arg->>'id')::uuid AND owner_id=owner_key;
   IF NOT FOUND THEN RAISE EXCEPTION '没有修改这条记忆的权限。'; END IF;
  END IF;
  answer=soulmate_web.bootstrap(owner_key);
 ELSIF op='deleteMemory' THEN
  DELETE FROM memory WHERE id=(arg->>'id')::uuid AND owner_id=owner_key;
  IF NOT FOUND THEN RAISE EXCEPTION '没有删除这条记忆的权限。'; END IF;
  answer=soulmate_web.bootstrap(owner_key);
 ELSIF op='saveConnection' THEN
  IF EXISTS(SELECT 1 FROM jsonb_array_elements_text(arg->'assistantIds') x(id) WHERE NOT EXISTS(SELECT 1 FROM assistant WHERE id=x.id::uuid AND owner_id=owner_key)) THEN RAISE EXCEPTION '连接范围包含其他人的助理。'; END IF;
  IF arg->>'id' IS NULL THEN
   INSERT INTO connection(owner_id,label,family,settings,secret,assistant_ids) VALUES(owner_key,arg->>'label','openai-compatible',arg->'settings',arg->>'secret',ARRAY(SELECT jsonb_array_elements_text(arg->'assistantIds')::uuid));
  ELSE
   UPDATE connection SET label=arg->>'label',settings=arg->'settings',secret=CASE WHEN coalesce(arg->>'secret','')<>'' THEN arg->>'secret' ELSE secret END,assistant_ids=ARRAY(SELECT jsonb_array_elements_text(arg->'assistantIds')::uuid),updated_at=now() WHERE id=(arg->>'id')::uuid AND owner_id=owner_key;
   IF NOT FOUND THEN RAISE EXCEPTION '没有修改这项连接的权限。'; END IF;
  END IF;
  answer=soulmate_web.bootstrap(owner_key);
 ELSIF op='deleteConnection' THEN
  DELETE FROM connection WHERE id=(arg->>'id')::uuid AND owner_id=owner_key;
  IF NOT FOUND THEN RAISE EXCEPTION '没有删除这项连接的权限。'; END IF;
  answer=soulmate_web.bootstrap(owner_key);
 ELSIF op='assetIntent' AND a.id IS NOT NULL THEN
  INSERT INTO asset(assistant_id,cloud_path,name,mime,size_bytes) VALUES(a.id,'soulmate/'||md5(owner_key)||'/'||a.id||'/'||gen_random_uuid(),arg->>'name',arg->>'mime',(arg->>'size')::integer) RETURNING * INTO f;
  answer=to_jsonb(f);
 ELSIF op='assetCommit' AND a.id IS NOT NULL THEN
  SELECT * INTO f FROM asset WHERE id=(arg->>'id')::uuid AND assistant_id=a.id FOR UPDATE;
  IF NOT FOUND OR right(arg->>'fileId',length(f.cloud_path))<>f.cloud_path THEN RAISE EXCEPTION '素材地址与本次上传不一致。'; END IF;
  UPDATE asset SET file_id=arg->>'fileId' WHERE id=f.id RETURNING * INTO f;
  answer=to_jsonb(f);
 ELSIF op IN ('businessRead','business') AND a.id IS NOT NULL THEN
  IF arg->>'channel'='business' THEN business=public.anjia_business('soulmate-web',a.id::text,arg->>'action',arg->'input',request_key);
  ELSIF arg->>'channel'='journey' THEN business=public.anjia_journey('soulmate-web',a.id::text,arg->>'action',arg->'input',request_key);
  ELSIF arg->>'channel'='catalog' THEN
   IF arg->'input' ? 'demand' THEN
    business=public.anjia_journey('soulmate-web',a.id::text,'searchPermission',arg->'input',NULL);
    IF business->>'paused'='true' THEN RAISE EXCEPTION '需求已委托，请在委托结束后确认恢复自主找房。'; END IF;
   END IF;
   business=public.anjia_catalog_read('soulmate-web',a.id::text,CASE WHEN arg->>'action'='catalogDetail' THEN 'detail' ELSE 'search' END,arg->'input',a.role);
  ELSE RAISE EXCEPTION '未知的业务类型。'; END IF;
  IF business ? '_business_error' THEN RAISE EXCEPTION '%',business->>'_business_error'; END IF;
  IF op='business' THEN
   INSERT INTO message(assistant_id,kind,body,parts) VALUES(a.id,'event',arg->>'label',jsonb_build_array(jsonb_build_object('channel',arg->>'channel','action',arg->>'action','data',business)));
   UPDATE assistant SET facts=facts||coalesce(arg->'facts','{}'),updated_at=now() WHERE id=a.id;
  END IF;
  answer=jsonb_build_object('result',business,'state',soulmate_web.snapshot(owner_key,a.id));
 ELSE RAISE EXCEPTION '此操作当前不可用。';
 END IF;
 IF write_op THEN INSERT INTO operation(owner_id,request_id,fingerprint,result) VALUES(owner_key,request_key,fingerprint,answer); END IF;
 RETURN answer;
END $fn$;

REVOKE ALL ON SCHEMA soulmate_web FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA soulmate_web FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA soulmate_web FROM PUBLIC;
REVOKE ALL ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) FROM PUBLIC;
DO $acl$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN
  GRANT EXECUTE ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) TO service_role;
 END IF;
END $acl$;
COMMIT;
