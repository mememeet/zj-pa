BEGIN;
-- Real-world broker onboarding (agency & individual), structured verification reports,
-- private KYC materials (isolated from LLM chat assets), and unified production + isolated ops review.

CREATE TABLE IF NOT EXISTS soulmate_web.broker_material(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 owner_id text NOT NULL REFERENCES soulmate_web.account(owner_id),
 slot text NOT NULL CHECK(slot IN ('id_card_front','id_card_back','face_snapshot','qualification_cert','business_license','agency_filing','employment_proof')),
 cloud_path text NOT NULL,
 name text NOT NULL,
 mime text NOT NULL,
 size_bytes integer NOT NULL CHECK(size_bytes > 0 AND size_bytes <= 10485760),
 file_id text,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS broker_material_owner_recent ON soulmate_web.broker_material(owner_id, created_at DESC);
ALTER TABLE soulmate_web.broker_material ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON soulmate_web.broker_material FROM PUBLIC,anon,authenticated,service_role;

DO $m24_schemas$
DECLARE ns text; body text; patched text;
BEGIN
 FOREACH ns IN ARRAY ARRAY['anjia','anjia_workbench'] LOOP
  IF to_regclass(ns||'.broker') IS NULL THEN CONTINUE; END IF;

  EXECUTE format('ALTER TABLE %I.broker DROP CONSTRAINT IF EXISTS broker_status_check', ns);
  EXECUTE format('ALTER TABLE %I.broker ADD CONSTRAINT broker_status_check CHECK (status IN (''pending'',''approved'',''returned'',''rejected'',''suspended''))', ns);

  EXECUTE format($sql$
   ALTER TABLE %1$I.broker
    ADD COLUMN IF NOT EXISTS broker_type text NOT NULL DEFAULT 'agency' CHECK (broker_type IN ('agency','individual')),
    ADD COLUMN IF NOT EXISTS phone text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS service_area text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS years_experience integer,
    ADD COLUMN IF NOT EXISTS store_name text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS license_credit_code text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS filing_no text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS id_card_masked text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS id_card_hash text,
    ADD COLUMN IF NOT EXISTS id_card_encrypted text,
    ADD COLUMN IF NOT EXISTS id_card_valid_until text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS cert_type text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS cert_no text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS cert_valid_until text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS materials jsonb NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS verification jsonb NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS return_fields jsonb NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS submission_count integer NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS submitted_at timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN IF NOT EXISTS reviewed_by uuid REFERENCES %1$I.operator(account_id),
    ADD COLUMN IF NOT EXISTS reviewed_at timestamptz,
    ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now()
  $sql$, ns);

  EXECUTE format('CREATE UNIQUE INDEX IF NOT EXISTS broker_id_card_hash_active ON %I.broker(id_card_hash) WHERE id_card_hash IS NOT NULL AND id_card_hash <> '''' AND status <> ''rejected''', ns);

  EXECUTE format($sql$
   CREATE TABLE IF NOT EXISTS %1$I.broker_application_history (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    broker_id uuid NOT NULL REFERENCES %1$I.broker(account_id),
    submission_no integer NOT NULL,
    broker_type text NOT NULL,
    payload jsonb NOT NULL,
    verification jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
   )
  $sql$, ns);
  EXECUTE format('CREATE INDEX IF NOT EXISTS broker_app_history_recent ON %I.broker_application_history(broker_id, created_at DESC)', ns);
  EXECUTE format('ALTER TABLE %I.review_event ADD COLUMN IF NOT EXISTS meta jsonb NOT NULL DEFAULT ''{}''::jsonb', ns);

  -- Safe public projection for broker owner (never exposes id_card_encrypted or id_card_hash).
  EXECUTE format($sql$
   CREATE OR REPLACE FUNCTION %1$I.broker_public_json(b %1$I.broker) RETURNS jsonb
   LANGUAGE sql STABLE SET search_path=pg_catalog,%1$I AS $bfn$
    SELECT jsonb_build_object(
     'account_id', b.account_id,
     'name', b.name,
     'city', b.city,
     'status', b.status,
     'broker_type', b.broker_type,
     'phone', b.phone,
     'service_area', b.service_area,
     'years_experience', b.years_experience,
     'organization', b.organization,
     'store_name', b.store_name,
     'license_credit_code', b.license_credit_code,
     'filing_no', b.filing_no,
     'id_card_masked', b.id_card_masked,
     'id_card_valid_until', b.id_card_valid_until,
     'cert_type', b.cert_type,
     'cert_no', b.cert_no,
     'cert_valid_until', b.cert_valid_until,
     'materials', b.materials,
     'verification', b.verification,
     'return_fields', b.return_fields,
     'submission_count', b.submission_count,
     'submitted_at', b.submitted_at,
     'reviewed_at', b.reviewed_at,
     'applied_at', b.applied_at,
     'covenant_version', b.covenant_version,
     'verification_ref', b.verification_ref,
     'review_note', b.review_note
    )
   $bfn$
  $sql$, ns);

  EXECUTE format($sql$
   CREATE OR REPLACE FUNCTION %1$I.apply_broker_v2(actor uuid, arg jsonb) RETURNS void
   LANGUAGE plpgsql SET search_path=pg_catalog,%1$I AS $afn$
   DECLARE
    existing broker%%ROWTYPE;
    b_type text := coalesce(nullif(btrim(arg->>'brokerType'), ''), 'agency');
    org_name text := coalesce(nullif(btrim(arg->>'organization'), ''), CASE WHEN b_type='individual' THEN '个人独立经纪人' ELSE '' END);
    v_ref text := coalesce(nullif(btrim(arg->>'verificationRef'), ''), nullif(btrim(arg->>'certNo'), ''), 'kyc-v2');
    c_ver text := coalesce(nullif(btrim(arg->>'covenantVersion'), ''), 'broker-kyc-v2');
    id_hash text := nullif(btrim(coalesce(arg->>'idCardHash', '')), '');
    next_count integer := 1;
    years_exp integer := CASE WHEN arg ? 'yearsExperience' AND coalesce(arg->>'yearsExperience', '') <> '' THEN (arg->>'yearsExperience')::integer ELSE NULL END;
    saved broker%%ROWTYPE;
   BEGIN
    IF b_type NOT IN ('agency', 'individual') THEN
     RAISE EXCEPTION '请选择房产中介或个人经纪人角色。';
    END IF;
    IF id_hash IS NOT NULL AND EXISTS(
     SELECT 1 FROM broker WHERE id_card_hash = id_hash AND account_id <> actor AND status <> 'rejected'
    ) THEN
     RAISE EXCEPTION '该身份证号已绑定其他经纪人账号，无法重复入驻。';
    END IF;

    SELECT * INTO existing FROM broker WHERE account_id = actor FOR UPDATE;
    IF FOUND THEN
     IF existing.status NOT IN ('pending', 'returned', 'rejected') THEN
      RAISE EXCEPTION '当前资格变更需运营核验。';
     END IF;
     next_count := coalesce(existing.submission_count, 1) + 1;
     UPDATE broker SET
      name = arg->>'name',
      city = arg->>'city',
      broker_type = b_type,
      phone = coalesce(arg->>'phone', ''),
      service_area = coalesce(arg->>'serviceArea', ''),
      years_experience = years_exp,
      organization = org_name,
      store_name = CASE WHEN b_type = 'agency' THEN coalesce(arg->>'storeName', '') ELSE '' END,
      license_credit_code = CASE WHEN b_type = 'agency' THEN coalesce(arg->>'licenseCreditCode', '') ELSE '' END,
      filing_no = CASE WHEN b_type = 'agency' THEN coalesce(arg->>'filingNo', '') ELSE '' END,
      id_card_masked = coalesce(arg->>'idCardMasked', id_card_masked),
      id_card_hash = coalesce(id_hash, id_card_hash),
      id_card_encrypted = coalesce(nullif(arg->>'idCardEncrypted', ''), id_card_encrypted),
      id_card_valid_until = coalesce(arg->>'idCardValidUntil', id_card_valid_until),
      cert_type = coalesce(arg->>'certType', ''),
      cert_no = coalesce(arg->>'certNo', ''),
      cert_valid_until = coalesce(arg->>'certValidUntil', ''),
      materials = coalesce(arg->'materials', '{}'::jsonb),
      verification = coalesce(arg->'verification', '{}'::jsonb),
      verification_ref = v_ref,
      covenant_version = c_ver,
      agreed_at = now(),
      status = 'pending',
      review_note = '',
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
      return_fields, submission_count, submitted_at, updated_at
     ) VALUES(
      actor, arg->>'name', arg->>'city', b_type, coalesce(arg->>'phone', ''),
      coalesce(arg->>'serviceArea', ''), years_exp,
      org_name,
      CASE WHEN b_type = 'agency' THEN coalesce(arg->>'storeName', '') ELSE '' END,
      CASE WHEN b_type = 'agency' THEN coalesce(arg->>'licenseCreditCode', '') ELSE '' END,
      CASE WHEN b_type = 'agency' THEN coalesce(arg->>'filingNo', '') ELSE '' END,
      coalesce(arg->>'idCardMasked', ''), id_hash, nullif(arg->>'idCardEncrypted', ''),
      coalesce(arg->>'idCardValidUntil', ''),
      coalesce(arg->>'certType', ''), coalesce(arg->>'certNo', ''),
      coalesce(arg->>'certValidUntil', ''),
      coalesce(arg->'materials', '{}'::jsonb),
      coalesce(arg->'verification', '{}'::jsonb),
      v_ref, c_ver, now(), 'pending', '', '[]'::jsonb, 1, now(), now()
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
   END $afn$
  $sql$, ns);

  EXECUTE format($sql$
   CREATE OR REPLACE FUNCTION %1$I.review_broker_v2(actor uuid, arg jsonb) RETURNS void
   LANGUAGE plpgsql SET search_path=pg_catalog,%1$I AS $rfn$
   DECLARE
    obj uuid := (arg->>'id')::uuid;
    req_decision text := nullif(btrim(coalesce(arg->>'decision', '')), '');
    decision text;
    target_status text;
    note text := btrim(coalesce(arg->>'reason', ''));
    r_fields jsonb := CASE WHEN jsonb_typeof(arg->'returnFields') = 'array' THEN arg->'returnFields' ELSE '[]'::jsonb END;
    b broker%%ROWTYPE;
   BEGIN
    IF req_decision IS NULL THEN
     decision := CASE WHEN arg->'approve' = 'true'::jsonb THEN 'approved' ELSE 'returned' END;
    ELSE
     decision := req_decision;
    END IF;
    IF decision NOT IN ('approved', 'returned', 'rejected', 'suspended', 'restored') THEN
     RAISE EXCEPTION '未知的经纪人审核动作。';
    END IF;
    IF decision IN ('returned', 'rejected', 'suspended') AND note = '' THEN
     RAISE EXCEPTION '请填写审核原因。';
    END IF;

    SELECT * INTO b FROM broker WHERE account_id = obj FOR UPDATE;
    IF NOT FOUND OR b.account_id = actor THEN
     RAISE EXCEPTION '该项不在可审核队列内。';
    END IF;

    IF decision IN ('approved', 'returned', 'rejected') THEN
     IF b.status <> 'pending' THEN RAISE EXCEPTION '该项不在可审核队列内。'; END IF;
     IF decision = 'approved' AND (b.agreed_at IS NULL OR b.verification_ref IS NULL) THEN
      RAISE EXCEPTION '入驻协议或核验凭据未就绪，无法通过。';
     END IF;
     target_status := decision;
    ELSIF decision = 'suspended' THEN
     IF b.status <> 'approved' THEN RAISE EXCEPTION '仅已通过审核的经纪人可暂停资格。'; END IF;
     target_status := 'suspended';
    ELSE
     IF b.status <> 'suspended' THEN RAISE EXCEPTION '仅已暂停的经纪人可恢复资格。'; END IF;
     target_status := 'approved';
    END IF;

    UPDATE broker SET
     status = target_status,
     review_note = note,
     return_fields = CASE WHEN target_status = 'returned' THEN r_fields ELSE '[]'::jsonb END,
     reviewed_by = actor,
     reviewed_at = now(),
     updated_at = now()
    WHERE account_id = obj;

    INSERT INTO review_event(operator_id, object_type, object_id, decision, reason, meta)
     VALUES(
      actor,
      'broker',
      obj,
      decision,
      note,
      jsonb_build_object(
       'return_fields', CASE WHEN target_status = 'returned' THEN r_fields ELSE '[]'::jsonb END,
       'broker_type', b.broker_type,
       'submission_no', b.submission_count,
       'risk_level', coalesce(b.verification->>'risk_level', '')
      )
     );
   END $rfn$
  $sql$, ns);

  -- Patch read_business to return broker_public_json(b) for op='home'.
  body := pg_get_functiondef((ns||'.read_business(uuid,text,jsonb)')::regprocedure);
  patched := regexp_replace(
   body,
   'SELECT jsonb_build_object\(''name'',\s*name,\s*''city'',\s*city,\s*''status'',\s*status,\s*''organization'',\s*organization,\s*''verification_ref'',\s*verification_ref,\s*''review_note'',\s*review_note\)\s*INTO broker_info FROM broker WHERE account_id\s*=\s*actor;',
   'SELECT broker_public_json(b) INTO broker_info FROM broker b WHERE b.account_id=actor;'
  );
  IF patched = body THEN RAISE EXCEPTION 'Failed to patch %.read_business broker_info', ns; END IF;
  EXECUTE patched;

  -- Patch write_business to delegate applyBroker and reviewBroker to v2 helpers.
  body := pg_get_functiondef((ns||'.write_business(uuid,text,jsonb)')::regprocedure);
  patched := regexp_replace(
   body,
   'IF op\s*=\s*''applyBroker'' THEN[\s\S]*?IF NOT FOUND THEN RAISE EXCEPTION ''当前资格变更需运营核验。''; END IF;',
   'IF op=''applyBroker'' THEN PERFORM apply_broker_v2(actor,arg);'
  );
  IF patched = body THEN RAISE EXCEPTION 'Failed to patch %.write_business applyBroker', ns; END IF;
  body := patched;
  patched := regexp_replace(
   body,
   'IF op\s*=\s*''reviewBroker'' THEN[\s\S]*?ELSE\s+decision\s*:?=\s*CASE WHEN arg->''approve''\s*=\s*''true'' THEN ''published''',
   E'IF op=''reviewBroker'' THEN\n      PERFORM review_broker_v2(actor,arg);\n      RETURN ''{}''::jsonb;\n    ELSE\n      decision=CASE WHEN arg->''approve''=''true'' THEN ''published'''
  );
  IF patched = body THEN RAISE EXCEPTION 'Failed to patch %.write_business reviewBroker', ns; END IF;
  EXECUTE patched;

  EXECUTE format('REVOKE ALL ON TABLE %I.broker_application_history FROM PUBLIC', ns);
  EXECUTE format('REVOKE ALL ON FUNCTION %1$I.broker_public_json(%1$I.broker),%1$I.apply_broker_v2(uuid,jsonb),%1$I.review_broker_v2(uuid,jsonb) FROM PUBLIC', ns);
 END LOOP;
END $m24_schemas$;

-- Broker KYC material upload/commit/preview RPCs (never mixed with chat assets).
CREATE FUNCTION soulmate_web.broker_material_call(owner_key text, op text, arg jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE f broker_material; items jsonb;
BEGIN
 IF op = 'brokerMaterialIntent' THEN
  IF coalesce(arg->>'slot', '') NOT IN ('id_card_front','id_card_back','face_snapshot','qualification_cert','business_license','agency_filing','employment_proof') THEN
   RAISE EXCEPTION '证照类型无效。';
  END IF;
  INSERT INTO broker_material(owner_id, slot, cloud_path, name, mime, size_bytes)
   VALUES(
    owner_key,
    arg->>'slot',
    'soulmate-web-assets/'||md5(owner_key)||'/broker-kyc/'||gen_random_uuid(),
    arg->>'name',
    arg->>'mime',
    (arg->>'size')::integer
   ) RETURNING * INTO f;
  RETURN to_jsonb(f) - 'owner_id';
 ELSIF op = 'brokerMaterialCommit' THEN
  SELECT * INTO f FROM broker_material WHERE id = (arg->>'id')::uuid AND owner_id = owner_key FOR UPDATE;
  IF NOT FOUND OR arg->>'fileId' IS DISTINCT FROM f.cloud_path THEN
   RAISE EXCEPTION '证照地址与本次上传不一致。';
  END IF;
  IF NOT EXISTS(
   SELECT 1 FROM storage.objects o
   WHERE o.bucket_id = split_part(f.cloud_path, '/', 1)
    AND o.name = substring(f.cloud_path FROM strpos(f.cloud_path, '/') + 1)
    AND (o.owner_id = owner_key OR (o.owner_id IS NULL AND owner_key ~ '^wechat:[a-f0-9]{64}$' AND split_part(o.name, '/', 1) = md5(owner_key)))
    AND (o.metadata->>'size')::bigint = f.size_bytes
    AND split_part(o.metadata->>'mimetype', ';', 1) = f.mime
  ) THEN
   RAISE EXCEPTION '上传尚未完成，或证照信息不一致。';
  END IF;
  UPDATE broker_material SET file_id = arg->>'fileId' WHERE id = f.id RETURNING * INTO f;
  RETURN to_jsonb(f) - 'owner_id';
 ELSIF op = 'brokerMaterialUrl' THEN
  SELECT * INTO f FROM broker_material WHERE id = (arg->>'id')::uuid AND owner_id = owner_key AND file_id IS NOT NULL;
  IF NOT FOUND THEN RAISE EXCEPTION '证照不属于当前账号。'; END IF;
  RETURN jsonb_build_object(
   'bucket', split_part(f.file_id, '/', 1),
   'path', substring(f.file_id FROM strpos(f.file_id, '/') + 1),
   'mime', f.mime,
   'name', f.name,
   'slot', f.slot
  );
 ELSIF op = 'brokerMaterialResolve' THEN
  SELECT coalesce(jsonb_object_agg(x.slot, jsonb_build_object(
   'id', m.id,
   'slot', m.slot,
   'file_id', m.file_id,
   'name', m.name,
   'mime', m.mime,
   'size_bytes', m.size_bytes,
   'uploaded_at', m.created_at
  )), '{}'::jsonb) INTO items
  FROM jsonb_each_text(coalesce(arg->'materialIds', '{}'::jsonb)) x(slot, mid)
  JOIN broker_material m ON m.id = mid::uuid AND m.owner_id = owner_key AND m.slot = x.slot AND m.file_id IS NOT NULL;
  RETURN items;
 END IF;
 RAISE EXCEPTION '未知证照操作。';
END $fn$;

-- Unified ops authorization context: strictly separates production (anjia) and isolated review (anjia_workbench).
CREATE FUNCTION soulmate_web.ops_context(owner_key text) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE actor uuid;
BEGIN
 IF EXISTS(SELECT 1 FROM review_member WHERE owner_id = owner_key) THEN
  IF EXISTS(SELECT 1 FROM review_member WHERE owner_id = owner_key AND seat = 'ops') THEN
   actor := soulmate_web.review_principal(owner_key);
   INSERT INTO anjia_workbench.operator(account_id) VALUES(actor) ON CONFLICT DO NOTHING;
   RETURN jsonb_build_object('allowed', true, 'mode', 'isolated', 'schema', 'anjia_workbench', 'actor', actor);
  END IF;
  RETURN jsonb_build_object('allowed', false);
 END IF;
 actor := soulmate_web.principal(owner_key);
 IF EXISTS(SELECT 1 FROM anjia.operator WHERE account_id = actor) THEN
  RETURN jsonb_build_object('allowed', true, 'mode', 'production', 'schema', 'anjia', 'actor', actor);
 END IF;
 RETURN jsonb_build_object('allowed', false);
END $fn$;

CREATE FUNCTION soulmate_web.ops_home(owner_key text, arg jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 ctx jsonb := soulmate_web.ops_context(owner_key);
 ns text := ctx->>'schema';
 actor uuid := (ctx->>'actor')::uuid;
 isolated boolean := (ctx->>'mode') = 'isolated';
 status_filter text := nullif(btrim(coalesce(arg->>'status', '')), '');
 type_filter text := nullif(btrim(coalesce(arg->>'brokerType', '')), '');
 city_filter text := nullif(btrim(coalesce(arg->>'city', '')), '');
 risk_filter text := nullif(btrim(coalesce(arg->>'riskLevel', '')), '');
 q text := nullif(btrim(coalesce(arg->>'query', '')), '');
 stats jsonb;
 brokers jsonb;
 listings jsonb;
 cases jsonb;
BEGIN
 IF (ctx->>'allowed') IS DISTINCT FROM 'true' THEN
  RAISE EXCEPTION '仅运营人员可访问审核工作台。';
 END IF;

 EXECUTE format($sql$
  SELECT jsonb_build_object(
   'pending', count(*) FILTER (WHERE status = 'pending'),
   'approved', count(*) FILTER (WHERE status = 'approved'),
   'returned', count(*) FILTER (WHERE status = 'returned'),
   'rejected', count(*) FILTER (WHERE status = 'rejected'),
   'suspended', count(*) FILTER (WHERE status = 'suspended'),
   'total', count(*)
  )
  FROM %1$I.broker b
  WHERE ($1 = false OR soulmate_web.review_party($2, b.account_id))
 $sql$, ns) INTO stats USING isolated, owner_key;

 EXECUTE format($sql$
  SELECT coalesce(jsonb_agg(item ORDER BY
   CASE item->>'status' WHEN 'pending' THEN 0 WHEN 'returned' THEN 1 WHEN 'suspended' THEN 2 WHEN 'approved' THEN 3 ELSE 4 END,
   CASE WHEN item->>'status' = 'pending' THEN item->>'submitted_at' END ASC NULLS LAST,
   item->>'updated_at' DESC NULLS LAST
  ), '[]'::jsonb)
  FROM (
   SELECT jsonb_build_object(
    'account_id', b.account_id,
    'name', b.name,
    'city', b.city,
    'service_area', b.service_area,
    'broker_type', b.broker_type,
    'phone', b.phone,
    'years_experience', b.years_experience,
    'organization', b.organization,
    'store_name', b.store_name,
    'license_credit_code', b.license_credit_code,
    'filing_no', b.filing_no,
    'id_card_masked', b.id_card_masked,
    'cert_type', b.cert_type,
    'cert_no', b.cert_no,
    'cert_valid_until', b.cert_valid_until,
    'status', b.status,
    'review_note', b.review_note,
    'return_fields', b.return_fields,
    'verification_status', coalesce(b.verification->>'overall_status', ''),
    'verification_risk', coalesce(b.verification->>'risk_level', ''),
    'verification_provider', coalesce(b.verification->>'provider', ''),
    'submission_count', b.submission_count,
    'submitted_at', b.submitted_at,
    'reviewed_at', b.reviewed_at,
    'applied_at', b.applied_at,
    'updated_at', b.updated_at,
    'material_slots', coalesce((SELECT jsonb_agg(k) FROM jsonb_object_keys(b.materials) k), '[]'::jsonb)
   ) AS item
   FROM %1$I.broker b
   WHERE ($1 = false OR soulmate_web.review_party($2, b.account_id))
    AND ($3 IS NULL OR b.status = $3)
    AND ($4 IS NULL OR b.broker_type = $4)
    AND ($5 IS NULL OR b.city = $5)
    AND ($6 IS NULL OR coalesce(b.verification->>'risk_level', '') = $6)
    AND ($7 IS NULL OR (
     b.name ILIKE '%%' || $7 || '%%' OR
     coalesce(b.organization, '') ILIKE '%%' || $7 || '%%' OR
     coalesce(b.store_name, '') ILIKE '%%' || $7 || '%%' OR
     coalesce(b.city, '') ILIKE '%%' || $7 || '%%' OR
     coalesce(b.cert_no, '') ILIKE '%%' || $7 || '%%' OR
     coalesce(b.phone, '') ILIKE '%%' || $7 || '%%'
    ))
   LIMIT 100
  ) q
 $sql$, ns) INTO brokers USING isolated, owner_key, status_filter, type_filter, city_filter, risk_filter, q;

 EXECUTE format($sql$
  SELECT coalesce(jsonb_agg(to_jsonb(l) - 'seller_id' ORDER BY l.updated_at ASC), '[]'::jsonb)
  FROM %1$I.listing l
  WHERE ($1 = false OR soulmate_web.review_party($2, l.seller_id))
   AND l.status = 'pending'
 $sql$, ns) INTO listings USING isolated, owner_key;

 IF isolated THEN
  SELECT coalesce(jsonb_agg(anjia_workbench.journey_snapshot(j, actor) ORDER BY j.updated_at DESC), '[]'::jsonb)
   INTO cases
   FROM anjia_workbench.journey j
   WHERE soulmate_web.review_party(owner_key, j.buyer_id) AND soulmate_web.review_party(owner_key, j.seller_id);
 ELSE
  cases := '[]'::jsonb;
 END IF;

 RETURN jsonb_build_object(
  'mode', ctx->>'mode',
  'stats', stats || jsonb_build_object('pendingListings', jsonb_array_length(listings), 'activeCases', jsonb_array_length(cases)),
  'brokers', brokers,
  'listings', listings,
  'cases', cases
 );
END $fn$;

CREATE FUNCTION soulmate_web.ops_broker_detail(owner_key text, broker_id uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 ctx jsonb := soulmate_web.ops_context(owner_key);
 ns text := ctx->>'schema';
 isolated boolean := (ctx->>'mode') = 'isolated';
 broker_json jsonb;
 history_json jsonb;
 events_json jsonb;
BEGIN
 IF (ctx->>'allowed') IS DISTINCT FROM 'true' THEN
  RAISE EXCEPTION '仅运营人员可访问审核工作台。';
 END IF;
 IF isolated AND NOT soulmate_web.review_party(owner_key, broker_id) THEN
  RAISE EXCEPTION '申请不属于本轮联调。';
 END IF;

 EXECUTE format('SELECT %1$I.broker_public_json(b) FROM %1$I.broker b WHERE b.account_id = $1', ns)
  INTO broker_json USING broker_id;
 IF broker_json IS NULL THEN RAISE EXCEPTION '未找到该经纪人申请。'; END IF;

 EXECUTE format($sql$
  SELECT coalesce(jsonb_agg(to_jsonb(h) ORDER BY h.submission_no DESC, h.created_at DESC), '[]'::jsonb)
  FROM %1$I.broker_application_history h WHERE h.broker_id = $1
 $sql$, ns) INTO history_json USING broker_id;

 EXECUTE format($sql$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
   'id', e.id,
   'decision', e.decision,
   'reason', e.reason,
   'meta', e.meta,
   'created_at', e.created_at
  ) ORDER BY e.created_at DESC, e.id DESC), '[]'::jsonb)
  FROM %1$I.review_event e
  WHERE e.object_type = 'broker' AND e.object_id = $1
 $sql$, ns) INTO events_json USING broker_id;

 RETURN jsonb_build_object(
  'mode', ctx->>'mode',
  'broker', broker_json,
  'history', history_json,
  'events', events_json
 );
END $fn$;

CREATE FUNCTION soulmate_web.ops_broker_material(owner_key text, broker_id uuid, slot text) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 ctx jsonb := soulmate_web.ops_context(owner_key);
 ns text := ctx->>'schema';
 isolated boolean := (ctx->>'mode') = 'isolated';
 mat jsonb;
 fid text;
BEGIN
 IF (ctx->>'allowed') IS DISTINCT FROM 'true' THEN
  RAISE EXCEPTION '仅运营人员可查看证照材料。';
 END IF;
 IF isolated AND NOT soulmate_web.review_party(owner_key, broker_id) THEN
  RAISE EXCEPTION '申请不属于本轮联调。';
 END IF;
 EXECUTE format('SELECT b.materials->$2 FROM %1$I.broker b WHERE b.account_id = $1', ns)
  INTO mat USING broker_id, slot;
 fid := mat->>'file_id';
 IF fid IS NULL OR strpos(fid, '/') < 2 THEN
  RAISE EXCEPTION '未上传该项证照材料。';
 END IF;
 RETURN jsonb_build_object(
  'bucket', split_part(fid, '/', 1),
  'path', substring(fid FROM strpos(fid, '/') + 1),
  'mime', coalesce(mat->>'mime', 'image/jpeg'),
  'name', coalesce(mat->>'name', slot),
  'slot', slot
 );
END $fn$;

CREATE FUNCTION soulmate_web.ops_operate(owner_key text, action text, input jsonb, request_key uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 ctx jsonb := soulmate_web.ops_context(owner_key);
 isolated boolean := (ctx->>'mode') = 'isolated';
 result jsonb;
BEGIN
 IF (ctx->>'allowed') IS DISTINCT FROM 'true' THEN
  RAISE EXCEPTION '仅运营人员可以执行审核操作。';
 END IF;
 IF isolated THEN
  RETURN soulmate_web.review_ops(owner_key, action, input, request_key);
 END IF;
 IF action NOT IN ('reviewBroker', 'reviewListing') THEN
  RAISE EXCEPTION '正式运营后台仅开放资质与房源审核操作。';
 END IF;
 result := public.anjia_business('soulmate-web', 'user:'||owner_key, action, input, request_key);
 IF result ? '_business_error' THEN RAISE EXCEPTION '%', result->>'_business_error'; END IF;
 RETURN result;
END $fn$;

-- Update public.soulmate_web_call wrapper to expose ops + broker KYC material RPCs and attach ops context to bootstrap.
ALTER FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) RENAME TO soulmate_web_call_before_broker_ops;
CREATE FUNCTION public.soulmate_web_call(owner_key text, op text, arg jsonb DEFAULT '{}', request_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE answer jsonb; ops_ctx jsonb;
BEGIN
 IF owner_key IS NULL OR length(owner_key) < 3 OR length(owner_key) > 200 THEN RAISE EXCEPTION '请先登录。'; END IF;
 IF op IN ('brokerMaterialIntent', 'brokerMaterialCommit', 'brokerMaterialUrl', 'brokerMaterialResolve') THEN
  INSERT INTO soulmate_web.account(owner_id) VALUES(owner_key) ON CONFLICT DO NOTHING;
  RETURN soulmate_web.broker_material_call(owner_key, op, arg);
 ELSIF op = 'opsHome' THEN
  RETURN soulmate_web.ops_home(owner_key, arg);
 ELSIF op = 'opsBrokerDetail' THEN
  RETURN soulmate_web.ops_broker_detail(owner_key, (arg->>'id')::uuid);
 ELSIF op = 'opsBrokerMaterial' THEN
  RETURN soulmate_web.ops_broker_material(owner_key, (arg->>'id')::uuid, arg->>'slot');
 ELSIF op = 'opsOperation' THEN
  RETURN soulmate_web.ops_operate(owner_key, arg->>'action', arg->'input', request_key);
 END IF;

 answer := public.soulmate_web_call_before_broker_ops(owner_key, op, arg, request_key);
 IF answer ? '_soulmate_error' THEN RAISE EXCEPTION '%', answer->>'_soulmate_error'; END IF;
 IF op = 'bootstrap' THEN
  ops_ctx := soulmate_web.ops_context(owner_key);
  IF (ops_ctx->>'allowed') = 'true' THEN
   answer := answer || jsonb_build_object('ops', jsonb_build_object('allowed', true, 'mode', ops_ctx->>'mode'));
  END IF;
 END IF;
 RETURN answer;
EXCEPTION WHEN SQLSTATE 'P0001' THEN RETURN jsonb_build_object('_soulmate_error', SQLERRM);
END $fn$;

REVOKE ALL ON FUNCTION
 soulmate_web.broker_material_call(text,text,jsonb),
 soulmate_web.ops_context(text),
 soulmate_web.ops_home(text,jsonb),
 soulmate_web.ops_broker_detail(text,uuid),
 soulmate_web.ops_broker_material(text,uuid,text),
 soulmate_web.ops_operate(text,text,jsonb,uuid),
 public.soulmate_web_call_before_broker_ops(text,text,jsonb,uuid),
 public.soulmate_web_call(text,text,jsonb,uuid)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) TO service_role;

-- Allow document-backed KYC v2 applyBroker (covenantVersion='broker-kyc-v2') alongside 031_broker_intake's legacy text-only guard.
DO $patch_intake_guard$
DECLARE
  fn regprocedure;
  body text;
  patched text;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname LIKE 'soulmate_web_call%'
      AND p.prosrc LIKE '%applyBroker%'
      AND p.prosrc LIKE '%broker_application%'
  LOOP
    body := pg_get_functiondef(fn);
    IF strpos(body, 'broker-kyc-v2') = 0 THEN
      patched := replace(
        body,
        '(op IN (''business'',''businessRead'') AND arg->>''action''=''applyBroker'' AND',
        '(op IN (''business'',''businessRead'') AND arg->>''action''=''applyBroker'' AND coalesce(arg#>>''{input,covenantVersion}'','''')<>''broker-kyc-v2'' AND'
      );
      IF strpos(patched, 'broker-kyc-v2') > 0 THEN
        EXECUTE patched;
      END IF;
    END IF;
  END LOOP;
END $patch_intake_guard$;
COMMIT;
