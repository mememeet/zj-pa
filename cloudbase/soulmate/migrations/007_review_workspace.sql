BEGIN;
-- Enrollment is an operator-only database decision, never a browser flag.
CREATE TABLE soulmate_web.review_member(
 owner_id text PRIMARY KEY REFERENCES soulmate_web.account,seat text NOT NULL CHECK(seat IN('buyer','seller','broker','ops')),group_key text NOT NULL,created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE soulmate_web.review_member ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON soulmate_web.review_member FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION soulmate_web.review_principal(owner_key text) RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
DECLARE actor uuid;
BEGIN
 IF NOT EXISTS(SELECT FROM soulmate_web.review_member WHERE owner_id=owner_key) THEN RAISE EXCEPTION '未开通隔离联调。'; END IF;
 INSERT INTO anjia_workbench.account(app_id,open_id) VALUES('pc-workbench','soulmate-web-review:'||owner_key) ON CONFLICT DO NOTHING;
 SELECT id INTO actor FROM anjia_workbench.account WHERE app_id='pc-workbench' AND open_id='soulmate-web-review:'||owner_key;
 RETURN actor;
END $fn$;
CREATE FUNCTION soulmate_web.review_party(owner_key text,actor uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $fn$
 SELECT EXISTS(SELECT FROM soulmate_web.review_member mine JOIN soulmate_web.review_member peer ON peer.group_key=mine.group_key JOIN anjia_workbench.account a ON a.app_id='pc-workbench' AND a.open_id='soulmate-web-review:'||peer.owner_id WHERE mine.owner_id=owner_key AND a.id=actor)
$fn$;
CREATE FUNCTION soulmate_web.scoped_business_review(owner_key text,bot_key uuid,channel text,action text,input jsonb,request_key uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE a assistant; actor uuid; result jsonb; target uuid; selected uuid; info jsonb; filtered jsonb; first_broker uuid;
BEGIN
 SELECT * INTO a FROM assistant WHERE id=bot_key AND owner_id=owner_key;
 IF NOT FOUND THEN RAISE EXCEPTION '没有访问这位助理的权限。'; END IF;
 actor=soulmate_web.review_principal(owner_key);
 -- Private demand references must belong to this workspace, even for the same human.
 IF input ? 'demand' AND NOT soulmate_web.bound(a.id,'demand',(input->>'demand')::uuid) THEN RAISE EXCEPTION '这份需求不属于当前助理。'; END IF;
 IF channel='business' THEN
  IF (a.role='buyer' AND action NOT IN('home','create','append','privateNote','save','confirm','accept','withdraw','listings','ask'))
   OR (a.role='seller' AND action NOT IN('sellerHome','publish','unlist','answer'))
   OR (a.role='broker' AND action NOT IN('home','board','applyBroker','offer','brokerUpdate')) THEN RAISE EXCEPTION '当前助理身份不能执行此操作。'; END IF;
  IF action='home' THEN
   SELECT jsonb_agg(jsonb_build_object('id',d.id,'revision',d.revision,'updated_at',d.updated_at) ORDER BY d.updated_at DESC,d.id) INTO filtered
    FROM anjia_workbench.demand d JOIN workspace_record w ON w.kind='demand' AND w.record_id=d.id AND w.assistant_id=a.id WHERE d.owner_id=actor;
   selected=coalesce((input->>'demand')::uuid,(filtered->0->>'id')::uuid);
   result=public.anjia_workbench_business('pc-workbench','soulmate-web-review:'||owner_key,'home',CASE WHEN selected IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('demand',selected) END,NULL);
   IF result ? '_business_error' THEN RAISE EXCEPTION '%',result->>'_business_error'; END IF;
   RETURN result||jsonb_build_object('demands',coalesce(filtered,'[]'),'demand',CASE WHEN selected IS NULL OR a.role<>'buyer' THEN NULL ELSE result->'demand' END);
  END IF;
  IF action='unlist' AND NOT soulmate_web.bound(a.id,'listing',(input->>'listing')::uuid) THEN RAISE EXCEPTION '这套房源不属于当前助理。'; END IF;
  IF action='answer' AND NOT EXISTS(SELECT FROM anjia_workbench.inquiry i WHERE i.id=(input->>'id')::uuid AND soulmate_web.bound(a.id,'listing',i.listing_id)) THEN RAISE EXCEPTION '这个问题不属于当前助理。'; END IF;
  IF action IN('offer','brokerUpdate') THEN
   target=(input->>'handoff')::uuid;
   IF EXISTS(SELECT FROM workspace_record WHERE owner_id=owner_key AND kind='handoff' AND record_id=target AND assistant_id<>a.id) THEN RAISE EXCEPTION '请在已接续这份需求的助理中操作。'; END IF;
  END IF;
  result=public.anjia_workbench_business('pc-workbench','soulmate-web-review:'||owner_key,action,input,request_key);
  IF result ? '_business_error' THEN RAISE EXCEPTION '%',result->>'_business_error'; END IF;
  IF action='create' THEN INSERT INTO workspace_record VALUES(owner_key,'demand',(result->>'demand')::uuid,a.id);
  ELSIF action='publish' THEN INSERT INTO workspace_record VALUES(owner_key,'listing',(result->>'id')::uuid,a.id);
  ELSIF action IN('offer','brokerUpdate') THEN INSERT INTO workspace_record VALUES(owner_key,'handoff',target,a.id) ON CONFLICT DO NOTHING;
  ELSIF action='sellerHome' THEN
   SELECT coalesce(jsonb_agg(x.value),'[]') INTO filtered FROM jsonb_array_elements(result->'list') x WHERE soulmate_web.bound(a.id,'listing',(x.value->>'id')::uuid);
   result=jsonb_set(result,'{list}',filtered);
   SELECT coalesce(jsonb_agg(x.value),'[]') INTO filtered FROM jsonb_array_elements(result->'questions') x WHERE soulmate_web.bound(a.id,'listing',(x.value->>'listing_id')::uuid);
   result=jsonb_set(result,'{questions}',filtered);
  ELSIF action='listings' THEN
   SELECT coalesce(jsonb_agg(x.value),'[]') INTO filtered FROM jsonb_array_elements(result->'questions') x JOIN anjia_workbench.inquiry i ON i.id=(x.value->>'id')::uuid WHERE soulmate_web.bound(a.id,'demand',i.demand_id);
   result=jsonb_set(result,'{questions}',filtered);
  ELSIF action='board' THEN
   SELECT coalesce(jsonb_agg(x.value),'[]') INTO filtered FROM jsonb_array_elements(result) x WHERE NOT EXISTS(SELECT FROM workspace_record w WHERE w.owner_id=owner_key AND w.kind='handoff' AND w.record_id=(x.value->>'id')::uuid AND w.assistant_id<>a.id);
   result=filtered;
  END IF;
  RETURN result;
 ELSIF channel='catalog' THEN
  RETURN jsonb_build_object('list','[]'::jsonb,'total',0,'notice','隔离联调只展示本轮测试房源。');
 ELSIF channel<>'journey' THEN RAISE EXCEPTION '未知的业务类型。'; END IF;
 IF action='home' THEN
  result=public.anjia_workbench_journey('pc-workbench','soulmate-web-review:'||owner_key,'home','{}',NULL);
  IF result ? '_business_error' THEN RAISE EXCEPTION '%',result->>'_business_error'; END IF;
  -- Incoming broker work is routed once to the first broker workspace; other chats stay private.
  SELECT id INTO first_broker FROM assistant WHERE owner_id=owner_key AND role='broker' ORDER BY created_at,id LIMIT 1;
  IF first_broker IS NOT NULL THEN
   INSERT INTO workspace_record(owner_id,kind,record_id,assistant_id)
    SELECT owner_key,'case',(x.value->>'id')::uuid,first_broker FROM jsonb_array_elements(result->'cases') x WHERE x.value->>'side'='broker' ON CONFLICT DO NOTHING;
  END IF;
  SELECT coalesce(jsonb_agg(x.value),'[]') INTO filtered FROM jsonb_array_elements(result->'cases') x WHERE
   (a.role='buyer' AND x.value->>'side'='buyer' AND soulmate_web.bound(a.id,'demand',(x.value->>'demand_id')::uuid)) OR
   (a.role='seller' AND x.value->>'side'='seller' AND soulmate_web.bound(a.id,'listing',(x.value->>'listing_id')::uuid)) OR
   (a.role='broker' AND x.value->>'side'='broker' AND soulmate_web.bound(a.id,'case',(x.value->>'id')::uuid));
  result=jsonb_set(result,'{cases}',filtered);
  SELECT coalesce(jsonb_agg(x.value),'[]') INTO filtered FROM jsonb_array_elements(result->'drafts') x WHERE soulmate_web.bound(a.id,'draft',(x.value->>'id')::uuid);
  result=jsonb_set(result,'{drafts}',filtered);
  SELECT coalesce(jsonb_agg(x.value),'[]') INTO filtered FROM jsonb_array_elements(result->'agent_preparation') x WHERE soulmate_web.bound(a.id,'draft',(x.value->>'draft_id')::uuid) OR soulmate_web.bound(a.id,'demand',(x.value->>'demand_id')::uuid);
  RETURN jsonb_set(result,'{agent_preparation}',filtered);
 END IF;
 IF action IN('search','searchPermission','demandAssist','open') AND a.role<>'buyer' THEN RAISE EXCEPTION '请在买家助理中处理找房事项。'; END IF;
 IF action IN('draftCreate','draftClaim','draftSave','draftSubmit','draftAssist') THEN
  IF a.role NOT IN('seller','broker') OR (a.role='broker' AND (action<>'draftCreate' OR input->'data'->>'source' IS DISTINCT FROM 'broker')) THEN RAISE EXCEPTION '请在对应的助理中处理房源草稿。'; END IF;
  IF action='draftCreate' AND a.role='seller' AND input->'data'->>'source'='broker' THEN RAISE EXCEPTION '卖家草稿不能声明为经纪人预填。'; END IF;
  IF input ? 'draft' AND action<>'draftClaim' AND NOT soulmate_web.bound(a.id,'draft',(input->>'draft')::uuid) THEN RAISE EXCEPTION '这份草稿不属于当前助理。'; END IF;
 END IF;
 IF input ? 'case' THEN
  target=(input->>'case')::uuid;
  IF NOT EXISTS(SELECT FROM anjia_workbench.journey j WHERE j.id=target AND
    ((a.role='buyer' AND j.buyer_id=actor AND soulmate_web.bound(a.id,'demand',j.demand_id)) OR
     (a.role='seller' AND j.seller_id=actor AND soulmate_web.bound(a.id,'listing',j.listing_id)) OR
     (a.role='broker' AND soulmate_web.bound(a.id,'case',j.id)))) THEN RAISE EXCEPTION '这个事项不属于当前助理。'; END IF;
 END IF;
 result=public.anjia_workbench_journey('pc-workbench','soulmate-web-review:'||owner_key,action,input,request_key);
 IF result ? '_business_error' THEN RAISE EXCEPTION '%',result->>'_business_error'; END IF;
 IF action IN('draftCreate','draftClaim') THEN
  INSERT INTO workspace_record VALUES(owner_key,'draft',(result->>'id')::uuid,a.id)
   ON CONFLICT(owner_id,kind,record_id) DO UPDATE SET assistant_id=excluded.assistant_id WHERE workspace_record.assistant_id=a.id;
 ELSIF action='draftSubmit' THEN INSERT INTO workspace_record VALUES(owner_key,'listing',(result->>'listing_id')::uuid,a.id) ON CONFLICT DO NOTHING;
 END IF;
 RETURN result;
END $fn$;
ALTER FUNCTION soulmate_web.scoped_business(text,uuid,text,text,jsonb,uuid) RENAME TO scoped_business_primary;
CREATE FUNCTION soulmate_web.scoped_business(owner_key text,bot_key uuid,channel text,action text,input jsonb,request_key uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE result jsonb; filtered jsonb; role_name text;
BEGIN
 IF NOT EXISTS(SELECT FROM review_member WHERE owner_id=owner_key) THEN RETURN soulmate_web.scoped_business_primary(owner_key,bot_key,channel,action,input,request_key); END IF;
 SELECT seat INTO role_name FROM review_member WHERE owner_id=owner_key;
 IF NOT EXISTS(SELECT FROM assistant WHERE id=bot_key AND owner_id=owner_key AND role=role_name) THEN RAISE EXCEPTION '请使用当前联调身份对应的助理。'; END IF;
 IF input ? 'listing' AND NOT EXISTS(SELECT FROM anjia_workbench.listing l WHERE l.id=(input->>'listing')::uuid AND soulmate_web.review_party(owner_key,l.seller_id)) THEN RAISE EXCEPTION '房源不属于本轮隔离联调。'; END IF;
 IF input ? 'case' AND NOT EXISTS(SELECT FROM anjia_workbench.journey j WHERE j.id=(input->>'case')::uuid AND soulmate_web.review_party(owner_key,j.buyer_id) AND soulmate_web.review_party(owner_key,j.seller_id)) THEN RAISE EXCEPTION '事项不属于本轮隔离联调。'; END IF;
 IF input ? 'handoff' AND NOT EXISTS(SELECT FROM anjia_workbench.handoff h WHERE h.id=(input->>'handoff')::uuid AND soulmate_web.review_party(owner_key,h.confirmed_by)) THEN RAISE EXCEPTION '需求不属于本轮隔离联调。'; END IF;
 IF input ? 'broker' AND NOT soulmate_web.review_party(owner_key,(input->>'broker')::uuid) THEN RAISE EXCEPTION '经纪人不属于本轮隔离联调。'; END IF;
 IF input->'data' ? 'broker' AND NOT soulmate_web.review_party(owner_key,(input->'data'->>'broker')::uuid) THEN RAISE EXCEPTION '经纪人不属于本轮隔离联调。'; END IF;
 result=soulmate_web.scoped_business_review(owner_key,bot_key,channel,action,input,request_key);
 IF channel='business' AND action='listings' THEN
  SELECT coalesce(jsonb_agg(x.value),'[]') INTO filtered FROM jsonb_array_elements(result->'list') x JOIN anjia_workbench.listing l ON l.id=(x.value->>'id')::uuid WHERE soulmate_web.review_party(owner_key,l.seller_id);
  result=jsonb_set(result,'{list}',filtered);
 ELSIF channel='business' AND action='board' THEN
  SELECT coalesce(jsonb_agg(x.value),'[]') INTO filtered FROM jsonb_array_elements(result) x JOIN anjia_workbench.handoff h ON h.id=(x.value->>'id')::uuid WHERE soulmate_web.review_party(owner_key,h.confirmed_by);
  result=filtered;
 ELSIF channel='journey' AND action='home' THEN
  SELECT coalesce(jsonb_agg(x.value),'[]') INTO filtered FROM jsonb_array_elements(result->'brokers') x WHERE soulmate_web.review_party(owner_key,(x.value->>'id')::uuid);
  result=jsonb_set(result,'{brokers}',filtered);
 END IF;
 RETURN result;
END $fn$;
CREATE FUNCTION soulmate_web.review_ops(owner_key text,action text,input jsonb,request_key uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE actor uuid; result jsonb; pending jsonb;
BEGIN
 IF NOT EXISTS(SELECT FROM review_member WHERE owner_id=owner_key AND seat='ops') THEN RAISE EXCEPTION '仅隔离联调运营可访问。'; END IF;
 actor=soulmate_web.review_principal(owner_key);
 INSERT INTO anjia_workbench.operator(account_id) VALUES(actor) ON CONFLICT DO NOTHING;
 IF action='home' THEN
  RETURN jsonb_build_object('listings',coalesce((SELECT jsonb_agg(to_jsonb(l)-'seller_id') FROM anjia_workbench.listing l WHERE soulmate_web.review_party(owner_key,l.seller_id) AND l.status='pending'),'[]'),
   'brokers',coalesce((SELECT jsonb_agg(to_jsonb(b)) FROM anjia_workbench.broker b WHERE soulmate_web.review_party(owner_key,b.account_id) AND b.status='pending'),'[]'),
   'cases',coalesce((SELECT jsonb_agg(anjia_workbench.journey_snapshot(j,actor) ORDER BY j.updated_at DESC) FROM anjia_workbench.journey j WHERE soulmate_web.review_party(owner_key,j.buyer_id) AND soulmate_web.review_party(owner_key,j.seller_id)),'[]'));
 END IF;
 IF action='reviewListing' THEN
  IF NOT EXISTS(SELECT FROM anjia_workbench.listing l WHERE l.id=(input->>'id')::uuid AND soulmate_web.review_party(owner_key,l.seller_id)) THEN RAISE EXCEPTION '房源不属于本轮联调。'; END IF;
 ELSIF action='reviewBroker' THEN
  IF NOT soulmate_web.review_party(owner_key,(input->>'id')::uuid) THEN RAISE EXCEPTION '申请不属于本轮联调。'; END IF;
 ELSIF action IN('testReceipt','brokerTestReceipt','evidence') THEN
  IF NOT EXISTS(SELECT FROM anjia_workbench.journey j WHERE j.id=(input->>'case')::uuid AND j.test_mode AND soulmate_web.review_party(owner_key,j.buyer_id) AND soulmate_web.review_party(owner_key,j.seller_id)) THEN RAISE EXCEPTION '事项不属于本轮隔离联调。'; END IF;
 ELSE RAISE EXCEPTION '隔离运营操作未开放。'; END IF;
 IF action IN('reviewListing','reviewBroker') THEN result=public.anjia_workbench_business('pc-workbench','soulmate-web-review:'||owner_key,action,input,request_key);
 ELSE result=public.anjia_workbench_journey('pc-workbench','soulmate-web-review:'||owner_key,action,input,request_key); END IF;
 IF result ? '_business_error' THEN RAISE EXCEPTION '%',result->>'_business_error'; END IF;
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION soulmate_web.review_principal(text),soulmate_web.review_party(text,uuid),soulmate_web.scoped_business_review(text,uuid,text,text,jsonb,uuid),soulmate_web.scoped_business(text,uuid,text,text,jsonb,uuid),soulmate_web.review_ops(text,text,jsonb,uuid) FROM PUBLIC;
COMMIT;
