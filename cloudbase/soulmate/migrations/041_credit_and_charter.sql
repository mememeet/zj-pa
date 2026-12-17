BEGIN;
-- Multi-party community charter & credit score ledger bound to master account (anjia.account / anjia_workbench.account).
-- Initial score: 80.00 (all roles), hard bounds [0, 100], diminishing-return positive gains (gamma=1.5),
-- lifetime 1-time post-deal regret allowance (-5 pts), 2nd+ regret invalid (-20 pts + 30d restriction),
-- verified intentional fake info immediate expulsion (score -> 0, status -> expelled).

DO $m28_schemas$
DECLARE ns text;
BEGIN
 FOREACH ns IN ARRAY ARRAY['anjia','anjia_workbench'] LOOP
  IF to_regclass(ns||'.account') IS NULL THEN CONTINUE; END IF;

  EXECUTE format($sql$
   CREATE TABLE IF NOT EXISTS %1$I.account_credit (
    account_id uuid PRIMARY KEY REFERENCES %1$I.account(id),
    score numeric(5,2) NOT NULL DEFAULT 80.00 CHECK (score >= 0 AND score <= 100),
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','restricted','expelled')),
    restricted_until timestamptz,
    charter_version text NOT NULL DEFAULT '',
    charter_accepted_at timestamptz,
    regret_used boolean NOT NULL DEFAULT false,
    regret_used_at timestamptz,
    regret_case_id uuid,
    next_fee_multiplier numeric(3,2) NOT NULL DEFAULT 1.00,
    updated_at timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now()
   )
  $sql$, ns);

  EXECUTE format($sql$
   CREATE TABLE IF NOT EXISTS %1$I.credit_ledger (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id uuid NOT NULL REFERENCES %1$I.account(id),
    case_id uuid REFERENCES %1$I.journey(id),
    role_context text NOT NULL DEFAULT 'general' CHECK (role_context IN ('buyer','seller','broker','general')),
    event_code text NOT NULL,
    label text NOT NULL,
    base_points numeric(6,2) NOT NULL,
    decay_factor numeric(6,4) NOT NULL DEFAULT 1.0000,
    delta numeric(6,2) NOT NULL,
    score_before numeric(5,2) NOT NULL,
    score_after numeric(5,2) NOT NULL,
    reason text NOT NULL DEFAULT '',
    evidence_ref text NOT NULL DEFAULT '',
    decided_by uuid REFERENCES %1$I.account(id),
    idempotency_key text NOT NULL UNIQUE,
    appeal_status text NOT NULL DEFAULT 'none' CHECK (appeal_status IN ('none','pending','approved','rejected')),
    appeal_reason text NOT NULL DEFAULT '',
    appeal_reviewed_by uuid REFERENCES %1$I.account(id),
    appeal_reviewed_at timestamptz,
    reversal_of uuid REFERENCES %1$I.credit_ledger(id),
    created_at timestamptz NOT NULL DEFAULT now()
   )
  $sql$, ns);

  EXECUTE format('CREATE INDEX IF NOT EXISTS credit_ledger_account_recent ON %1$I.credit_ledger(account_id, created_at DESC)', ns);
  EXECUTE format('CREATE INDEX IF NOT EXISTS credit_ledger_pending_appeals ON %1$I.credit_ledger(created_at DESC) WHERE appeal_status = ''pending''', ns);

  EXECUTE format($sql$
   CREATE OR REPLACE FUNCTION %1$I.credit_format_score(val numeric) RETURNS text
   LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $fn$
    SELECT regexp_replace(to_char(round(least(100, greatest(0, coalesce(val, 80))), 1), 'FM990.0'), '\.0$', '') || '分'
   $fn$
  $sql$, ns);

  EXECUTE format($sql$
   CREATE OR REPLACE FUNCTION %1$I.credit_tier_info(val numeric, st text) RETURNS jsonb
   LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $fn$
    SELECT CASE
     WHEN st = 'expelled' THEN jsonb_build_object('tier','expelled','label','已清出')
     WHEN st = 'restricted' OR coalesce(val, 80) < 60 THEN jsonb_build_object('tier','restricted','label','信用受限')
     WHEN coalesce(val, 80) >= 95 THEN jsonb_build_object('tier','excellent','label','卓越信用')
     WHEN coalesce(val, 80) >= 88 THEN jsonb_build_object('tier','great','label','信用优秀')
     WHEN coalesce(val, 80) >= 80 THEN jsonb_build_object('tier','good','label','信用良好')
     ELSE jsonb_build_object('tier','watch','label','信用一般')
    END
   $fn$
  $sql$, ns);

  EXECUTE format($sql$
   CREATE OR REPLACE FUNCTION %1$I.ensure_account_credit(acct_id uuid) RETURNS %1$I.account_credit
   LANGUAGE plpgsql SET search_path=pg_catalog,%1$I AS $fn$
   DECLARE row_rec account_credit%%ROWTYPE;
   BEGIN
    INSERT INTO account_credit(account_id) VALUES(acct_id) ON CONFLICT DO NOTHING;
    SELECT * INTO row_rec FROM account_credit WHERE account_id = acct_id;
    IF row_rec.status = 'restricted' AND row_rec.score >= 60 AND (row_rec.restricted_until IS NULL OR row_rec.restricted_until <= now()) THEN
     UPDATE account_credit SET status = 'active', restricted_until = NULL, updated_at = now()
      WHERE account_id = acct_id RETURNING * INTO row_rec;
    END IF;
    RETURN row_rec;
   END $fn$
  $sql$, ns);

  EXECUTE format($sql$
   CREATE OR REPLACE FUNCTION %1$I.credit_summary_json(acct_id uuid) RETURNS jsonb
   LANGUAGE plpgsql SET search_path=pg_catalog,%1$I AS $fn$
   DECLARE
    r account_credit%%ROWTYPE := ensure_account_credit(acct_id);
    t jsonb := credit_tier_info(r.score, r.status);
   BEGIN
    RETURN jsonb_build_object(
     'account_id', r.account_id,
     'score', r.score::double precision,
     'score_text', credit_format_score(r.score),
     'tier', t->>'tier',
     'tier_label', t->>'label',
     'status', r.status,
     'restricted_until', r.restricted_until,
     'charter_version', r.charter_version,
     'charter_accepted', r.charter_version <> '',
     'charter_accepted_at', r.charter_accepted_at,
     'regret_used', r.regret_used,
     'regret_remaining', CASE WHEN r.regret_used THEN 0 ELSE 1 END,
     'regret_used_at', r.regret_used_at,
     'next_fee_multiplier', r.next_fee_multiplier::double precision
    );
   END $fn$
  $sql$, ns);

  EXECUTE format($sql$
   CREATE OR REPLACE FUNCTION %1$I.apply_credit_event(
    acct_id uuid,
    ev_code text,
    ev_label text,
    base_pts numeric,
    opts jsonb DEFAULT '{}'
   ) RETURNS jsonb
   LANGUAGE plpgsql SET search_path=pg_catalog,%1$I AS $fn$
   DECLARE
    idemp text := nullif(btrim(coalesce(opts->>'idempotency_key', '')), '');
    existing_row credit_ledger%%ROWTYPE;
    r account_credit%%ROWTYPE;
    score_before numeric(5,2);
    score_after numeric(5,2);
    decay numeric(6,4) := 1.0000;
    delta_pts numeric(6,2) := 0.00;
    cap_val numeric(5,2) := least(100.00, coalesce((opts->>'cap')::numeric, 100.00));
    gamma_val double precision := coalesce((opts->>'gamma')::double precision, 1.5);
    expel_flag boolean := coalesce(opts->>'expel', 'false') = 'true';
    restrict_days integer := coalesce((opts->>'restrict_days')::integer, 0);
    next_status text;
    next_until timestamptz;
    role_ctx text := CASE WHEN coalesce(opts->>'role_context', 'general') IN ('buyer','seller','broker','general') THEN coalesce(opts->>'role_context', 'general') ELSE 'general' END;
    case_key uuid := CASE WHEN nullif(opts->>'case_id', '') IS NOT NULL THEN (opts->>'case_id')::uuid ELSE NULL END;
    decider uuid := CASE WHEN nullif(opts->>'decided_by', '') IS NOT NULL THEN (opts->>'decided_by')::uuid ELSE NULL END;
    rev_of uuid := CASE WHEN nullif(opts->>'reversal_of', '') IS NOT NULL THEN (opts->>'reversal_of')::uuid ELSE NULL END;
    inserted_row credit_ledger%%ROWTYPE;
   BEGIN
    IF idemp IS NULL THEN
     idemp := ev_code || ':' || acct_id::text || ':' || gen_random_uuid()::text;
    END IF;
    SELECT * INTO existing_row FROM credit_ledger WHERE idempotency_key = idemp;
    IF FOUND THEN
     RETURN jsonb_build_object('applied', false, 'idempotent', true, 'ledger_id', existing_row.id, 'summary', credit_summary_json(acct_id));
    END IF;

    INSERT INTO account_credit(account_id) VALUES(acct_id) ON CONFLICT DO NOTHING;
    SELECT * INTO r FROM account_credit WHERE account_id = acct_id FOR UPDATE;
    IF r.status = 'restricted' AND r.score >= 60 AND (r.restricted_until IS NULL OR r.restricted_until <= now()) THEN
     r.status := 'active';
     r.restricted_until := NULL;
    END IF;

    score_before := r.score;
    next_status := r.status;
    next_until := r.restricted_until;

    IF expel_flag THEN
     decay := 1.0000;
     score_after := 0.00;
     delta_pts := score_after - score_before;
     next_status := 'expelled';
     next_until := NULL;
    ELSIF base_pts > 0 THEN
     IF r.status = 'expelled' AND rev_of IS NULL THEN
      RAISE EXCEPTION '已清出账号不可直接加分。';
     END IF;
     IF rev_of IS NOT NULL THEN
      -- Appeal reversal restores exact deducted amount without decay.
      decay := 1.0000;
      delta_pts := least(100.00 - score_before, round(base_pts, 2));
      score_after := least(100.00, score_before + delta_pts);
      IF r.status = 'expelled' OR (r.status = 'restricted' AND score_after >= 60) THEN
       next_status := 'active';
       next_until := NULL;
      END IF;
     ELSIF score_before >= cap_val THEN
      decay := 0.0000;
      delta_pts := 0.00;
      score_after := score_before;
     ELSE
      decay := round(power(least(1.0::double precision, greatest(0.0::double precision, (100.0 - score_before::double precision) / 20.0)), gamma_val)::numeric, 4);
      delta_pts := least(cap_val - score_before, least(100.00 - score_before, round(base_pts * decay, 2)));
      IF delta_pts < 0 THEN delta_pts := 0.00; END IF;
      score_after := least(100.00, score_before + delta_pts);
      IF next_status = 'restricted' AND score_after >= 60 AND (next_until IS NULL OR next_until <= now()) THEN
       next_status := 'active';
       next_until := NULL;
      END IF;
     END IF;
    ELSIF base_pts < 0 THEN
     decay := 1.0000;
     score_after := greatest(0.00, score_before + round(base_pts, 2));
     delta_pts := score_after - score_before;
     IF next_status <> 'expelled' THEN
      IF restrict_days > 0 THEN
       next_status := 'restricted';
       next_until := greatest(coalesce(next_until, now()), now() + make_interval(days => restrict_days));
      ELSIF score_after < 60 THEN
       next_status := 'restricted';
      END IF;
     END IF;
    ELSE
     score_after := score_before;
     delta_pts := 0.00;
    END IF;

    UPDATE account_credit
     SET score = score_after,
         status = next_status,
         restricted_until = next_until,
         updated_at = now()
     WHERE account_id = acct_id;

    INSERT INTO credit_ledger(
     account_id, case_id, role_context, event_code, label,
     base_points, decay_factor, delta, score_before, score_after,
     reason, evidence_ref, decided_by, idempotency_key, reversal_of
    ) VALUES(
     acct_id, case_key, role_ctx, ev_code, ev_label,
     round(base_pts, 2), decay, delta_pts, score_before, score_after,
     coalesce(opts->>'reason', ''), coalesce(opts->>'evidence_ref', ''), decider, idemp, rev_of
    ) RETURNING * INTO inserted_row;

    IF expel_flag THEN
     UPDATE broker SET status = 'suspended', review_note = coalesce(nullif(opts->>'reason', ''), '违反社区公约（发布虚假信息）清出平台'), updated_at = now()
      WHERE account_id = acct_id;
     UPDATE listing SET status = 'withdrawn', revision = revision + 1, updated_at = now()
      WHERE seller_id = acct_id AND status IN ('pending','published');
     UPDATE journey_grant SET ended_at = now(), end_reason = 'account_expelled'
      WHERE (client_id = acct_id OR broker_id = acct_id) AND ended_at IS NULL;
    END IF;

    RETURN jsonb_build_object(
     'applied', true,
     'ledger_id', inserted_row.id,
     'delta', delta_pts::double precision,
     'score_after', score_after::double precision,
     'summary', credit_summary_json(acct_id)
    );
   END $fn$
  $sql$, ns);

  EXECUTE format($sql$
   CREATE OR REPLACE FUNCTION %1$I.record_deal_regret(
    acct_id uuid,
    case_key uuid,
    role_ctx text,
    reason_text text,
    decider uuid,
    idemp_key text
   ) RETURNS jsonb
   LANGUAGE plpgsql SET search_path=pg_catalog,%1$I AS $fn$
   DECLARE
    r account_credit%%ROWTYPE;
    res jsonb;
   BEGIN
    INSERT INTO account_credit(account_id) VALUES(acct_id) ON CONFLICT DO NOTHING;
    SELECT * INTO r FROM account_credit WHERE account_id = acct_id FOR UPDATE;
    IF NOT r.regret_used THEN
     UPDATE account_credit
      SET regret_used = true, regret_used_at = now(), regret_case_id = case_key, updated_at = now()
      WHERE account_id = acct_id;
     res := apply_credit_event(
      acct_id,
      'deal_regret_first',
      '点击成交后单方毁约（消耗终身1次反悔机会）',
      -5.00,
      jsonb_build_object(
       'role_context', role_ctx,
       'case_id', case_key,
       'reason', coalesce(nullif(btrim(reason_text), ''), '点击成交后单方毁约，已消耗终身1次反悔机会并轻扣5分'),
       'decided_by', decider,
       'idempotency_key', idemp_key
      )
     );
     RETURN res || jsonb_build_object('regret_kind', 'first');
    ELSE
     res := apply_credit_event(
      acct_id,
      'deal_regret_repeat',
      '点击成交后再次毁约（第二次反悔无效）',
      -20.00,
      jsonb_build_object(
       'role_context', role_ctx,
       'case_id', case_key,
       'reason', coalesce(nullif(btrim(reason_text), ''), '终身反悔机会已用尽，第二次反悔无效，重扣20分并限权30天'),
       'decided_by', decider,
       'restrict_days', 30,
       'idempotency_key', idemp_key
      )
     );
     RETURN res || jsonb_build_object('regret_kind', 'repeat');
    END IF;
   END $fn$
  $sql$, ns);

  EXECUTE format($sql$
   CREATE OR REPLACE FUNCTION %1$I.case_participant_credits(c_id uuid, viewer uuid) RETURNS jsonb
   LANGUAGE plpgsql SET search_path=pg_catalog,%1$I AS $fn$
   DECLARE
    j journey%%ROWTYPE;
    items jsonb := '[]'::jsonb;
    b_sum jsonb;
    s_sum jsonb;
    br record;
    br_sum jsonb;
   BEGIN
    SELECT * INTO j FROM journey WHERE id = c_id;
    IF NOT FOUND THEN RETURN '[]'::jsonb; END IF;

    b_sum := credit_summary_json(j.buyer_id);
    items := items || jsonb_build_array(jsonb_build_object(
     'role', 'buyer',
     'label', '买家',
     'score', b_sum->'score',
     'score_text', b_sum->'score_text',
     'tier', b_sum->'tier',
     'tier_label', b_sum->'tier_label',
     'status', b_sum->'status',
     'is_self', j.buyer_id = viewer
    ));

    s_sum := credit_summary_json(j.seller_id);
    items := items || jsonb_build_array(jsonb_build_object(
     'role', 'seller',
     'label', '卖家',
     'score', s_sum->'score',
     'score_text', s_sum->'score_text',
     'tier', s_sum->'tier',
     'tier_label', s_sum->'tier_label',
     'status', s_sum->'status',
     'is_self', j.seller_id = viewer
    ));

    FOR br IN
     SELECT DISTINCT x.broker_id, coalesce(nullif(b.name, ''), '经纪人') AS broker_name
     FROM (
      SELECT g.broker_id FROM journey_grant g
       WHERE g.case_id = j.id AND g.ended_at IS NULL AND g.expires_at > now()
      UNION
      SELECT (j.data->'handling_buyer'->>'broker')::uuid
       WHERE nullif(j.data->'handling_buyer'->>'broker', '') IS NOT NULL
      UNION
      SELECT (j.data->'handling_seller'->>'broker')::uuid
       WHERE nullif(j.data->'handling_seller'->>'broker', '') IS NOT NULL
     ) x
     LEFT JOIN broker b ON b.account_id = x.broker_id
     WHERE x.broker_id IS NOT NULL
    LOOP
     br_sum := credit_summary_json(br.broker_id);
     items := items || jsonb_build_array(jsonb_build_object(
      'role', 'broker',
      'label', '经纪人·' || br.broker_name,
      'score', br_sum->'score',
      'score_text', br_sum->'score_text',
      'tier', br_sum->'tier',
      'tier_label', br_sum->'tier_label',
      'status', br_sum->'status',
      'is_self', br.broker_id = viewer
     ));
    END LOOP;

    RETURN items;
   END $fn$
  $sql$, ns);

  EXECUTE format($sql$
   CREATE OR REPLACE FUNCTION %1$I.enrich_case_credit(case_json jsonb, viewer uuid) RETURNS jsonb
   LANGUAGE plpgsql SET search_path=pg_catalog,%1$I AS $fn$
   DECLARE
    cid uuid;
    consensus text;
    due text;
   BEGIN
    IF case_json IS NULL OR jsonb_typeof(case_json) <> 'object' OR nullif(case_json->>'id', '') IS NULL THEN
     RETURN case_json;
    END IF;
    cid := (case_json->>'id')::uuid;
    consensus := nullif(case_json->'data'->>'consensus_at', '');
    due := coalesce(
     nullif(case_json->'data'->>'payment_due_at', ''),
     CASE WHEN consensus IS NOT NULL THEN to_char((consensus::timestamptz + interval '3 days') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') ELSE NULL END
    );
    RETURN case_json || jsonb_build_object(
     'participant_credits', case_participant_credits(cid, viewer),
     'payment_due_at', due
    );
   END $fn$
  $sql$, ns);
 END LOOP;
END $m28_schemas$;

-- Resolve master account (schema + account_id) for any soulmate owner_key.
CREATE FUNCTION soulmate_web.credit_actor(owner_key text) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 ns text;
 actor uuid;
 isolated boolean;
BEGIN
 IF EXISTS(SELECT 1 FROM review_member WHERE owner_id = owner_key) THEN
  ns := 'anjia_workbench';
  actor := soulmate_web.review_principal(owner_key);
  isolated := true;
 ELSE
  ns := 'anjia';
  actor := soulmate_web.principal(owner_key);
  isolated := false;
 END IF;
 RETURN jsonb_build_object('schema', ns, 'actor', actor, 'isolated', isolated);
END $fn$;

CREATE FUNCTION soulmate_web.credit_summary_for_owner(owner_key text) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 ctx jsonb := soulmate_web.credit_actor(owner_key);
 res jsonb;
BEGIN
 EXECUTE format('SELECT %1$I.credit_summary_json($1)', ctx->>'schema') INTO res USING (ctx->>'actor')::uuid;
 RETURN res;
END $fn$;

CREATE FUNCTION soulmate_web.credit_profile(owner_key text) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 ctx jsonb := soulmate_web.credit_actor(owner_key);
 ns text := ctx->>'schema';
 actor uuid := (ctx->>'actor')::uuid;
 summary jsonb;
 ledger jsonb;
 quiz_ok boolean := false;
BEGIN
 EXECUTE format('SELECT %1$I.credit_summary_json($1)', ns) INTO summary USING actor;
 EXECUTE format($sql$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
   'id', l.id,
   'account_id', l.account_id,
   'case_id', l.case_id,
   'role_context', l.role_context,
   'event_code', l.event_code,
   'label', l.label,
   'base_points', l.base_points::double precision,
   'decay_factor', l.decay_factor::double precision,
   'delta', l.delta::double precision,
   'score_before', l.score_before::double precision,
   'score_after', l.score_after::double precision,
   'reason', l.reason,
   'evidence_ref', l.evidence_ref,
   'appeal_status', l.appeal_status,
   'appeal_reason', l.appeal_reason,
   'reversal_of', l.reversal_of,
   'created_at', l.created_at
  ) ORDER BY l.created_at DESC), '[]'::jsonb)
  FROM (SELECT * FROM %1$I.credit_ledger WHERE account_id = $1 ORDER BY created_at DESC LIMIT 50) l
 $sql$, ns) INTO ledger USING actor;

 IF (summary->>'status') <> 'expelled' AND (summary->>'score')::numeric < 75 THEN
  EXECUTE format($sql$
   SELECT NOT EXISTS(
    SELECT 1 FROM %1$I.credit_ledger
    WHERE account_id = $1 AND event_code = 'charter_quiz_repair' AND created_at > now() - interval '365 days'
   )
  $sql$, ns) INTO quiz_ok USING actor;
 END IF;

 RETURN jsonb_build_object(
  'summary', summary,
  'ledger', ledger,
  'quiz_eligible', quiz_ok
 );
END $fn$;

CREATE FUNCTION soulmate_web.accept_charter(owner_key text, arg jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 ctx jsonb := soulmate_web.credit_actor(owner_key);
 ns text := ctx->>'schema';
 actor uuid := (ctx->>'actor')::uuid;
 ver text := coalesce(nullif(btrim(arg->>'version'), ''), 'v1');
 res jsonb;
BEGIN
 EXECUTE format('SELECT %1$I.ensure_account_credit($1)', ns) USING actor;
 EXECUTE format($sql$
  UPDATE %1$I.account_credit
   SET charter_version = $2,
       charter_accepted_at = coalesce(charter_accepted_at, now()),
       updated_at = now()
   WHERE account_id = $1
 $sql$, ns) USING actor, ver;
 EXECUTE format('SELECT %1$I.credit_summary_json($1)', ns) INTO res USING actor;
 RETURN jsonb_build_object('credit', res);
END $fn$;

CREATE FUNCTION soulmate_web.submit_credit_appeal(owner_key text, arg jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 ctx jsonb := soulmate_web.credit_actor(owner_key);
 ns text := ctx->>'schema';
 actor uuid := (ctx->>'actor')::uuid;
 lid uuid := (arg->>'ledgerId')::uuid;
 reason_text text := btrim(coalesce(arg->>'reason', ''));
 found_count integer;
BEGIN
 IF reason_text = '' OR length(reason_text) > 500 THEN
  RAISE EXCEPTION '请填写 500 字以内的申诉理由。';
 END IF;
 EXECUTE format($sql$
  UPDATE %1$I.credit_ledger
   SET appeal_status = 'pending', appeal_reason = $3
   WHERE id = $1 AND account_id = $2 AND delta < 0 AND appeal_status = 'none'
     AND created_at >= now() - interval '7 days'
 $sql$, ns) USING lid, actor, reason_text;
 GET DIAGNOSTICS found_count = ROW_COUNT;
 IF found_count = 0 THEN
  RAISE EXCEPTION '该扣分记录不可申诉（可能已超 7 天申诉期或已提交过申诉）。';
 END IF;
 RETURN soulmate_web.credit_profile(owner_key);
END $fn$;

CREATE FUNCTION soulmate_web.complete_charter_quiz(owner_key text, request_key uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 ctx jsonb := soulmate_web.credit_actor(owner_key);
 ns text := ctx->>'schema';
 actor uuid := (ctx->>'actor')::uuid;
 cur_summary jsonb;
 already boolean;
BEGIN
 EXECUTE format('SELECT %1$I.credit_summary_json($1)', ns) INTO cur_summary USING actor;
 IF (cur_summary->>'status') = 'expelled' THEN
  RAISE EXCEPTION '已清出账号无法参与公约学习修复。';
 END IF;
 IF (cur_summary->>'score')::numeric >= 75 THEN
  RAISE EXCEPTION '当前信用分已达到 75 分及以上，无需学习修复。';
 END IF;
 EXECUTE format($sql$
  SELECT EXISTS(
   SELECT 1 FROM %1$I.credit_ledger
   WHERE account_id = $1 AND event_code = 'charter_quiz_repair' AND created_at > now() - interval '365 days'
  )
 $sql$, ns) INTO already USING actor;
 IF already THEN
  RAISE EXCEPTION '每 365 天最多完成一次社区公约学习修复。';
 END IF;
 EXECUTE format(
  'SELECT %1$I.apply_credit_event($1, ''charter_quiz_repair'', ''完成社区公约学习测验（低分修复）'', 3.00, $2)',
  ns
 ) USING actor, jsonb_build_object(
  'role_context', 'general',
  'cap', 75.00,
  'reason', '完成安家社区公约守约学习测验，信用分回升（封顶 75 分）',
  'idempotency_key', 'quiz:' || actor::text || ':' || to_char(now() AT TIME ZONE 'UTC', 'YYYY')
 );
 RETURN soulmate_web.credit_profile(owner_key);
END $fn$;

CREATE FUNCTION soulmate_web.credit_guard(owner_key text, channel text, action text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 ctx jsonb := soulmate_web.credit_actor(owner_key);
 ns text := ctx->>'schema';
 actor uuid := (ctx->>'actor')::uuid;
 s jsonb;
 st text;
BEGIN
 EXECUTE format('SELECT %1$I.credit_summary_json($1)', ns) INTO s USING actor;
 st := s->>'status';
 IF st = 'expelled' THEN
  RAISE EXCEPTION '你的账号因违反《安家社区公约》已被清出平台，无法执行此操作。';
 END IF;
 IF st = 'restricted' AND (
  (channel = 'business' AND action IN ('publish','applyBroker','offer','confirm')) OR
  (channel = 'journey' AND action IN ('draftSubmit','open','delegate','terms','termsConfirm','message','book'))
 ) THEN
  RAISE EXCEPTION '当前信用分受限（%），暂时无法发起新发布、新对接或新成交；请前往「我的信用分」查看明细或申诉。', s->>'score_text';
 END IF;
END $fn$;

CREATE FUNCTION soulmate_web.credit_enrich_cases(owner_key text, cases jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 ctx jsonb := soulmate_web.credit_actor(owner_key);
 ns text := ctx->>'schema';
 actor uuid := (ctx->>'actor')::uuid;
 res jsonb;
BEGIN
 IF cases IS NULL OR jsonb_typeof(cases) <> 'array' OR jsonb_array_length(cases) = 0 THEN
  RETURN coalesce(cases, '[]'::jsonb);
 END IF;
 EXECUTE format($sql$
  SELECT coalesce(jsonb_agg(%1$I.enrich_case_credit(elem, $2)), '[]'::jsonb)
  FROM jsonb_array_elements($1) elem
 $sql$, ns) INTO res USING cases, actor;
 RETURN res;
END $fn$;

CREATE FUNCTION soulmate_web.credit_after_journey(owner_key text, action text, arg jsonb, result jsonb, request_key uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 ctx jsonb := soulmate_web.credit_actor(owner_key);
 ns text := ctx->>'schema';
 actor uuid := (ctx->>'actor')::uuid;
 cid uuid;
 b_id uuid;
 s_id uuid;
 j_status text;
 j_data jsonb;
 br record;
 regret_res jsonb;
 enriched jsonb := result;
BEGIN
 IF result IS NULL OR jsonb_typeof(result) <> 'object' OR nullif(result->>'id', '') IS NULL THEN
  RETURN result;
 END IF;
 cid := (result->>'id')::uuid;
 EXECUTE format('SELECT buyer_id, seller_id, status, data FROM %1$I.journey WHERE id = $1', ns)
  INTO b_id, s_id, j_status, j_data USING cid;
 IF b_id IS NULL THEN RETURN result; END IF;

 -- 1. When both sides confirm terms (consensus), stamp explicit 3-day platform payment deadline.
 IF action = 'termsConfirm' AND j_status = 'consensus' AND nullif(j_data->>'consensus_at', '') IS NOT NULL AND nullif(j_data->>'payment_due_at', '') IS NULL THEN
  EXECUTE format($sql$
   UPDATE %1$I.journey
    SET data = data || jsonb_build_object('payment_due_at', to_char(((data->>'consensus_at')::timestamptz + interval '3 days') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
    WHERE id = $1
  $sql$, ns) USING cid;
 END IF;

 -- 2. Offline appointment completed by both buyer & seller -> lightweight reward (+1.5 base, capped at 88).
 IF action = 'visit' AND coalesce(j_data->>'visit_buyer', '') <> '' AND coalesce(j_data->>'visit_seller', '') <> '' THEN
  EXECUTE format('SELECT %1$I.apply_credit_event($1, ''appointment_completed'', ''线下预约准时履约'', 1.50, $2)', ns)
   USING b_id, jsonb_build_object('role_context', 'buyer', 'case_id', cid, 'cap', 88.00, 'reason', '买卖双方均已确认完成线下看房', 'idempotency_key', 'visit:' || cid::text || ':' || b_id::text);
  EXECUTE format('SELECT %1$I.apply_credit_event($1, ''appointment_completed'', ''线下预约准时履约'', 1.50, $2)', ns)
   USING s_id, jsonb_build_object('role_context', 'seller', 'case_id', cid, 'cap', 88.00, 'reason', '买卖双方均已确认完成线下看房', 'idempotency_key', 'visit:' || cid::text || ':' || s_id::text);
 END IF;

 -- 3. Deal completed ('sold') -> verified deal reward (+6.0 base, diminishing toward 100) for buyer, seller & participating brokers.
 IF action = 'sold' AND j_status = 'completed' THEN
  EXECUTE format('SELECT %1$I.apply_credit_event($1, ''deal_completed'', ''合规完成房屋交易'', 6.00, $2)', ns)
   USING b_id, jsonb_build_object('role_context', 'buyer', 'case_id', cid, 'cap', 100.00, 'reason', '完成核验交割与平台履约', 'idempotency_key', 'deal:' || cid::text || ':' || b_id::text);
  EXECUTE format('SELECT %1$I.apply_credit_event($1, ''deal_completed'', ''合规完成房屋交易'', 6.00, $2)', ns)
   USING s_id, jsonb_build_object('role_context', 'seller', 'case_id', cid, 'cap', 100.00, 'reason', '完成核验交割与平台履约', 'idempotency_key', 'deal:' || cid::text || ':' || s_id::text);
  FOR br IN EXECUTE format($sql$
   SELECT DISTINCT x.broker_id FROM (
    SELECT g.broker_id FROM %1$I.journey_grant g WHERE g.case_id = $1 AND g.end_reason = 'completed'
    UNION
    SELECT (j.data->'handling_buyer'->>'broker')::uuid FROM %1$I.journey j WHERE j.id = $1 AND nullif(j.data->'handling_buyer'->>'broker','') IS NOT NULL AND j.data->'handling_buyer'->>'status' = 'completed'
    UNION
    SELECT (j.data->'handling_seller'->>'broker')::uuid FROM %1$I.journey j WHERE j.id = $1 AND nullif(j.data->'handling_seller'->>'broker','') IS NOT NULL AND j.data->'handling_seller'->>'status' = 'completed'
   ) x WHERE x.broker_id IS NOT NULL
  $sql$, ns) USING cid
  LOOP
   EXECUTE format('SELECT %1$I.apply_credit_event($1, ''deal_completed'', ''合规促成房屋交易'', 6.00, $2)', ns)
    USING br.broker_id, jsonb_build_object('role_context', 'broker', 'case_id', cid, 'cap', 100.00, 'reason', '受托协助完成核验交割', 'idempotency_key', 'deal:' || cid::text || ':' || br.broker_id::text);
  END LOOP;
 END IF;

 -- 4. Post-deal unilateral withdrawal ('close' after consensus_at) -> lifetime 1-time regret (-5) or 2nd+ invalid (-20 + 30d restrict).
 IF action = 'close' AND nullif(j_data->>'consensus_at', '') IS NOT NULL AND coalesce(arg->'data'->>'mutual_release', 'false') <> 'true' THEN
  EXECUTE format('SELECT %1$I.record_deal_regret($1, $2, $3, $4, $5, $6)', ns)
   INTO regret_res
   USING actor, cid,
    CASE WHEN actor = b_id THEN 'buyer' WHEN actor = s_id THEN 'seller' ELSE 'general' END,
    coalesce(arg->'data'->>'reason', ''),
    actor,
    'regret:' || cid::text || ':' || actor::text;
  EXECUTE format($sql$
   UPDATE %1$I.journey
    SET data = data || jsonb_build_object(
     'credit_status', CASE WHEN $2 = 'first' THEN 'regret_first_deducted' ELSE 'regret_repeat_penalized' END,
     'regret_actor', $3::text
    )
    WHERE id = $1
  $sql$, ns) USING cid, regret_res->>'regret_kind', actor;
 END IF;

 EXECUTE format('SELECT %1$I.enrich_case_credit($1, $2)', ns) INTO enriched USING result, actor;
 RETURN enriched;
END $fn$;

-- Extend ops_home with credit accounts & pending appeals.
CREATE OR REPLACE FUNCTION soulmate_web.ops_home(owner_key text, arg jsonb DEFAULT '{}') RETURNS jsonb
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
 credits jsonb;
 appeals jsonb;
 restricted_cnt integer := 0;
 expelled_cnt integer := 0;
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
  SELECT coalesce(jsonb_agg(anjia_workbench.enrich_case_credit(anjia_workbench.journey_snapshot(j, actor), actor) ORDER BY j.updated_at DESC), '[]'::jsonb)
   INTO cases
   FROM anjia_workbench.journey j
   WHERE soulmate_web.review_party(owner_key, j.buyer_id) AND soulmate_web.review_party(owner_key, j.seller_id);
 ELSE
  cases := '[]'::jsonb;
 END IF;

 EXECUTE format($sql$
  SELECT coalesce(jsonb_agg(item ORDER BY
   CASE item->>'status' WHEN 'expelled' THEN 0 WHEN 'restricted' THEN 1 ELSE 2 END,
   (item->>'score')::numeric ASC,
   item->>'updated_at' DESC
  ), '[]'::jsonb)
  FROM (
   SELECT jsonb_build_object(
    'account_id', a.id,
    'owner_hint', coalesce(nullif(b.name, ''), right(a.open_id, 12)),
    'roles', array_remove(ARRAY[
     CASE WHEN EXISTS(SELECT 1 FROM %1$I.demand d WHERE d.owner_id = a.id) THEN '买家' END,
     CASE WHEN EXISTS(SELECT 1 FROM %1$I.listing l WHERE l.seller_id = a.id) THEN '卖家' END,
     CASE WHEN b.account_id IS NOT NULL THEN '经纪人' END
    ], NULL),
    'score', coalesce(c.score, 80.00)::double precision,
    'score_text', %1$I.credit_format_score(coalesce(c.score, 80.00)),
    'tier_label', %1$I.credit_tier_info(coalesce(c.score, 80.00), coalesce(c.status, 'active'))->>'label',
    'status', coalesce(c.status, 'active'),
    'restricted_until', c.restricted_until,
    'regret_used', coalesce(c.regret_used, false),
    'charter_accepted', coalesce(c.charter_version, '') <> '',
    'violation_count', (SELECT count(*) FROM %1$I.credit_ledger cl WHERE cl.account_id = a.id AND cl.delta < 0 AND cl.appeal_status <> 'approved'),
    'updated_at', coalesce(c.updated_at, b.updated_at, now())
   ) AS item
   FROM %1$I.account a
   LEFT JOIN %1$I.account_credit c ON c.account_id = a.id
   LEFT JOIN %1$I.broker b ON b.account_id = a.id
   WHERE NOT EXISTS(SELECT 1 FROM %1$I.operator op WHERE op.account_id = a.id)
     AND ($1 = false OR soulmate_web.review_party($2, a.id))
   LIMIT 100
  ) q
 $sql$, ns) INTO credits USING isolated, owner_key;

 EXECUTE format($sql$
  SELECT count(*) FILTER (WHERE status = 'restricted'), count(*) FILTER (WHERE status = 'expelled')
  FROM %1$I.account_credit c
  WHERE ($1 = false OR soulmate_web.review_party($2, c.account_id))
 $sql$, ns) INTO restricted_cnt, expelled_cnt USING isolated, owner_key;

 EXECUTE format($sql$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
   'id', l.id,
   'account_id', l.account_id,
   'owner_hint', coalesce(nullif(b.name, ''), right(a.open_id, 12)),
   'event_code', l.event_code,
   'label', l.label,
   'delta', l.delta::double precision,
   'score_after', l.score_after::double precision,
   'reason', l.reason,
   'appeal_reason', l.appeal_reason,
   'created_at', l.created_at
  ) ORDER BY l.created_at DESC), '[]'::jsonb)
  FROM %1$I.credit_ledger l
  JOIN %1$I.account a ON a.id = l.account_id
  LEFT JOIN %1$I.broker b ON b.account_id = l.account_id
  WHERE l.appeal_status = 'pending'
    AND ($1 = false OR soulmate_web.review_party($2, l.account_id))
 $sql$, ns) INTO appeals USING isolated, owner_key;

 RETURN jsonb_build_object(
  'mode', ctx->>'mode',
  'stats', stats || jsonb_build_object(
   'pendingListings', jsonb_array_length(listings),
   'activeCases', jsonb_array_length(cases),
   'restrictedAccounts', coalesce(restricted_cnt, 0),
   'expelledAccounts', coalesce(expelled_cnt, 0),
   'pendingAppeals', jsonb_array_length(appeals)
  ),
  'brokers', brokers,
  'listings', listings,
  'cases', cases,
  'credits', credits,
  'appeals', appeals
 );
END $fn$;

-- Extend ops_operate with creditAdjust and creditAppealReview.
CREATE OR REPLACE FUNCTION soulmate_web.ops_operate(owner_key text, action text, input jsonb, request_key uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 ctx jsonb := soulmate_web.ops_context(owner_key);
 ns text := ctx->>'schema';
 actor uuid := (ctx->>'actor')::uuid;
 isolated boolean := (ctx->>'mode') = 'isolated';
 result jsonb;
 target_id uuid;
 ev_code text;
 ev_label text;
 base_pts numeric;
 expel_flag boolean := false;
 restrict_days integer := 0;
 reason_text text;
 lid uuid;
 orig_acct uuid;
 orig_delta numeric;
 orig_code text;
 orig_label text;
 orig_status text;
 approve_flag boolean;
BEGIN
 IF (ctx->>'allowed') IS DISTINCT FROM 'true' THEN
  RAISE EXCEPTION '仅运营人员可以执行审核操作。';
 END IF;

 IF action = 'creditAdjust' THEN
  target_id := (input->>'accountId')::uuid;
  IF isolated AND NOT soulmate_web.review_party(owner_key, target_id) THEN
   RAISE EXCEPTION '目标账号不属于本轮联调。';
  END IF;
  ev_code := btrim(coalesce(input->>'eventCode', ''));
  reason_text := btrim(coalesce(input->>'reason', ''));
  IF reason_text = '' THEN RAISE EXCEPTION '请填写信用调整或违规裁定说明。'; END IF;
  CASE ev_code
   WHEN 'fake_info_expel' THEN ev_label := '发布虚假信息（清出平台）'; base_pts := -100.00; expel_flag := true;
   WHEN 'deal_regret_repeat' THEN ev_label := '点击成交后再次毁约（第二次反悔无效）'; base_pts := -20.00; restrict_days := 30;
   WHEN 'payment_overdue' THEN ev_label := '跳单或成交后超3天未付平台费'; base_pts := -15.00; restrict_days := 30;
   WHEN 'chat_misconduct' THEN ev_label := '对话失信/无故爽约/引导站外'; base_pts := -8.00;
   WHEN 'info_inaccurate' THEN ev_label := '信息失准未及时更新'; base_pts := -3.00;
   WHEN 'verified_listing_contribution' THEN ev_label := '突出贡献：高质量核验房源资料'; base_pts := 3.00;
   WHEN 'valid_report_contribution' THEN ev_label := '突出贡献：有效举报虚假或违规'; base_pts := 3.00;
   WHEN 'broker_dual_praise' THEN ev_label := '突出贡献：促成复杂成交获双方好评'; base_pts := 2.50;
   ELSE RAISE EXCEPTION '不支持的信用事件类型。';
  END CASE;
  EXECUTE format('SELECT %1$I.apply_credit_event($1, $2, $3, $4, $5)', ns)
   INTO result
   USING target_id, ev_code, ev_label, base_pts, jsonb_build_object(
    'role_context', coalesce(nullif(input->>'roleContext', ''), 'general'),
    'case_id', nullif(input->>'caseId', ''),
    'reason', reason_text,
    'decided_by', actor,
    'expel', expel_flag,
    'restrict_days', restrict_days,
    'cap', 100.00,
    'idempotency_key', 'ops:' || coalesce(request_key::text, gen_random_uuid()::text)
   );
  RETURN result;
 END IF;

 IF action = 'creditAppealReview' THEN
  lid := (input->>'ledgerId')::uuid;
  approve_flag := coalesce(input->>'approve', 'false') = 'true';
  reason_text := btrim(coalesce(input->>'reason', ''));
  IF NOT approve_flag AND reason_text = '' THEN
   RAISE EXCEPTION '驳回申诉时请填写原因。';
  END IF;
  EXECUTE format($sql$
   SELECT l.account_id, l.delta, l.event_code, l.label, l.appeal_status
   FROM %1$I.credit_ledger l WHERE l.id = $1 FOR UPDATE
  $sql$, ns) INTO orig_acct, orig_delta, orig_code, orig_label, orig_status USING lid;
  IF orig_acct IS NULL THEN RAISE EXCEPTION '未找到对应的信用申诉记录。'; END IF;
  IF orig_status <> 'pending' THEN RAISE EXCEPTION '该申诉已被处理。'; END IF;
  IF isolated AND NOT soulmate_web.review_party(owner_key, orig_acct) THEN
   RAISE EXCEPTION '申诉记录不属于本轮联调。';
  END IF;
  EXECUTE format($sql$
   UPDATE %1$I.credit_ledger
    SET appeal_status = $2, appeal_reviewed_by = $3, appeal_reviewed_at = now()
    WHERE id = $1
  $sql$, ns) USING lid, CASE WHEN approve_flag THEN 'approved' ELSE 'rejected' END, actor;

  IF approve_flag AND orig_delta < 0 THEN
   IF orig_code = 'deal_regret_first' THEN
    EXECUTE format('UPDATE %1$I.account_credit SET regret_used = false, regret_used_at = NULL, regret_case_id = NULL WHERE account_id = $1', ns) USING orig_acct;
   END IF;
   EXECUTE format('SELECT %1$I.apply_credit_event($1, ''appeal_reversal'', $2, $3, $4)', ns)
    INTO result
    USING orig_acct,
     '申诉通过撤销：' || orig_label,
     abs(orig_delta),
     jsonb_build_object(
      'role_context', 'general',
      'reason', coalesce(nullif(reason_text, ''), '运营复核通过申诉，已恢复对应信用分与权限'),
      'decided_by', actor,
      'reversal_of', lid,
      'idempotency_key', 'appeal-rev:' || lid::text
     );
   RETURN result;
  END IF;
  EXECUTE format('SELECT %1$I.credit_summary_json($1)', ns) INTO result USING orig_acct;
  RETURN jsonb_build_object('applied', false, 'decision', 'rejected', 'summary', result);
 END IF;

 IF isolated THEN
  result := soulmate_web.review_ops(owner_key, action, input, request_key);
  IF action = 'reviewBroker' THEN
   PERFORM soulmate_web.notify_broker_review('anjia_workbench', (input->>'id')::uuid, input);
  END IF;
  RETURN result;
 END IF;
 IF action NOT IN ('reviewBroker', 'reviewListing') THEN
  RAISE EXCEPTION '正式运营后台仅开放资质、房源与信用审核操作。';
 END IF;
 result := public.anjia_business('soulmate-web', 'user:'||owner_key, action, input, request_key);
 IF result ? '_business_error' THEN RAISE EXCEPTION '%', result->>'_business_error'; END IF;
 IF action = 'reviewBroker' THEN
  PERFORM soulmate_web.notify_broker_review('anjia', (input->>'id')::uuid, input);
 END IF;
 RETURN result;
END $fn$;

-- Wrap public.soulmate_web_call to expose credit RPCs, guard restricted/expelled accounts,
-- trigger automatic credit events, and enrich bootstrap/state/journey responses.
ALTER FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) RENAME TO soulmate_web_call_before_credit;
CREATE FUNCTION public.soulmate_web_call(owner_key text, op text, arg jsonb DEFAULT '{}', request_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 answer jsonb;
 credit_sum jsonb;
 enriched_case jsonb;
BEGIN
 IF owner_key IS NULL OR length(owner_key) < 3 OR length(owner_key) > 200 THEN RAISE EXCEPTION '请先登录。'; END IF;

 IF op = 'creditProfile' THEN
  INSERT INTO soulmate_web.account(owner_id) VALUES(owner_key) ON CONFLICT DO NOTHING;
  RETURN soulmate_web.credit_profile(owner_key);
 ELSIF op = 'acceptCharter' THEN
  INSERT INTO soulmate_web.account(owner_id) VALUES(owner_key) ON CONFLICT DO NOTHING;
  RETURN soulmate_web.accept_charter(owner_key, arg);
 ELSIF op = 'submitCreditAppeal' THEN
  INSERT INTO soulmate_web.account(owner_id) VALUES(owner_key) ON CONFLICT DO NOTHING;
  RETURN soulmate_web.submit_credit_appeal(owner_key, arg);
 ELSIF op = 'completeCharterQuiz' THEN
  INSERT INTO soulmate_web.account(owner_id) VALUES(owner_key) ON CONFLICT DO NOTHING;
  RETURN soulmate_web.complete_charter_quiz(owner_key, request_key);
 END IF;

 IF op = 'business' THEN
  PERFORM soulmate_web.credit_guard(owner_key, arg->>'channel', arg->>'action');
 END IF;

 answer := public.soulmate_web_call_before_credit(owner_key, op, arg, request_key);
 IF answer ? '_soulmate_error' THEN RAISE EXCEPTION '%', answer->>'_soulmate_error'; END IF;

 IF op = 'business' AND arg->>'channel' = 'journey' AND answer ? 'result' THEN
  enriched_case := soulmate_web.credit_after_journey(owner_key, arg->>'action', arg->'input', answer->'result', request_key);
  answer := jsonb_set(answer, '{result}', enriched_case);
  IF answer ? 'state' THEN
   IF answer->'state'->'journeys' ? 'cases' THEN
    answer := jsonb_set(answer, '{state,journeys,cases}', soulmate_web.credit_enrich_cases(owner_key, answer->'state'->'journeys'->'cases'));
   END IF;
   answer := jsonb_set(answer, '{state,credit}', soulmate_web.credit_summary_for_owner(owner_key));
  END IF;
 ELSIF op = 'businessRead' AND arg->>'channel' = 'journey' AND arg->>'action' = 'home' AND answer->'result' ? 'cases' THEN
  answer := jsonb_set(answer, '{result,cases}', soulmate_web.credit_enrich_cases(owner_key, answer->'result'->'cases'));
 ELSIF op = 'bootstrap' THEN
  credit_sum := soulmate_web.credit_summary_for_owner(owner_key);
  answer := answer || jsonb_build_object('credit', credit_sum);
 ELSIF op IN ('state', 'createAssistant') THEN
  credit_sum := soulmate_web.credit_summary_for_owner(owner_key);
  answer := answer || jsonb_build_object('credit', credit_sum);
  IF answer->'journeys' ? 'cases' THEN
   answer := jsonb_set(answer, '{journeys,cases}', soulmate_web.credit_enrich_cases(owner_key, answer->'journeys'->'cases'));
  END IF;
 ELSIF op = 'reviewOpsHome' AND answer ? 'cases' THEN
  answer := jsonb_set(answer, '{cases}', soulmate_web.credit_enrich_cases(owner_key, answer->'cases'));
 END IF;

 RETURN answer;
EXCEPTION WHEN SQLSTATE 'P0001' THEN RETURN jsonb_build_object('_soulmate_error', SQLERRM);
END $fn$;

REVOKE ALL ON FUNCTION
 soulmate_web.credit_actor(text),
 soulmate_web.credit_summary_for_owner(text),
 soulmate_web.credit_profile(text),
 soulmate_web.accept_charter(text,jsonb),
 soulmate_web.submit_credit_appeal(text,jsonb),
 soulmate_web.complete_charter_quiz(text,uuid),
 soulmate_web.credit_guard(text,text,text),
 soulmate_web.credit_enrich_cases(text,jsonb),
 soulmate_web.credit_after_journey(text,text,jsonb,jsonb,uuid),
 public.soulmate_web_call_before_credit(text,text,jsonb,uuid),
 public.soulmate_web_call(text,text,jsonb,uuid)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) TO service_role;
COMMIT;
