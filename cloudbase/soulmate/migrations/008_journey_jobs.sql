BEGIN;
CREATE FUNCTION soulmate_web.owner_for_actor(schema_key text,actor uuid) RETURNS text LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $fn$
DECLARE who text;
BEGIN
 IF schema_key='anjia' THEN SELECT substring(open_id FROM 6) INTO who FROM anjia.account WHERE id=actor AND app_id='soulmate-web' AND left(open_id,5)='user:';
 ELSIF schema_key='anjia_workbench' THEN SELECT substring(open_id FROM length('soulmate-web-review:')+1) INTO who FROM anjia_workbench.account WHERE id=actor AND app_id='pc-workbench' AND left(open_id,length('soulmate-web-review:'))='soulmate-web-review:'; END IF;
 IF NOT EXISTS(SELECT FROM soulmate_web.account WHERE owner_id=who) THEN RETURN NULL; END IF;
 RETURN who;
END $fn$;
CREATE FUNCTION soulmate_web.sync_journey_job() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE owner_key text; bot_key uuid; parent_case jsonb; job_status text;
BEGIN
 owner_key=soulmate_web.owner_for_actor(TG_TABLE_SCHEMA,NEW.owner_id);
 IF owner_key IS NULL THEN RETURN NEW; END IF;
 IF NEW.case_id IS NULL THEN
  SELECT w.assistant_id INTO bot_key FROM workspace_record w JOIN assistant a ON a.id=w.assistant_id
   WHERE w.owner_id=owner_key AND a.role=NEW.agent_role AND ((w.kind='demand' AND w.record_id=NEW.demand_id) OR (w.kind='draft' AND w.record_id=NEW.draft_id)) LIMIT 1;
 ELSE
  EXECUTE format('SELECT to_jsonb(j) FROM %I.journey j WHERE id=$1',TG_TABLE_SCHEMA) INTO parent_case USING NEW.case_id;
  SELECT w.assistant_id INTO bot_key FROM workspace_record w JOIN assistant a ON a.id=w.assistant_id
   WHERE w.owner_id=owner_key AND a.role=NEW.agent_role AND
    ((NEW.agent_role='buyer' AND w.kind='demand' AND w.record_id=(parent_case->>'demand_id')::uuid) OR
     (NEW.agent_role='seller' AND w.kind='listing' AND w.record_id=(parent_case->>'listing_id')::uuid) OR
     (NEW.agent_role='broker' AND w.kind='case' AND w.record_id=NEW.case_id)) LIMIT 1;
  IF bot_key IS NULL AND NEW.agent_role='broker' THEN
   SELECT id INTO bot_key FROM assistant WHERE owner_id=owner_key AND role='broker' ORDER BY created_at,id LIMIT 1;
   IF bot_key IS NOT NULL THEN INSERT INTO workspace_record VALUES(owner_key,'case',NEW.case_id,bot_key) ON CONFLICT DO NOTHING; END IF;
  END IF;
 END IF;
 IF bot_key IS NULL THEN RETURN NEW; END IF;
 job_status=CASE NEW.state WHEN 'queued' THEN 'pending' WHEN 'done' THEN 'completed' WHEN 'canceled' THEN 'cancelled' WHEN 'superseded' THEN 'cancelled' ELSE NEW.state END;
 INSERT INTO agent_job(id,owner_id,assistant_id,source,source_schema,kind,status,lease_token,lease_until)
  VALUES(NEW.id,owner_key,bot_key,'journey',TG_TABLE_SCHEMA,NEW.kind,job_status,NEW.lease,NEW.lease_until)
  ON CONFLICT(id) DO UPDATE SET status=excluded.status,lease_token=excluded.lease_token,lease_until=excluded.lease_until,updated_at=now();
 PERFORM soulmate_web.signal(owner_key);
 RETURN NEW;
END $fn$;
CREATE TRIGGER sm_journey_jobs AFTER INSERT OR UPDATE ON anjia.journey_task FOR EACH ROW EXECUTE FUNCTION soulmate_web.sync_journey_job();
CREATE TRIGGER sm_review_journey_jobs AFTER INSERT OR UPDATE ON anjia_workbench.journey_task FOR EACH ROW EXECUTE FUNCTION soulmate_web.sync_journey_job();
CREATE FUNCTION soulmate_web.journey_job_valid(j soulmate_web.agent_job) RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $fn$
DECLARE allowed boolean;
BEGIN
 IF j.source_schema NOT IN('anjia','anjia_workbench') THEN RETURN false; END IF;
 EXECUTE format($query$
 SELECT EXISTS(SELECT FROM %1$I.journey_task t WHERE t.id=$1 AND
  ((t.case_id IS NULL AND t.kind='buyer_demand' AND EXISTS(SELECT FROM %1$I.demand d WHERE d.id=t.demand_id AND d.owner_id=t.owner_id AND d.revision=t.case_revision)) OR
   (t.case_id IS NULL AND t.kind='seller_draft' AND EXISTS(SELECT FROM %1$I.journey_draft d WHERE d.id=t.draft_id AND d.seller_id=t.owner_id AND d.revision=t.case_revision AND d.listing_id IS NULL)) OR
   (t.case_id IS NOT NULL AND EXISTS(SELECT FROM %1$I.journey c JOIN %1$I.listing l ON l.id=c.listing_id JOIN %1$I.demand d ON d.id=c.demand_id WHERE c.id=t.case_id AND c.status NOT IN('closed','completed','dispute','withdrawal_review') AND l.status='published' AND l.revision=t.listing_revision AND d.revision=c.demand_revision
    AND (t.agent_role<>'buyer' OR (c.buyer_id=t.owner_id AND (t.kind<>'buyer_consult' OR c.data->>'buyer_search' IS DISTINCT FROM 'paused'))) AND (t.kind<>'buyer_booking' OR t.context->>'appointment_time' IS NOT DISTINCT FROM c.data->'appointment'->>'time')
    AND (t.agent_role<>'seller' OR c.seller_id=t.owner_id)
    AND (t.agent_role<>'broker' OR EXISTS(SELECT FROM %1$I.journey_grant g JOIN %1$I.broker b ON b.account_id=g.broker_id WHERE g.case_id=c.id AND g.broker_id=t.owner_id AND g.side=t.context->>'grant_side' AND g.ended_at IS NULL AND g.expires_at>now() AND b.status='approved'))))))
 $query$,j.source_schema) INTO allowed USING j.id;
 RETURN allowed;
END $fn$;
ALTER FUNCTION soulmate_web.agent_call(text,text,jsonb,uuid) RENAME TO agent_call_chat;
CREATE FUNCTION soulmate_web.agent_call(owner_key text,op text,arg jsonb,request_key uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE j agent_job; raw jsonb; value jsonb; schema_key text; user_key text; hash text; actor uuid;
BEGIN
 IF op IN('reviewInfo','reviewOpsHome','reviewOperation','cloudReadyOwners') THEN
  IF op='reviewInfo' THEN RETURN (SELECT jsonb_build_object('seat',seat,'isolated',true) FROM review_member WHERE owner_id=owner_key); END IF;
  IF op='reviewOpsHome' THEN RETURN soulmate_web.review_ops(owner_key,'home','{}',NULL); END IF;
  IF op='reviewOperation' THEN RETURN soulmate_web.review_ops(owner_key,arg->>'action',arg->'input',request_key); END IF;
  RETURN coalesce((SELECT jsonb_agg(DISTINCT q.owner_id) FROM agent_job q WHERE (q.status='pending' OR (q.status='running' AND q.lease_until<now())) AND soulmate_web.execution_mode(q.owner_id,q.assistant_id)='cloud'),'[]');
 END IF;
 IF op NOT IN('jobClaim','jobContext','jobCheckpoint','stepStart','makeProposal','stepFinish','jobFinish','jobFail','jobRetry','jobListings') THEN RETURN soulmate_web.agent_call_chat(owner_key,op,arg,request_key); END IF;
 SELECT * INTO j FROM agent_job WHERE id=(arg->>'jobId')::uuid AND owner_id=owner_key AND assistant_id=(arg->>'assistantId')::uuid FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION '任务不属于当前助理。'; END IF;
 IF j.source='chat' THEN RETURN soulmate_web.agent_call_chat(owner_key,op,arg,request_key); END IF;
 schema_key=j.source_schema;
 IF NOT soulmate_web.journey_job_valid(j) THEN
  UPDATE agent_job SET status='cancelled',error='事项版本或授权已变化，请重新整理。',updated_at=now() WHERE id=j.id;
  EXECUTE format('UPDATE %I.journey_task SET state=''canceled'' WHERE id=$1 AND state IN(''queued'',''running'',''failed'')',schema_key) USING j.id;
  IF op='jobClaim' THEN RETURN jsonb_build_object('claimed',false); END IF;
  RAISE EXCEPTION '事项版本或授权已变化，请重新整理。';
 END IF;
 IF op='jobClaim' THEN
  value=soulmate_web.agent_call_chat(owner_key,op,arg,request_key);
  IF value->>'claimed' IS DISTINCT FROM 'true' THEN RETURN value; END IF;
  SELECT * INTO j FROM agent_job WHERE id=j.id;
  EXECUTE format('UPDATE %I.journey_task SET state=''running'',lease=$2,lease_until=$3 WHERE id=$1',schema_key) USING j.id,j.lease_token,j.lease_until;
  RETURN value;
 ELSIF op='jobRetry' THEN
  value=soulmate_web.agent_call_chat(owner_key,op,arg,request_key);
  EXECUTE format('UPDATE %I.journey_task SET state=''queued'',lease=NULL,lease_until=NULL,result=NULL WHERE id=$1',schema_key) USING j.id;
  RETURN value;
 END IF;
 IF j.status<>'running' OR j.lease_token IS DISTINCT FROM (arg->>'attemptId')::uuid OR j.lease_until<now() THEN RAISE EXCEPTION '任务已停止或由新的执行接续。'; END IF;
 IF op='jobContext' THEN
  EXECUTE format('SELECT to_jsonb(t) FROM %I.journey_task t WHERE t.id=$1',schema_key) INTO raw USING j.id;
  IF schema_key='anjia_workbench' AND raw->'context' ? 'candidates' THEN
   raw=jsonb_set(raw,'{context,candidates}',coalesce((SELECT jsonb_agg(item) FROM jsonb_array_elements(raw->'context'->'candidates') item WHERE EXISTS(SELECT FROM anjia_workbench.listing l WHERE l.id=(item->>'id')::uuid AND soulmate_web.review_party(owner_key,l.seller_id))),'[]'));
  END IF;
  hash=encode(sha256(convert_to((raw->'context')::text,'UTF8')),'hex');
  value=soulmate_web.agent_call_chat(owner_key,op,arg,request_key);
  -- A CAAC task gets only the consented room context; never the private chat or memories.
  RETURN jsonb_build_object('job',to_jsonb(j)||jsonb_build_object('authorizedContext',raw->'context','contextHash',hash,'caseId',raw->'case_id','roomId',raw->'room_id'),
   'context',jsonb_build_object('connection',value->'context'->'connection','state',jsonb_build_object('assistant',jsonb_build_object('id',j.assistant_id,'role',(SELECT role FROM assistant WHERE id=j.assistant_id))),'memories','[]'::jsonb));
 ELSIF op='jobListings' THEN
  EXECUTE format('SELECT context FROM %I.journey_task WHERE id=$1',schema_key) INTO raw USING j.id;
  EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(x)),''[]'') FROM (SELECT id,title,city,area,rooms,price_wan,facts,revision FROM %I.listing WHERE status=''published'' AND city=$1 AND ($2 IS NULL OR soulmate_web.review_party($2,seller_id)) ORDER BY updated_at DESC LIMIT 12) x',schema_key) INTO value USING coalesce(raw->>'city',arg->>'city'),CASE WHEN schema_key='anjia_workbench' THEN owner_key ELSE NULL END;
  RETURN value;
 ELSIF op IN('jobFinish','jobFail') THEN
  IF schema_key='anjia_workbench' THEN user_key='soulmate-web-review:'||owner_key;
   value=public.anjia_workbench_journey('pc-workbench',user_key,'workerFinish',jsonb_build_object('task',j.id,'lease',j.lease_token,'data',arg->'result'),request_key);
  ELSE user_key='user:'||owner_key;
   value=public.anjia_journey('soulmate-web',user_key,'workerFinish',jsonb_build_object('task',j.id,'lease',j.lease_token,'data',arg->'result'),request_key);
  END IF;
  IF value ? '_business_error' THEN RAISE EXCEPTION '%',value->>'_business_error'; END IF;
  UPDATE agent_job SET result=arg->'result',error=CASE WHEN op='jobFail' THEN arg->'result'->>'text' END,updated_at=now() WHERE id=j.id;
  RETURN soulmate_web.enrich_state(soulmate_web.snapshot(owner_key,j.assistant_id));
 END IF;
 RETURN soulmate_web.agent_call_chat(owner_key,op,arg,request_key);
END $fn$;
REVOKE ALL ON FUNCTION soulmate_web.owner_for_actor(text,uuid),soulmate_web.sync_journey_job(),soulmate_web.journey_job_valid(soulmate_web.agent_job),soulmate_web.agent_call(text,text,jsonb,uuid) FROM PUBLIC;
CREATE OR REPLACE FUNCTION public.soulmate_web_call(owner_key text,op text,arg jsonb DEFAULT '{}',request_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE answer jsonb;
BEGIN
 IF owner_key IS NULL OR length(owner_key)<3 OR length(owner_key)>200 THEN RAISE EXCEPTION '请先登录。'; END IF;
 IF op IN('registerRunner','runnerInfo','runnerNonce','runtimeReady','proposalInfo','rejectProposal','commitProposal','jobClaim','jobRetry','jobContext','jobCheckpoint','stepStart','stepFinish','makeProposal','jobFinish','jobFail','reviewInfo','reviewOpsHome','reviewOperation','cloudReadyOwners','jobListings') THEN answer=soulmate_web.agent_call(owner_key,op,arg,request_key);
 ELSE answer=public.soulmate_web_call_internal(owner_key,op,arg,request_key); END IF;
 IF op='bootstrap' THEN answer=answer||jsonb_build_object('signalKey',md5(owner_key),'localRunner',EXISTS(SELECT FROM soulmate_web.runner WHERE owner_id=owner_key),'review',soulmate_web.agent_call(owner_key,'reviewInfo','{}',NULL)); END IF;
 IF answer ? 'assistant' THEN answer=soulmate_web.enrich_state(answer); END IF;
 IF answer ? 'state' THEN answer=jsonb_set(answer,'{state}',soulmate_web.enrich_state(answer->'state')); END IF;
 RETURN answer;
EXCEPTION WHEN SQLSTATE 'P0001' THEN RETURN jsonb_build_object('_soulmate_error',SQLERRM);
END $fn$;
COMMIT;
