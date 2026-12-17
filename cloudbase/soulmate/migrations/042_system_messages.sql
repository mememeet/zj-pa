BEGIN;
-- Persistent system message inbox bound to master account (anjia.account / anjia_workbench.account).
-- Automatically pushes structured system notifications in the same transaction for every credit gain,
-- deduction, regret usage, restriction, fake-info expulsion, and appeal decision.

DO $m29_schemas$
DECLARE ns text;
BEGIN
 FOREACH ns IN ARRAY ARRAY['anjia','anjia_workbench'] LOOP
  IF to_regclass(ns||'.account_credit') IS NULL THEN CONTINUE; END IF;

  EXECUTE format($sql$
   CREATE TABLE IF NOT EXISTS %1$I.system_message (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id uuid NOT NULL REFERENCES %1$I.account(id),
    category text NOT NULL DEFAULT 'credit' CHECK (category IN ('credit','charter','trade','review')),
    severity text NOT NULL DEFAULT 'info' CHECK (severity IN ('positive','info','warning','danger')),
    title text NOT NULL,
    body text NOT NULL,
    event_code text NOT NULL DEFAULT '',
    ledger_id uuid REFERENCES %1$I.credit_ledger(id),
    case_id uuid REFERENCES %1$I.journey(id),
    meta jsonb NOT NULL DEFAULT '{}'::jsonb,
    read_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
   )
  $sql$, ns);

  EXECUTE format('CREATE INDEX IF NOT EXISTS system_message_account_recent ON %1$I.system_message(account_id, created_at DESC)', ns);
  EXECUTE format('CREATE INDEX IF NOT EXISTS system_message_account_unread ON %1$I.system_message(account_id) WHERE read_at IS NULL', ns);

  EXECUTE format($sql$
   CREATE OR REPLACE FUNCTION %1$I.system_message_json(m %1$I.system_message) RETURNS jsonb
   LANGUAGE sql STABLE SET search_path=pg_catalog AS $fn$
    SELECT jsonb_build_object(
     'id', m.id,
     'account_id', m.account_id,
     'category', m.category,
     'severity', m.severity,
     'title', m.title,
     'body', m.body,
     'event_code', m.event_code,
     'ledger_id', m.ledger_id,
     'case_id', m.case_id,
     'meta', m.meta,
     'read_at', m.read_at,
     'created_at', m.created_at
    )
   $fn$
  $sql$, ns);

  EXECUTE format($sql$
   CREATE OR REPLACE FUNCTION %1$I.on_credit_ledger_insert() RETURNS trigger
   LANGUAGE plpgsql SET search_path=pg_catalog,%1$I AS $fn$
   DECLARE
    acct account_credit%%ROWTYPE;
    before_txt text := credit_format_score(NEW.score_before);
    after_txt text := credit_format_score(NEW.score_after);
    tier_lbl text;
    delta_txt text := CASE
     WHEN NEW.delta >= 0 THEN '+' || regexp_replace(to_char(round(NEW.delta, 2), 'FM990.00'), '\.?0+$', '')
     ELSE regexp_replace(to_char(round(NEW.delta, 2), 'FM990.00'), '\.?0+$', '')
    END;
    sev text;
    msg_title text;
    msg_body text;
    reason_line text := CASE WHEN rtrim(btrim(coalesce(NEW.reason, '')), '。.') <> '' THEN '原因：' || rtrim(btrim(NEW.reason), '。.') || '。' ELSE '' END;
   BEGIN
    SELECT * INTO acct FROM account_credit WHERE account_id = NEW.account_id;
    tier_lbl := credit_tier_info(NEW.score_after, coalesce(acct.status, 'active'))->>'label';

    IF NEW.event_code = 'fake_info_expel' THEN
     sev := 'danger';
     msg_title := '【账号清出通知】发布虚假信息，信用分已清零';
     msg_body := '因核实故意发布虚假信息违反《安家社区公约》，你的主账号信用分已由 ' || before_txt || ' 降至 0分，并已被清出平台（全角色发布、接单与三方沟通已停用）。' || reason_line || '如认为存在误判，请在 7 日内前往「我的信用分」提交申诉。';
    ELSIF NEW.event_code = 'deal_regret_repeat' THEN
     sev := 'danger';
     msg_title := '【信用重罚通知】成交后再次毁约（' || delta_txt || '分，限权 30 天）';
     msg_body := '因主账号终身 1 次反悔机会已用尽，本次点击成交后的单方毁约属于第二次反悔无效，已扣减 20 分（' || before_txt || ' → ' || after_txt || '），并限制发起新发布、新对接与新成交 30 天。' || reason_line || '如有异议可在 7 日内发起申诉。';
    ELSIF NEW.event_code = 'deal_regret_first' THEN
     sev := 'warning';
     msg_title := '【信用扣分通知】已消耗终身 1 次反悔机会（' || delta_txt || '分）';
     msg_body := '你在点击成交后发起单方毁约，已消耗主账号终身唯一 1 次反悔机会，并轻扣 5 分（' || before_txt || ' → ' || after_txt || '，当前：' || tier_lbl || '）。' || reason_line || '请注意：后续若再次成交后单方毁约，将重扣 20 分并限权 30 天。';
    ELSIF NEW.event_code = 'appeal_reversal' THEN
     sev := 'positive';
     msg_title := '【申诉通过通知】信用分已恢复（' || delta_txt || '分）';
     msg_body := '你的信用申诉已通过运营复核，已撤销原扣分记录，信用分由 ' || before_txt || ' 恢复至 ' || after_txt || '（当前：' || tier_lbl || '）。' || reason_line;
    ELSIF NEW.delta < 0 THEN
     sev := CASE WHEN coalesce(acct.status, 'active') IN ('restricted','expelled') THEN 'danger' ELSE 'warning' END;
     msg_title := '【信用扣分通知】' || NEW.label || '（' || delta_txt || '分）';
     msg_body := '因「' || NEW.label || '」，你的主账号信用分由 ' || before_txt || ' 调整为 ' || after_txt || '（当前：' || tier_lbl || '）。' || reason_line || CASE WHEN coalesce(acct.status, 'active') = 'restricted' THEN '当前账号已进入受限状态，请及时整改或于 7 日内提交申诉。' ELSE '如有异议，请在 7 日内前往「我的信用分」提交申诉。' END;
    ELSIF NEW.delta > 0 THEN
     sev := 'positive';
     msg_title := '【信用加分通知】' || NEW.label || '（' || delta_txt || '分）';
     msg_body := '感谢遵守《安家社区公约》！因「' || NEW.label || '」，你的主账号信用分由 ' || before_txt || ' 提升至 ' || after_txt || '（当前：' || tier_lbl || '）。' || reason_line;
    ELSE
     -- Zero delta (e.g., light cap reached at 88): no spam notification needed.
     RETURN NEW;
    END IF;

    INSERT INTO system_message(
     account_id, category, severity, title, body, event_code, ledger_id, case_id, meta
    ) VALUES(
     NEW.account_id,
     'credit',
     sev,
     msg_title,
     msg_body,
     NEW.event_code,
     NEW.id,
     NEW.case_id,
     jsonb_build_object(
      'delta', NEW.delta::double precision,
      'score_before', NEW.score_before::double precision,
      'score_after', NEW.score_after::double precision,
      'score_before_text', before_txt,
      'score_after_text', after_txt,
      'status', coalesce(acct.status, 'active'),
      'regret_remaining', CASE WHEN coalesce(acct.regret_used, false) THEN 0 ELSE 1 END,
      'can_appeal', NEW.delta < 0
     )
    );
    RETURN NEW;
   END $fn$
  $sql$, ns);

  EXECUTE format('DROP TRIGGER IF EXISTS trg_credit_ledger_sysmsg ON %1$I.credit_ledger', ns);
  EXECUTE format('CREATE TRIGGER trg_credit_ledger_sysmsg AFTER INSERT ON %1$I.credit_ledger FOR EACH ROW EXECUTE FUNCTION %1$I.on_credit_ledger_insert()', ns);

  EXECUTE format($sql$
   CREATE OR REPLACE FUNCTION %1$I.on_credit_appeal_rejected() RETURNS trigger
   LANGUAGE plpgsql SET search_path=pg_catalog,%1$I AS $fn$
   DECLARE
    acct account_credit%%ROWTYPE;
   BEGIN
    IF OLD.appeal_status = 'pending' AND NEW.appeal_status = 'rejected' THEN
     SELECT * INTO acct FROM account_credit WHERE account_id = NEW.account_id;
     INSERT INTO system_message(
      account_id, category, severity, title, body, event_code, ledger_id, case_id, meta
     ) VALUES(
      NEW.account_id,
      'credit',
      'warning',
      '【申诉结果通知】信用申诉未通过',
      '你对「' || NEW.label || '」提交的申诉经运营复核未予通过，当前主账号信用分维持 ' || credit_format_score(coalesce(acct.score, NEW.score_after)) || '。请遵守《安家社区公约》维护良好信用。',
      'appeal_rejected',
      NEW.id,
      NEW.case_id,
      jsonb_build_object(
       'score_after', coalesce(acct.score, NEW.score_after)::double precision,
       'score_after_text', credit_format_score(coalesce(acct.score, NEW.score_after)),
       'status', coalesce(acct.status, 'active'),
       'can_appeal', false
      )
     );
    END IF;
    RETURN NEW;
   END $fn$
  $sql$, ns);

  EXECUTE format('DROP TRIGGER IF EXISTS trg_credit_appeal_rejected_sysmsg ON %1$I.credit_ledger', ns);
  EXECUTE format('CREATE TRIGGER trg_credit_appeal_rejected_sysmsg AFTER UPDATE OF appeal_status ON %1$I.credit_ledger FOR EACH ROW EXECUTE FUNCTION %1$I.on_credit_appeal_rejected()', ns);
 END LOOP;
END $m29_schemas$;

CREATE FUNCTION soulmate_web.system_messages_summary(owner_key text) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 ctx jsonb := soulmate_web.credit_actor(owner_key);
 ns text := ctx->>'schema';
 actor uuid := (ctx->>'actor')::uuid;
 unread_cnt integer := 0;
 latest jsonb := NULL;
BEGIN
 EXECUTE format('SELECT count(*) FROM %1$I.system_message WHERE account_id = $1 AND read_at IS NULL', ns)
  INTO unread_cnt USING actor;
 EXECUTE format($sql$
  SELECT %1$I.system_message_json(m)
  FROM %1$I.system_message m
  WHERE m.account_id = $1 AND m.read_at IS NULL
  ORDER BY m.created_at DESC
  LIMIT 1
 $sql$, ns) INTO latest USING actor;
 RETURN jsonb_build_object(
  'unread_count', coalesce(unread_cnt, 0),
  'latest_unread', latest
 );
END $fn$;

CREATE FUNCTION soulmate_web.system_messages_list(owner_key text) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 ctx jsonb := soulmate_web.credit_actor(owner_key);
 ns text := ctx->>'schema';
 actor uuid := (ctx->>'actor')::uuid;
 unread_cnt integer := 0;
 items jsonb := '[]'::jsonb;
BEGIN
 EXECUTE format('SELECT count(*) FROM %1$I.system_message WHERE account_id = $1 AND read_at IS NULL', ns)
  INTO unread_cnt USING actor;
 EXECUTE format($sql$
  SELECT coalesce(jsonb_agg(%1$I.system_message_json(m) ORDER BY m.created_at DESC), '[]'::jsonb)
  FROM (SELECT * FROM %1$I.system_message WHERE account_id = $1 ORDER BY created_at DESC LIMIT 50) m
 $sql$, ns) INTO items USING actor;
 RETURN jsonb_build_object(
  'unread_count', coalesce(unread_cnt, 0),
  'items', items
 );
END $fn$;

CREATE FUNCTION soulmate_web.mark_system_messages_read(owner_key text, arg jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 ctx jsonb := soulmate_web.credit_actor(owner_key);
 ns text := ctx->>'schema';
 actor uuid := (ctx->>'actor')::uuid;
 target_id uuid := CASE WHEN nullif(btrim(coalesce(arg->>'id', '')), '') IS NOT NULL THEN (arg->>'id')::uuid ELSE NULL END;
BEGIN
 IF target_id IS NOT NULL THEN
  EXECUTE format('UPDATE %1$I.system_message SET read_at = coalesce(read_at, now()) WHERE id = $1 AND account_id = $2', ns)
   USING target_id, actor;
 ELSE
  EXECUTE format('UPDATE %1$I.system_message SET read_at = now() WHERE account_id = $1 AND read_at IS NULL', ns)
   USING actor;
 END IF;
 RETURN soulmate_web.system_messages_list(owner_key);
END $fn$;

ALTER FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) RENAME TO soulmate_web_call_before_sysmsg;
CREATE FUNCTION public.soulmate_web_call(owner_key text, op text, arg jsonb DEFAULT '{}', request_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 answer jsonb;
 sm_sum jsonb;
BEGIN
 IF owner_key IS NULL OR length(owner_key) < 3 OR length(owner_key) > 200 THEN RAISE EXCEPTION '请先登录。'; END IF;

 IF op = 'systemMessages' THEN
  INSERT INTO soulmate_web.account(owner_id) VALUES(owner_key) ON CONFLICT DO NOTHING;
  RETURN soulmate_web.system_messages_list(owner_key);
 ELSIF op = 'markSystemMessagesRead' THEN
  INSERT INTO soulmate_web.account(owner_id) VALUES(owner_key) ON CONFLICT DO NOTHING;
  RETURN soulmate_web.mark_system_messages_read(owner_key, arg);
 END IF;

 answer := public.soulmate_web_call_before_sysmsg(owner_key, op, arg, request_key);
 IF answer ? '_soulmate_error' THEN RAISE EXCEPTION '%', answer->>'_soulmate_error'; END IF;

 IF op IN ('bootstrap', 'state', 'createAssistant') THEN
  sm_sum := soulmate_web.system_messages_summary(owner_key);
  answer := answer || jsonb_build_object('system_messages', sm_sum);
 ELSIF op = 'business' AND answer ? 'state' THEN
  sm_sum := soulmate_web.system_messages_summary(owner_key);
  answer := jsonb_set(answer, '{state,system_messages}', sm_sum);
 END IF;

 RETURN answer;
EXCEPTION WHEN SQLSTATE 'P0001' THEN RETURN jsonb_build_object('_soulmate_error', SQLERRM);
END $fn$;

REVOKE ALL ON FUNCTION
 soulmate_web.system_messages_summary(text),
 soulmate_web.system_messages_list(text),
 soulmate_web.mark_system_messages_read(text,jsonb),
 public.soulmate_web_call_before_sysmsg(text,text,jsonb,uuid),
 public.soulmate_web_call(text,text,jsonb,uuid)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) TO service_role;
COMMIT;
