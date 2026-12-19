BEGIN;
-- Consent is an account decision. Login, name verification, presence and professional
-- qualification are independent. The public API can only request a review.
CREATE TABLE IF NOT EXISTS soulmate_web.identity_review (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 namespace text NOT NULL CHECK (namespace IN ('anjia','anjia_workbench')),
 actor uuid NOT NULL,
 capability text NOT NULL CHECK (capability IN ('real_name','presence')),
 status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','verified','failed','revoked')),
 requested_at timestamptz NOT NULL DEFAULT now(),
 decided_at timestamptz,
 valid_until timestamptz,
 evidence_ref uuid,
 CHECK (status <> 'verified' OR (decided_at IS NOT NULL AND evidence_ref IS NOT NULL
   AND valid_until IS NOT NULL AND valid_until>decided_at)),
 UNIQUE(namespace,evidence_ref)
);
CREATE UNIQUE INDEX IF NOT EXISTS identity_review_pending
 ON soulmate_web.identity_review(namespace,actor,capability) WHERE status='pending';
CREATE INDEX IF NOT EXISTS identity_review_latest
 ON soulmate_web.identity_review(namespace,actor,capability,requested_at DESC);
ALTER TABLE soulmate_web.identity_review ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON soulmate_web.identity_review FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION soulmate_web.required_charter() RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$SELECT 'v2'::text$$;

CREATE OR REPLACE FUNCTION soulmate_web.identity_state(owner_key text, request_review boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE ctx jsonb; ns text; who uuid; accepted boolean; result jsonb;
BEGIN
 INSERT INTO account(owner_id) VALUES(owner_key) ON CONFLICT DO NOTHING;
 ctx=credit_actor(owner_key);
 ns=ctx->>'schema';
 who=(ctx->>'actor')::uuid;
 EXECUTE format('SELECT charter_version=soulmate_web.required_charter() AND charter_accepted_at IS NOT NULL
   FROM %I.account_credit WHERE account_id=$1',ns) INTO accepted USING who;
 IF request_review THEN
  IF NOT coalesce(accepted,false) THEN RAISE EXCEPTION '请先阅读并同意《知己社区公约》。'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('identity:'||who,0));
 END IF;
 SELECT jsonb_object_agg(capability,current_status) INTO result FROM (
  SELECT DISTINCT ON (capability) capability,
   CASE WHEN status='verified' AND valid_until<=now() THEN 'expired' ELSE status END current_status
  FROM identity_review WHERE namespace=ns AND actor=who
  ORDER BY capability,requested_at DESC,id DESC
 ) checks;
 result=jsonb_build_object('charterVersion',required_charter(),'charterAccepted',coalesce(accepted,false),
    'realName',coalesce(result->>'real_name','unverified'),'presence',coalesce(result->>'presence','unverified'));
 IF request_review AND result->>'realName' NOT IN ('verified','pending') THEN
  INSERT INTO identity_review(namespace,actor,capability) VALUES(ns,who,'real_name') ON CONFLICT DO NOTHING;
  result=result||'{"realName":"pending"}';
 END IF;
 RETURN result;
END $fn$;

-- Invoked by a trusted back office after checking the external evidence. Never
-- exposed as an operation or granted to the application or browser roles.
CREATE OR REPLACE FUNCTION soulmate_web.resolve_identity_review(
 ns text, review_id uuid, evidence uuid, verdict text, expires timestamptz
) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE who uuid; recipient text;
BEGIN
 IF verdict NOT IN ('verified','failed','revoked') OR evidence IS NULL
  OR (verdict='verified' AND (expires IS NULL OR expires<=now() OR NOT isfinite(expires))) THEN
  RAISE EXCEPTION '请核对核验凭据与有效期。';
 END IF;
 SELECT actor INTO STRICT who FROM identity_review WHERE namespace=ns AND id=review_id;
 PERFORM pg_advisory_xact_lock(hashtextextended('identity:'||who,0));
 UPDATE identity_review SET status=verdict,evidence_ref=evidence,valid_until=expires,decided_at=now()
  WHERE namespace=ns AND id=review_id AND (status='pending' OR (status='verified' AND verdict='revoked'));
 IF NOT FOUND THEN RAISE EXCEPTION '核验状态已变化。'; END IF;
 recipient=owner_for_actor(ns,who);
 IF recipient IS NOT NULL THEN PERFORM signal(recipient); END IF;
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.identity_requirement(owner_key text, op text, arg jsonb)
RETURNS text LANGUAGE plpgsql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE payload jsonb=CASE WHEN op='commitProposal' THEN arg->'business' ELSE arg END;
 act text=payload->>'action';
BEGIN
 IF op IN ('business','businessRead','commitProposal') THEN
  IF act IN ('publish','draftSubmit','confirm','accept','delegate','connectConfirm','brokerConnect',
     'brokerConfirm','payRequest','brokerPayRequest','open') OR
     (act='handling' AND payload#>>'{input,data,mode}'='broker') THEN RETURN 'real_name'; END IF;
  IF act IN ('listings','board','search','catalogSearch','agentProperties','applyBroker','ask','answer',
      'offer','brokerUpdate','humanAnswer','message','brokerMessage','book','serviceReply','serviceProgress')
     OR (payload->>'channel'='catalog' AND act IS DISTINCT FROM 'catalogDetail')
     OR (act='draftCreate' AND payload#>>'{input,data,source}'='broker') THEN RETURN 'charter'; END IF;
 ELSIF op='mandates' AND act IN ('grant','confirm','respond') OR
    op='directConnect' AND (act IN ('requestFromBuyer','pitchFromSeller','payOrder','consentWithPlan')
      OR (act='toggleSellerShare' AND arg->'sellerVisible'='true')) OR
    op='brokerMatch' AND act IN ('payOrder','consentWithPlan') OR
    op='billing' AND act IN ('consentWithPlan','acceptIntent') OR
    op='newHome' AND act IN ('inquire','consent','transfer') OR
    op='mandates' AND (act IN ('renewExclusive','confirmExclusive') OR
     (act='recommendations' AND arg->'enabled'='true')) OR
    op='sellerMarket' AND act='visibility' AND arg->'brokerVisible'='true' THEN
  RETURN 'real_name';
 ELSIF op IN ('discoverySearch','jobListings') OR
    op='stepStart' AND arg->>'name'='find_properties' OR
    op='brokerIntake' AND act='submit' OR
    op='mandates' AND (act IN ('prepare','post','accept') OR
     (act='list' AND EXISTS(SELECT FROM assistant WHERE owner_id=owner_key AND role='broker'
      AND id=(arg->>'assistantId')::uuid))) OR
    op IN ('brokerMatch','directConnect') AND act IN ('overview','invite','sendMessage','createMeetup','inspectListingData') OR
    op='sellerMarket' AND act='compare' OR
    op='overviewApply' AND arg#>>'{decision,kind}'='route' AND arg#>>'{decision,historyOnly}' IS DISTINCT FROM 'true'
     AND (arg#>>'{decision,role}'='buyer' OR EXISTS(SELECT FROM assistant WHERE owner_id=owner_key
      AND id=(arg#>>'{decision,assistantId}')::uuid AND role='buyer')) OR
    op IN ('send','overviewChoose') AND EXISTS(SELECT FROM assistant WHERE owner_id=owner_key
      AND id=(arg->>'assistantId')::uuid AND role='buyer') THEN
  RETURN 'charter';
 END IF;
 RETURN NULL;
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.require_identity(owner_key text, requirement text)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE facts jsonb;
BEGIN
 facts=identity_state(owner_key);
 IF facts->>'charterAccepted' IS DISTINCT FROM 'true' THEN
  RAISE EXCEPTION '请先阅读并同意《知己社区公约》。';
 END IF;
 IF requirement='real_name' AND facts->>'realName' IS DISTINCT FROM 'verified' THEN
  RAISE EXCEPTION '请先完成实名核验，再返回原操作确认。';
 END IF;
END $fn$;

ALTER TABLE soulmate_web.broker_match ADD COLUMN IF NOT EXISTS broker_access_ended_at timestamptz;

-- The list belongs to the review case, not to the broker. Store no contact details.
CREATE TABLE IF NOT EXISTS soulmate_web.broker_interruption (
 namespace text NOT NULL,
 broker_id uuid NOT NULL,
 client_id uuid NOT NULL,
 source_kind text NOT NULL,
 source_id uuid NOT NULL,
 interrupted_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(namespace,broker_id,client_id,source_kind,source_id,interrupted_at)
);
ALTER TABLE soulmate_web.broker_interruption ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON soulmate_web.broker_interruption FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION soulmate_web.broker_dates_current(id_until text, cert_until text)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $fn$
DECLARE value text; parts text[];
BEGIN
 FOREACH value IN ARRAY ARRAY[id_until,cert_until] LOOP
  IF coalesce(value,'') IN ('','长期','永久') THEN CONTINUE; END IF;
  parts=regexp_match(btrim(value),'([0-9]{4})[./-]([0-9]{1,2})[./-]([0-9]{1,2})$');
  IF parts IS NULL OR make_date(parts[1]::int,parts[2]::int,parts[3]::int)<(now() AT TIME ZONE 'Asia/Shanghai')::date
   THEN RETURN false; END IF;
 END LOOP;
 RETURN true;
EXCEPTION WHEN datetime_field_overflow THEN RETURN false;
END $fn$;

-- Preserve all installed filters on the shared candidate list. Existing views
-- retain the same OID and immediately stop offering expired or simulated profiles.
DO $eligible$
DECLARE definition text=rtrim(pg_get_viewdef('soulmate_web.mandate_broker'::regclass),'; ');
BEGIN
 IF strpos(definition,'broker_dates_current')=0 THEN
  EXECUTE 'CREATE OR REPLACE VIEW soulmate_web.mandate_broker AS SELECT p.* FROM ('||definition||$view$) p
   WHERE CASE WHEN p.room='live' THEN EXISTS(SELECT FROM anjia.broker b WHERE b.account_id=p.actor
     AND coalesce(b.verification->>'provider','') NOT IN ('sandbox','unavailable')
     AND soulmate_web.broker_dates_current(b.id_card_valid_until,b.cert_valid_until))
    ELSE EXISTS(SELECT FROM anjia_workbench.broker b WHERE b.account_id=p.actor
     AND soulmate_web.broker_dates_current(b.id_card_valid_until,b.cert_valid_until)) END$view$;
 END IF;
END $eligible$;

-- Existing case and group reads are also used by state projections outside
-- brokerMatch. Keep 033's grant, revision, room and party checks in place.
DO $case_access$
DECLARE ns text; body text; anchor text='AND b.status=''approved''';
BEGIN
 FOREACH ns IN ARRAY ARRAY['anjia','anjia_workbench'] LOOP
  body=pg_get_functiondef(format('%I.case_access(%I.journey,uuid,text)',ns,ns)::regprocedure);
  IF strpos(body,'broker_dates_current')>0 THEN CONTINUE; END IF;
  IF strpos(body,anchor)=0 THEN RAISE EXCEPTION 'Unexpected case access contract'; END IF;
  EXECUTE replace(body,anchor,anchor||format($patch$
       AND soulmate_web.broker_dates_current(b.id_card_valid_until,b.cert_valid_until)
       AND (%L='anjia_workbench' OR coalesce(b.verification->>'provider','') NOT IN ('sandbox','unavailable'))$patch$,ns));
 END LOOP;
END $case_access$;

CREATE OR REPLACE FUNCTION soulmate_web.broker_return_field_label(field_key text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $fn$
 SELECT CASE field_key
  WHEN 'basic_info' THEN '基础信息'
  WHEN 'id_card_front' THEN '身份证人像面'
  WHEN 'id_card_back' THEN '身份证国徽面'
  WHEN 'face_snapshot' THEN '实人核身照'
  WHEN 'qualification_cert' THEN '行业资格证'
  WHEN 'business_license' THEN '机构营业执照'
  WHEN 'agency_filing' THEN '机构备案证明'
  WHEN 'employment_proof' THEN '机构接单授权书'
  ELSE field_key
 END
$fn$;

-- Extend 031's private, object-bound proof chain without moving originals into chat storage.
DO $legacy$
DECLARE body text=pg_get_functiondef('soulmate_web.broker_intake(text,jsonb,uuid)'::regprocedure);
BEGIN
 IF strpos(body,'''authorization''')>0 THEN RETURN; END IF;
 IF strpos(body,'''qualification'',''license'')')=0 OR strpos(body,'array_append(needed,''license'')')=0
  OR strpos(body,'THEN 4 ELSE 3 END')=0 THEN RAISE EXCEPTION 'Unexpected private broker intake contract'; END IF;
 ALTER TABLE soulmate_web.broker_document DROP CONSTRAINT broker_document_slot_check;
 ALTER TABLE soulmate_web.broker_document ADD CONSTRAINT broker_document_slot_check
  CHECK(slot IN ('idFront','idBack','qualification','license','authorization'));
 body=replace(body,'''qualification'',''license'')','''qualification'',''license'',''authorization'')');
 body=replace(body,'array_append(needed,''license'')','needed||ARRAY[''license'',''authorization'']');
 EXECUTE replace(body,'THEN 4 ELSE 3 END','THEN 5 ELSE 3 END');
END $legacy$;

CREATE OR REPLACE FUNCTION soulmate_web.broker_approval_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
BEGIN
 IF NEW.status<>'approved' OR (OLD.status='approved' AND OLD.city=NEW.city) THEN RETURN NEW; END IF;
 IF NEW.city COLLATE "C" !~ '^[一-龥]{2,12}$' OR NEW.city IN ('不限','全国','待确认') OR
    NOT broker_dates_current(NEW.id_card_valid_until,NEW.cert_valid_until) THEN
  RAISE EXCEPTION '请核对唯一服务城市及有效证件。';
 END IF;
 IF TG_TABLE_SCHEMA='anjia' THEN
  IF NEW.city IS DISTINCT FROM OLD.city THEN RAISE EXCEPTION '变更服务城市须重新提交审核。'; END IF;
  IF NEW.covenant_version='broker-kyc-v2' THEN
   IF NEW.id_card_hash IS NULL OR nullif(btrim(NEW.cert_no),'') IS NULL OR
     NOT (NEW.materials ?& ARRAY['id_card_front','id_card_back','qualification_cert']) OR
     (NEW.broker_type='agency' AND NOT (NEW.materials ?& ARRAY['business_license','employment_proof'])) THEN
    RAISE EXCEPTION '请补齐接单人身份、行业资格及所属机构授权材料。';
   END IF;
   IF coalesce(NEW.verification->>'provider','') IN ('','sandbox','unavailable') OR
      coalesce(NEW.verification->>'overall_status','') NOT IN ('passed','warning') OR
      NEW.verification#>>'{qualification,authority_status}' IN ('rejected','unavailable') OR
      NEW.reviewed_by IS NULL OR nullif(btrim(NEW.review_note),'') IS NULL THEN
    RAISE EXCEPTION '请完成真实资质核验并填写人工复核依据，模拟或不可用结果不能通过。';
   END IF;
  ELSIF NOT EXISTS(SELECT FROM broker_application a WHERE a.actor_id=NEW.account_id
    AND a.group_key IS NULL AND a.city=NEW.city AND a.decision IS NULL
    AND (a.kind='personal' OR EXISTS(SELECT FROM broker_upload u WHERE u.application_id=a.id AND u.slot='authorization'))) THEN
   RAISE EXCEPTION '请使用新版入驻流程补齐接单人资格及机构授权。';
  END IF;
 END IF;
 RETURN NEW;
END $fn$;

-- End only this broker's access. Customers retain the original appointment and
-- their own records. No recovery path turns an old authorization back on.
DO $brokers$
DECLARE ns text;
BEGIN
 FOREACH ns IN ARRAY ARRAY['anjia','anjia_workbench'] LOOP
 EXECUTE replace($def$
 CREATE OR REPLACE FUNCTION __ns__.interrupt_broker() RETURNS trigger
 LANGUAGE plpgsql SET search_path=pg_catalog,__ns__,soulmate_web AS $fn$
 DECLARE target uuid=OLD.account_id; recipient text; client uuid; live boolean=TG_TABLE_SCHEMA='anjia';
 BEGIN
  INSERT INTO soulmate_web.broker_interruption(namespace,broker_id,client_id,source_kind,source_id)
   SELECT TG_TABLE_SCHEMA,target,c.client_id,c.kind,c.id FROM (
    SELECT p.actor AS client_id,'mandate' AS kind,m.id FROM soulmate_web.mandate m
     JOIN soulmate_web.mandate_party p ON p.bot=m.principal_bot AND p.room=m.room
     WHERE m.broker_id=target AND (m.room='live')=live AND m.revoked_at IS NULL
      AND (to_jsonb(m)->>'invalid_reason') IS NULL
    UNION SELECT g.client_id,'journey',g.case_id FROM journey_grant g
     WHERE g.broker_id=target AND g.ended_at IS NULL AND g.expires_at>now()
    UNION SELECT j.buyer_id,'journey',j.id FROM journey j WHERE j.data#>>'{handling_buyer,broker}'=target::text
      AND j.data#>>'{handling_buyer,status}' IN ('accepted','offered')
    UNION SELECT j.seller_id,'journey',j.id FROM journey j WHERE j.data#>>'{handling_seller,broker}'=target::text
      AND j.data#>>'{handling_seller,status}' IN ('accepted','offered')
    UNION SELECT o.accepted_by,'handoff',o.handoff_id FROM service_opportunity o
     WHERE o.broker_id=target AND o.ended_at IS NULL
    UNION SELECT unnest(ARRAY[m.buyer_id,m.seller_id]),'match',m.id FROM soulmate_web.broker_match m
     WHERE m.broker_id=target AND (m.room='live')=live AND m.status IN ('invited','open') AND m.broker_access_ended_at IS NULL
   ) c WHERE c.client_id IS NOT NULL ON CONFLICT DO NOTHING;
  -- 045 leaves an invalidated row revocable. Older databases lack that field.
  IF to_regclass('soulmate_web.mandate_exclusive') IS NULL THEN
   UPDATE soulmate_web.mandate SET revoked_at=now() WHERE broker_id=target AND (room='live')=live AND revoked_at IS NULL;
  END IF;
  UPDATE soulmate_web.broker_match SET broker_access_ended_at=now(),
   status=CASE WHEN status='invited' THEN 'closed' ELSE status END,updated_at=now()
   WHERE broker_id=target AND (room='live')=live AND broker_access_ended_at IS NULL;
  UPDATE journey_grant SET ended_at=now(),end_reason='broker_suspended' WHERE broker_id=target AND ended_at IS NULL;
  UPDATE journey_broker_chat SET status='closed' WHERE broker_id=target AND status<>'closed';
  UPDATE journey_task SET state='canceled' WHERE owner_id=target AND agent_role='broker' AND state IN ('queued','running');
  UPDATE journey j SET data=(
    CASE WHEN j.data#>>'{handling_buyer,broker}'=target::text THEN j.data-'handling_buyer' ELSE j.data END
   )-CASE WHEN j.data#>>'{handling_seller,broker}'=target::text THEN ARRAY['handling_seller'] ELSE ARRAY[]::text[] END,
   revision=revision+1,updated_at=now()
   WHERE target::text IN (j.data#>>'{handling_buyer,broker}',j.data#>>'{handling_seller,broker}')
    AND j.status NOT IN ('closed','completed');
  WITH ended AS (
   UPDATE service_opportunity SET ended_at=now() WHERE broker_id=target AND ended_at IS NULL RETURNING handoff_id
  ) UPDATE handoff SET closed_at=now() WHERE id IN (SELECT handoff_id FROM ended) AND closed_at IS NULL;
  FOR client IN SELECT DISTINCT client_id FROM soulmate_web.broker_interruption
   WHERE namespace=TG_TABLE_SCHEMA AND broker_id=target AND interrupted_at=now() LOOP
   INSERT INTO system_message(account_id,category,severity,title,body,event_code)
    VALUES(client,'review','info','经纪服务有变动','原委托已停止。你可以核对已有预约，或另选经纪人并重新授权。','broker_interrupted');
   recipient=soulmate_web.owner_for_actor(TG_TABLE_SCHEMA,client);
   IF recipient IS NOT NULL THEN PERFORM soulmate_web.signal(recipient); END IF;
  END LOOP;
  RETURN NEW;
 END $fn$;
 REVOKE ALL ON FUNCTION __ns__.interrupt_broker() FROM PUBLIC,anon,authenticated,service_role;
 CREATE OR REPLACE TRIGGER identity_broker_decision BEFORE UPDATE OF status,city ON __ns__.broker
  FOR EACH ROW EXECUTE FUNCTION soulmate_web.broker_approval_guard();
 CREATE OR REPLACE TRIGGER identity_broker_interruption AFTER UPDATE OF status,city ON __ns__.broker
  FOR EACH ROW WHEN (OLD.status='approved' AND (NEW.status<>'approved' OR OLD.city IS DISTINCT FROM NEW.city))
  EXECUTE FUNCTION __ns__.interrupt_broker();
 $def$,'__ns__',ns);
 END LOOP;
END $brokers$;

CREATE OR REPLACE FUNCTION soulmate_web.check_broker_access(owner_key text, op text, arg jsonb)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE payload jsonb=CASE WHEN op='commitProposal' THEN arg->'business' ELSE arg END;
 act text=payload->>'action'; bot uuid; ctx jsonb; ns text; who uuid; approved_city text; target_city text;
BEGIN
 SELECT id INTO bot FROM assistant WHERE id=(payload->>'assistantId')::uuid AND owner_id=owner_key AND role='broker';
 IF bot IS NULL THEN RETURN; END IF;
 ctx=credit_actor(owner_key); ns=ctx->>'schema'; who=(ctx->>'actor')::uuid;
 IF act='applyBroker' AND op='business' THEN
  IF bot<>broker_entry(owner_key) THEN RAISE EXCEPTION '请从本人的经纪服务入口操作。'; END IF;
  IF payload#>>'{input,covenantVersion}'='broker-kyc-v2' THEN
   target_city=btrim(payload#>>'{input,city}');
   IF coalesce(target_city,'') COLLATE "C" !~ '^[一-龥]{2,12}$' OR target_city IN ('不限','全国','待确认') THEN
    RAISE EXCEPTION '请填写一座服务城市。';
   END IF;
   -- 038 only accepts a new application from a non-active status. Both changes
   -- are part of the same transaction and roll back if the submission fails.
   EXECUTE format('UPDATE %I.broker SET status=''returned'' WHERE account_id=$1
     AND city<>$2 AND status=''approved''',ns) USING who,target_city;
  END IF;
  RETURN;
 END IF;
 IF NOT (op IN ('brokerMatch','mandates','sellerMarket','jobListings') OR
   (op IN ('business','businessRead','commitProposal') AND act IS DISTINCT FROM 'home')) THEN RETURN; END IF;
 IF bot<>broker_entry(owner_key) THEN RAISE EXCEPTION '请从本人的经纪服务入口操作。'; END IF;
 EXECUTE format('SELECT b.city FROM %I.broker b WHERE b.account_id=$1 AND b.status=''approved''
   AND soulmate_web.broker_dates_current(b.id_card_valid_until,b.cert_valid_until)
   AND ($2 OR coalesce(b.verification->>''provider'','''') NOT IN (''sandbox'',''unavailable'')) FOR SHARE',ns)
   INTO approved_city USING who,ns='anjia_workbench';
 IF approved_city IS NULL THEN
  IF op='brokerMatch' AND act='overview' THEN RETURN; END IF;
  RAISE EXCEPTION '经纪人审核通过后可查看本城授权资料，当前资格未生效或已暂停。';
 END IF;
 IF op='brokerMatch' AND payload ? 'matchId' THEN
  IF NOT EXISTS(SELECT FROM broker_match m WHERE m.id::text=payload->>'matchId' AND m.broker_bot=bot
   AND m.city=approved_city AND m.broker_access_ended_at IS NULL) THEN RAISE EXCEPTION '经纪服务授权已失效。'; END IF;
 ELSIF act='draftCreate' THEN
  target_city=regexp_replace(btrim(payload#>>'{input,data,city}'),'市$','');
  IF target_city IS DISTINCT FROM approved_city THEN RAISE EXCEPTION '仅可代理已审核城市的房屋，个人买卖请切换身份。'; END IF;
 END IF;
END $fn$;

-- Capture the immediately preceding entry once. A re-run never replaces another
-- migration's later wrapper and the old entry cannot be invoked by service_role.
DO $wrap$
BEGIN
 IF to_regprocedure('public.soulmate_web_call_before_identity_049(text,text,jsonb,uuid)') IS NOT NULL THEN RETURN; END IF;
 ALTER FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) RENAME TO soulmate_web_call_before_identity_049;
 REVOKE ALL ON FUNCTION public.soulmate_web_call_before_identity_049(text,text,jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role;
 CREATE FUNCTION public.soulmate_web_call(owner_key text,op text,arg jsonb DEFAULT '{}',request_key uuid DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,soulmate_web AS $fn$
 DECLARE answer jsonb; requirement text; state jsonb; role_name text; ctx jsonb; affected jsonb;
 BEGIN
  IF owner_key IS NULL OR length(btrim(owner_key)) NOT BETWEEN 3 AND 200 THEN RAISE EXCEPTION '请先登录。'; END IF;
  IF op IN ('identityStatus','requestIdentityReview') THEN
   IF arg-ARRAY['_fingerprint']<>'{}'::jsonb THEN RAISE EXCEPTION '请使用本人账号申请核验。'; END IF;
   RETURN identity_state(owner_key,op='requestIdentityReview');
  END IF;
  IF op='acceptCharter' AND (arg->'agreed' IS DISTINCT FROM 'true'::jsonb OR arg->>'version' IS DISTINCT FROM required_charter()) THEN
   RAISE EXCEPTION '公约已更新，请阅读并同意最新版本。';
  END IF;
  requirement=identity_requirement(owner_key,op,arg);
  IF requirement IS NOT NULL THEN PERFORM require_identity(owner_key,requirement); END IF;
  IF op IN ('business','businessRead','commitProposal','brokerMatch','mandates','sellerMarket','jobListings') THEN
   -- City changes may interrupt existing grants. A replay of a previously
   -- submitted application must only go through 004's fingerprint/receipt check.
   IF op='business' AND arg->>'action'='applyBroker' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(owner_key||':'||request_key,0));
    IF NOT EXISTS(SELECT FROM operation WHERE owner_id=owner_key AND request_id=request_key) THEN
     PERFORM check_broker_access(owner_key,op,arg);
    END IF;
   ELSE
    PERFORM check_broker_access(owner_key,op,arg);
   END IF;
  END IF;
  answer=public.soulmate_web_call_before_identity_049(owner_key,op,arg,request_key);
  IF answer ? '_soulmate_error' THEN RAISE EXCEPTION '%',answer->>'_soulmate_error'; END IF;

  IF op='opsBrokerDetail' THEN
   ctx=ops_context(owner_key);
   SELECT coalesce(jsonb_agg(jsonb_build_object('clientId',client_id,'source',source_kind,
     'sourceId',source_id,'interruptedAt',interrupted_at) ORDER BY interrupted_at DESC),'[]')
    INTO affected FROM broker_interruption WHERE namespace=ctx->>'schema' AND broker_id::text=arg->>'id';
   answer=answer||jsonb_build_object('affectedClients',affected);
  ELSIF op='brokerMatch' AND arg->>'action'='overview' AND answer ? 'approved' THEN
   answer=jsonb_set(answer,'{matches}',coalesce((SELECT jsonb_agg(item ORDER BY ord)
    FROM jsonb_array_elements(answer->'matches') WITH ORDINALITY x(item,ord)
    JOIN broker_match m ON m.id::text=item->>'id' AND m.broker_access_ended_at IS NULL),'[]'));
  END IF;

  -- 038 adds the broker's own KYC file references to business.home. A personal
  -- workspace, including its model context, must never inherit that projection.
  state=CASE WHEN op='jobContext' THEN answer#>'{context,state}'
    WHEN answer ? 'state' THEN answer->'state' ELSE answer END;
  role_name=state#>>'{assistant,role}';
  IF role_name IN ('buyer','seller') AND state ? 'business' THEN
   state=jsonb_set(state,'{business}',(state->'business')-ARRAY['broker','brokerDraft']);
   answer=CASE WHEN op='jobContext' THEN jsonb_set(answer,'{context,state}',state)
    WHEN answer ? 'state' THEN jsonb_set(answer,'{state}',state) ELSE state END;
  END IF;
  IF op='businessRead' AND arg->>'channel'='business' AND arg->>'action'='home'
    AND NOT EXISTS(SELECT FROM assistant WHERE owner_id=owner_key AND id=(arg->>'assistantId')::uuid AND role='broker') THEN
   answer=jsonb_set(answer,'{result}',(answer->'result')-ARRAY['broker','brokerDraft']);
  END IF;
  RETURN answer;
 EXCEPTION WHEN SQLSTATE 'P0001' THEN RETURN jsonb_build_object('_soulmate_error',SQLERRM);
 END $fn$;
 REVOKE ALL ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) FROM PUBLIC,anon,authenticated;
 GRANT EXECUTE ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) TO service_role;
END $wrap$;
-- Some previous wrappers retained their service_role ACL on rename.
DO $acl$
DECLARE old_entry regprocedure;
BEGIN
 FOR old_entry IN SELECT p.oid::regprocedure FROM pg_proc p
   WHERE p.pronamespace='public'::regnamespace AND p.proname ~ '^soulmate_web_call_(before_|internal$)'
    AND p.pronargs=4 AND p.oid=to_regprocedure(format('public.%I(text,text,jsonb,uuid)',p.proname)) LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role',old_entry);
 END LOOP;
END $acl$;
REVOKE ALL ON FUNCTION soulmate_web.identity_state(text,boolean),soulmate_web.required_charter(),
 soulmate_web.identity_requirement(text,text,jsonb),soulmate_web.require_identity(text,text),
 soulmate_web.resolve_identity_review(text,uuid,uuid,text,timestamptz),soulmate_web.check_broker_access(text,text,jsonb),
 soulmate_web.broker_dates_current(text,text),soulmate_web.broker_approval_guard()
 FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
