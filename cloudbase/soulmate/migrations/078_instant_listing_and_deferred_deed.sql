-- 078_instant_listing_and_deferred_deed.sql
-- Publish seller and approved-broker listings immediately without blocking on
-- upfront ownership-deed upload or manual ops review; defer real-name KYC and
-- deed verification to direct connection / transaction steps.

BEGIN;

ALTER TABLE anjia.listing ADD COLUMN IF NOT EXISTS deed_verified boolean NOT NULL DEFAULT false;
ALTER TABLE anjia.listing ADD COLUMN IF NOT EXISTS deed_evidence_ref text;
ALTER TABLE anjia_workbench.listing ADD COLUMN IF NOT EXISTS deed_verified boolean NOT NULL DEFAULT false;
ALTER TABLE anjia_workbench.listing ADD COLUMN IF NOT EXISTS deed_evidence_ref text;

UPDATE anjia.listing l
   SET deed_verified = true,
       deed_evidence_ref = coalesce(l.deed_evidence_ref, nullif(btrim(d.body->>'evidence_ref'), ''))
  FROM anjia.journey_draft d
 WHERE d.listing_id = l.id
   AND nullif(btrim(coalesce(d.body->>'evidence_ref', '')), '') IS NOT NULL
   AND NOT l.deed_verified;

UPDATE anjia_workbench.listing l
   SET deed_verified = true,
       deed_evidence_ref = coalesce(l.deed_evidence_ref, nullif(btrim(d.body->>'evidence_ref'), ''))
  FROM anjia_workbench.journey_draft d
 WHERE d.listing_id = l.id
   AND nullif(btrim(coalesce(d.body->>'evidence_ref', '')), '') IS NOT NULL
   AND NOT l.deed_verified;

DO $m78$
DECLARE
 ns text;
 fn_name text;
 body text;
 patched text;
BEGIN
 FOREACH ns IN ARRAY ARRAY['anjia', 'anjia_workbench'] LOOP
  -- 1. Patch anjia_journey / anjia_workbench_journey:
  --    - evidence_ref is optional on draftSubmit
  --    - draftSubmit inserts listing directly with status = 'published'
  --    - approved brokers may directly draftSubmit their own broker-created draft
  fn_name := CASE WHEN ns = 'anjia'
    THEN 'public.anjia_journey(text,text,text,jsonb,uuid)'
    ELSE 'public.anjia_workbench_journey(text,text,text,jsonb,uuid)' END;
  IF to_regprocedure(fn_name) IS NOT NULL THEN
   body := pg_get_functiondef(fn_name::regprocedure);
   patched := body;

   patched := replace(
    patched,
    'IF d.seller_id IS DISTINCT FROM who OR d.listing_id IS NOT NULL THEN RAISE EXCEPTION ''仅卖家本人可编辑或提交未发布的草稿。''; END IF;',
    'IF d.listing_id IS NOT NULL OR (d.seller_id IS DISTINCT FROM who AND NOT (op=''draftSubmit'' AND d.seller_id IS NULL AND d.broker_id=who AND EXISTS(SELECT FROM broker WHERE account_id=who AND status=''approved''))) THEN RAISE EXCEPTION ''仅卖家本人可编辑或提交未发布的草稿。''; END IF;'
   );

   patched := replace(
    patched,
    'OR coalesce(d.body->>''evidence_ref'','''')='''' THEN RAISE EXCEPTION ''请本人确认身份、发布权、展示范围及资料凭据。''; END IF;',
    'THEN RAISE EXCEPTION ''请本人确认身份、发布权和展示范围。''; END IF;'
   );

   patched := replace(
    patched,
    'INSERT INTO listing(seller_id,city,area,title,rooms,price_wan,facts,profile,field_meta,publication_consent_at) VALUES(who,d.body->>''city'',d.body->>''area'',d.body->>''title'',d.body->>''rooms'',(d.body->>''price'')::numeric,coalesce(d.body->>''facts'',''''),soulmate_web.strip_private_property_profile(coalesce(d.body->''profile'',''{}''::jsonb)),soulmate_web.strip_private_field_meta(coalesce(d.body->''fieldMeta'',d.body->''field_meta'',''{}''::jsonb)),now()) RETURNING * INTO l;',
    'INSERT INTO listing(seller_id,city,area,title,rooms,price_wan,facts,profile,field_meta,status,deed_verified,deed_evidence_ref,publication_consent_at) VALUES(coalesce(d.seller_id,who),d.body->>''city'',d.body->>''area'',d.body->>''title'',d.body->>''rooms'',(d.body->>''price'')::numeric,coalesce(d.body->>''facts'',''''),soulmate_web.strip_private_property_profile(coalesce(d.body->''profile'',''{}''::jsonb)),soulmate_web.strip_private_field_meta(coalesce(d.body->''fieldMeta'',d.body->''field_meta'',''{}''::jsonb)),''published'',nullif(btrim(coalesce(d.body->>''evidence_ref'','''')),'''') IS NOT NULL,nullif(btrim(coalesce(d.body->>''evidence_ref'','''')),''''),now()) RETURNING * INTO l;'
   );

   IF patched <> body THEN
    EXECUTE patched;
   END IF;
  END IF;

  -- 2. Patch write_business publish to insert directly as 'published'
  fn_name := format('%I.write_business(uuid,text,jsonb)', ns);
  IF to_regprocedure(fn_name) IS NOT NULL THEN
   body := pg_get_functiondef(fn_name::regprocedure);
   patched := replace(
    body,
    'INSERT INTO listing(seller_id,title,city,area,rooms,price_wan,facts,publication_consent_at)' || chr(10) ||
    '      VALUES(actor,arg->>''title'',city_name,arg->>''area'',arg->>''rooms'',(arg->>''price'')::numeric,arg->>''facts'',now()) RETURNING id INTO result_id;',
    'INSERT INTO listing(seller_id,title,city,area,rooms,price_wan,facts,status,deed_verified,deed_evidence_ref,publication_consent_at)' || chr(10) ||
    '      VALUES(actor,arg->>''title'',city_name,arg->>''area'',arg->>''rooms'',(arg->>''price'')::numeric,arg->>''facts'',''published'',nullif(btrim(coalesce(arg->>''evidence_ref'','''')),'''') IS NOT NULL,nullif(btrim(coalesce(arg->>''evidence_ref'','''')),''''),now()) RETURNING id INTO result_id;'
   );
   IF patched <> body THEN
    EXECUTE patched;
   END IF;
  END IF;
 END LOOP;
END $m78$;

-- 3. Move listing publish / draftSubmit from real_name down to charter;
--    keep direct connections, mandates, billing and broker verification gated on real_name.
CREATE OR REPLACE FUNCTION soulmate_web.identity_requirement(owner_key text, op text, arg jsonb)
RETURNS text LANGUAGE plpgsql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE payload jsonb=CASE WHEN op='commitProposal' THEN arg->'business' ELSE arg END;
 act text=payload->>'action';
BEGIN
 IF op IN ('business','businessRead','commitProposal') THEN
  IF act IN ('confirm','accept','delegate','connectConfirm','brokerConnect',
     'brokerConfirm','payRequest','brokerPayRequest','open') OR
     (act='handling' AND payload#>>'{input,data,mode}'='broker') THEN RETURN 'real_name'; END IF;
  IF act IN ('publish','draftSubmit','applyBroker','ask','answer',
      'offer','brokerUpdate','humanAnswer','message','brokerMessage','book','serviceReply','serviceProgress',
      'bookingReply','bookingAccept','visit','terms','termsConfirm','handling','serviceAck','evidence',
      'resultConfirm','sold','jointConsent','resume','listingChange','reconfirm','intent','draftClaim')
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
 ELSIF op IN ('submitPropertyInquiry','creditFeedback','communityVote','juryVote','cancelCommitment')
    OR op='brokerIntake' AND act='submit'
    OR op='sellerMarket' AND act='deed'
    OR op='mandates' AND act IN ('prepare','post','accept')
    OR op IN ('brokerMatch','directConnect') AND act IN
       ('invite','sendMessage','createMeetup','replyMeetup','viewingFeedback','decline')
    OR op='billing' AND (act IN ('subscribeOrder','reportDeal','commissionOrder') OR
       (act='confirmDeal' AND coalesce(arg->>'decision','') NOT IN ('dispute','payment_dispute')))
    OR op='newHome' AND act IN ('receive','verify','submit','ack','schedule','arrive','show','finish') THEN
  RETURN 'charter';
 END IF;
 RETURN NULL;
END $fn$;

-- 4. Expose deedVerified on sellerHome and listings projections.
DO $wrap_scoped$
BEGIN
 IF to_regprocedure('soulmate_web.scoped_business_before_078(text,uuid,text,text,jsonb,uuid)') IS NULL THEN
  ALTER FUNCTION soulmate_web.scoped_business(text,uuid,text,text,jsonb,uuid)
    RENAME TO scoped_business_before_078;
  REVOKE ALL ON FUNCTION soulmate_web.scoped_business_before_078(text,uuid,text,text,jsonb,uuid)
    FROM PUBLIC,anon,authenticated,service_role;
 END IF;
END $wrap_scoped$;

CREATE OR REPLACE FUNCTION soulmate_web.scoped_business(
 owner_key text,bot_key uuid,channel text,action text,input jsonb,request_key uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 result jsonb;
 sandbox boolean;
 entries jsonb;
BEGIN
 result := soulmate_web.scoped_business_before_078(owner_key,bot_key,channel,action,input,request_key);
 IF NOT (channel = 'business' AND action IN ('sellerHome', 'listings')) OR jsonb_typeof(result->'list') IS DISTINCT FROM 'array' THEN
  RETURN result;
 END IF;
 sandbox := EXISTS(SELECT FROM review_member WHERE owner_id = owner_key);
 IF sandbox THEN
  SELECT coalesce(jsonb_agg(
    e.item || jsonb_build_object('deedVerified', coalesce(l.deed_verified, false))
    ORDER BY e.ord
  ), '[]'::jsonb) INTO entries
  FROM jsonb_array_elements(result->'list') WITH ORDINALITY e(item, ord)
  LEFT JOIN anjia_workbench.listing l ON l.id = (e.item->>'id')::uuid;
 ELSE
  SELECT coalesce(jsonb_agg(
    e.item || jsonb_build_object('deedVerified', coalesce(l.deed_verified, false))
    ORDER BY e.ord
  ), '[]'::jsonb) INTO entries
  FROM jsonb_array_elements(result->'list') WITH ORDINALITY e(item, ord)
  LEFT JOIN anjia.listing l ON l.id = (e.item->>'id')::uuid;
 END IF;
 RETURN jsonb_set(result, '{list}', entries);
END $fn$;
REVOKE ALL ON FUNCTION soulmate_web.scoped_business(text,uuid,text,text,jsonb,uuid)
  FROM PUBLIC,anon,authenticated,service_role;

-- 5. Allow sellers to submit deferred ownership-deed verification after listing is published.
DO $wrap_market$
BEGIN
 IF to_regprocedure('soulmate_web.seller_market_before_078(text,jsonb,uuid)') IS NULL THEN
  ALTER FUNCTION soulmate_web.seller_market(text,jsonb,uuid)
    RENAME TO seller_market_before_078;
  REVOKE ALL ON FUNCTION soulmate_web.seller_market_before_078(text,jsonb,uuid)
    FROM PUBLIC,anon,authenticated,service_role;
 END IF;
END $wrap_market$;

CREATE OR REPLACE FUNCTION soulmate_web.seller_market(owner_key text, arg jsonb, request_key uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 verb text := arg->>'action';
 bot_key uuid;
 target uuid;
 ver integer;
 ref_text text;
 sandbox boolean;
 actor uuid;
 updated_id uuid;
BEGIN
 IF verb IS DISTINCT FROM 'deed' THEN
  RETURN soulmate_web.seller_market_before_078(owner_key, arg, request_key);
 END IF;
 bot_key := (arg->>'assistantId')::uuid;
 target := (arg->>'listing')::uuid;
 ver := (arg->>'revision')::integer;
 ref_text := btrim(coalesce(arg->>'evidenceRef', ''));
 IF ver IS NULL OR ver < 1 OR target IS NULL OR length(ref_text) < 1 OR length(ref_text) > 200 THEN
  RAISE EXCEPTION '请填写或上传有效的产权核验资料。';
 END IF;
 PERFORM 1 FROM assistant WHERE id = bot_key AND owner_id = owner_key AND role = 'seller' FOR SHARE;
 IF NOT FOUND THEN
  RAISE EXCEPTION '请在本人卖房知己中补充产权核验。';
 END IF;
 sandbox := EXISTS(SELECT FROM review_member WHERE owner_id = owner_key);
 actor := CASE WHEN sandbox THEN review_principal(owner_key) ELSE principal(owner_key) END;
 IF sandbox THEN
  UPDATE anjia_workbench.listing
     SET deed_verified = true,
         deed_evidence_ref = ref_text,
         updated_at = now()
   WHERE id = target AND seller_id = actor AND revision = ver AND status IN ('published', 'pending')
   RETURNING id INTO updated_id;
 ELSE
  UPDATE anjia.listing
     SET deed_verified = true,
         deed_evidence_ref = ref_text,
         updated_at = now()
   WHERE id = target AND seller_id = actor AND revision = ver AND status IN ('published', 'pending')
   RETURNING id INTO updated_id;
 END IF;
 IF updated_id IS NULL THEN
  RAISE EXCEPTION '房源状态已变化，请刷新后重试。';
 END IF;
 PERFORM signal(owner_key);
 RETURN jsonb_build_object('listing', updated_id, 'deedVerified', true);
END $fn$;
REVOKE ALL ON FUNCTION soulmate_web.seller_market(text,jsonb,uuid)
  FROM PUBLIC,anon,authenticated,service_role;

COMMIT;
