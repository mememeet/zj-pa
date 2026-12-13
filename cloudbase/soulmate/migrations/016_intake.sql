BEGIN;
-- Broker applications belong to an account. Private buyer corrections belong to one workspace.
ALTER TABLE soulmate_web.account ADD COLUMN broker_intake jsonb NOT NULL DEFAULT '{}';
ALTER TABLE soulmate_web.assistant ADD COLUMN buyer_changes jsonb NOT NULL DEFAULT '{}';

ALTER FUNCTION soulmate_web.scoped_business(text,uuid,text,text,jsonb,uuid) RENAME TO scoped_business_before_intake;
CREATE FUNCTION soulmate_web.scoped_business(owner_key text,bot_key uuid,channel text,action text,input jsonb,request_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE result jsonb; draft jsonb; demand jsonb;
BEGIN
 IF channel='business' AND action='applyBroker' THEN
  PERFORM 1 FROM account WHERE owner_id=owner_key FOR UPDATE;
  result=scoped_business_before_intake(owner_key,bot_key,'business','home','{}',NULL);
  IF result->'broker'->>'status' IN ('pending','approved') THEN RAISE EXCEPTION '服务资料已经提交，请查看审核进度。'; END IF;
 END IF;
 result=scoped_business_before_intake(owner_key,bot_key,channel,action,input,request_key);
 IF channel='business' AND action='home' AND EXISTS(SELECT FROM assistant WHERE id=bot_key AND owner_id=owner_key AND role='broker') THEN
  result=result||jsonb_build_object('brokerDraft',(SELECT broker_intake FROM account WHERE owner_id=owner_key));
 ELSIF channel='business' AND action='applyBroker' THEN
  UPDATE account SET broker_intake=broker_intake-'name'-'city'-'organization' WHERE owner_id=owner_key;
 ELSIF channel='business' AND action='withdraw' THEN
  SELECT buyer_changes INTO draft FROM assistant WHERE id=bot_key AND owner_id=owner_key FOR UPDATE;
  IF draft->>'id'=input->>'demand' THEN
   demand=scoped_business_before_intake(owner_key,bot_key,'business','home',jsonb_build_object('demand',input->'demand'),NULL)->'demand';
   PERFORM scoped_business_before_intake(owner_key,bot_key,'business','save',jsonb_build_object(
    'demand',input->'demand','revision',demand->'revision','_fingerprint',md5(draft::text),'fields',(demand->'fields')||(draft->'fields')),gen_random_uuid());
   UPDATE assistant SET buyer_changes='{}' WHERE id=bot_key;
  END IF;
 END IF;
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION soulmate_web.scoped_business(text,uuid,text,text,jsonb,uuid) FROM PUBLIC;

CREATE FUNCTION soulmate_web.collect_profile(owner_key text,bot_key uuid,patch jsonb) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE a assistant; current_data jsonb; demand jsonb; previous jsonb; fields jsonb;
BEGIN
 SELECT * INTO a FROM assistant WHERE id=bot_key AND owner_id=owner_key FOR UPDATE;
 IF NOT FOUND OR a.role NOT IN ('buyer','broker') THEN RAISE EXCEPTION '请在对应会话中继续。'; END IF;
 IF a.role='broker' THEN PERFORM 1 FROM account WHERE owner_id=owner_key FOR UPDATE; END IF;
 current_data=scoped_business(owner_key,bot_key,'business','home','{}',NULL);
 IF a.role='broker' THEN
  IF current_data->'broker'->>'status' IN ('pending','approved','suspended') THEN RETURN; END IF;
  UPDATE account SET broker_intake=broker_intake||patch WHERE owner_id=owner_key;
  RETURN;
 END IF;
 demand=current_data->'demand';
 previous=coalesce(demand->'fields','{}'::jsonb);
 IF demand->'handoff'->>'id' IS NOT NULL THEN
  IF a.buyer_changes->>'id'=demand->>'id' THEN previous=previous||(a.buyer_changes->'fields'); END IF;
  UPDATE assistant SET buyer_changes=jsonb_build_object('id',demand->'id','fields',previous||patch) WHERE id=a.id;
  RETURN;
 END IF;
 fields=previous||patch;
 IF fields=previous THEN RETURN; END IF;
 IF demand->>'id' IS NULL THEN
  PERFORM scoped_business(owner_key,a.id,'business','create',jsonb_build_object('text','本人找房条件','fields',fields,'_fingerprint',md5(fields::text)),gen_random_uuid());
 ELSE
  PERFORM scoped_business(owner_key,a.id,'business','save',jsonb_build_object(
   'demand',demand->'id','revision',demand->'revision','fields',fields,'_fingerprint',md5(fields::text)),gen_random_uuid());
 END IF;
 UPDATE proposal SET status='expired',decided_at=now() WHERE assistant_id=a.id AND status='pending' AND action IN ('create','save');
END $fn$;
REVOKE ALL ON FUNCTION soulmate_web.collect_profile(text,uuid,jsonb) FROM PUBLIC;

ALTER FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) RENAME TO soulmate_web_call_before_intake;
CREATE FUNCTION public.soulmate_web_call(owner_key text,op text,arg jsonb DEFAULT '{}',request_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE answer jsonb; r soulmate_web.run;
BEGIN
 IF op IN ('jobFinish','finishRun') AND arg ? 'profilePatch' THEN
  SELECT * INTO r FROM soulmate_web.run WHERE assistant_id=(arg->>'assistantId')::uuid
    AND id=(CASE WHEN op='jobFinish' THEN arg->>'jobId' ELSE arg->>'runId' END)::uuid FOR UPDATE;
  IF r.status='running' AND r.attempt_id=(arg->>'attemptId')::uuid THEN
   IF EXISTS(SELECT FROM soulmate_web.run WHERE assistant_id=r.assistant_id AND created_at>r.created_at) THEN
    RAISE EXCEPTION '已有更新的消息，请在最新对话中继续。';
   END IF;
   PERFORM soulmate_web.collect_profile(owner_key,r.assistant_id,arg->'profilePatch');
  END IF;
 END IF;
 answer=public.soulmate_web_call_before_intake(owner_key,op,arg,request_key);
 IF answer ? '_soulmate_error' THEN RAISE EXCEPTION '%',answer->>'_soulmate_error'; END IF;
 IF op='createAssistant' AND arg->>'role'='broker' THEN
  UPDATE soulmate_web.message SET body=CASE answer->'business'->'broker'->>'status'
    WHEN 'pending' THEN '你的服务资料正在审核中，审核结果会显示在这里。'
    WHEN 'returned' THEN '服务资料需要补正，请查看退回原因。'
    WHEN 'approved' THEN '服务资料已通过审核，可以查看授权给你的客户需求。'
    WHEN 'suspended' THEN '经纪服务已暂停，请查看服务资料。'
    ELSE CASE WHEN answer->'business'->'brokerDraft'->>'city' IS NULL THEN '你好，我是小安。你主要在哪个城市、哪些区域提供经纪服务？'
      ELSE '已保留你之前填写的服务资料，可以继续补充。' END END
    WHERE assistant_id=(answer->'assistant'->>'id')::uuid AND kind='assistant' AND body='你好，我是小安，会帮你整理客户事项和服务进展。你主要在哪个城市提供服务？';
  answer=soulmate_web.snapshot(owner_key,(answer->'assistant'->>'id')::uuid);
 END IF;
 RETURN answer;
EXCEPTION WHEN SQLSTATE 'P0001' THEN RETURN jsonb_build_object('_soulmate_error',SQLERRM);
END $fn$;
REVOKE ALL ON FUNCTION public.soulmate_web_call_before_intake(text,text,jsonb,uuid),public.soulmate_web_call(text,text,jsonb,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) TO service_role;

-- Approximate size is a ranking preference, evaluated before pagination.
DO $rank$
DECLARE body text=pg_get_functiondef('anjia_catalog.anjia_catalog_read(text,text,text,jsonb,text)'::regprocedure);
BEGIN
 IF strpos(body,'page AS (SELECT * FROM eligible ORDER BY price_min_wan')=0 THEN RAISE EXCEPTION 'Missing catalogue ordering'; END IF;
 body=replace(body,'page AS (SELECT * FROM eligible ORDER BY price_min_wan',
   'page AS (SELECT *,CASE WHEN (arg->>''target_price_wan'') IS NOT NULL AND price_min_wan IS NOT NULL THEN abs(price_min_wan-(arg->>''target_price_wan'')::numeric) END AS distance_price,CASE WHEN (arg->>''target_area_sqm'') IS NOT NULL AND area_min_sqm IS NOT NULL THEN greatest(0,area_min_sqm-(arg->>''target_area_sqm'')::numeric,(arg->>''target_area_sqm'')::numeric-coalesce(area_max_sqm,area_min_sqm)) END AS distance_sqm FROM eligible ORDER BY distance_price NULLS LAST,distance_sqm NULLS LAST,price_min_wan');
 body=replace(body,'to_jsonb(x) ORDER BY x.price_min_wan','to_jsonb(x)-''distance_price''-''distance_sqm'' ORDER BY x.distance_price NULLS LAST,x.distance_sqm NULLS LAST,x.price_min_wan');
 EXECUTE body;
END $rank$;
-- Keep the existing owner, assignment and publication checks. Apply the same
-- district, price and bedroom criteria as the catalogue before limiting results.
DO $listings$
DECLARE ns text; body text; pos_start int; pos_end int;
BEGIN
 FOREACH ns IN ARRAY ARRAY['anjia','anjia_workbench'] LOOP
  IF to_regprocedure(ns||'.read_business(uuid,text,jsonb)') IS NULL THEN CONTINUE; END IF;
  body=pg_get_functiondef((ns||'.read_business(uuid,text,jsonb)')::regprocedure);
  pos_start=strpos(body,'AND price_wan<=coalesce(substring(f');
  pos_end=strpos(body,'ORDER BY price_wan,id LIMIT 50');
  IF pos_start=0 OR pos_end<=pos_start THEN RAISE EXCEPTION 'Missing listing conditions'; END IF;
  body=left(body,pos_start-1)||$filters$
   AND (CASE WHEN arg ? '_match' THEN
    (nullif(arg#>>'{_match,district}','') IS NULL OR regexp_replace(area,'区$','')=regexp_replace(arg#>>'{_match,district}','区$',''))
    AND ((arg#>>'{_match,max_price_wan}') IS NULL OR price_wan<=(arg#>>'{_match,max_price_wan}')::numeric)
    AND ((arg#>>'{_match,bedrooms}') IS NULL OR
     CASE WHEN f->>'rooms'='四居以上' THEN rooms ~ '^[四五六七八九十4-9]' ELSE
      translate(left(rooms,1),'一二两三四五六七八九','1223456789')=arg#>>'{_match,bedrooms}' END)
    ELSE true $filters$||substr(body,pos_start,pos_end-pos_start)||' END) '||substr(body,pos_end);
  EXECUTE body;
 END LOOP;
END $listings$;
COMMIT;
