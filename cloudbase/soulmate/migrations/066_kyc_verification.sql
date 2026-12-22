BEGIN;

CREATE TABLE IF NOT EXISTS soulmate_web.kyc_verification (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL REFERENCES soulmate_web.account(owner_id),
  namespace text NOT NULL CHECK (namespace IN ('anjia', 'anjia_workbench')),
  actor uuid NOT NULL,
  request_id uuid NOT NULL,
  channel text NOT NULL CHECK (channel IN ('tencent_phone_3elem', 'manual_review', 'isolated_sample')),
  verdict text NOT NULL CHECK (verdict IN ('verified', 'pending', 'failed')),
  name_masked text NOT NULL DEFAULT '',
  id_masked text NOT NULL DEFAULT '',
  phone_masked text NOT NULL DEFAULT '',
  identity_hash text NOT NULL,
  provider_request_id text NOT NULL DEFAULT '',
  reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_id, request_id)
);

CREATE INDEX IF NOT EXISTS kyc_verification_owner_idx
  ON soulmate_web.kyc_verification (owner_id, created_at DESC);

ALTER TABLE soulmate_web.kyc_verification ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON soulmate_web.kyc_verification FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION soulmate_web.latest_kyc_summary(owner_key text)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = pg_catalog, soulmate_web
AS $fn$
  SELECT coalesce(
    (
      SELECT jsonb_strip_nulls(jsonb_build_object(
        'channel', channel,
        'maskedName', nullif(name_masked, ''),
        'maskedId', nullif(id_masked, ''),
        'maskedPhone', nullif(phone_masked, '')
      ))
      FROM soulmate_web.kyc_verification
      WHERE owner_id = owner_key
      ORDER BY created_at DESC, id DESC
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
  v_name_masked text := left(btrim(coalesce(arg->>'maskedName', '')), 40);
  v_id_masked text := left(btrim(coalesce(arg->>'maskedId', '')), 40);
  v_phone_masked text := left(btrim(coalesce(arg->>'maskedPhone', '')), 40);
  v_hash text := left(btrim(coalesce(arg->>'identityHash', '')), 128);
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
  IF v_channel NOT IN ('tencent_phone_3elem', 'manual_review', 'isolated_sample') THEN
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
      name_masked, id_masked, phone_masked, identity_hash, provider_request_id, reason
    ) VALUES (
      owner_key, v_ns, v_actor, v_req, v_channel, v_verdict,
      v_name_masked, v_id_masked, v_phone_masked, v_hash, v_provider_req, v_reason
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

REVOKE ALL ON FUNCTION soulmate_web.latest_kyc_summary(text),
  soulmate_web.record_kyc_verification(text, jsonb, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

DO $wrap$
BEGIN
  IF to_regprocedure('public.soulmate_web_call_before_kyc_066(text,text,jsonb,uuid)') IS NOT NULL THEN
    RETURN;
  END IF;
  ALTER FUNCTION public.soulmate_web_call(text, text, jsonb, uuid)
    RENAME TO soulmate_web_call_before_kyc_066;
  REVOKE ALL ON FUNCTION public.soulmate_web_call_before_kyc_066(text, text, jsonb, uuid)
    FROM PUBLIC, anon, authenticated, service_role;

  CREATE FUNCTION public.soulmate_web_call(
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
  DECLARE
    answer jsonb;
  BEGIN
    IF op = 'recordKycVerification' THEN
      BEGIN
        RETURN soulmate_web.record_kyc_verification(owner_key, arg, request_key);
      EXCEPTION WHEN SQLSTATE 'P0001' THEN
        RETURN jsonb_build_object('_soulmate_error', SQLERRM);
      END;
    END IF;
    answer := public.soulmate_web_call_before_kyc_066(owner_key, op, arg, request_key);
    IF op = 'identityStatus' AND answer IS NOT NULL AND NOT (answer ? '_soulmate_error') THEN
      answer := answer || soulmate_web.latest_kyc_summary(owner_key);
    END IF;
    RETURN answer;
  END;
  $fn$;

  REVOKE ALL ON FUNCTION public.soulmate_web_call(text, text, jsonb, uuid)
    FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.soulmate_web_call(text, text, jsonb, uuid)
    TO service_role;
END $wrap$;

COMMIT;
