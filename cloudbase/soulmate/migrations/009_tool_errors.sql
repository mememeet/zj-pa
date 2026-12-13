BEGIN;
ALTER FUNCTION soulmate_web.agent_call(text,text,jsonb,uuid) RENAME TO agent_call_v8;
CREATE FUNCTION soulmate_web.agent_call(owner_key text,op text,arg jsonb,request_key uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE value jsonb;
BEGIN
 IF op NOT IN('stepFail','jobFailures') THEN RETURN soulmate_web.agent_call_v8(owner_key,op,arg,request_key); END IF;
 -- Reuse both the lease fence and the current journey/version/consent gate.
 PERFORM soulmate_web.agent_call_v8(owner_key,'jobContext',arg,request_key);
 IF op='stepFail' THEN
  UPDATE tool_step SET status='failed',result=arg->'result',finished_at=now() WHERE job_id=(arg->>'jobId')::uuid AND execution_id=arg->>'executionId';
  PERFORM soulmate_web.signal(owner_key); RETURN jsonb_build_object('saved',true);
 END IF;
 SELECT jsonb_build_object('blocked',true,'message',result->>'error') INTO value FROM tool_step s
  WHERE job_id=(arg->>'jobId')::uuid AND tool_name='propose_action' AND status='failed'
   AND NOT EXISTS(SELECT FROM proposal p WHERE p.job_id=s.job_id AND p.channel IN('business','journey')) ORDER BY created_at DESC LIMIT 1;
 RETURN coalesce(value,jsonb_build_object('blocked',false));
END $fn$;
REVOKE ALL ON FUNCTION soulmate_web.agent_call(text,text,jsonb,uuid) FROM PUBLIC;
CREATE OR REPLACE FUNCTION public.soulmate_web_call(owner_key text,op text,arg jsonb DEFAULT '{}',request_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE answer jsonb;
BEGIN
 IF owner_key IS NULL OR length(owner_key)<3 OR length(owner_key)>200 THEN RAISE EXCEPTION '请先登录。'; END IF;
 IF op IN('registerRunner','runnerInfo','runnerNonce','runtimeReady','proposalInfo','rejectProposal','commitProposal','jobClaim','jobRetry','jobContext','jobCheckpoint','stepStart','stepFinish','stepFail','jobFailures','makeProposal','jobFinish','jobFail','reviewInfo','reviewOpsHome','reviewOperation','cloudReadyOwners','jobListings') THEN answer=soulmate_web.agent_call(owner_key,op,arg,request_key);
 ELSE answer=public.soulmate_web_call_internal(owner_key,op,arg,request_key); END IF;
 IF op='bootstrap' THEN answer=answer||jsonb_build_object('signalKey',md5(owner_key),'localRunner',EXISTS(SELECT FROM soulmate_web.runner WHERE owner_id=owner_key),'review',soulmate_web.agent_call(owner_key,'reviewInfo','{}',NULL)); END IF;
 IF answer ? 'assistant' THEN answer=soulmate_web.enrich_state(answer); END IF;
 IF answer ? 'state' THEN answer=jsonb_set(answer,'{state}',soulmate_web.enrich_state(answer->'state')); END IF;
 RETURN answer;
EXCEPTION WHEN SQLSTATE 'P0001' THEN RETURN jsonb_build_object('_soulmate_error',SQLERRM);
END $fn$;
COMMIT;
