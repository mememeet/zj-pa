BEGIN;
SELECT pg_advisory_xact_lock(hashtextextended('soulmate-web-migrations',0));
CREATE SCHEMA IF NOT EXISTS soulmate_web;
CREATE TABLE IF NOT EXISTS soulmate_web.migration(name text PRIMARY KEY,sha256 text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE soulmate_web.migration ENABLE ROW LEVEL SECURITY;
DO $soulmate_deploy$ BEGIN
 IF EXISTS(SELECT 1 FROM soulmate_web.migration WHERE name='015_seller_home.sql') THEN
  IF NOT EXISTS(SELECT 1 FROM soulmate_web.migration WHERE name='015_seller_home.sql' AND sha256='b7ce9aa62543cfde4731f96a753d8ab0343387793e67fbf397bac32d520f2be3') THEN RAISE EXCEPTION 'Applied migration differs from source'; END IF;
  RETURN;
 END IF;

-- Incomplete private homes use the same record (and ownership) as the eventual listing.
CREATE FUNCTION soulmate_web.save_seller_home(owner_key text, bot_key uuid, change_set jsonb) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE actor uuid; target uuid; attrs jsonb=change_set->'data'; current_home jsonb; editable jsonb;
BEGIN
 PERFORM 1 FROM assistant WHERE id=bot_key AND owner_id=owner_key AND role='seller' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION E'\u8bf7\u5728\u672c\u4eba\u5356\u623f\u4f1a\u8bdd\u4e2d\u8865\u5145\u623f\u5c4b\u4fe1\u606f\u3002'; END IF;
 SELECT jsonb_agg(d) INTO editable FROM jsonb_array_elements(
  scoped_business(owner_key,bot_key,'journey','home','{}',NULL)->'drafts'
 ) d WHERE d->>'listing_id' IS NULL;
 IF editable IS NOT NULL THEN
  current_home=editable->0;
  IF jsonb_array_length(editable)<>1 OR current_home->>'id' IS DISTINCT FROM change_set->>'draft'
   OR current_home->>'revision' IS DISTINCT FROM change_set->>'revision' THEN
   RAISE EXCEPTION E'\u623f\u5c4b\u4fe1\u606f\u6709\u53d8\u52a8\uff0c\u8bf7\u91cd\u65b0\u6838\u5bf9\u3002';
  END IF;
  PERFORM scoped_business(owner_key,bot_key,'journey','draftSave',change_set||'{"op":"draftSave"}',gen_random_uuid());
 ELSE
  IF change_set ? 'draft' OR EXISTS(SELECT FROM workspace_record WHERE assistant_id=bot_key AND kind='listing') THEN
   RAISE EXCEPTION E'\u8fd9\u5957\u623f\u5c4b\u5df2\u7ecf\u63d0\u4ea4\uff0c\u8bf7\u5728\u6211\u7684\u623f\u5c4b\u4e2d\u67e5\u770b\u3002';
  END IF;
  -- The regular draftCreate path requires a city and price. Neither is mandatory during intake.
  IF EXISTS(SELECT FROM review_member WHERE owner_id=owner_key) THEN
   actor=review_principal(owner_key);
   INSERT INTO anjia_workbench.journey_draft(author_id,seller_id,body) VALUES(actor,actor,attrs) RETURNING id INTO target;
  ELSE
   actor=principal(owner_key);
   INSERT INTO anjia.journey_draft(author_id,seller_id,body) VALUES(actor,actor,attrs) RETURNING id INTO target;
  END IF;
  INSERT INTO workspace_record VALUES(owner_key,'draft',target,bot_key);
 END IF;
 UPDATE proposal SET status='expired',decided_at=now() WHERE assistant_id=bot_key AND status='pending'
  AND (action='draftCreate' OR (action IN ('draftSave','draftSubmit') AND input->>'draft'=change_set->>'draft'));
END $fn$;
REVOKE ALL ON FUNCTION soulmate_web.save_seller_home(text,uuid,jsonb) FROM PUBLIC;

-- Save reviewed public fields and submit the same revision in one transaction.
ALTER FUNCTION soulmate_web.scoped_business(text,uuid,text,text,jsonb,uuid) RENAME TO scoped_business_before_home;
CREATE FUNCTION soulmate_web.scoped_business(owner_key text,bot_key uuid,channel text,action text,input jsonb,request_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE saved jsonb;
BEGIN
 IF channel='journey' AND action='draftSubmit' AND input ? 'review' THEN
  IF input->'data'->>'identity_confirmed' IS DISTINCT FROM 'true' OR input->'data'->>'rights_confirmed' IS DISTINCT FROM 'true'
   OR input->'data'->>'share_confirmed' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION E'\u8bf7\u672c\u4eba\u6838\u5bf9\u8eab\u4efd\u3001\u53d1\u5e03\u6743\u548c\u5c55\u793a\u8303\u56f4\u3002'; END IF;
  saved=scoped_business_before_home(owner_key,bot_key,channel,'draftSave',
    jsonb_build_object('draft',input->'draft','revision',input->'revision','op','draftSave','data',input->'review'),gen_random_uuid());
  input=(input-'review')||jsonb_build_object('revision',saved->'revision');
 END IF;
 RETURN scoped_business_before_home(owner_key,bot_key,channel,action,input,request_key);
END $fn$;
REVOKE ALL ON FUNCTION soulmate_web.scoped_business(text,uuid,text,text,jsonb,uuid) FROM PUBLIC;

ALTER FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) RENAME TO soulmate_web_call_before_home;
CREATE FUNCTION public.soulmate_web_call(owner_key text,op text,arg jsonb DEFAULT '{}',request_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE answer jsonb; turn_run soulmate_web.run; bot_key uuid;
BEGIN
 IF op IN ('jobFinish','finishRun') AND arg ? 'sellerHome' THEN
  bot_key=(arg->>'assistantId')::uuid;
  SELECT * INTO turn_run FROM soulmate_web.run WHERE assistant_id=bot_key
    AND id=(CASE WHEN op='jobFinish' THEN arg->>'jobId' ELSE arg->>'runId' END)::uuid FOR UPDATE;
  IF turn_run.status='running' AND turn_run.attempt_id=(arg->>'attemptId')::uuid THEN
   IF EXISTS(SELECT FROM soulmate_web.run WHERE assistant_id=bot_key AND created_at>turn_run.created_at) THEN
    RAISE EXCEPTION E'\u5df2\u6709\u66f4\u65b0\u7684\u6d88\u606f\uff0c\u8bf7\u5728\u6700\u65b0\u5bf9\u8bdd\u4e2d\u7ee7\u7eed\u3002';
   END IF;
   PERFORM soulmate_web.save_seller_home(owner_key,bot_key,arg->'sellerHome');
  END IF;
 END IF;
 answer=public.soulmate_web_call_before_home(owner_key,op,arg,request_key);
 IF answer ? '_soulmate_error' THEN RAISE EXCEPTION '%',answer->>'_soulmate_error'; END IF;
 RETURN answer;
EXCEPTION WHEN SQLSTATE 'P0001' THEN RETURN jsonb_build_object('_soulmate_error',SQLERRM);
END $fn$;
REVOKE ALL ON FUNCTION public.soulmate_web_call_before_home(text,text,jsonb,uuid),public.soulmate_web_call(text,text,jsonb,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) TO service_role;

 INSERT INTO soulmate_web.migration(name,sha256) VALUES('015_seller_home.sql','b7ce9aa62543cfde4731f96a753d8ab0343387793e67fbf397bac32d520f2be3');
END $soulmate_deploy$;
COMMIT;