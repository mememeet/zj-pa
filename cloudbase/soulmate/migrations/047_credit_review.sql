BEGIN;
-- Keep the existing RPC and the outer operations/deal authorization layers.
-- Optional fulfillment facts are private and have no scoring side effects.
CREATE TABLE IF NOT EXISTS soulmate_web.credit_feedback (
 owner_id text NOT NULL REFERENCES soulmate_web.account, account_id uuid NOT NULL,
 case_id uuid NOT NULL, reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 500),
 created_at timestamptz NOT NULL DEFAULT now(), request_id uuid NOT NULL,
 PRIMARY KEY(owner_id,request_id), UNIQUE(account_id,case_id,reason)
);
ALTER TABLE soulmate_web.credit_feedback ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON soulmate_web.credit_feedback FROM PUBLIC,anon,authenticated,service_role;

DO $credit_v2$
DECLARE ns text;
BEGIN
 FOREACH ns IN ARRAY ARRAY['anjia','anjia_workbench'] LOOP
  IF to_regclass(ns||'.credit_ledger') IS NULL THEN CONTINUE; END IF;
  EXECUTE replace($ddl$
   ALTER TABLE __ns__.credit_ledger
    ADD COLUMN IF NOT EXISTS occurred_at timestamptz,
    ADD COLUMN IF NOT EXISTS notified_at timestamptz,
    ADD COLUMN IF NOT EXISTS effective_delta numeric(6,2),
    ADD COLUMN IF NOT EXISTS review_reason text,
    ADD COLUMN IF NOT EXISTS decision jsonb NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS released_at timestamptz;
   CREATE INDEX IF NOT EXISTS credit_by_fact_time ON __ns__.credit_ledger
    (account_id, (coalesce(occurred_at,created_at)), created_at, id);
   CREATE UNIQUE INDEX IF NOT EXISTS credit_one_fact ON __ns__.credit_ledger(account_id,evidence_ref)
    WHERE occurred_at IS NOT NULL AND evidence_ref <> '' AND reversal_of IS NULL;
   -- Legacy records keep their original points. Use actual inbox availability when known.
   UPDATE __ns__.credit_ledger l SET notified_at = (
    SELECT min(m.created_at) FROM __ns__.system_message m
    WHERE m.account_id=l.account_id AND m.ledger_id=l.id AND m.event_code=l.event_code
   ) WHERE l.notified_at IS NULL AND l.occurred_at IS NULL;
   CREATE TABLE IF NOT EXISTS __ns__.credit_fraud_review (
    listing_id uuid PRIMARY KEY REFERENCES __ns__.listing,
    account_id uuid NOT NULL REFERENCES __ns__.account,
    reviewer uuid NOT NULL REFERENCES __ns__.operator,
    evidence_ref text NOT NULL, reason text NOT NULL,
    review_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
   );
   CREATE TABLE IF NOT EXISTS __ns__.credit_appeal_evidence (
    ledger_id uuid NOT NULL REFERENCES __ns__.credit_ledger,
    body text NOT NULL, submitted_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(ledger_id,body)
   );
   CREATE TABLE IF NOT EXISTS __ns__.credit_charter_consent (
    account_id uuid NOT NULL REFERENCES __ns__.account,
    version text NOT NULL, accepted_at timestamptz NOT NULL,
    PRIMARY KEY(account_id,version)
   );
   INSERT INTO __ns__.credit_charter_consent
    SELECT account_id,charter_version,charter_accepted_at FROM __ns__.account_credit
    WHERE charter_version<>'' AND charter_accepted_at IS NOT NULL ON CONFLICT DO NOTHING;
   ALTER TABLE __ns__.credit_fraud_review ENABLE ROW LEVEL SECURITY;
   ALTER TABLE __ns__.credit_appeal_evidence ENABLE ROW LEVEL SECURITY;
   ALTER TABLE __ns__.credit_charter_consent ENABLE ROW LEVEL SECURITY;
   REVOKE ALL ON __ns__.credit_fraud_review,__ns__.credit_appeal_evidence,__ns__.credit_charter_consent
    FROM PUBLIC,anon,authenticated,service_role;

   CREATE OR REPLACE FUNCTION __ns__.credit_tier_info(val numeric, st text) RETURNS jsonb
   LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $fn$
    SELECT CASE
     WHEN st='expelled' THEN jsonb_build_object('tier','expelled','label','已清退')
     WHEN st='restricted' THEN jsonb_build_object('tier','restricted','label','新收费对接受限')
     WHEN val>=95 THEN jsonb_build_object('tier','excellent','label','卓越信用')
     WHEN val>=88 THEN jsonb_build_object('tier','great','label','信用优秀')
     WHEN coalesce(val,80)>=80 THEN jsonb_build_object('tier','good','label','信用良好')
     ELSE jsonb_build_object('tier','watch','label','信用一般') END
   $fn$;

   CREATE OR REPLACE FUNCTION __ns__.ensure_account_credit(acct_id uuid) RETURNS __ns__.account_credit
   LANGUAGE plpgsql SET search_path=pg_catalog,__ns__ AS $fn$
   DECLARE r account_credit;
   BEGIN
    INSERT INTO account_credit(account_id) VALUES(acct_id) ON CONFLICT DO NOTHING;
    SELECT * INTO r FROM account_credit WHERE account_id=acct_id;
    RETURN r;
   END $fn$;

   CREATE OR REPLACE FUNCTION __ns__.credit_summary_json(acct_id uuid) RETURNS jsonb
   LANGUAGE plpgsql SET search_path=pg_catalog,__ns__ AS $fn$
   DECLARE r account_credit:=ensure_account_credit(acct_id); t jsonb;
    regrets int; fulfilled int; last_regret timestamptz;
   BEGIN
    SELECT count(*) FILTER(WHERE event_code LIKE 'deal_regret_%' AND happened + interval '12 months'>now()),
     max(happened) FILTER(WHERE event_code LIKE 'deal_regret_%' AND happened + interval '12 months'>now()),
     count(*) FILTER(WHERE event_code='deal_completed')
    INTO regrets,last_regret,fulfilled FROM (
     SELECT event_code,coalesce(occurred_at,created_at) happened FROM credit_ledger
      WHERE account_id=acct_id AND appeal_status<>'approved' AND reversal_of IS NULL
       AND (occurred_at IS NOT NULL OR event_code='deal_completed')
    ) events;
    t:=credit_tier_info(r.score,r.status);
    RETURN jsonb_build_object('account_id',acct_id,'score',r.score,'score_text',credit_format_score(r.score),
     'tier',t->>'tier','tier_label',t->>'label','status',r.status,'restricted_until',r.restricted_until,
     'charter_version',r.charter_version,'charter_accepted',r.charter_version='v2' AND r.charter_accepted_at IS NOT NULL,
     'charter_accepted_at',r.charter_accepted_at,'fulfillment_count',fulfilled,'regret_count_12m',regrets,
     'regret_used',regrets>0,'regret_remaining',CASE WHEN regrets>0 THEN 0 ELSE 1 END,
     'regret_used_at',last_regret,'next_fee_multiplier',1);
   END $fn$;

   -- Original financial/credit history is immutable. Only the derived delta changes on replay.
   CREATE OR REPLACE FUNCTION __ns__.credit_replay(acct_id uuid) RETURNS numeric
   LANGUAGE plpgsql SET search_path=pg_catalog,__ns__ AS $fn$
   DECLARE e record; total numeric; points numeric; prior timestamptz; last_case uuid;
    no_show boolean:=false; st text:='active';
   BEGIN
    SELECT score_before INTO total FROM credit_ledger WHERE account_id=acct_id ORDER BY created_at,id LIMIT 1;
    total:=coalesce(total,80);
    FOR e IN SELECT *,coalesce(occurred_at,created_at) happened FROM credit_ledger
     WHERE account_id=acct_id AND reversal_of IS NULL
     ORDER BY coalesce(occurred_at,created_at),created_at,id
    LOOP
     IF e.appeal_status='approved' THEN points:=0;
     ELSIF e.occurred_at IS NULL THEN
      points:=e.delta;
      IF e.event_code='fake_info_expel' THEN st:='expelled'; END IF;
     ELSIF e.event_code IN ('deal_regret_first','deal_regret_repeat') THEN
      points:=CASE WHEN prior + interval '12 months' > e.happened THEN -5 ELSE 0 END;
      prior:=e.happened; last_case:=e.case_id;
     ELSIF e.event_code='deal_completed' THEN points:=1;
     ELSIF e.event_code='chat_misconduct' THEN
      points:=CASE WHEN no_show THEN -3 ELSE 0 END; no_show:=true;
     ELSE
      points:=0;
      IF e.event_code='fake_info_expel' THEN st:='expelled';
      ELSIF e.event_code='payment_overdue' AND e.released_at IS NULL AND st<>'expelled' THEN st:='restricted';
      END IF;
     END IF;
     points:=least(100-total,greatest(-total,points));
     IF e.effective_delta IS DISTINCT FROM points THEN
      UPDATE credit_ledger SET effective_delta=points WHERE id=e.id;
     END IF;
     total:=total+points;
    END LOOP;
    UPDATE account_credit SET score=total,status=st,restricted_until=NULL,
     regret_used=coalesce(prior + interval '12 months'>now(),false),regret_used_at=prior,
     regret_case_id=last_case,updated_at=now() WHERE account_id=acct_id;
    RETURN total;
   END $fn$;

   CREATE OR REPLACE FUNCTION __ns__.credit_appealable(l __ns__.credit_ledger) RETURNS boolean
   LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $fn$
    SELECT l.reversal_of IS NULL AND l.appeal_status<>'approved' AND
     (l.delta<0 OR l.event_code IN ('deal_regret_first','deal_regret_repeat','payment_overdue','fake_info_expel','chat_misconduct'))
   $fn$;

   CREATE OR REPLACE FUNCTION __ns__.on_credit_ledger_insert() RETURNS trigger
   LANGUAGE plpgsql SET search_path=pg_catalog,__ns__ AS $fn$
   DECLARE
    eligible boolean:=credit_appealable(NEW);
    counted boolean:=NEW.event_code IN ('deal_regret_first','deal_regret_repeat','chat_misconduct');
    deadline timestamptz:=NEW.notified_at+interval '14 days';
    message text; st text; fact_delta numeric;
   BEGIN
    IF NEW.reversal_of IS NULL THEN
     NEW.score_after:=credit_replay(NEW.account_id);
     NEW.delta:=NEW.score_after-NEW.score_before;
     UPDATE credit_ledger SET score_after=NEW.score_after,delta=NEW.delta WHERE id=NEW.id RETURNING effective_delta INTO fact_delta;
    END IF;
    SELECT status INTO st FROM account_credit WHERE account_id=NEW.account_id;
    message:=NEW.reason||' '||credit_format_score(NEW.score_before)||' → '||credit_format_score(NEW.score_after)||'。'
     ||CASE WHEN counted THEN '本次计次，' || CASE WHEN fact_delta=0 THEN '不扣分。' ELSE '扣 '||trim_scale(-fact_delta)||' 分。' END ELSE '' END
     ||CASE WHEN fact_delta<>NEW.delta THEN '已按发生时间重算后续记录。' ELSE '' END
     ||coalesce(NEW.decision->>'recovery','');
    IF eligible THEN
     message:=message||' 可在通知可查起 14 天内申请复核，截止于'
      ||to_char(deadline AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI')||'（北京时间）。';
    END IF;
    INSERT INTO system_message(account_id,category,severity,title,body,event_code,ledger_id,case_id,meta,created_at)
     VALUES(NEW.account_id,'credit',CASE WHEN NEW.event_code='fake_info_expel' THEN 'danger'
      WHEN eligible THEN 'warning' WHEN NEW.delta>0 THEN 'positive' ELSE 'info' END,
      NEW.label,message,NEW.event_code,NEW.id,NEW.case_id,
      jsonb_build_object('delta',coalesce(fact_delta,NEW.delta),'score_before',NEW.score_before,'score_after',NEW.score_after,
       'score_before_text',credit_format_score(NEW.score_before),'score_after_text',credit_format_score(NEW.score_after),
       'status',st,'counted',counted,'restriction_scope',NEW.decision->'restriction_scope','can_appeal',eligible,
       'appeal_deadline',CASE WHEN eligible THEN deadline END),coalesce(NEW.notified_at,now()));
    RETURN NEW;
   END $fn$;

   CREATE OR REPLACE FUNCTION __ns__.on_credit_appeal_rejected() RETURNS trigger
   LANGUAGE plpgsql SET search_path=pg_catalog,__ns__ AS $fn$
   BEGIN
    IF OLD.appeal_status='pending' AND NEW.appeal_status='rejected' THEN
     INSERT INTO system_message(account_id,category,severity,title,body,event_code,ledger_id,case_id)
     VALUES(NEW.account_id,'credit','info','复核维持原判',NEW.review_reason||'。如有重大新证据，可继续补交。',
      'appeal_rejected',NEW.id,NEW.case_id);
    END IF;
    RETURN NEW;
   END $fn$;

   -- Internal only. Decisions enter through credit_adjudicate / credit_fulfill.
   CREATE OR REPLACE FUNCTION __ns__.apply_credit_event(
    acct_id uuid,ev_code text,ev_label text,base_pts numeric,opts jsonb DEFAULT '{}'
   ) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,__ns__ AS $fn$
   DECLARE
    key text:=nullif(opts->>'idempotency_key',''); code text:=ev_code; title text:=ev_label;
    fact text:=btrim(coalesce(opts->>'evidence_ref','')); happened timestamptz:=coalesce((opts->>'occurred_at')::timestamptz,now());
    cid uuid:=(opts->>'case_id')::uuid; actor uuid:=(opts->>'decided_by')::uuid;
    r account_credit; row_id uuid; previous boolean; pts numeric:=0; diff numeric;
   BEGIN
    IF key IS NULL OR opts->>'verified' IS DISTINCT FROM 'true' OR happened>now()
      OR (code<>'deal_completed' AND (fact='' OR actor IS NULL OR NOT EXISTS(SELECT FROM operator WHERE account_id=actor)))
     THEN RAISE EXCEPTION '缺少核实记录。'; END IF;
    PERFORM ensure_account_credit(acct_id);
    SELECT * INTO r FROM account_credit WHERE account_id=acct_id FOR UPDATE;
    SELECT id INTO row_id FROM credit_ledger WHERE account_id=acct_id
     AND (idempotency_key=key OR (fact<>'' AND evidence_ref=fact AND reversal_of IS NULL)) LIMIT 1;
    IF FOUND THEN
     RETURN jsonb_build_object('applied',false,'idempotent',true,'ledger_id',row_id,'summary',credit_summary_json(acct_id));
    END IF;
    IF cid IS NOT NULL AND EXISTS(SELECT FROM credit_ledger WHERE account_id=acct_id AND case_id=cid AND appeal_status='pending') THEN
     RAISE EXCEPTION '关联事项正在复核，暂缓新增信用处理。';
    END IF;
    CASE code
     WHEN 'deal_regret_repeat' THEN
      SELECT EXISTS(SELECT FROM credit_ledger WHERE account_id=acct_id AND appeal_status<>'approved'
        AND event_code IN ('deal_regret_first','deal_regret_repeat') AND occurred_at IS NOT NULL
        AND coalesce(occurred_at,created_at)<=happened AND coalesce(occurred_at,created_at)+interval '12 months'>happened)
       INTO previous;
      code:=CASE WHEN previous THEN 'deal_regret_repeat' ELSE 'deal_regret_first' END;
      title:='核实单方反悔'; pts:=CASE WHEN previous THEN -5 ELSE 0 END;
     WHEN 'deal_completed' THEN pts:=1; title:='合规履约';
     WHEN 'chat_misconduct' THEN
      IF EXISTS(SELECT FROM credit_ledger WHERE account_id=acct_id AND event_code=code
        AND occurred_at<=happened AND appeal_status<>'approved') THEN pts:=-3; END IF;
      title:='已核实无故爽约';
     WHEN 'payment_overdue' THEN title:='故意拒付，暂停新收费对接';
     WHEN 'fake_info_expel' THEN title:='严重造假，已清退';
     WHEN 'info_inaccurate' THEN title:='请核实并更新房源资料';
     ELSE RAISE EXCEPTION '此行为不适用信用调整。';
    END CASE;
    INSERT INTO credit_ledger(account_id,case_id,role_context,event_code,label,base_points,delta,
      score_before,score_after,reason,evidence_ref,decided_by,idempotency_key,occurred_at,notified_at,decision,created_at)
    VALUES(acct_id,cid,coalesce(opts->>'role_context','general'),code,title,pts,0,r.score,r.score,
      opts->>'reason',fact,actor,key,happened,now(),coalesce(opts->'decision','{}'),clock_timestamp()) RETURNING id INTO row_id;
    SELECT effective_delta,score_after INTO diff,pts FROM credit_ledger WHERE id=row_id;
    RETURN jsonb_build_object('applied',true,'ledger_id',row_id,'delta',diff,'score_after',pts,
      'summary',credit_summary_json(acct_id));
   END $fn$;

   CREATE OR REPLACE FUNCTION __ns__.record_deal_regret(
    acct_id uuid,case_key uuid,role_ctx text,reason_text text,decider uuid,idemp_key text
   ) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
   BEGIN
    RAISE EXCEPTION '关闭事项不自动计次，请核实双方成交确认、责任与免责依据。';
   END $fn$;

   CREATE OR REPLACE FUNCTION __ns__.case_participant_credits(c_id uuid,viewer uuid) RETURNS jsonb
   LANGUAGE sql STABLE SET search_path=pg_catalog,__ns__ AS $fn$
    WITH participants AS (
     SELECT buyer_id acct,'buyer' role,'买家' label,1 pos FROM journey WHERE id=c_id
     UNION ALL SELECT seller_id,'seller','卖家',2 FROM journey WHERE id=c_id
     UNION ALL SELECT DISTINCT g.broker_id,'broker','经纪人',3 FROM journey_grant g
      JOIN broker b ON b.account_id=g.broker_id AND b.status='approved'
      WHERE g.case_id=c_id AND g.ended_at IS NULL AND g.expires_at>now()
    ), visible AS (
     SELECT p.*,coalesce(c.score,80) score,coalesce(c.status,'active') status
     FROM participants p LEFT JOIN account_credit c ON c.account_id=p.acct
     WHERE EXISTS(SELECT FROM participants WHERE acct=viewer)
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object('role',role,'label',label,'is_self',acct=viewer,
      'tier',t->>'tier','tier_label',t->>'label','can_serve',status<>'expelled')
      ||CASE WHEN acct=viewer THEN jsonb_build_object('score',score,'score_text',credit_format_score(score),'status',status)
       ELSE '{}'::jsonb END ORDER BY pos,acct),'[]'::jsonb)
    FROM visible CROSS JOIN LATERAL credit_tier_info(score,CASE WHEN acct=viewer THEN status ELSE 'active' END) t
   $fn$;

   CREATE OR REPLACE FUNCTION __ns__.credit_deal_verified(j __ns__.journey,c soulmate_web.deal_commission)
   RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $fn$
    SELECT c.case_id=j.id AND c.listing_id=j.listing_id AND c.confirmed_at IS NOT NULL
     AND c.buyer_confirmed AND c.seller_confirmed AND c.status IN ('confirmed_unpaid','confirmed_free','paid')
     AND c.buyer_owner=soulmate_web.owner_for_actor('__ns__',j.buyer_id)
     AND c.seller_owner=soulmate_web.owner_for_actor('__ns__',j.seller_id)
     AND (SELECT count(DISTINCT o.side) FROM soulmate_web.deal_opinion o WHERE o.deal_id=c.id
       AND o.version=c.version AND o.price_wan=c.deal_price_wan AND o.decision IN ('report','confirm')
       AND ((o.side='buyer' AND o.owner_id=c.buyer_owner) OR (o.side='seller' AND o.owner_id=c.seller_owner)))=2
   $fn$;

   CREATE OR REPLACE FUNCTION __ns__.credit_can_feedback(j __ns__.journey,acct uuid)
   RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,__ns__ AS $fn$
    SELECT (acct IN (j.buyer_id,j.seller_id) OR EXISTS(
      SELECT FROM journey_grant g WHERE g.case_id=j.id AND g.broker_id=acct
       AND g.end_reason='completed' AND g.ended_at BETWEEN g.accepted_at AND g.expires_at))
     AND (j.status='completed' OR EXISTS(SELECT FROM soulmate_web.deal_commission d
       WHERE d.case_id=j.id AND credit_deal_verified(j,d)))
   $fn$;

   CREATE OR REPLACE FUNCTION __ns__.enrich_case_credit(case_json jsonb,viewer uuid) RETURNS jsonb
   LANGUAGE plpgsql SET search_path=pg_catalog,__ns__ AS $fn$
   BEGIN
    IF nullif(case_json->>'id','') IS NULL THEN RETURN case_json; END IF;
    -- Old per-journey deadlines and withdrawal identity must never substitute for a personal bill.
    IF EXISTS(SELECT FROM journey j WHERE j.id=(case_json->>'id')::uuid AND credit_can_feedback(j,viewer)) THEN
     case_json:=jsonb_set(case_json,'{data,can_feedback}','true');
    ELSE
     case_json:=case_json #- '{data,can_feedback}';
    END IF;
    RETURN (case_json-'payment_due_at' #- '{data,payment_due_at}' #- '{data,regret_actor}' #- '{data,credit_status}')
     ||jsonb_build_object('participant_credits',case_participant_credits((case_json->>'id')::uuid,viewer));
   END $fn$;

   CREATE OR REPLACE FUNCTION __ns__.credit_fulfill(cid uuid) RETURNS void
   LANGUAGE plpgsql SET search_path=pg_catalog,__ns__ AS $fn$
   DECLARE j journey; participant record;
   BEGIN
    SELECT * INTO j FROM journey WHERE id=cid;
    IF NOT FOUND OR j.status<>'completed' OR NOT j.data @> '{"result_buyer":true,"result_seller":true}'
      OR (SELECT count(DISTINCT kind) FROM journey_evidence WHERE case_id=cid
         AND kind IN ('contract','registration','funds','handover'))<>4
      OR j.data->>'disputed'='true'
      OR EXISTS(SELECT FROM credit_ledger WHERE case_id=cid AND (appeal_status='pending'
        OR (event_code IN ('deal_regret_first','deal_regret_repeat') AND appeal_status<>'approved')))
      OR EXISTS(SELECT FROM journey_payment WHERE case_id=cid AND status<>'paid')
      OR EXISTS(SELECT FROM soulmate_web.deal_bill b JOIN soulmate_web.deal_commission d ON d.id=b.deal_id
        WHERE d.case_id=cid AND b.version=d.version AND b.status NOT IN ('paid','superseded'))
      OR EXISTS(SELECT FROM soulmate_web.deal_commission d WHERE d.case_id=cid
       AND (credit_deal_verified(j,d) IS NOT TRUE OR d.status NOT IN ('paid','confirmed_free')
        OR d.buyer_payment_status NOT IN ('paid','not_applicable') OR d.seller_payment_status NOT IN ('paid','not_applicable')))
      OR (NOT EXISTS(SELECT FROM soulmate_web.deal_commission d WHERE d.case_id=cid AND d.status IN ('paid','confirmed_free'))
       AND ((SELECT count(DISTINCT side) FROM journey_payment WHERE case_id=cid AND status='paid'
          AND ((side='buyer' AND party_id=j.buyer_id) OR (side='seller' AND party_id=j.seller_id)))<>2
        OR EXISTS(SELECT FROM soulmate_web.direct_connect WHERE case_id=cid AND 'commission_1pm' IN (buyer_billing_mode,seller_billing_mode))
        OR EXISTS(SELECT FROM soulmate_web.broker_match WHERE case_id=cid AND 'commission_1pm' IN (buyer_billing_mode,seller_billing_mode))))
     THEN RETURN; END IF;
    FOR participant IN
     SELECT DISTINCT ON (acct) acct,role FROM (
      SELECT j.buyer_id acct,'buyer' role,1 pos UNION ALL SELECT j.seller_id,'seller',2
      UNION ALL SELECT g.broker_id,'broker',3 FROM journey_grant g
       WHERE g.case_id=cid AND g.end_reason='completed' AND g.accepted_at<=g.ended_at AND g.expires_at>=g.ended_at
      UNION ALL SELECT (h->>'broker')::uuid,'broker',3 FROM jsonb_array_elements(
       jsonb_build_array(j.data->'handling_buyer',j.data->'handling_seller')) h
        WHERE h->>'status'='completed' AND h->>'mode'='broker' AND h->>'broker' IS NOT NULL
     ) p ORDER BY acct,pos
    LOOP
     PERFORM apply_credit_event(participant.acct,'deal_completed','合规履约',1,jsonb_build_object(
      'verified',true,'case_id',cid,'role_context',participant.role,'reason','已完成交割，费用核清且无争议。',
      'idempotency_key','deal:'||cid||':'||participant.acct));
    END LOOP;
   END $fn$;

   CREATE OR REPLACE FUNCTION __ns__.credit_adjudicate(acct uuid,reviewer_id uuid,body jsonb)
   RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,__ns__ AS $fn$
   DECLARE
    ev text:=body->>'eventCode'; cid uuid:=(body->>'caseId')::uuid; lid uuid:=(body->>'listingId')::uuid;
    fact text:=btrim(coalesce(body->>'evidenceRef','')); explanation text:=btrim(coalesce(body->>'reason',''));
    at_time timestamptz:=now(); key text; party_side text:='general'; details jsonb:='{}';
    j journey; d soulmate_web.deal_commission; first_review credit_fraud_review;
    existing uuid; owner_key text:=soulmate_web.owner_for_actor('__ns__',acct); bill record;
   BEGIN
    IF acct=reviewer_id OR owner_key IS NULL OR length(fact) NOT BETWEEN 1 AND 200
      OR length(explanation) NOT BETWEEN 1 AND 300 THEN RAISE EXCEPTION '请核对本人以外的责任账号、事实依据和说明。'; END IF;
    -- Settlement also locks the bill before the account.
    IF ev='payment_overdue' THEN
     PERFORM 1 FROM soulmate_web.deal_bill WHERE deal_id=(body->>'dealId')::uuid AND owner_id=owner_key FOR UPDATE;
    END IF;
    PERFORM ensure_account_credit(acct);
    PERFORM 1 FROM account_credit WHERE account_id=acct FOR UPDATE;
    SELECT id INTO existing FROM credit_ledger WHERE account_id=acct AND evidence_ref=fact AND reversal_of IS NULL;
    IF FOUND THEN RETURN jsonb_build_object('applied',false,'idempotent',true,'ledger_id',existing); END IF;
    IF ev IN ('deal_regret_repeat','payment_overdue','chat_misconduct') THEN
     SELECT * INTO j FROM journey WHERE id=cid AND acct IN (buyer_id,seller_id);
     IF NOT FOUND THEN RAISE EXCEPTION '未找到本人参与的事项。'; END IF;
     party_side:=CASE WHEN j.buyer_id=acct THEN 'buyer' ELSE 'seller' END;
    ELSE cid:=NULL; END IF;
    IF ev IN ('deal_regret_repeat','payment_overdue') THEN
     SELECT * INTO d FROM soulmate_web.deal_commission c
      WHERE c.case_id=cid AND credit_deal_verified(j,c)
       AND (ev='deal_regret_repeat' OR c.id=(body->>'dealId')::uuid);
     IF NOT FOUND THEN RAISE EXCEPTION '请先核实双方对同一房屋、成交结果和总价的确认。'; END IF;
     details:=jsonb_build_object('deal_id',d.id,'version',d.version);
    END IF;
    CASE ev
     WHEN 'deal_regret_repeat' THEN
      at_time:=(body->>'occurredAt')::timestamptz;
      IF at_time IS NULL OR at_time<d.confirmed_at OR at_time>now()
        OR body->>'responsibility' IS DISTINCT FROM 'unilateral'
        OR body ?| ARRAY['exemption','mutualRelease','concealment','systemError']
        OR j.data @> '{"mutual_release":true}' OR j.data @> '{"disputed":true}' THEN
       RAISE EXCEPTION '请核实反悔时间和单方责任，协商解除、争议或免责不计。';
      END IF;
      key:='regret:'||cid||':'||acct;
      IF EXISTS(SELECT FROM credit_ledger WHERE idempotency_key=key AND occurred_at IS NULL AND appeal_status='approved')
       THEN key:='verified:'||key; END IF;
     WHEN 'chat_misconduct' THEN
      at_time:=(j.data#>>'{appointment,time}')::timestamptz;
      IF j.data#>>'{appointment,status}' IS DISTINCT FROM 'confirmed' OR at_time IS NULL OR at_time>=now()
       OR NOT body @> '{"unexcused":true}' OR nullif(btrim(body->>'buyerStatement'),'') IS NULL
       OR nullif(btrim(body->>'sellerStatement'),'') IS NULL THEN
       RAISE EXCEPTION '无故爽约须核实已确认的预约和双方说明。';
      END IF;
      key:='absence:'||cid||':'||acct||':'||extract(epoch FROM at_time);
      details:=jsonb_build_object('buyer_statement',body->>'buyerStatement','seller_statement',body->>'sellerStatement');
     WHEN 'payment_overdue' THEN
      SELECT * INTO bill FROM soulmate_web.deal_bill b WHERE b.deal_id=d.id AND b.side=party_side AND b.owner_id=owner_key
       AND b.version=d.version AND b.status='unpaid' AND b.available_at<=now()
       AND b.due_at<now() AND b.paid_cents<b.amount_cents
       AND NOT EXISTS(SELECT FROM soulmate_web.commission_order o WHERE o.deal_id=b.deal_id
         AND o.side=b.side AND o.status='pending') FOR UPDATE;
      IF NOT FOUND OR d.status<>'confirmed_unpaid'
       OR NOT body @> '{"receiptChecked":true,"objectionChecked":true,"intentional":true}'
       OR nullif(btrim(body->>'writtenNotice'),'') IS NULL THEN
       RAISE EXCEPTION '先核对本人逾期账单、回执和异议，证实故意拒付并书面告知后方可处理。';
      END IF;
      key:='refusal:'||d.id||':'||bill.version||':'||acct;
      details:=details||jsonb_build_object('written_notice',body->>'writtenNotice','restriction_scope','new_paid_connections',
       'recovery','仅暂停新收费对接，结清此账单或纠错即解除。原有事项、查账、退款和申诉可用。');
     WHEN 'fake_info_expel','info_inaccurate' THEN
      PERFORM 1 FROM listing WHERE id=lid AND seller_id=acct FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION '请核对涉事房源及发布人。'; END IF;
      key:=ev||':'||lid||':'||acct;
      details:=jsonb_build_object('listing_id',lid);
      IF ev='fake_info_expel' THEN
       IF NOT body @> '{"intentional":true,"severe":true}' THEN RAISE EXCEPTION '须独立确认故意且严重。'; END IF;
       SELECT * INTO first_review FROM credit_fraud_review WHERE listing_id=lid;
       IF NOT FOUND THEN
        INSERT INTO credit_fraud_review VALUES(lid,acct,reviewer_id,fact,explanation,now()+interval '2 days',now());
        UPDATE listing SET status='withdrawn',review_note=explanation,revision=revision+1,updated_at=now()
         WHERE id=lid AND status IN ('published','pending');
        INSERT INTO system_message(account_id,category,severity,title,body,event_code)
         VALUES(acct,'credit','warning','涉事房源已暂停展示',explanation||'。等待另一名工作人员独立复核。','listing_review');
        RETURN jsonb_build_object('applied',false,'pendingSecondReview',true);
       END IF;
       IF first_review.reviewer=reviewer_id OR first_review.account_id<>acct
        THEN RAISE EXCEPTION '须由另一名工作人员独立复核同一事实。'; END IF;
       details:=details||jsonb_build_object('first_reviewer',first_review.reviewer,'original_evidence',first_review.evidence_ref,'restriction_scope','expelled',
        'recovery','清退后仍可申诉，复核纠错后解除该项限制。');
      END IF;
     ELSE RAISE EXCEPTION '此行为不适用信用调整。';
    END CASE;
    RETURN apply_credit_event(acct,ev,'',0,jsonb_build_object('verified',true,'case_id',cid,'role_context',party_side,
     'decided_by',reviewer_id,'evidence_ref',fact,'reason',explanation,'occurred_at',at_time,
     'idempotency_key',key,'decision',details));
   END $fn$;

   CREATE OR REPLACE FUNCTION __ns__.credit_appeal(acct uuid,body jsonb)
   RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,__ns__ AS $fn$
   DECLARE l credit_ledger; msg text:=btrim(coalesce(body->>'reason','')); extra boolean:=body @> '{"newEvidence":true}';
   BEGIN
    IF length(msg) NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION '请填写 500 字以内的申诉说明。'; END IF;
    PERFORM 1 FROM account_credit WHERE account_id=acct FOR UPDATE;
    SELECT * INTO l FROM credit_ledger WHERE id=(body->>'ledgerId')::uuid AND account_id=acct FOR UPDATE;
    IF NOT FOUND OR NOT credit_appealable(l) THEN RAISE EXCEPTION '该记录不可申诉。'; END IF;
    IF l.appeal_reason=msg OR EXISTS(SELECT FROM credit_appeal_evidence v WHERE v.ledger_id=l.id AND v.body=msg) THEN RETURN; END IF;
    IF NOT extra AND (l.appeal_status<>'none' OR now()>=l.notified_at+interval '14 days') THEN
     RAISE EXCEPTION '已提交或超过 14 天申诉期，如有重大新证据可补交。';
    END IF;
    INSERT INTO credit_appeal_evidence VALUES(l.id,msg,now());
    UPDATE system_message SET meta=meta||'{"can_appeal":false}'::jsonb WHERE ledger_id=l.id AND account_id=acct;
    UPDATE credit_ledger SET appeal_status='pending',appeal_reason=concat_ws(E'\n',nullif(appeal_reason,''),msg)
     WHERE id=l.id;
   END $fn$;

   CREATE OR REPLACE FUNCTION __ns__.credit_review(lid uuid,reviewer_id uuid,body jsonb)
   RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,__ns__ AS $fn$
   DECLARE l credit_ledger; before_score numeric; after_score numeric; msg text:=btrim(coalesce(body->>'reason',''));
    approved boolean:=(body->>'approve')::boolean; legacy boolean;
   BEGIN
    SELECT score INTO before_score FROM account_credit WHERE account_id=(SELECT account_id FROM credit_ledger WHERE id=lid) FOR UPDATE;
    SELECT * INTO l FROM credit_ledger WHERE id=lid FOR UPDATE;
    IF NOT FOUND OR approved IS NULL OR l.account_id=reviewer_id OR l.decided_by=reviewer_id
      OR l.decision->>'first_reviewer'=reviewer_id::text THEN RAISE EXCEPTION '请由其他工作人员独立复核。'; END IF;
    legacy:=l.occurred_at IS NULL AND l.event_code IN ('deal_regret_first','deal_regret_repeat')
     AND l.appeal_status='none';
    IF NOT legacy AND l.appeal_status<>'pending' THEN RAISE EXCEPTION '该记录已处理或未申诉。'; END IF;
    IF NOT approved AND msg='' THEN RAISE EXCEPTION '请说明复核依据。'; END IF;
    IF legacy AND NOT approved THEN
     RAISE EXCEPTION '旧记录须先撤销，再按核实的原事实时间重新裁定。';
    END IF;
    IF msg='' THEN msg:='经独立复核，撤销原处理并重算后续影响。'; END IF;
    UPDATE credit_ledger SET appeal_status=CASE WHEN approved THEN 'approved' ELSE 'rejected' END,
     appeal_reviewed_by=reviewer_id,appeal_reviewed_at=now(),review_reason=msg WHERE id=lid;
    UPDATE system_message SET meta=meta||'{"can_appeal":false}'::jsonb WHERE ledger_id=lid AND account_id=l.account_id;
    IF approved THEN
     after_score:=credit_replay(l.account_id);
     INSERT INTO credit_ledger(account_id,case_id,event_code,label,base_points,delta,score_before,score_after,
      reason,decided_by,idempotency_key,reversal_of,occurred_at,notified_at,created_at)
     VALUES(l.account_id,l.case_id,'appeal_reversal','复核撤销并重算',after_score-before_score,after_score-before_score,
      before_score,after_score,msg,reviewer_id,'appeal-rev:'||lid,lid,now(),now(),clock_timestamp());
    END IF;
    RETURN jsonb_build_object('applied',approved,'decision',CASE WHEN approved THEN 'approved' ELSE 'rejected' END,
     'summary',credit_summary_json(l.account_id));
   END $fn$;

   CREATE OR REPLACE FUNCTION __ns__.credit_profile_v2(acct uuid) RETURNS jsonb
   LANGUAGE sql SET search_path=pg_catalog,__ns__ AS $fn$
    SELECT jsonb_build_object('summary',credit_summary_json(acct),'quiz_eligible',false,
     'feedback_cases',(SELECT coalesce(jsonb_agg(jsonb_build_object(
       'case_id',j.id,'title',l.title,'occurred_at',j.created_at,
       'submitted_at',(SELECT max(f.created_at) FROM soulmate_web.credit_feedback f
        WHERE f.account_id=acct AND f.case_id=j.id)) ORDER BY j.created_at DESC,j.id),'[]')
       FROM journey j JOIN listing l ON l.id=j.listing_id WHERE credit_can_feedback(j,acct)),
     'ledger',coalesce(jsonb_agg(
      (to_jsonb(l)-ARRAY['decided_by','appeal_reviewed_by','idempotency_key','decision','evidence_ref']) ||
      jsonb_build_object('evidence_ref','','label',CASE
       WHEN l.event_code='payment_overdue' AND l.appeal_status='approved' THEN '拒付处理已撤销'
       WHEN l.event_code='payment_overdue' AND l.released_at IS NOT NULL THEN '故意拒付，本笔限制已解除'
       WHEN l.event_code='fake_info_expel' AND l.appeal_status='approved' THEN '清退处理已撤销'
       ELSE l.label END,
       'counted',l.occurred_at IS NOT NULL AND l.appeal_status<>'approved' AND
       l.event_code IN ('deal_regret_first','deal_regret_repeat','chat_misconduct'),
       'restriction_scope',CASE WHEN l.appeal_status<>'approved' AND l.released_at IS NULL THEN l.decision->'restriction_scope' END,
       'recovery',CASE WHEN l.appeal_status<>'approved' AND l.released_at IS NULL THEN l.decision->'recovery' END,
       'can_appeal',credit_appealable(l) AND l.appeal_status='none' AND (l.notified_at IS NULL OR now()<deadline),
       'can_supplement',credit_appealable(l) AND (l.appeal_status<>'none' OR coalesce(deadline<=now(),false)),
       'appeal_deadline',CASE WHEN credit_appealable(l) THEN deadline END)
      ORDER BY l.created_at DESC,l.id DESC),'[]'::jsonb))
    FROM credit_ledger l CROSS JOIN LATERAL (SELECT l.notified_at+interval '14 days' deadline) d
    WHERE l.account_id=acct
   $fn$;

   REVOKE ALL ON FUNCTION __ns__.apply_credit_event(uuid,text,text,numeric,jsonb),
    __ns__.record_deal_regret(uuid,uuid,text,text,uuid,text),__ns__.credit_replay(uuid),
    __ns__.credit_adjudicate(uuid,uuid,jsonb),__ns__.credit_appeal(uuid,jsonb),__ns__.credit_review(uuid,uuid,jsonb),
    __ns__.credit_can_feedback(__ns__.journey,uuid),__ns__.credit_deal_verified(__ns__.journey,soulmate_web.deal_commission),__ns__.credit_fulfill(uuid),__ns__.credit_profile_v2(uuid),__ns__.credit_appealable(__ns__.credit_ledger),
    __ns__.case_participant_credits(uuid,uuid),__ns__.enrich_case_credit(jsonb,uuid),
    __ns__.credit_summary_json(uuid),__ns__.ensure_account_credit(uuid)
   FROM PUBLIC,anon,authenticated,service_role;
  $ddl$,'__ns__',ns);
 END LOOP;
END $credit_v2$;

CREATE OR REPLACE FUNCTION soulmate_web.credit_profile(owner_key text) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE ctx jsonb:=credit_actor(owner_key); res jsonb;
BEGIN
 EXECUTE format('SELECT %I.credit_profile_v2($1)',ctx->>'schema') INTO res USING (ctx->>'actor')::uuid;
 RETURN res;
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.accept_charter(owner_key text,arg jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE ctx jsonb:=credit_actor(owner_key); ns text:=ctx->>'schema'; actor uuid:=(ctx->>'actor')::uuid;
BEGIN
 IF arg->'agreed' IS DISTINCT FROM 'true'::jsonb OR arg->>'version' IS DISTINCT FROM 'v2' THEN
  RAISE EXCEPTION '请阅读并同意新版《知己社区公约》。';
 END IF;
 EXECUTE format('SELECT %I.ensure_account_credit($1)',ns) USING actor;
 EXECUTE format($sql$
  INSERT INTO %I.credit_charter_consent VALUES($1,'v2',now()) ON CONFLICT DO NOTHING
 $sql$,ns) USING actor;
 EXECUTE format($sql$
  UPDATE %1$I.account_credit c SET charter_version=a.version,charter_accepted_at=a.accepted_at,updated_at=now()
   FROM %1$I.credit_charter_consent a WHERE a.account_id=$1 AND c.account_id=$1 AND a.version='v2'
   AND (c.charter_version,c.charter_accepted_at) IS DISTINCT FROM (a.version,a.accepted_at)
 $sql$,ns) USING actor;
 RETURN jsonb_build_object('credit',credit_summary_for_owner(owner_key));
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.submit_credit_appeal(owner_key text,arg jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE ctx jsonb:=credit_actor(owner_key);
BEGIN
 EXECUTE format('SELECT %I.credit_appeal($1,$2)',ctx->>'schema') USING (ctx->>'actor')::uuid,arg;
 RETURN credit_profile(owner_key);
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.complete_charter_quiz(owner_key text,request_key uuid) RETURNS jsonb
LANGUAGE sql SET search_path=pg_catalog,soulmate_web AS $fn$
 SELECT credit_profile(owner_key)
$fn$;

CREATE OR REPLACE FUNCTION soulmate_web.credit_after_journey(owner_key text,action text,arg jsonb,result jsonb,request_key uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE ctx jsonb:=credit_actor(owner_key); res jsonb;
BEGIN
 IF nullif(result->>'id','') IS NULL THEN RETURN result; END IF;
 IF action='sold' THEN
  EXECUTE format('SELECT %I.credit_fulfill($1)',ctx->>'schema') USING (result->>'id')::uuid;
 END IF;
 EXECUTE format('SELECT %I.enrich_case_credit($1,$2)',ctx->>'schema') INTO res USING result,(ctx->>'actor')::uuid;
 RETURN res;
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.credit_guard(owner_key text,channel text,action text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE st text; ctx jsonb; outstanding boolean;
BEGIN
 IF action NOT IN ('publish','applyBroker','offer','confirm','draftSubmit','open','delegate','newPaidConnection') THEN RETURN; END IF;
 st:=credit_summary_for_owner(owner_key)->>'status';
 IF st='expelled' THEN RAISE EXCEPTION '已清退，仍可查账、退款或申请复核。'; END IF;
 IF st='restricted' AND action='newPaidConnection' THEN
  ctx:=credit_actor(owner_key);
  EXECUTE format($sql$
   SELECT EXISTS(SELECT FROM %I.credit_ledger WHERE account_id=$1 AND event_code='payment_overdue'
    AND decision->>'restriction_scope'='new_paid_connections' AND released_at IS NULL AND appeal_status<>'approved')
  $sql$,ctx->>'schema') INTO outstanding USING (ctx->>'actor')::uuid;
  IF outstanding THEN RAISE EXCEPTION '已暂停新收费对接，结清或纠错后解除。'; END IF;
 END IF;
END $fn$;

-- 043 and later operational permissions call through this layer. No new public RPC.
DO $wrap$
BEGIN
 IF to_regprocedure('soulmate_web.ops_before_credit_v2(text,text,jsonb,uuid)') IS NULL THEN
  ALTER FUNCTION soulmate_web.ops_operate_before_deals(text,text,jsonb,uuid) RENAME TO ops_before_credit_v2;
  ALTER FUNCTION soulmate_web.ops_home_before_deals(text,jsonb) RENAME TO ops_home_before_credit_v2;
 END IF;
END $wrap$;
CREATE OR REPLACE FUNCTION soulmate_web.ops_operate_before_deals(owner_key text,action text,input jsonb,request_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE ctx jsonb; ns text; target uuid; actor uuid; result jsonb; lid uuid;
BEGIN
 IF action NOT IN ('creditAdjust','creditAppealReview') THEN
  RETURN ops_before_credit_v2(owner_key,action,input,request_key);
 END IF;
 ctx:=ops_context(owner_key);
 IF ctx->>'allowed' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '仅运营人员可以执行审核操作。'; END IF;
 ns:=ctx->>'schema'; actor:=(ctx->>'actor')::uuid;
 IF action='creditAppealReview' THEN
  lid:=(input->>'ledgerId')::uuid;
  EXECUTE format('SELECT account_id FROM %I.credit_ledger WHERE id=$1',ns) INTO target USING lid;
 ELSE target:=(input->>'accountId')::uuid; END IF;
 IF target IS NULL OR (ctx->>'mode'='isolated' AND NOT review_party(owner_key,target)) THEN
  RAISE EXCEPTION '记录不属于本轮联调。';
 END IF;
 IF action='creditAppealReview' THEN
  EXECUTE format('SELECT %I.credit_review($1,$2,$3)',ns) INTO result USING lid,actor,input;
 ELSE
  EXECUTE format('SELECT %I.credit_adjudicate($1,$2,$3)',ns) INTO result USING target,actor,input;
 END IF;
 RETURN result;
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.ops_home_before_deals(owner_key text,arg jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE home jsonb:=ops_home_before_credit_v2(owner_key,arg); ctx jsonb:=ops_context(owner_key); items jsonb;
BEGIN
 EXECUTE format($sql$
  SELECT coalesce(jsonb_agg(c||jsonb_build_object('charter_accepted',a.charter_version='v2' AND a.charter_accepted_at IS NOT NULL,
    'regret_count_12m',s.n,'regret_used',s.n>0,'fulfillment_count',s.fulfilled,'violation_count',s.violations,
    'legacy_reviews',s.legacy,'subjects',subjects.choices)),'[]')
   FROM jsonb_array_elements($1) c LEFT JOIN %1$I.account_credit a ON a.account_id=(c->>'account_id')::uuid
   CROSS JOIN LATERAL (
    SELECT count(*) FILTER(WHERE event_code LIKE 'deal_regret_%%' AND occurred_at+interval '12 months'>now()) n,
     count(*) FILTER(WHERE event_code='deal_completed') fulfilled,
     count(*) FILTER(WHERE coalesce(effective_delta,delta)<0) violations,
     coalesce(jsonb_agg(jsonb_build_object('id',id,'reason',reason,'delta',delta,'created_at',created_at) ORDER BY created_at)
      FILTER(WHERE occurred_at IS NULL AND event_code IN ('deal_regret_first','deal_regret_repeat') AND appeal_status='none'),'[]') legacy
    FROM %1$I.credit_ledger WHERE account_id=a.account_id AND appeal_status<>'approved' AND reversal_of IS NULL
   ) s
   CROSS JOIN LATERAL (
    SELECT coalesce(jsonb_agg(choice ORDER BY stamp DESC),'[]') choices FROM (
     SELECT jsonb_build_object('case_id',j.id,'title',l.title,'time',j.updated_at,'deal_id',d.id) choice,j.updated_at stamp
      FROM %1$I.journey j JOIN %1$I.listing l ON l.id=j.listing_id
      LEFT JOIN soulmate_web.deal_commission d ON d.case_id=j.id AND d.room=$2 AND d.buyer_confirmed AND d.seller_confirmed
      WHERE (c->>'account_id')::uuid IN (j.buyer_id,j.seller_id)
       AND (d.id IS NOT NULL OR j.data#>>'{appointment,status}'='confirmed')
       AND ($2='live' OR (soulmate_web.review_party($3,j.buyer_id) AND soulmate_web.review_party($3,j.seller_id)))
     UNION ALL
     SELECT jsonb_build_object('listing_id',l.id,'title',l.title,'time',l.updated_at,'second_review',f.listing_id IS NOT NULL),l.updated_at
      FROM %1$I.listing l LEFT JOIN %1$I.credit_fraud_review f ON f.listing_id=l.id
      WHERE l.seller_id=(c->>'account_id')::uuid AND (l.status IN ('published','pending')
       OR (f.reviewer<>$4 AND NOT EXISTS(SELECT FROM %1$I.credit_ledger h
        WHERE h.account_id=l.seller_id AND h.event_code='fake_info_expel' AND h.decision->>'listing_id'=l.id::text)))
    ) choices
   ) subjects
 $sql$,ctx->>'schema') INTO items USING home->'credits',
  coalesce((SELECT 'review:'||group_key FROM review_member WHERE owner_id=owner_key),'live'),owner_key,(ctx->>'actor')::uuid;
 RETURN home||jsonb_build_object('credits',items);
END $fn$;

REVOKE ALL ON FUNCTION soulmate_web.ops_operate_before_deals(text,text,jsonb,uuid),
 soulmate_web.ops_home_before_deals(text,jsonb),soulmate_web.ops_before_credit_v2(text,text,jsonb,uuid),
 soulmate_web.ops_home_before_credit_v2(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- A new charge agreement is the only place a refusal restriction applies.
CREATE OR REPLACE FUNCTION soulmate_web.credit_check_agreement() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
BEGIN
 PERFORM credit_guard(NEW.buyer_owner,'billing',CASE WHEN NEW.buyer_mode='commission_1pm' THEN 'newPaidConnection' ELSE 'open' END);
 PERFORM credit_guard(NEW.seller_owner,'billing',CASE WHEN NEW.seller_mode='commission_1pm' THEN 'newPaidConnection' ELSE 'open' END);
 RETURN NEW;
END $fn$;
CREATE OR REPLACE TRIGGER credit_check_agreement BEFORE INSERT ON soulmate_web.billing_matter
 FOR EACH ROW EXECUTE FUNCTION soulmate_web.credit_check_agreement();

CREATE OR REPLACE FUNCTION soulmate_web.credit_release_bill() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE ctx jsonb; actor uuid; ns text; released uuid;
BEGIN
 IF OLD.status=NEW.status OR NEW.status NOT IN ('paid','superseded') THEN RETURN NEW; END IF;
 ctx:=credit_actor(NEW.owner_id); actor:=(ctx->>'actor')::uuid; ns:=ctx->>'schema';
 EXECUTE format($sql$
  UPDATE %I.credit_ledger SET released_at=now()
  WHERE account_id=$1 AND event_code='payment_overdue' AND decision->>'deal_id'=$2
    AND decision->>'version'=$3 AND appeal_status<>'approved' AND released_at IS NULL RETURNING id
 $sql$,ns) INTO released USING actor,NEW.deal_id::text,NEW.version::text;
 IF released IS NOT NULL THEN
  EXECUTE format('SELECT 1 FROM %I.account_credit WHERE account_id=$1 FOR UPDATE',ns) USING actor;
  EXECUTE format('SELECT %I.credit_replay($1)',ns) USING actor;
  EXECUTE format($sql$
   INSERT INTO %I.system_message(account_id,category,severity,title,body,event_code,ledger_id)
    VALUES($1,'credit','info','本笔限制已解除','账单已结清或更正，其他事项仍按各自状态处理。','payment_released',$2)
  $sql$,ns) USING actor,released;
 END IF;
 RETURN NEW;
END $fn$;
CREATE OR REPLACE TRIGGER credit_release_bill AFTER UPDATE OF status ON soulmate_web.deal_bill
 FOR EACH ROW EXECUTE FUNCTION soulmate_web.credit_release_bill();

CREATE OR REPLACE FUNCTION soulmate_web.credit_after_settlement() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
BEGIN
 IF NEW.case_id IS NOT NULL AND NEW.status='paid' AND OLD.status<>NEW.status THEN
  EXECUTE format('SELECT %I.credit_fulfill($1)',CASE WHEN NEW.room='live' THEN 'anjia' ELSE 'anjia_workbench' END) USING NEW.case_id;
 END IF;
 RETURN NEW;
END $fn$;
CREATE OR REPLACE TRIGGER credit_after_settlement AFTER UPDATE OF status ON soulmate_web.deal_commission
 FOR EACH ROW EXECUTE FUNCTION soulmate_web.credit_after_settlement();
-- 046 appends the second opinion after updating the deal, including zero-fee deals.
CREATE OR REPLACE FUNCTION soulmate_web.credit_after_confirmation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE d deal_commission;
BEGIN
 SELECT * INTO d FROM deal_commission WHERE id=NEW.deal_id AND version=NEW.version;
 IF d.case_id IS NOT NULL AND d.status IN ('paid','confirmed_free') THEN
  EXECUTE format('SELECT %I.credit_fulfill($1)',CASE WHEN d.room='live' THEN 'anjia' ELSE 'anjia_workbench' END) USING d.case_id;
 END IF;
 RETURN NEW;
END $fn$;
CREATE OR REPLACE TRIGGER credit_after_confirmation AFTER INSERT ON soulmate_web.deal_opinion
 FOR EACH ROW WHEN (NEW.decision='confirm') EXECUTE FUNCTION soulmate_web.credit_after_confirmation();
REVOKE ALL ON FUNCTION soulmate_web.credit_after_confirmation() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION soulmate_web.credit_check_agreement(),soulmate_web.credit_release_bill(),
 soulmate_web.credit_after_settlement() FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION soulmate_web.credit_feedback_call(owner_key text,arg jsonb,request_key uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 ctx jsonb:=credit_actor(owner_key); ns text:=ctx->>'schema'; actor uuid:=(ctx->>'actor')::uuid;
 target uuid:=(arg->>'caseId')::uuid; msg text:=btrim(coalesce(arg->>'reason','')); valid boolean; recorded boolean;
BEGIN
 IF request_key IS NULL OR arg->>'kind' IS DISTINCT FROM 'fulfillment' OR length(msg) NOT BETWEEN 1 AND 500
  THEN RAISE EXCEPTION '请填写 500 字以内的履约事实。'; END IF;
 EXECUTE format($sql$
  SELECT %1$I.credit_can_feedback(j,$2) FROM %1$I.journey j WHERE j.id=$1 FOR SHARE
 $sql$,ns) INTO valid USING target,actor;
 IF valid IS NOT TRUE THEN RAISE EXCEPTION '仅可反馈本人已成交事项。'; END IF;
 INSERT INTO credit_feedback(owner_id,account_id,case_id,reason,request_id)
 VALUES(owner_key,actor,target,msg,request_key) ON CONFLICT DO NOTHING;
 recorded:=FOUND;
 IF NOT recorded AND EXISTS(SELECT FROM credit_feedback f WHERE f.owner_id=owner_key AND f.request_id=request_key
   AND (f.account_id,f.case_id,f.reason) IS DISTINCT FROM (actor,target,msg)) THEN
  RAISE EXCEPTION '请求内容已变化，请重新提交。';
 END IF;
 RETURN jsonb_build_object('recorded',recorded,'profile',credit_profile(owner_key));
END $fn$;
REVOKE ALL ON FUNCTION soulmate_web.credit_feedback_call(text,jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role;

DO $feedback_wrap$
BEGIN
 IF to_regprocedure('public.soulmate_web_call_before_credit_feedback(text,text,jsonb,uuid)') IS NOT NULL THEN RETURN; END IF;
 ALTER FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) RENAME TO soulmate_web_call_before_credit_feedback;
 REVOKE ALL ON FUNCTION public.soulmate_web_call_before_credit_feedback(text,text,jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role;
 CREATE FUNCTION public.soulmate_web_call(owner_key text,op text,arg jsonb DEFAULT '{}',request_key uuid DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,soulmate_web AS $fn$
 BEGIN
  IF op='creditFeedback' THEN
   IF owner_key IS NULL OR length(btrim(owner_key)) NOT BETWEEN 3 AND 200 THEN RAISE EXCEPTION '请先登录。'; END IF;
   RETURN credit_feedback_call(owner_key,arg,request_key);
  END IF;
  RETURN public.soulmate_web_call_before_credit_feedback(owner_key,op,arg,request_key);
 EXCEPTION WHEN SQLSTATE 'P0001' THEN RETURN jsonb_build_object('_soulmate_error',SQLERRM);
 END $fn$;
 REVOKE ALL ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) FROM PUBLIC,anon,authenticated;
 GRANT EXECUTE ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) TO service_role;
END $feedback_wrap$;
COMMIT;
