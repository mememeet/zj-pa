BEGIN;

-- Unify personal KYC (ID card OCR + real-name verification) across all roles
-- and allow verified personal KYC + qualification cert checks to auto-approve
-- simplified individual broker onboarding so brokers can immediately receive
-- buyer and seller mandates.

ALTER TABLE soulmate_web.kyc_verification
  ADD COLUMN IF NOT EXISTS real_name text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS id_card_hash text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS id_card_encrypted text,
  ADD COLUMN IF NOT EXISTS id_card_valid_until text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS materials jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS verification jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE soulmate_web.kyc_verification
  DROP CONSTRAINT IF EXISTS kyc_verification_channel_check;
ALTER TABLE soulmate_web.kyc_verification
  ADD CONSTRAINT kyc_verification_channel_check
  CHECK (channel IN (
    'tencent_phone_3elem',
    'tencent_idcard_ocr',
    'broker_kyc',
    'manual_review',
    'isolated_sample'
  ));

CREATE OR REPLACE FUNCTION soulmate_web.latest_kyc_summary(owner_key text)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = pg_catalog, soulmate_web
AS $fn$
  SELECT coalesce(
    (
      SELECT jsonb_strip_nulls(jsonb_build_object(
        'channel', k.channel,
        'maskedName', nullif(k.name_masked, ''),
        'maskedId', nullif(k.id_masked, ''),
        'maskedPhone', nullif(k.phone_masked, ''),
        'verifiedName', CASE WHEN k.verdict = 'verified' THEN nullif(k.real_name, '') ELSE NULL END,
        'idCardValidUntil', CASE WHEN k.verdict = 'verified' THEN nullif(k.id_card_valid_until, '') ELSE NULL END,
        'hasIdMaterials', (k.materials ?& ARRAY['id_card_front', 'id_card_back'])
      ))
      FROM soulmate_web.kyc_verification k
      WHERE k.owner_id = owner_key
      ORDER BY (k.verdict = 'verified') DESC, k.created_at DESC, k.id DESC
      LIMIT 1
    ),
    '{}'::jsonb
  );
$fn$;

CREATE OR REPLACE FUNCTION soulmate_web.record_kyc_verification(
  owner_key text,
  arg jsonb,
  request_key uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pg_catalog, soulmate_web
AS $fn$
DECLARE
  v_ctx jsonb;
  v_ns text;
  v_actor uuid;
  v_req uuid := coalesce(request_key, gen_random_uuid());
  v_channel text := btrim(coalesce(arg->>'channel', 'manual_review'));
  v_verdict text := btrim(coalesce(arg->>'verdict', 'pending'));
  v_real_name text := left(btrim(coalesce(arg->>'verifiedName', arg->>'realName', '')), 40);
  v_name_masked text := left(btrim(coalesce(arg->>'maskedName', '')), 40);
  v_id_masked text := left(btrim(coalesce(arg->>'maskedId', '')), 40);
  v_phone_masked text := left(btrim(coalesce(arg->>'maskedPhone', '')), 40);
  v_hash text := left(btrim(coalesce(arg->>'identityHash', '')), 128);
  v_id_hash text := left(btrim(coalesce(arg->>'idCardHash', '')), 128);
  v_id_enc text := nullif(btrim(coalesce(arg->>'idCardEncrypted', '')), '');
  v_id_valid text := left(btrim(coalesce(arg->>'idCardValidUntil', '')), 40);
  v_materials jsonb := CASE WHEN jsonb_typeof(arg->'materials') = 'object' THEN arg->'materials' ELSE '{}'::jsonb END;
  v_verification jsonb := CASE WHEN jsonb_typeof(arg->'verification') = 'object' THEN arg->'verification' ELSE '{}'::jsonb END;
  v_provider_req text := left(btrim(coalesce(arg->>'providerRequestId', '')), 120);
  v_reason text := left(btrim(coalesce(arg->>'reason', '')), 240);
  v_review_id uuid;
  v_evidence_id uuid;
  v_existing uuid;
  v_facts jsonb;
BEGIN
  IF owner_key IS NULL OR length(btrim(owner_key)) NOT BETWEEN 3 AND 200 THEN
    RAISE EXCEPTION '请先登录。';
  END IF;
  IF v_channel NOT IN ('tencent_phone_3elem', 'tencent_idcard_ocr', 'broker_kyc', 'manual_review', 'isolated_sample') THEN
    RAISE EXCEPTION '核验渠道无效。';
  END IF;
  IF v_verdict NOT IN ('verified', 'pending', 'failed') THEN
    RAISE EXCEPTION '核验结论无效。';
  END IF;
  IF length(v_hash) < 16 THEN
    RAISE EXCEPTION '核验摘要无效。';
  END IF;

  v_facts := identity_authorization(owner_key, true);
  v_ctx := credit_actor(owner_key);
  v_ns := v_ctx->>'schema';
  v_actor := (v_ctx->>'actor')::uuid;

  PERFORM pg_advisory_xact_lock(hashtextextended('identity:' || v_actor::text, 0));

  SELECT id INTO v_existing
    FROM soulmate_web.kyc_verification
    WHERE owner_id = owner_key AND request_id = v_req;

  IF v_existing IS NULL THEN
    INSERT INTO soulmate_web.kyc_verification (
      owner_id, namespace, actor, request_id, channel, verdict,
      real_name, name_masked, id_masked, phone_masked,
      identity_hash, id_card_hash, id_card_encrypted, id_card_valid_until,
      materials, verification, provider_request_id, reason
    ) VALUES (
      owner_key, v_ns, v_actor, v_req, v_channel, v_verdict,
      v_real_name, v_name_masked, v_id_masked, v_phone_masked,
      v_hash, coalesce(nullif(v_id_hash, ''), v_hash), v_id_enc, v_id_valid,
      v_materials, v_verification, v_provider_req, v_reason
    )
    RETURNING id INTO v_evidence_id;

    SELECT id INTO v_review_id
      FROM soulmate_web.identity_review
      WHERE namespace = v_ns AND actor = v_actor AND capability = 'real_name' AND status = 'pending'
      ORDER BY requested_at DESC, id DESC
      LIMIT 1;

    IF v_review_id IS NOT NULL THEN
      IF v_verdict = 'verified' THEN
        PERFORM soulmate_web.resolve_identity_review(
          v_ns, v_review_id, v_evidence_id, 'verified', now() + interval '365 days'
        );
      ELSIF v_verdict = 'failed' THEN
        PERFORM soulmate_web.resolve_identity_review(
          v_ns, v_review_id, v_evidence_id, 'failed', NULL
        );
      END IF;
    END IF;
  END IF;

  RETURN soulmate_web.identity_authorization(owner_key, false) || soulmate_web.latest_kyc_summary(owner_key);
END;
$fn$;

CREATE OR REPLACE FUNCTION soulmate_web.sync_account_kyc_from_broker(
  ns text,
  actor_id uuid,
  real_name_val text,
  id_masked_val text,
  id_hash_val text,
  id_enc_val text,
  id_valid_val text,
  phone_val text,
  materials_val jsonb,
  verification_val jsonb
)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, soulmate_web
AS $fn$
DECLARE
  v_owner text := soulmate_web.owner_for_actor(ns, actor_id);
  v_review_id uuid;
  v_evidence_id uuid;
  v_verified boolean;
  v_provider text := coalesce(verification_val->>'provider', '');
  v_channel text := CASE WHEN v_provider = 'sandbox' THEN 'isolated_sample' ELSE 'broker_kyc' END;
  v_name_masked text;
  v_phone_masked text;
BEGIN
  IF v_owner IS NULL OR nullif(btrim(coalesce(id_hash_val, '')), '') IS NULL THEN
    RETURN;
  END IF;
  IF v_provider IN ('', 'unavailable') THEN
    RETURN;
  END IF;
  IF ns = 'anjia' AND v_provider = 'sandbox' THEN
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('identity:' || actor_id::text, 0));

  SELECT EXISTS(
    SELECT 1 FROM soulmate_web.identity_review
    WHERE namespace = ns AND actor = actor_id AND capability = 'real_name'
      AND status = 'verified' AND valid_until > now()
  ) INTO v_verified;

  v_name_masked := CASE
    WHEN length(btrim(coalesce(real_name_val, ''))) <= 1 THEN btrim(coalesce(real_name_val, ''))
    WHEN length(btrim(real_name_val)) = 2 THEN left(btrim(real_name_val), 1) || '*'
    ELSE left(btrim(real_name_val), 1) || repeat('*', least(length(btrim(real_name_val)) - 2, 4)) || right(btrim(real_name_val), 1)
  END;
  v_phone_masked := CASE
    WHEN length(btrim(coalesce(phone_val, ''))) = 11 THEN left(btrim(phone_val), 3) || '****' || right(btrim(phone_val), 4)
    ELSE ''
  END;

  INSERT INTO soulmate_web.kyc_verification (
    owner_id, namespace, actor, request_id, channel, verdict,
    real_name, name_masked, id_masked, phone_masked,
    identity_hash, id_card_hash, id_card_encrypted, id_card_valid_until,
    materials, verification, provider_request_id, reason
  ) VALUES (
    v_owner, ns, actor_id, gen_random_uuid(), v_channel, 'verified',
    left(btrim(coalesce(real_name_val, '')), 40),
    v_name_masked,
    left(btrim(coalesce(id_masked_val, '')), 40),
    v_phone_masked,
    id_hash_val,
    id_hash_val,
    nullif(btrim(coalesce(id_enc_val, '')), ''),
    left(btrim(coalesce(id_valid_val, '')), 40),
    jsonb_strip_nulls(jsonb_build_object(
      'id_card_front', materials_val->'id_card_front',
      'id_card_back', materials_val->'id_card_back'
    )),
    coalesce(verification_val, '{}'::jsonb),
    '',
    '经纪人入驻身份证OCR与实名核验一致'
  )
  RETURNING id INTO v_evidence_id;

  IF NOT v_verified THEN
    SELECT id INTO v_review_id
      FROM soulmate_web.identity_review
      WHERE namespace = ns AND actor = actor_id AND capability = 'real_name' AND status = 'pending'
      ORDER BY requested_at DESC, id DESC
      LIMIT 1;
    IF v_review_id IS NULL THEN
      INSERT INTO soulmate_web.identity_review(namespace, actor, capability, status)
        VALUES (ns, actor_id, 'real_name', 'pending')
        RETURNING id INTO v_review_id;
    END IF;
    PERFORM soulmate_web.resolve_identity_review(
      ns, v_review_id, v_evidence_id, 'verified', now() + interval '365 days'
    );
  END IF;
END;
$fn$;

CREATE OR REPLACE FUNCTION soulmate_web.broker_approval_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
  v_real_name_ok boolean := false;
  v_auto_ok boolean := false;
BEGIN
 IF NEW.status<>'approved' OR (OLD.status='approved' AND OLD.city=NEW.city) THEN RETURN NEW; END IF;
 IF NEW.city COLLATE "C" !~ '^[一-龥]{2,12}$' OR NEW.city IN ('不限','全国','待确认') OR
    NOT broker_dates_current(NEW.id_card_valid_until,NEW.cert_valid_until) THEN
  RAISE EXCEPTION '请核对唯一服务城市及有效证件。';
 END IF;
 IF TG_TABLE_SCHEMA='anjia' THEN
  IF NEW.city IS DISTINCT FROM OLD.city THEN RAISE EXCEPTION '变更服务城市须重新提交审核。'; END IF;
  IF NEW.covenant_version='broker-kyc-v2' THEN
   SELECT EXISTS(
    SELECT 1 FROM soulmate_web.identity_review r
    WHERE r.namespace='anjia' AND r.actor=NEW.account_id
      AND r.capability='real_name' AND r.status='verified' AND r.valid_until>now()
   ) INTO v_real_name_ok;
   IF NEW.id_card_hash IS NULL OR nullif(btrim(NEW.cert_no),'') IS NULL OR
     NOT (NEW.materials ? 'qualification_cert') OR
     (NOT (NEW.materials ?& ARRAY['id_card_front','id_card_back']) AND NOT v_real_name_ok) OR
     (NEW.broker_type='agency' AND NOT (NEW.materials ?& ARRAY['business_license','employment_proof'])) THEN
    RAISE EXCEPTION '请补齐接单人身份、行业资格及所属机构授权材料。';
   END IF;
   v_auto_ok := (NEW.verification->>'auto_approved' = 'true' AND v_real_name_ok AND nullif(btrim(NEW.review_note),'') IS NOT NULL);
   IF coalesce(NEW.verification->>'provider','') IN ('','sandbox','unavailable') OR
      coalesce(NEW.verification->>'overall_status','') NOT IN ('passed','warning') OR
      NEW.verification#>>'{qualification,authority_status}' IN ('rejected','unavailable') OR
      ((NEW.reviewed_by IS NULL OR nullif(btrim(NEW.review_note),'') IS NULL) AND NOT v_auto_ok) THEN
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

DO $m67_apply$
DECLARE ns text;
BEGIN
 FOREACH ns IN ARRAY ARRAY['anjia', 'anjia_workbench'] LOOP
  IF to_regclass(ns || '.broker') IS NULL THEN CONTINUE; END IF;

  EXECUTE format($sql$
   CREATE OR REPLACE FUNCTION %1$I.apply_broker_v2(actor uuid, arg jsonb) RETURNS void
   LANGUAGE plpgsql SET search_path=pg_catalog,%1$I,soulmate_web AS $afn$
   DECLARE
    existing broker%%ROWTYPE;
    v_actor uuid := actor;
    v_owner text := soulmate_web.owner_for_actor(%2$L, actor);
    v_use_kyc boolean := (arg->'useAccountKyc' = 'true'::jsonb);
    v_kyc soulmate_web.kyc_verification%%ROWTYPE;
    v_real_name_ok boolean := false;
    b_type text := coalesce(nullif(btrim(arg->>'brokerType'), ''), 'individual');
    org_name text := coalesce(nullif(btrim(arg->>'organization'), ''), CASE WHEN b_type='individual' THEN '个人独立经纪人' ELSE '' END);
    v_ref text := coalesce(nullif(btrim(arg->>'verificationRef'), ''), nullif(btrim(arg->>'certNo'), ''), 'kyc-v2');
    c_ver text := coalesce(nullif(btrim(arg->>'covenantVersion'), ''), 'broker-kyc-v2');
    v_name text := btrim(coalesce(arg->>'name', ''));
    v_id_masked text := btrim(coalesce(arg->>'idCardMasked', ''));
    id_hash text := nullif(btrim(coalesce(arg->>'idCardHash', '')), '');
    v_id_enc text := nullif(btrim(coalesce(arg->>'idCardEncrypted', '')), '');
    v_id_valid text := btrim(coalesce(arg->>'idCardValidUntil', ''));
    v_cert_no text := btrim(coalesce(arg->>'certNo', ''));
    v_cert_valid text := btrim(coalesce(arg->>'certValidUntil', ''));
    v_materials jsonb := coalesce(arg->'materials', '{}'::jsonb);
    v_verification jsonb := coalesce(arg->'verification', '{}'::jsonb);
    next_count integer := 1;
    years_exp integer := CASE WHEN arg ? 'yearsExperience' AND coalesce(arg->>'yearsExperience', '') <> '' THEN (arg->>'yearsExperience')::integer ELSE NULL END;
    v_city_change boolean := false;
    v_can_auto boolean := false;
    v_target_status text := 'pending';
    v_review_note text := '';
    v_reviewed_at timestamptz := NULL;
    saved broker%%ROWTYPE;
   BEGIN
    IF b_type NOT IN ('agency', 'individual') THEN
     RAISE EXCEPTION '请选择房产中介或个人经纪人角色。';
    END IF;

    IF v_use_kyc THEN
     SELECT EXISTS(
      SELECT 1 FROM soulmate_web.identity_review r
      WHERE r.namespace = %2$L AND r.actor = v_actor
        AND r.capability = 'real_name' AND r.status = 'verified' AND r.valid_until > now()
     ) INTO v_real_name_ok;
     IF NOT v_real_name_ok THEN
      RAISE EXCEPTION '请先完成个人实名认证（KYC）。';
     END IF;
     IF v_owner IS NOT NULL THEN
      SELECT * INTO v_kyc
       FROM soulmate_web.kyc_verification
       WHERE owner_id = v_owner AND verdict = 'verified'
       ORDER BY created_at DESC, id DESC
       LIMIT 1;
      IF FOUND THEN
       IF v_name = '' AND v_kyc.real_name <> '' THEN v_name := v_kyc.real_name; END IF;
       IF v_id_masked = '' THEN v_id_masked := v_kyc.id_masked; END IF;
       IF id_hash IS NULL THEN id_hash := nullif(btrim(coalesce(nullif(v_kyc.id_card_hash, ''), v_kyc.identity_hash)), ''); END IF;
       IF v_id_enc IS NULL THEN v_id_enc := v_kyc.id_card_encrypted; END IF;
       IF v_id_valid = '' THEN v_id_valid := v_kyc.id_card_valid_until; END IF;
       IF jsonb_typeof(v_kyc.materials) = 'object' THEN
        v_materials := v_kyc.materials || v_materials;
       END IF;
      END IF;
     END IF;
    ELSE
     IF coalesce(v_verification->'identity'->>'status', '') IN ('passed', 'warning') THEN
      PERFORM soulmate_web.sync_account_kyc_from_broker(
       %2$L, v_actor, v_name, v_id_masked, id_hash, v_id_enc, v_id_valid,
       coalesce(arg->>'phone', ''), v_materials, v_verification
      );
     END IF;
     SELECT EXISTS(
      SELECT 1 FROM soulmate_web.identity_review r
      WHERE r.namespace = %2$L AND r.actor = v_actor
        AND r.capability = 'real_name' AND r.status = 'verified' AND r.valid_until > now()
     ) INTO v_real_name_ok;
    END IF;

    IF v_name = '' THEN
     RAISE EXCEPTION '请先完成个人实名认证获取本人真实姓名。';
    END IF;

    IF id_hash IS NOT NULL AND EXISTS(
     SELECT 1 FROM broker WHERE id_card_hash = id_hash AND account_id <> actor AND status <> 'rejected'
    ) THEN
     RAISE EXCEPTION '该身份证号已绑定其他经纪人账号，无法重复入驻。';
    END IF;

    SELECT * INTO existing FROM broker WHERE account_id = actor FOR UPDATE;

    v_city_change := (
     FOUND AND nullif(btrim(existing.city), '') IS NOT NULL
      AND existing.city IS DISTINCT FROM (arg->>'city')
      AND existing.reviewed_at IS NOT NULL
    );

    v_can_auto := (
     coalesce(arg->'autoApprove', 'true'::jsonb) = 'true'::jsonb
     AND NOT v_city_change
     AND v_real_name_ok
     AND id_hash IS NOT NULL
     AND v_cert_no <> ''
     AND (v_materials ? 'qualification_cert')
     AND (b_type <> 'agency' OR (v_materials ?& ARRAY['business_license', 'employment_proof']))
     AND soulmate_web.broker_dates_current(v_id_valid, v_cert_valid)
     AND coalesce(v_verification->>'overall_status', '') IN ('passed', 'warning')
     AND coalesce(v_verification#>>'{qualification,authority_status}', '') NOT IN ('rejected', 'unavailable')
     AND coalesce(v_verification->>'provider', '') NOT IN ('', 'unavailable')
     AND (%2$L = 'anjia_workbench' OR coalesce(v_verification->>'provider', '') <> 'sandbox')
    );

    IF v_can_auto THEN
     v_target_status := 'approved';
     v_review_note := '实名KYC与执业证机审核验自动通过';
     v_reviewed_at := now();
     v_verification := v_verification || jsonb_build_object('auto_approved', true);
    END IF;

    IF FOUND THEN
     IF existing.status NOT IN ('pending', 'returned', 'rejected') THEN
      RAISE EXCEPTION '当前资格变更需运营核验。';
     END IF;
     next_count := coalesce(existing.submission_count, 1) + 1;
     UPDATE broker SET
      name = v_name,
      city = arg->>'city',
      broker_type = b_type,
      phone = coalesce(arg->>'phone', ''),
      service_area = coalesce(arg->>'serviceArea', ''),
      years_experience = years_exp,
      organization = org_name,
      store_name = CASE WHEN b_type = 'agency' THEN coalesce(arg->>'storeName', '') ELSE '' END,
      license_credit_code = CASE WHEN b_type = 'agency' THEN coalesce(arg->>'licenseCreditCode', '') ELSE '' END,
      filing_no = CASE WHEN b_type = 'agency' THEN coalesce(arg->>'filingNo', '') ELSE '' END,
      id_card_masked = coalesce(nullif(v_id_masked, ''), id_card_masked),
      id_card_hash = coalesce(id_hash, id_card_hash),
      id_card_encrypted = coalesce(v_id_enc, id_card_encrypted),
      id_card_valid_until = coalesce(nullif(v_id_valid, ''), id_card_valid_until),
      cert_type = coalesce(arg->>'certType', ''),
      cert_no = v_cert_no,
      cert_valid_until = v_cert_valid,
      materials = v_materials,
      verification = v_verification,
      verification_ref = v_ref,
      covenant_version = c_ver,
      agreed_at = now(),
      status = v_target_status,
      review_note = v_review_note,
      reviewed_by = CASE WHEN v_can_auto THEN NULL ELSE reviewed_by END,
      reviewed_at = CASE WHEN v_can_auto THEN v_reviewed_at ELSE reviewed_at END,
      return_fields = '[]'::jsonb,
      submission_count = next_count,
      submitted_at = now(),
      updated_at = now()
     WHERE account_id = actor
     RETURNING * INTO saved;
    ELSE
     INSERT INTO broker(
      account_id, name, city, broker_type, phone, service_area, years_experience,
      organization, store_name, license_credit_code, filing_no,
      id_card_masked, id_card_hash, id_card_encrypted, id_card_valid_until,
      cert_type, cert_no, cert_valid_until, materials, verification,
      verification_ref, covenant_version, agreed_at, status, review_note,
      reviewed_at, return_fields, submission_count, submitted_at, updated_at
     ) VALUES(
      actor, v_name, arg->>'city', b_type, coalesce(arg->>'phone', ''),
      coalesce(arg->>'serviceArea', ''), years_exp,
      org_name,
      CASE WHEN b_type = 'agency' THEN coalesce(arg->>'storeName', '') ELSE '' END,
      CASE WHEN b_type = 'agency' THEN coalesce(arg->>'licenseCreditCode', '') ELSE '' END,
      CASE WHEN b_type = 'agency' THEN coalesce(arg->>'filingNo', '') ELSE '' END,
      v_id_masked, id_hash, v_id_enc, v_id_valid,
      coalesce(arg->>'certType', ''), v_cert_no, v_cert_valid,
      v_materials, v_verification,
      v_ref, c_ver, now(), v_target_status, v_review_note,
      v_reviewed_at, '[]'::jsonb, 1, now(), now()
     ) RETURNING * INTO saved;
    END IF;

    INSERT INTO broker_application_history(broker_id, submission_no, broker_type, payload, verification)
     VALUES(
      actor,
      saved.submission_count,
      saved.broker_type,
      broker_public_json(saved) - 'verification' - 'review_note' - 'return_fields',
      saved.verification
     );

    IF v_can_auto THEN
     PERFORM soulmate_web.notify_broker_review(
      %2$L,
      actor,
      jsonb_build_object('decision', 'approved', 'reason', v_review_note)
     );
    END IF;
   END $afn$
  $sql$, ns, ns);
 END LOOP;
END $m67_apply$;

REVOKE ALL ON FUNCTION
  soulmate_web.latest_kyc_summary(text),
  soulmate_web.record_kyc_verification(text, jsonb, uuid),
  soulmate_web.sync_account_kyc_from_broker(text, uuid, text, text, text, text, text, text, jsonb, jsonb),
  soulmate_web.broker_approval_guard()
  FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
