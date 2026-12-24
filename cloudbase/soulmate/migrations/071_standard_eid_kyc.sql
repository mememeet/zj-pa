BEGIN;

-- Standardize WeChat Mini Program personal KYC around Tencent E-Card (eID)
-- half-screen facial verification (primary) and carrier 3-element verification
-- (lightweight fallback), without requiring users to upload ID card photos.

ALTER TABLE soulmate_web.kyc_verification
  DROP CONSTRAINT IF EXISTS kyc_verification_channel_check;
ALTER TABLE soulmate_web.kyc_verification
  ADD CONSTRAINT kyc_verification_channel_check
  CHECK (channel IN (
    'tencent_eid',
    'tencent_phone_3elem',
    'tencent_idcard_ocr',
    'broker_kyc',
    'manual_review',
    'isolated_sample'
  ));

CREATE TABLE IF NOT EXISTS soulmate_web.kyc_eid_session (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL REFERENCES soulmate_web.account(owner_id),
  namespace text NOT NULL CHECK (namespace IN ('anjia', 'anjia_workbench')),
  actor uuid NOT NULL,
  eid_token text NOT NULL UNIQUE,
  channel text NOT NULL DEFAULT 'tencent_eid' CHECK (channel IN ('tencent_eid', 'isolated_sample')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'failed', 'expired')),
  claimed_name text NOT NULL DEFAULT '',
  claimed_id_encrypted text,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS kyc_eid_session_owner_idx
  ON soulmate_web.kyc_eid_session (owner_id, created_at DESC);

ALTER TABLE soulmate_web.kyc_eid_session ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON soulmate_web.kyc_eid_session FROM PUBLIC, anon, authenticated, service_role;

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
        'authLevel', CASE
          WHEN k.channel = 'tencent_eid' THEN 'eid_face'
          WHEN k.channel = 'tencent_phone_3elem' THEN 'phone_3elem'
          WHEN k.channel IN ('tencent_idcard_ocr', 'broker_kyc') THEN 'idcard_ocr'
          WHEN k.channel = 'isolated_sample' THEN 'eid_face'
          ELSE 'manual'
        END,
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

CREATE OR REPLACE FUNCTION soulmate_web.create_kyc_eid_session(
  owner_key text,
  arg jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pg_catalog, soulmate_web
AS $fn$
DECLARE
  v_ctx jsonb;
  v_ns text;
  v_actor uuid;
  v_token text := left(btrim(coalesce(arg->>'eidToken', '')), 200);
  v_channel text := btrim(coalesce(arg->>'channel', 'tencent_eid'));
  v_claimed_name text := left(btrim(coalesce(arg->>'claimedName', '')), 40);
  v_claimed_id_enc text := nullif(btrim(coalesce(arg->>'claimedIdEncrypted', '')), '');
  v_ttl integer := greatest(60, least(coalesce(nullif(arg->>'ttlSeconds', '')::integer, 600), 1800));
  v_expires timestamptz := now() + make_interval(secs => v_ttl);
  v_id uuid;
BEGIN
  IF owner_key IS NULL OR length(btrim(owner_key)) NOT BETWEEN 3 AND 200 THEN
    RAISE EXCEPTION '请先登录。';
  END IF;
  IF length(v_token) < 8 THEN
    RAISE EXCEPTION '实名核验会话凭证无效。';
  END IF;
  IF v_channel NOT IN ('tencent_eid', 'isolated_sample') THEN
    RAISE EXCEPTION '核验渠道无效。';
  END IF;

  -- Enforce charter agreement and ensure the account exists.
  PERFORM soulmate_web.identity_authorization(owner_key, true);
  v_ctx := soulmate_web.credit_actor(owner_key);
  v_ns := v_ctx->>'schema';
  v_actor := (v_ctx->>'actor')::uuid;

  INSERT INTO soulmate_web.kyc_eid_session (
    owner_id, namespace, actor, eid_token, channel, status,
    claimed_name, claimed_id_encrypted, expires_at
  ) VALUES (
    owner_key, v_ns, v_actor, v_token, v_channel, 'pending',
    v_claimed_name, v_claimed_id_enc, v_expires
  )
  RETURNING id INTO v_id;

  RETURN jsonb_build_object(
    'id', v_id,
    'eidToken', v_token,
    'channel', v_channel,
    'status', 'pending',
    'expiresAt', v_expires
  );
END;
$fn$;

CREATE OR REPLACE FUNCTION soulmate_web.resolve_kyc_eid_session(
  owner_key text,
  arg jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pg_catalog, soulmate_web
AS $fn$
DECLARE
  v_token text := left(btrim(coalesce(arg->>'eidToken', '')), 200);
  v_row soulmate_web.kyc_eid_session%ROWTYPE;
BEGIN
  IF owner_key IS NULL OR length(btrim(owner_key)) NOT BETWEEN 3 AND 200 THEN
    RAISE EXCEPTION '请先登录。';
  END IF;
  IF length(v_token) < 8 THEN
    RAISE EXCEPTION '实名核验会话无效，请重新发起。';
  END IF;

  SELECT * INTO v_row
    FROM soulmate_web.kyc_eid_session
    WHERE owner_id = owner_key AND eid_token = v_token
    FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION '实名核验会话不存在或不属于当前账号，请重新发起。';
  END IF;

  IF v_row.status = 'pending' AND v_row.expires_at <= now() THEN
    UPDATE soulmate_web.kyc_eid_session
      SET status = 'expired', updated_at = now()
      WHERE id = v_row.id;
    RAISE EXCEPTION '本次实名核验已超时，请重新发起。';
  END IF;

  RETURN jsonb_strip_nulls(jsonb_build_object(
    'id', v_row.id,
    'eidToken', v_row.eid_token,
    'channel', v_row.channel,
    'status', v_row.status,
    'claimedName', nullif(v_row.claimed_name, ''),
    'claimedIdEncrypted', v_row.claimed_id_encrypted,
    'expiresAt', v_row.expires_at
  ));
END;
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
  v_eid_token text := left(btrim(coalesce(arg->>'eidToken', '')), 200);
  v_review_id uuid;
  v_evidence_id uuid;
  v_existing uuid;
  v_facts jsonb;
BEGIN
  IF owner_key IS NULL OR length(btrim(owner_key)) NOT BETWEEN 3 AND 200 THEN
    RAISE EXCEPTION '请先登录。';
  END IF;
  IF v_channel NOT IN (
    'tencent_eid',
    'tencent_phone_3elem',
    'tencent_idcard_ocr',
    'broker_kyc',
    'manual_review',
    'isolated_sample'
  ) THEN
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

    IF v_eid_token <> '' THEN
      UPDATE soulmate_web.kyc_eid_session
        SET status = CASE WHEN v_verdict IN ('verified', 'failed') THEN v_verdict ELSE status END,
            updated_at = now()
        WHERE owner_id = owner_key AND eid_token = v_eid_token;
    END IF;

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

REVOKE ALL ON FUNCTION
  soulmate_web.latest_kyc_summary(text),
  soulmate_web.create_kyc_eid_session(text, jsonb),
  soulmate_web.resolve_kyc_eid_session(text, jsonb),
  soulmate_web.record_kyc_verification(text, jsonb, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

DO $wrap$
BEGIN
  IF to_regprocedure('public.soulmate_web_call_before_071(text,text,jsonb,uuid)') IS NULL THEN
    ALTER FUNCTION public.soulmate_web_call(text, text, jsonb, uuid)
      RENAME TO soulmate_web_call_before_071;
    REVOKE ALL ON FUNCTION public.soulmate_web_call_before_071(text, text, jsonb, uuid)
      FROM PUBLIC, anon, authenticated, service_role;
  END IF;
END $wrap$;

CREATE OR REPLACE FUNCTION public.soulmate_web_call(
  owner_key text,
  op text,
  arg jsonb DEFAULT '{}',
  request_key uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, soulmate_web
AS $fn$
BEGIN
  IF op = 'createKycEidSession' THEN
    BEGIN
      RETURN soulmate_web.create_kyc_eid_session(owner_key, arg);
    EXCEPTION WHEN SQLSTATE 'P0001' THEN
      RETURN jsonb_build_object('_soulmate_error', SQLERRM);
    END;
  ELSIF op = 'resolveKycEidSession' THEN
    BEGIN
      RETURN soulmate_web.resolve_kyc_eid_session(owner_key, arg);
    EXCEPTION WHEN SQLSTATE 'P0001' THEN
      RETURN jsonb_build_object('_soulmate_error', SQLERRM);
    END;
  END IF;
  RETURN public.soulmate_web_call_before_071(owner_key, op, arg, request_key);
END;
$fn$;

REVOKE ALL ON FUNCTION public.soulmate_web_call(text, text, jsonb, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.soulmate_web_call(text, text, jsonb, uuid)
  TO service_role;

COMMIT;
