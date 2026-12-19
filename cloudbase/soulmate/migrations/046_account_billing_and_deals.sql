BEGIN;
-- Keep historical role entitlements and receipts intact. New periods belong to
-- one owner within a room. A review seat can never fund a live conversation.
CREATE TABLE soulmate_web.account_subscription (
 room text NOT NULL, owner_id text NOT NULL REFERENCES soulmate_web.account,
 started_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
 last_order_id uuid REFERENCES soulmate_web.subscription_order,
 PRIMARY KEY(room,owner_id)
);

CREATE TABLE soulmate_web.billing_receipt (
 provider text NOT NULL,receipt text NOT NULL,order_id uuid NOT NULL,kind text NOT NULL,
 PRIMARY KEY(provider,receipt),UNIQUE(kind,order_id)
);

-- D28. Keep a read-only projection for the preflight report. Importing a
-- ceiling never adds the lengths of two roles or creates a payment.
CREATE VIEW soulmate_web.billing_legacy_subscription AS
 SELECT DISTINCT ON (s.room,s.owner_id) s.room,s.owner_id,s.started_at,s.expires_at,o.id last_order_id,
  a.expires_at before_expiry,greatest(a.expires_at,s.expires_at) after_expiry,
  s.role source_role,s.last_order_id source_order_id
 FROM soulmate_web.role_subscription s
 LEFT JOIN soulmate_web.account_subscription a ON a.room=s.room AND a.owner_id=s.owner_id
 LEFT JOIN soulmate_web.subscription_order o ON o.id=s.last_order_id AND o.room=s.room AND o.owner_id=s.owner_id
  AND o.role=s.role AND o.status='paid'
 ORDER BY s.room,s.owner_id,s.expires_at DESC,o.id NULLS LAST,s.role;

CREATE TABLE soulmate_web.billing_subscription_migration (
 batch_id uuid NOT NULL,room text NOT NULL,owner_id text NOT NULL,source_role text NOT NULL,
 source_order_id uuid,before_expiry timestamptz,after_expiry timestamptz NOT NULL,
 rule text NOT NULL DEFAULT 'D28',applied_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(room,owner_id,after_expiry)
);

-- Each overlapping paid receipt gets its own review. Missing receipts stay
-- unresolved rather than being treated as a second payment.
CREATE VIEW soulmate_web.billing_legacy_overlap AS
 SELECT s.room,s.owner_id,s.role,s.started_at,s.expires_at,o.id order_id
 FROM soulmate_web.role_subscription s JOIN soulmate_web.role_subscription peer
  ON peer.room=s.room AND peer.owner_id=s.owner_id AND peer.role<>s.role
   AND s.started_at<peer.expires_at AND peer.started_at<s.expires_at
 LEFT JOIN soulmate_web.subscription_order o ON o.room=s.room AND o.owner_id=s.owner_id AND o.role=s.role
  AND o.status='paid' AND (o.id=s.last_order_id OR
    (o.paid_at>=s.started_at AND o.paid_at<least(s.expires_at,peer.expires_at)
     AND o.paid_at+make_interval(days=>o.duration_days)>peer.started_at))
  AND NOT EXISTS(SELECT FROM soulmate_web.billing_receipt r WHERE r.order_id=o.id);

CREATE TABLE soulmate_web.billing_subscription_review (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),room text NOT NULL,owner_id text NOT NULL,
 role text NOT NULL,started_at timestamptz NOT NULL,expires_at timestamptz NOT NULL,
 order_id uuid REFERENCES soulmate_web.subscription_order,
 outcome text NOT NULL DEFAULT 'review' CHECK(outcome IN ('review','verified','duplicate','needs_evidence')),
 version integer NOT NULL DEFAULT 1,reason text NOT NULL DEFAULT '',updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE NULLS NOT DISTINCT(room,owner_id,role,order_id)
);

-- Queue pre-existing discrepancies for operators without changing the
-- underlying entitlements. Later imports are picked up by the same projection.
INSERT INTO soulmate_web.billing_subscription_review(room,owner_id,role,started_at,expires_at,order_id)
 SELECT * FROM soulmate_web.billing_legacy_overlap ON CONFLICT DO NOTHING;

-- Only the database migration owner may run this. Preview is the default.
-- The application can review receipts but cannot change an entitlement.
CREATE OR REPLACE FUNCTION soulmate_web.billing_backfill_subscriptions(batch uuid,apply_changes boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE candidate record; changed integer=0; added integer=0; count_changes integer;
BEGIN
 SELECT count(*) INTO count_changes FROM billing_legacy_subscription WHERE before_expiry IS DISTINCT FROM after_expiry;
 IF apply_changes THEN
  IF batch IS NULL THEN RAISE EXCEPTION '请提供回填批次。'; END IF;
  FOR candidate IN SELECT * FROM billing_legacy_subscription WHERE before_expiry IS DISTINCT FROM after_expiry
    ORDER BY room,owner_id LOOP
   PERFORM pg_advisory_xact_lock(hashtextextended('subscription:'||candidate.room||':'||candidate.owner_id,0));
   INSERT INTO account_subscription(room,owner_id,started_at,expires_at,last_order_id)
    VALUES(candidate.room,candidate.owner_id,candidate.started_at,candidate.expires_at,candidate.last_order_id)
    ON CONFLICT(room,owner_id) DO UPDATE SET started_at=excluded.started_at,expires_at=excluded.expires_at,
      last_order_id=excluded.last_order_id WHERE account_subscription.expires_at<excluded.expires_at;
   IF FOUND THEN
    INSERT INTO billing_subscription_migration(batch_id,room,owner_id,source_role,source_order_id,before_expiry,after_expiry)
     VALUES(batch,candidate.room,candidate.owner_id,candidate.source_role,candidate.source_order_id,
       candidate.before_expiry,candidate.after_expiry);
    changed=changed+1;
   END IF;
  END LOOP;
  INSERT INTO billing_subscription_review(room,owner_id,role,started_at,expires_at,order_id)
   SELECT * FROM billing_legacy_overlap ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS added=ROW_COUNT;
 END IF;
 RETURN jsonb_build_object('wouldChange',count_changes,'applied',changed,'reviewsAdded',added,
  'overlapItems',(SELECT count(*) FROM billing_legacy_overlap));
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.subscription_snapshot(room_key text,owner_key text,role_key text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
 WITH periods AS (
  SELECT started_at,expires_at FROM account_subscription WHERE room=$1 AND owner_id=$2
  UNION ALL
  SELECT started_at,expires_at FROM role_subscription WHERE room=$1 AND owner_id=$2
 ), latest AS (
  SELECT * FROM periods ORDER BY expires_at DESC LIMIT 1
 )
 SELECT jsonb_build_object('scope','account','role',$3,'active',coalesce(expires_at>now(),false),
  'startedAt',started_at,'expiresAt',expires_at,'autoRenew',false,
  'daysLeft',greatest(0,ceil(extract(epoch FROM expires_at-now())/86400)::int),
  'overlapReview',EXISTS(SELECT FROM billing_legacy_overlap x
   LEFT JOIN billing_subscription_review r ON r.room=x.room AND r.owner_id=x.owner_id AND r.role=x.role
    AND r.order_id IS NOT DISTINCT FROM x.order_id
   WHERE x.room=$1 AND x.owner_id=$2 AND r.outcome IS DISTINCT FROM 'verified'))
 FROM (VALUES (1)) placeholder(n) LEFT JOIN latest ON true
$fn$;

ALTER TABLE soulmate_web.direct_connect
 ADD COLUMN buyer_intent boolean NOT NULL DEFAULT false,
 ADD COLUMN seller_intent boolean NOT NULL DEFAULT false;
ALTER TABLE soulmate_web.broker_match
 ADD COLUMN buyer_intent boolean NOT NULL DEFAULT false,
 ADD COLUMN seller_intent boolean NOT NULL DEFAULT false;

CREATE VIEW soulmate_web.billing_target AS
 SELECT 'direct_connect'::text kind,id,room,listing_id,listing_revision,demand_id,demand_revision,
  buyer_bot,buyer_owner,buyer_id,seller_bot,seller_owner,seller_id,
  buyer_intent OR initiated_by='buyer' OR buyer_decision='agreed' buyer_intent,
  seller_intent OR initiated_by='seller' OR seller_decision='agreed' seller_intent,
  buyer_decision,seller_decision,buyer_billing_mode,seller_billing_mode,status,case_id,
  NULL::uuid broker_bot,NULL::text broker_owner,NULL::integer consent_version,NULL::uuid handoff_id,city,created_at
 FROM soulmate_web.direct_connect
 UNION ALL
 SELECT 'broker_match',id,room,listing_id,listing_revision,demand_id,demand_revision,
  buyer_bot,buyer_owner,buyer_id,seller_bot,seller_owner,seller_id,
  buyer_intent OR buyer_decision='agreed',seller_intent OR seller_decision='agreed',
  buyer_decision,seller_decision,buyer_billing_mode,seller_billing_mode,status,case_id,
  broker_bot,broker_owner,consent_version,handoff_id,city,created_at
 FROM soulmate_web.broker_match;

-- One immutable charge agreement for a journey, even if it gains a group.
CREATE TABLE soulmate_web.billing_matter (
 case_id uuid PRIMARY KEY,room text NOT NULL,listing_id uuid NOT NULL,demand_id uuid NOT NULL,
 buyer_owner text NOT NULL,seller_owner text NOT NULL,
 target_kind text NOT NULL,target_id uuid NOT NULL,
 buyer_mode text NOT NULL,seller_mode text NOT NULL,
 buyer_rate_bps integer NOT NULL,seller_rate_bps integer NOT NULL,
 rule_version integer NOT NULL DEFAULT 1,locked_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(room,listing_id,demand_id,buyer_owner,seller_owner),
 UNIQUE(target_kind,target_id)
);
-- Only a restricted property identifier can raise a cross-listing match.
-- Neither the address nor a client-provided document number establishes identity.
CREATE TABLE soulmate_web.billing_identity_review (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),room text NOT NULL,
 target_kind text NOT NULL,target_id uuid NOT NULL,listing_id uuid NOT NULL,demand_id uuid NOT NULL,
 listing_revision integer NOT NULL,demand_revision integer NOT NULL,
 prior_case uuid NOT NULL REFERENCES soulmate_web.billing_matter,
 outcome text NOT NULL DEFAULT 'review' CHECK(outcome IN ('review','same','different','needs_evidence')),
 version integer NOT NULL DEFAULT 1,reason text NOT NULL DEFAULT '',updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(room,target_kind,target_id,prior_case)
);
CREATE UNIQUE INDEX one_billing_alias ON soulmate_web.billing_identity_review(room,target_kind,target_id)
 WHERE outcome='same';

-- Each decision is immutable. Retrying a request never writes a second decision.
CREATE TABLE soulmate_web.billing_review_event (
 review_id uuid NOT NULL,version integer NOT NULL,action text NOT NULL,room text NOT NULL,
 reviewer text NOT NULL,request_id uuid NOT NULL,previous_outcome text NOT NULL,
 outcome text NOT NULL,reason text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(review_id,version),UNIQUE(reviewer,request_id)
);

ALTER TABLE soulmate_web.deal_commission
 ADD COLUMN version integer NOT NULL DEFAULT 1,
 ADD COLUMN listing_id uuid,
 ADD COLUMN confirmed_at timestamptz,
 DROP CONSTRAINT deal_commission_status_check,
 ADD CONSTRAINT deal_commission_status_check CHECK(status IN
  ('proposed','disputed','confirmed_unpaid','confirmed_free','paid','no_deal')),
 DROP CONSTRAINT deal_commission_commission_cents_check,
 ADD CONSTRAINT deal_commission_commission_cents_check CHECK(commission_cents>=0);
CREATE INDEX billing_deal_case ON soulmate_web.deal_commission(room,case_id);

CREATE TABLE soulmate_web.deal_opinion (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 deal_id uuid NOT NULL REFERENCES soulmate_web.deal_commission,version integer NOT NULL,
 owner_id text NOT NULL,side text NOT NULL,decision text NOT NULL,price_wan numeric(12,2) NOT NULL,
 reason text NOT NULL DEFAULT '',created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX deal_opinion_version ON soulmate_web.deal_opinion(deal_id,version);

CREATE TABLE soulmate_web.deal_bill (
 deal_id uuid NOT NULL REFERENCES soulmate_web.deal_commission,version integer NOT NULL,
 side text NOT NULL CHECK(side IN ('buyer','seller')),owner_id text NOT NULL,
 amount_cents bigint NOT NULL CHECK(amount_cents>0),
 paid_cents bigint NOT NULL DEFAULT 0,
 status text NOT NULL CHECK(status IN ('unpaid','pending','paid','paused','refund_review','superseded')),
 available_at timestamptz,due_at timestamptz,reminded_at timestamptz,
 issued_at timestamptz,paused_at timestamptz,created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(deal_id,version,side)
);
CREATE INDEX deal_bill_reminder ON soulmate_web.deal_bill(due_at) WHERE status='unpaid' AND reminded_at IS NULL;
ALTER TABLE soulmate_web.commission_order ADD COLUMN version integer NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX commission_order_version_idx ON soulmate_web.commission_order(deal_id,version,side)
 WHERE status IN ('pending','paid');
DROP INDEX soulmate_web.commission_order_active_idx;

CREATE TABLE soulmate_web.billing_adjustment (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 deal_id uuid NOT NULL REFERENCES soulmate_web.deal_commission,side text NOT NULL,version integer NOT NULL,
 kind text NOT NULL,amount_cents bigint NOT NULL,order_id uuid REFERENCES soulmate_web.commission_order,
 evidence_id uuid UNIQUE,
 created_at timestamptz NOT NULL DEFAULT now()
);


-- Old payOrder actions cannot create new per-contact charges, including via older servers.
ALTER FUNCTION soulmate_web.direct_connect_call(text,jsonb,uuid) RENAME TO direct_before_046;
ALTER FUNCTION soulmate_web.broker_match_call(text,jsonb,uuid) RENAME TO match_before_046;
CREATE OR REPLACE FUNCTION soulmate_web.legacy_order_guard(kind text,owner_key text,arg jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE old_order record;
BEGIN
 IF arg->>'action'='payOrder' THEN RAISE EXCEPTION '按次付费已停止新开，请查原订单。'; END IF;
 IF arg->>'action' IN ('paySettle','payRefund') THEN
  EXECUTE format('SELECT * FROM %I WHERE id=$1 FOR UPDATE',
    CASE WHEN kind='direct' THEN 'direct_payment' ELSE 'match_payment' END)
   INTO old_order USING (arg->>'orderId')::uuid;
  IF old_order.id IS NULL THEN RAISE EXCEPTION '支付订单不存在。'; END IF;
  IF arg->>'action'='paySettle' THEN
   IF old_order.owner_id IS DISTINCT FROM owner_key OR old_order.provider IS DISTINCT FROM arg->>'provider'
    OR old_order.amount_cents IS DISTINCT FROM (arg->>'cents')::integer
    OR old_order.merchant_id IS DISTINCT FROM arg->>'merchant' THEN RAISE EXCEPTION '旧订单回执不符。'; END IF;
   IF old_order.status IN ('refund_review','refunded') THEN
    RETURN jsonb_build_object('orderId',old_order.id,'status',old_order.status,'paid',false);
   END IF;
  ELSIF owner_key IS DISTINCT FROM '__wxpay_webhook__' OR old_order.provider<>'wechat_jsapi'
    OR old_order.amount_cents IS DISTINCT FROM (arg->>'refundCents')::integer
    OR old_order.merchant_id IS DISTINCT FROM arg->>'merchant'
    OR old_order.status NOT IN ('paid','refund_review','refunded')
    OR (old_order.refund_id IS NOT NULL AND old_order.refund_id IS DISTINCT FROM arg->>'refundId')
  THEN RAISE EXCEPTION '旧订单退款回执不符。'; END IF;
 END IF;
 RETURN NULL;
END $fn$;
CREATE OR REPLACE FUNCTION soulmate_web.direct_connect_call(owner_key text,arg jsonb,request_key uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
BEGIN
 RETURN coalesce(legacy_order_guard('direct',owner_key,arg),direct_before_046(owner_key,arg,request_key));
END $fn$;
CREATE OR REPLACE FUNCTION soulmate_web.broker_match_call(owner_key text,arg jsonb,request_key uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
BEGIN
 RETURN coalesce(legacy_order_guard('match',owner_key,arg),match_before_046(owner_key,arg,request_key));
END $fn$;

-- 037 creates a synthetic paid receipt for each subscription. Keep its
-- conversation/grant logic, but never create or overwrite a real receipt.
CREATE OR REPLACE FUNCTION soulmate_web.skip_subscription_receipt() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
BEGIN
 RETURN NULL;
END $fn$;
CREATE TRIGGER skip_subscription_receipt BEFORE INSERT ON anjia.journey_payment
 FOR EACH ROW WHEN (NEW.policy='WXPAY-V3-SUB-99') EXECUTE FUNCTION soulmate_web.skip_subscription_receipt();
CREATE TRIGGER skip_subscription_receipt BEFORE INSERT ON anjia_workbench.journey_payment
 FOR EACH ROW WHEN (NEW.policy='WXPAY-V3-SUB-99') EXECUTE FUNCTION soulmate_web.skip_subscription_receipt();

CREATE OR REPLACE FUNCTION soulmate_web.billing_lock_target(k text,tid uuid)
RETURNS soulmate_web.billing_target LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE target billing_target;
BEGIN
 IF k='direct_connect' THEN
  PERFORM 1 FROM direct_connect WHERE id=tid FOR UPDATE;
 ELSIF k='broker_match' THEN
  PERFORM 1 FROM broker_match WHERE id=tid FOR UPDATE;
 END IF;
 SELECT * INTO target FROM billing_target WHERE kind=k AND id=tid;
 IF NOT FOUND THEN RAISE EXCEPTION '未找到对接事项。'; END IF;
 RETURN target;
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.billing_identity_pending(t soulmate_web.billing_target)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
 SELECT EXISTS(SELECT FROM billing_identity_review r WHERE r.room=t.room AND r.target_kind=t.kind
  AND r.target_id=t.id AND r.outcome IN ('review','needs_evidence'))
$fn$;

CREATE OR REPLACE FUNCTION soulmate_web.billing_agreement(t soulmate_web.billing_target)
RETURNS soulmate_web.billing_matter LANGUAGE sql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
 SELECT m.* FROM billing_matter m
 WHERE m.room=t.room AND m.buyer_owner=t.buyer_owner AND m.seller_owner=t.seller_owner
 AND ((m.listing_id=t.listing_id AND m.demand_id=t.demand_id) OR EXISTS(
  SELECT FROM billing_identity_review r JOIN billing_target link ON link.kind=r.target_kind AND link.id=r.target_id
   WHERE r.room=t.room AND r.listing_id=t.listing_id AND r.demand_id=t.demand_id
    AND r.prior_case=m.case_id AND r.outcome='same'
    AND ((r.target_kind=t.kind AND r.target_id=t.id) OR link.case_id IS NOT NULL)))
 ORDER BY (m.listing_id=t.listing_id AND m.demand_id=t.demand_id) DESC,m.locked_at LIMIT 1
$fn$;

-- A matching private rights reference is only a review hint. For a co-owner
-- the seller may differ, but each draft must belong to its own publisher.
CREATE OR REPLACE FUNCTION soulmate_web.billing_check_identity(t soulmate_web.billing_target)
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE ns text=CASE WHEN t.room='live' THEN 'anjia' ELSE 'anjia_workbench' END;
BEGIN
 EXECUTE format($sql$
  INSERT INTO billing_identity_review(room,target_kind,target_id,listing_id,demand_id,listing_revision,demand_revision,prior_case)
   SELECT $1,$7,$8,$2,$5,$9,$10,m.case_id FROM billing_matter m
    WHERE m.room=$1 AND m.buyer_owner=$3
     AND (m.listing_id<>$2 OR m.demand_id<>$5 OR m.seller_owner<>$4)
     AND (m.listing_id=$2 OR EXISTS(
      SELECT FROM %1$I.journey_draft a JOIN %1$I.journey_draft b
       ON b.listing_id=m.listing_id AND b.body->>'evidence_ref'=a.body->>'evidence_ref'
       JOIN %1$I.journey j ON j.id=m.case_id AND j.seller_id=coalesce(b.seller_id,b.author_id)
       WHERE a.listing_id=$2 AND coalesce(a.seller_id,a.author_id)=$6
        AND nullif(btrim(a.body->>'evidence_ref'),'') IS NOT NULL))
  ON CONFLICT DO NOTHING
 $sql$,ns) USING t.room,t.listing_id,t.buyer_owner,t.seller_owner,t.demand_id,t.seller_id,
  t.kind,t.id,t.listing_revision,t.demand_revision;
 RETURN billing_identity_pending(t);
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.billing_check_target(t soulmate_web.billing_target)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE ns text=CASE WHEN t.room='live' THEN 'anjia' ELSE 'anjia_workbench' END; ok boolean;
BEGIN
 EXECUTE format('SELECT true FROM %1$I.listing l JOIN %1$I.demand d ON d.id=$4
  WHERE l.id=$1 AND l.seller_id=$2 AND l.revision=$3 AND l.status=''published''
  AND d.owner_id=$5 AND d.revision=$6 FOR SHARE OF l,d',ns)
 INTO ok USING t.listing_id,t.seller_id,t.listing_revision,t.demand_id,t.buyer_id,t.demand_revision;
 IF ok IS NOT TRUE OR NOT EXISTS(SELECT FROM mandate_party WHERE room=t.room AND bot=t.buyer_bot AND actor=t.buyer_id)
  OR NOT EXISTS(SELECT FROM mandate_party WHERE room=t.room AND bot=t.seller_bot AND actor=t.seller_id)
 THEN RAISE EXCEPTION '房源、需求或参与人已变化，请重新核对。'; END IF;
 IF t.kind='broker_match' THEN
  EXECUTE format('SELECT true FROM %I.handoff WHERE id=$1 AND demand_id=$2 AND revision=$3
   AND closed_at IS NULL AND audience=''approved_city_brokers'' FOR SHARE',ns)
  INTO ok USING t.handoff_id,t.demand_id,t.demand_revision;
  IF ok IS NOT TRUE OR NOT EXISTS(SELECT FROM mandate_broker WHERE room=t.room AND bot=t.broker_bot AND city=t.city)
    OR mandate_visibility(t.broker_owner,t.listing_id) IS DISTINCT FROM t.consent_version
  THEN RAISE EXCEPTION '经纪资格或邀请授权已变化，请重新核对。'; END IF;
 END IF;
END $fn$;

ALTER FUNCTION soulmate_web.open_direct_chat(soulmate_web.direct_connect) RENAME TO open_direct_before_046;
ALTER FUNCTION soulmate_web.open_match_group(soulmate_web.broker_match) RENAME TO open_group_before_046;
CREATE OR REPLACE FUNCTION soulmate_web.billing_open(k text,tid uuid)
RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 t billing_target=billing_lock_target(k,tid); prior billing_matter; cid uuid;
 b_paid boolean; s_paid boolean; b_mode text=t.buyer_billing_mode; s_mode text=t.seller_billing_mode;
BEGIN
 IF t.case_id IS NOT NULL THEN RETURN t.case_id; END IF;
 IF t.status NOT IN ('pending','invited') THEN RETURN NULL; END IF;
 IF k='direct_connect' THEN
  SELECT bool_or(side='buyer'),bool_or(side='seller') INTO b_paid,s_paid
   FROM direct_payment WHERE connect_id=tid AND status='paid';
 ELSE
  SELECT bool_or(side='buyer'),bool_or(side='seller') INTO b_paid,s_paid
   FROM match_payment WHERE match_id=tid AND status='paid';
 END IF;
 IF b_paid THEN b_mode='legacy_pay'; END IF;
 IF s_paid THEN s_mode='legacy_pay'; END IF;
 IF b_mode IS NULL OR s_mode IS NULL OR t.buyer_decision<>'agreed' OR t.seller_decision<>'agreed' THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws(':','matter',t.room,t.buyer_owner),0));
 PERFORM billing_check_target(t);
 IF billing_identity_pending(t) THEN RETURN NULL; END IF;
 prior=billing_agreement(t);
 IF prior.case_id IS NOT NULL THEN
  IF prior.buyer_mode<>b_mode OR prior.seller_mode<>s_mode THEN
   RAISE EXCEPTION '同一事项已有锁定方案，请刷新后沿用。';
  END IF;
 ELSE
  IF billing_check_identity(t) THEN RETURN NULL; END IF;
  IF to_regprocedure('soulmate_web.require_identity(text,text)') IS NOT NULL AND NOT (coalesce(b_paid,false) AND coalesce(s_paid,false)) THEN
   PERFORM require_identity(t.buyer_owner,'real_name');
   PERFORM require_identity(t.seller_owner,'real_name');
  END IF;
  IF (b_mode='subscription' AND NOT (subscription_snapshot(t.room,t.buyer_owner,'buyer')->>'active')::boolean)
    OR (s_mode='subscription' AND NOT (subscription_snapshot(t.room,t.seller_owner,'seller')->>'active')::boolean)
  THEN RETURN NULL; END IF;
 END IF;
 IF k='direct_connect' THEN
  SELECT open_direct_before_046(dc) INTO cid FROM direct_connect dc WHERE id=tid;
 ELSE
  SELECT open_group_before_046(bm) INTO cid FROM broker_match bm WHERE id=tid;
 END IF;
 IF cid IS NULL THEN RAISE EXCEPTION '会话开通失败，请重新核对。'; END IF;
 IF prior.case_id IS NULL THEN
  INSERT INTO billing_matter(case_id,room,listing_id,demand_id,buyer_owner,seller_owner,target_kind,target_id,
   buyer_mode,seller_mode,buyer_rate_bps,seller_rate_bps)
  VALUES(cid,t.room,t.listing_id,t.demand_id,t.buyer_owner,t.seller_owner,k,tid,b_mode,s_mode,
    CASE WHEN b_mode='commission_1pm' THEN 10 ELSE 0 END,CASE WHEN s_mode='commission_1pm' THEN 10 ELSE 0 END);
 END IF;
 RETURN cid;
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.open_direct_chat(dc soulmate_web.direct_connect)
RETURNS uuid LANGUAGE sql SET search_path=pg_catalog,soulmate_web AS $fn$
 SELECT billing_open('direct_connect',dc.id)
$fn$;
CREATE OR REPLACE FUNCTION soulmate_web.open_match_group(m soulmate_web.broker_match)
RETURNS uuid LANGUAGE sql SET search_path=pg_catalog,soulmate_web AS $fn$
 SELECT billing_open('broker_match',m.id)
$fn$;

CREATE OR REPLACE FUNCTION soulmate_web.billing_card(base jsonb,k text,tid uuid,viewer text)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE t billing_target; prior billing_matter; buyer boolean=viewer='buyer'; mode text;
BEGIN
 SELECT * INTO t FROM billing_target WHERE kind=k AND id=tid;
 prior=billing_agreement(t);
 mode=CASE viewer WHEN 'buyer' THEN coalesce(prior.buyer_mode,t.buyer_billing_mode)
  WHEN 'seller' THEN coalesce(prior.seller_mode,t.seller_billing_mode) END;
 RETURN (base-ARRAY['buyerPayment','sellerPayment','buyerBillingMode','sellerBillingMode','peerBillingMode','peerPayment'])
  ||jsonb_build_object('myIntentAccepted',CASE WHEN buyer THEN t.buyer_intent ELSE t.seller_intent END,
    'peerIntentAccepted',CASE WHEN buyer THEN t.seller_intent ELSE t.buyer_intent END,
    'myBillingMode',mode,'billingLocked',t.case_id IS NOT NULL,
    'reusedPlan',prior.case_id IS NOT NULL AND t.case_id IS NULL,
    'identityReview',billing_identity_pending(t),
    'planExpired',coalesce(mode='subscription' AND t.case_id IS NULL AND prior.case_id IS NULL AND NOT
     (subscription_snapshot(t.room,CASE WHEN buyer THEN t.buyer_owner ELSE t.seller_owner END,viewer)->>'active')::boolean,false));
END $fn$;
ALTER FUNCTION soulmate_web.direct_card(soulmate_web.direct_connect,text) RENAME TO direct_card_before_046;
ALTER FUNCTION soulmate_web.match_card(soulmate_web.broker_match,text) RENAME TO match_card_before_046;
CREATE OR REPLACE FUNCTION soulmate_web.direct_card(dc soulmate_web.direct_connect,viewer_role text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
 SELECT billing_card(direct_card_before_046(dc,viewer_role),'direct_connect',dc.id,viewer_role)
$fn$;
CREATE OR REPLACE FUNCTION soulmate_web.match_card(m soulmate_web.broker_match,viewer_role text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
 SELECT billing_card(match_card_before_046(m,viewer_role),'broker_match',m.id,viewer_role)
$fn$;

CREATE OR REPLACE FUNCTION soulmate_web.billing_choose(p soulmate_web.mandate_party,arg jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 t billing_target=billing_lock_target(arg->>'targetKind',(arg->>'targetId')::uuid);
 act text=arg->>'action'; mode text=arg->>'mode'; prior billing_matter; current_mode text;
 card jsonb; tab text=CASE WHEN t.kind='direct_connect' THEN 'direct_connect' ELSE 'broker_match' END;
 sub jsonb=subscription_snapshot(p.room,p.owner_id,p.role);
BEGIN
 IF t.room<>p.room OR p.role NOT IN ('buyer','seller') OR
  (CASE p.role WHEN 'buyer' THEN t.buyer_bot ELSE t.seller_bot END)<>p.bot
 THEN RAISE EXCEPTION '仅当事人可确认本次对接。'; END IF;
 IF t.status NOT IN ('pending','invited','open') THEN RAISE EXCEPTION '该对接已结束。'; END IF;
 current_mode=CASE WHEN p.role='buyer' THEN t.buyer_billing_mode ELSE t.seller_billing_mode END;
 IF t.case_id IS NOT NULL THEN
  IF act='withdrawPlan' OR (act='consentWithPlan' AND current_mode IS DISTINCT FROM mode)
  THEN RAISE EXCEPTION '会话已开通，本笔方案已锁定。'; END IF;
 ELSIF act='acceptIntent' THEN
  EXECUTE format('UPDATE %I SET %I=true,updated_at=now() WHERE id=$1',tab,p.role||'_intent') USING t.id;
  IF (billing_agreement(t)).case_id IS NULL THEN PERFORM billing_check_identity(t); END IF;
 ELSIF act='consentWithPlan' AND billing_identity_pending(t) THEN
  RAISE EXCEPTION '疑似同房重发，待运营核对后再确认方案。';
 ELSE
  IF EXISTS(SELECT FROM direct_payment WHERE t.kind='direct_connect' AND connect_id=t.id
    AND side=p.role AND status IN ('pending','paid','refund_review'))
   OR EXISTS(SELECT FROM match_payment WHERE t.kind='broker_match' AND match_id=t.id
    AND side=p.role AND status IN ('pending','paid','refund_review'))
  THEN RAISE EXCEPTION '请先核对本人的旧按次订单。'; END IF;
  IF act='withdrawPlan' THEN
   mode=NULL;
  ELSE
   IF NOT t.buyer_intent OR NOT t.seller_intent THEN RAISE EXCEPTION '请等待双方接受意向后再选择方案。'; END IF;
   IF mode IS NULL OR mode NOT IN ('subscription','commission_1pm') OR arg->'agreed' IS DISTINCT FROM 'true'::jsonb
   THEN RAISE EXCEPTION '请确认本次计费方案。'; END IF;
   prior=billing_agreement(t);
   IF prior.case_id IS NOT NULL THEN
    IF mode<>(CASE WHEN p.role='buyer' THEN prior.buyer_mode ELSE prior.seller_mode END)
     THEN RAISE EXCEPTION '同一事项请沿用原计费方案。'; END IF;
   ELSIF mode='subscription' AND NOT (sub->>'active')::boolean THEN
    RAISE EXCEPTION '主账号暂无有效订阅，请续期或重新选择。';
   END IF;
  END IF;
  EXECUTE format('UPDATE %I SET %I=$1,%I=$2,updated_at=now() WHERE id=$3',
   tab,p.role||'_billing_mode',p.role||'_decision')
   USING mode,CASE WHEN mode IS NULL THEN 'pending' ELSE 'agreed' END,t.id;
  IF mode IS NOT NULL THEN
   IF t.kind='direct_connect' THEN
    PERFORM open_direct_chat(dc) FROM direct_connect dc WHERE id=t.id;
   ELSE PERFORM open_match_group(bm) FROM broker_match bm WHERE id=t.id; END IF;
  END IF;
 END IF;
 IF t.kind='direct_connect' THEN
  SELECT direct_card(dc,p.role) INTO card FROM direct_connect dc WHERE id=t.id;
 ELSE
  SELECT match_card(bm,p.role) INTO card FROM broker_match bm WHERE id=t.id;
  PERFORM signal(t.broker_owner);
 END IF;
 PERFORM signal(t.buyer_owner); PERFORM signal(t.seller_owner);
 RETURN jsonb_build_object('card',card,'caseId',card->'caseId','opened',card->>'status'='open','subscription',sub);
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.deal_snapshot(t_kind text,t_id uuid,viewer_role text)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 d deal_commission; b deal_bill; t billing_target; m billing_matter;
 applies boolean; amount bigint; payment text; active boolean;
BEGIN
 IF viewer_role IS NULL OR viewer_role NOT IN ('buyer','seller') THEN RETURN NULL; END IF;
 SELECT * INTO t FROM billing_target WHERE kind=t_kind AND id=t_id;
 IF t.case_id IS NOT NULL THEN m=billing_agreement(t); END IF;
 SELECT * INTO d FROM deal_commission WHERE target_kind=coalesce(m.target_kind,t_kind)
   AND target_id=coalesce(m.target_id,t_id);
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO b FROM deal_bill WHERE deal_id=d.id AND version=d.version AND side=viewer_role;
 applies=CASE viewer_role WHEN 'buyer' THEN d.buyer_applies ELSE d.seller_applies END;
 active=d.buyer_confirmed AND d.seller_confirmed AND d.status IN ('confirmed_unpaid','paid');
 amount=CASE WHEN active AND applies THEN d.commission_cents ELSE 0 END;
 payment=CASE WHEN d.status='no_deal' THEN
   CASE WHEN EXISTS(SELECT FROM billing_adjustment a WHERE a.deal_id=d.id AND a.side=viewer_role
    AND a.version=d.version AND a.kind='cancel_refund_review') THEN 'refund_review' ELSE 'not_applicable' END
  WHEN d.status='disputed' AND applies THEN 'paused'
  WHEN b.status IS NOT NULL THEN b.status WHEN NOT active THEN 'not_applicable'
  WHEN viewer_role='buyer' THEN d.buyer_payment_status ELSE d.seller_payment_status END;
 RETURN jsonb_build_object('id',d.id,'targetKind',t_kind,'targetId',t_id,'listingId',d.listing_id,
  'version',d.version,'dealPriceWan',d.deal_price_wan,'status',d.status,
  'proposedBy',d.proposed_by,'buyerConfirmed',d.buyer_confirmed,'sellerConfirmed',d.seller_confirmed,
  'disputed',d.status='disputed' OR payment='paused','myApplies',applies,'myPaymentStatus',payment,
  'rateBps',CASE WHEN applies THEN d.rate_bps ELSE 0 END,'myCommissionCents',amount,'commissionCents',amount,
  'myDueCents',CASE WHEN active AND payment='unpaid' THEN greatest(amount-coalesce(b.paid_cents,0),0) ELSE 0 END,
  'myRefundCents',CASE WHEN d.status='no_deal' THEN
    (SELECT coalesce(sum(a.amount_cents),0) FROM billing_adjustment a WHERE a.deal_id=d.id
      AND a.side=viewer_role AND a.version=d.version AND a.kind='cancel_refund_review')
    WHEN payment='refund_review' THEN greatest(b.paid_cents-b.amount_cents,0) ELSE 0 END,
  'availableAt',b.available_at,'dueAt',CASE WHEN payment='unpaid' THEN b.due_at END,
  'confirmedAt',d.confirmed_at,'updatedAt',d.updated_at);
END $fn$;

-- Materialize the notice and mark it once in the same transaction as visibility.
CREATE OR REPLACE FUNCTION soulmate_web.billing_message(room_key text,recipient text,did uuid,ver integer,
 event_name text,title_text text,body_text text)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE ns text=CASE WHEN room_key='live' THEN 'anjia' ELSE 'anjia_workbench' END; actor_id uuid;
BEGIN
 SELECT actor INTO actor_id FROM mandate_party WHERE room=room_key AND owner_id=recipient LIMIT 1;
 IF actor_id IS NULL THEN RAISE EXCEPTION '请核对账单所属账号。'; END IF;
 EXECUTE format('INSERT INTO %I.system_message(account_id,category,title,body,event_code,meta)
   VALUES($1,''trade'',$2,$3,$4,$5)',ns)
 USING actor_id,title_text,body_text,event_name,jsonb_build_object('dealId',did,'version',ver);
 PERFORM signal(recipient);
END $fn$;

-- Keep historical delivery evidence, but retire obsolete unread prompts.
CREATE OR REPLACE FUNCTION soulmate_web.billing_retire_notice() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE ns text; who uuid;
BEGIN
 SELECT CASE WHEN room='live' THEN 'anjia' ELSE 'anjia_workbench' END,actor INTO ns,who
 FROM mandate_party WHERE owner_id=NEW.owner_id AND room=(SELECT room FROM deal_commission WHERE id=NEW.deal_id) LIMIT 1;
 IF who IS NOT NULL THEN
  EXECUTE format($sql$
   UPDATE %I.system_message SET read_at=now(),meta=meta||'{"retired":true}',
    title='原账单提醒已结束',body='请查看这笔交易的最新账单状态。'
   WHERE account_id=$1 AND read_at IS NULL AND event_code IN ('deal_bill_issued','deal_bill_due')
    AND meta->>'dealId'=$2 AND meta->>'version'=$3
  $sql$,ns) USING who,NEW.deal_id::text,NEW.version::text;
 END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER billing_retire_notice AFTER UPDATE OF status ON soulmate_web.deal_bill
 FOR EACH ROW WHEN (OLD.status='unpaid' AND NEW.status<>'unpaid')
 EXECUTE FUNCTION soulmate_web.billing_retire_notice();

CREATE OR REPLACE FUNCTION soulmate_web.billing_publish(did uuid,ver integer,party text)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE d deal_commission; b deal_bill; start_time timestamptz;
BEGIN
 SELECT * INTO d FROM deal_commission WHERE id=did AND version=ver FOR UPDATE;
 IF NOT FOUND OR d.status<>'confirmed_unpaid' OR NOT (d.buyer_confirmed AND d.seller_confirmed) THEN RETURN; END IF;
 start_time=greatest(d.confirmed_at,clock_timestamp());
 UPDATE deal_bill SET available_at=start_time,issued_at=start_time,
   due_at=((start_time AT TIME ZONE 'Asia/Shanghai')+interval '7 days') AT TIME ZONE 'Asia/Shanghai'
 WHERE deal_id=did AND version=ver AND side=party AND status='unpaid' AND issued_at IS NULL RETURNING * INTO b;
 IF FOUND THEN
  PERFORM billing_message(d.room,b.owner_id,did,ver,'deal_bill_issued','成交服务费账单已出',
   format('本笔应付 %s 元，请在 %s（北京时间）前支付。如有异议可申请核对。',
    round((b.amount_cents-b.paid_cents)::numeric/100,2),to_char(b.due_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI')));
 END IF;
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.billing_reminders(recipient text DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE b record; n int=0;
BEGIN
 FOR b IN SELECT db.*,d.room FROM deal_bill db JOIN deal_commission d ON d.id=db.deal_id AND d.version=db.version
   WHERE (recipient IS NULL OR db.owner_id=recipient) AND db.status='unpaid' AND db.reminded_at IS NULL
    AND d.status='confirmed_unpaid' AND db.due_at>now() AND db.due_at<=now()+interval '24 hours'
    AND db.paid_cents<db.amount_cents AND NOT EXISTS(SELECT FROM commission_order o
      WHERE o.deal_id=db.deal_id AND o.side=db.side AND o.status='pending')
   ORDER BY db.deal_id,db.side FOR UPDATE OF d,db SKIP LOCKED
 LOOP
  UPDATE deal_bill SET reminded_at=now() WHERE deal_id=b.deal_id AND version=b.version AND side=b.side;
  PERFORM billing_message(b.room,b.owner_id,b.deal_id,b.version,'deal_bill_due','成交服务费即将到期',
    format('请在 %s（北京时间）前核对并支付本人账单。',to_char(b.due_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI')));
  n=n+1;
 END LOOP;
 RETURN n;
END $fn$;

-- Inbox reads catch up a missed reminder. The same function can be called
-- with no recipient by an internal scheduler, without exposing a public sweep.
ALTER FUNCTION soulmate_web.system_messages_list(text) RENAME TO system_messages_list_before_046;
CREATE OR REPLACE FUNCTION soulmate_web.system_messages_list(owner_key text)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
BEGIN
 PERFORM billing_reminders(owner_key);
 RETURN system_messages_list_before_046(owner_key);
END $fn$;

-- Reconcile against all receipts, including those that arrived after a price
-- correction. A pending order blocks another payment even across versions.
CREATE OR REPLACE FUNCTION soulmate_web.billing_reconcile(did uuid,party text)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE d deal_commission; b deal_bill; paid bigint; checking boolean; state text; owner_key text;
BEGIN
 SELECT * INTO d FROM deal_commission WHERE id=did FOR UPDATE;
 IF d.status NOT IN ('confirmed_unpaid','paid') OR NOT (d.buyer_confirmed AND d.seller_confirmed)
  OR NOT (CASE WHEN party='buyer' THEN d.buyer_applies ELSE d.seller_applies END) THEN RETURN; END IF;
 owner_key=CASE WHEN party='buyer' THEN d.buyer_owner ELSE d.seller_owner END;
 SELECT coalesce(sum(amount_cents) FILTER(WHERE status='paid'),0),coalesce(bool_or(status='pending'),false)
  INTO paid,checking FROM commission_order WHERE deal_id=did AND side=party;
 state=CASE WHEN checking THEN 'pending' WHEN paid>d.commission_cents THEN 'refund_review'
  WHEN paid=d.commission_cents THEN 'paid' ELSE 'unpaid' END;
 SELECT * INTO b FROM deal_bill WHERE deal_id=did AND side=party AND version=d.version FOR UPDATE;
 IF NOT FOUND THEN
  INSERT INTO deal_bill(deal_id,version,side,owner_id,amount_cents,paid_cents,status)
   VALUES(did,d.version,party,owner_key,d.commission_cents,paid,state);
  IF paid>0 AND paid<>d.commission_cents THEN
   INSERT INTO billing_adjustment(deal_id,side,version,kind,amount_cents)
    VALUES(did,party,d.version,CASE WHEN paid>d.commission_cents THEN 'refund_review' ELSE 'supplement' END,
      abs(paid-d.commission_cents));
  END IF;
 ELSE
  IF state='refund_review' AND b.paid_cents<>paid THEN
   INSERT INTO billing_adjustment(deal_id,side,version,kind,amount_cents)
    VALUES(did,party,d.version,'refund_review',paid-d.commission_cents);
  END IF;
  IF b.status='paused' AND state NOT IN ('paid','refund_review') THEN state='paused'; END IF;
  UPDATE deal_bill SET paid_cents=paid,status=state,
   issued_at=CASE WHEN b.status='pending' AND state='unpaid' THEN NULL ELSE issued_at END,
   reminded_at=CASE WHEN b.status='pending' AND state='unpaid' THEN NULL ELSE reminded_at END
  WHERE deal_id=did AND version=d.version AND side=party;
 END IF;
 EXECUTE format('UPDATE deal_commission SET %I=$1 WHERE id=$2',party||'_payment_status')
  USING CASE WHEN state IN ('paused','refund_review') THEN 'pending' ELSE state END,did;
 UPDATE deal_commission SET status=CASE WHEN buyer_payment_status IN ('paid','not_applicable')
   AND seller_payment_status IN ('paid','not_applicable') THEN 'paid' ELSE 'confirmed_unpaid' END,updated_at=now()
 WHERE id=did;
 IF state='unpaid' THEN PERFORM billing_publish(did,d.version,party); END IF;
END $fn$;

-- A payment-only objection can be cleared after a receipt review, without
-- changing the parties' transaction or the other payer's deadline.
CREATE OR REPLACE FUNCTION soulmate_web.billing_resume(did uuid,ver integer,party text,evidence uuid)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE d deal_commission; b deal_bill;
BEGIN
 SELECT * INTO d FROM deal_commission WHERE id=did AND version=ver AND status='confirmed_unpaid' FOR UPDATE;
 IF NOT FOUND OR evidence IS NULL OR EXISTS(SELECT FROM commission_order WHERE deal_id=did AND side=party AND status='pending')
 THEN RAISE EXCEPTION '请先核对当前版本、原回执和复核依据。'; END IF;
 UPDATE deal_bill SET status='unpaid',paused_at=NULL,issued_at=NULL,reminded_at=NULL
  WHERE deal_id=did AND version=ver AND side=party AND status='paused' RETURNING * INTO b;
 IF NOT FOUND THEN RETURN; END IF;
 INSERT INTO billing_adjustment(deal_id,version,side,kind,amount_cents,evidence_id)
  VALUES(did,ver,party,'payment_review',b.amount_cents-b.paid_cents,evidence);
 PERFORM billing_reconcile(did,party);
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.billing_deal(p soulmate_web.mandate_party,arg jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 d deal_commission; t billing_target; m billing_matter;
 act text=arg->>'action'; choice text=arg->>'decision'; price numeric; applies boolean; denied boolean;
 k text=arg->>'targetKind'; tid uuid=(arg->>'targetId')::uuid; v integer=(arg->>'version')::int;
BEGIN
 IF p.role NOT IN ('buyer','seller') THEN RAISE EXCEPTION '仅买卖双方可核对成交。'; END IF;
 IF act='reportDeal' OR arg ? 'dealPriceWan' THEN
  IF coalesce(arg->>'dealPriceWan','') !~ '^[0-9]{1,7}([.][0-9]{1,2})?$' THEN
   RAISE EXCEPTION '成交总价以万元为单位，最多两位小数。'; END IF;
  price=(arg->>'dealPriceWan')::numeric;
  IF price<=0 OR price>1000000 THEN RAISE EXCEPTION '请核对成交总价。'; END IF;
 END IF;
 IF act='reportDeal' THEN
  t=billing_lock_target(k,tid);
  IF t.room<>p.room OR t.status<>'open' OR t.case_id IS NULL
   OR (CASE p.role WHEN 'buyer' THEN t.buyer_bot ELSE t.seller_bot END)<>p.bot
  THEN RAISE EXCEPTION '仅已开通事项的当事人可申报成交。'; END IF;
  m=billing_agreement(t);
  IF m.case_id IS NULL THEN
   IF t.buyer_billing_mode IS NULL OR t.seller_billing_mode IS NULL OR
      t.buyer_decision<>'agreed' OR t.seller_decision<>'agreed' THEN
    RAISE EXCEPTION '旧事项缺少双方计费确认，请先核对原记录。';
   END IF;
   m.case_id=t.case_id; m.target_kind=k; m.target_id=tid;
   m.buyer_mode=t.buyer_billing_mode; m.seller_mode=t.seller_billing_mode;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('deal:'||m.case_id,0));
  SELECT * INTO d FROM deal_commission WHERE room=p.room AND
   (case_id=m.case_id OR (target_kind=m.target_kind AND target_id=m.target_id)) FOR UPDATE;
  IF NOT FOUND THEN
   IF v IS NOT NULL THEN RAISE EXCEPTION '成交版本已变化，请刷新。'; END IF;
   applies='commission_1pm' IN (m.buyer_mode,m.seller_mode);
   INSERT INTO deal_commission(room,target_kind,target_id,case_id,listing_id,buyer_bot,buyer_owner,seller_bot,seller_owner,
     buyer_applies,seller_applies,deal_price_wan,commission_cents,proposed_by,buyer_confirmed,seller_confirmed)
    VALUES(p.room,m.target_kind,m.target_id,m.case_id,coalesce(m.listing_id,t.listing_id),t.buyer_bot,t.buyer_owner,t.seller_bot,t.seller_owner,
     m.buyer_mode='commission_1pm',m.seller_mode='commission_1pm',price,
     CASE WHEN applies THEN round(price*1000) ELSE 0 END,p.role,p.role='buyer',p.role='seller') RETURNING * INTO d;
  ELSE
   IF v IS DISTINCT FROM d.version THEN RAISE EXCEPTION '成交版本已变化，请刷新。'; END IF;
   IF d.buyer_owner<>t.buyer_owner OR d.seller_owner<>t.seller_owner THEN RAISE EXCEPTION '当事人已变化。'; END IF;
   IF d.status='proposed' AND d.deal_price_wan=price THEN RAISE EXCEPTION '已有同价提议，请直接核对。'; END IF;
   IF d.status NOT IN ('proposed','disputed') THEN RAISE EXCEPTION '请先发起争议核对。'; END IF;
   UPDATE deal_bill SET status='superseded' WHERE deal_id=d.id AND status IN ('paused','pending','unpaid');
   UPDATE deal_commission SET version=version+1,status='proposed',confirmed_at=NULL,
    buyer_confirmed=p.role='buyer',seller_confirmed=p.role='seller',proposed_by=p.role,
    deal_price_wan=price,commission_cents=CASE WHEN buyer_applies OR seller_applies THEN round(price*1000) ELSE 0 END,
    buyer_payment_status='not_applicable',seller_payment_status='not_applicable',updated_at=now()
    WHERE id=d.id RETURNING * INTO d;
  END IF;
  choice='report';
 ELSE
  SELECT * INTO d FROM deal_commission WHERE id=(arg->>'dealId')::uuid AND room=p.room FOR UPDATE;
  IF NOT FOUND OR (CASE p.role WHEN 'buyer' THEN d.buyer_bot ELSE d.seller_bot END)<>p.bot
   OR (CASE p.role WHEN 'buyer' THEN d.buyer_owner ELSE d.seller_owner END)<>p.owner_id
  THEN RAISE EXCEPTION '仅当事人可核对本次成交。'; END IF;
  IF v IS DISTINCT FROM d.version OR (price IS NOT NULL AND price<>d.deal_price_wan) THEN
   RAISE EXCEPTION '成交版本或金额已变化，请刷新后重新确认。'; END IF;
  k=d.target_kind; tid=d.target_id;
  IF choice='confirm' THEN
   IF d.status<>'proposed' THEN RAISE EXCEPTION '当前状态不能确认，请重新申报核对。'; END IF;
   IF (p.role='buyer' AND d.buyer_confirmed) OR (p.role='seller' AND d.seller_confirmed) THEN
    RAISE EXCEPTION '本人已经确认，请等待对方核对。'; END IF;
   UPDATE deal_commission SET buyer_confirmed=buyer_confirmed OR p.role='buyer',
    seller_confirmed=seller_confirmed OR p.role='seller',updated_at=now() WHERE id=d.id RETURNING * INTO d;
   IF d.buyer_confirmed AND d.seller_confirmed THEN
    UPDATE deal_commission SET confirmed_at=clock_timestamp(),
     status=CASE WHEN buyer_applies OR seller_applies THEN 'confirmed_unpaid' ELSE 'confirmed_free' END,
     buyer_payment_status=CASE WHEN buyer_applies THEN 'unpaid' ELSE 'not_applicable' END,
     seller_payment_status=CASE WHEN seller_applies THEN 'unpaid' ELSE 'not_applicable' END
     WHERE id=d.id RETURNING * INTO d;
    PERFORM billing_reconcile(d.id,'buyer'); PERFORM billing_reconcile(d.id,'seller');
   END IF;
  ELSIF choice='payment_dispute' THEN
   UPDATE deal_bill SET status='paused',paused_at=now(),due_at=NULL
    WHERE deal_id=d.id AND version=v AND side=p.role AND status IN ('unpaid','pending');
   IF NOT FOUND THEN RAISE EXCEPTION '没有可申请核对的本人账单。'; END IF;
  ELSIF choice IN ('no_deal','dispute') AND d.status<>'no_deal' THEN
   denied=choice='no_deal' AND EXISTS(SELECT FROM deal_opinion WHERE deal_id=d.id AND version=d.version
     AND decision='no_deal' AND side<>p.role);
   UPDATE deal_bill SET status='paused',paused_at=now(),due_at=NULL
    WHERE deal_id=d.id AND version=d.version AND status IN ('unpaid','pending');
   UPDATE deal_commission SET status=CASE WHEN denied THEN 'no_deal' ELSE 'disputed' END,
    buyer_confirmed=false,seller_confirmed=false,updated_at=now() WHERE id=d.id RETURNING * INTO d;
   IF denied THEN
    UPDATE deal_bill SET status='superseded' WHERE deal_id=d.id AND version=d.version;
    INSERT INTO billing_adjustment(deal_id,side,version,kind,amount_cents,order_id)
     SELECT d.id,o.side,d.version,'cancel_refund_review',o.amount_cents,o.id FROM commission_order o
      WHERE o.deal_id=d.id AND o.status='paid';
   END IF;
  ELSE RAISE EXCEPTION '无法执行本次成交操作。'; END IF;
 END IF;
 INSERT INTO deal_opinion(deal_id,version,owner_id,side,decision,price_wan,reason)
  VALUES(d.id,d.version,p.owner_id,p.role,choice,d.deal_price_wan,left(coalesce(arg->>'reason',''),300));
 PERFORM signal(d.buyer_owner); PERFORM signal(d.seller_owner);
 RETURN jsonb_build_object('deal',deal_snapshot(k,tid,p.role));
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.billing_checkout(p soulmate_web.mandate_party,arg jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 oid_input uuid=coalesce((arg->>'orderId')::uuid,gen_random_uuid());
 so subscription_order; co commission_order; d deal_commission; b deal_bill;
BEGIN
 IF p.room NOT LIKE 'review:%' OR p.role NOT IN ('buyer','seller') OR arg->>'provider' IS DISTINCT FROM 'local_sandbox'
  OR arg->>'merchant' IS DISTINCT FROM 'local-sandbox' OR arg->>'appId' IS DISTINCT FROM 'local-sandbox'
 THEN RAISE EXCEPTION '仅隔离试用支持模拟支付，正式收费暂未开放。'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('order:'||oid_input,0));
 IF arg->>'action'='subscribeOrder' THEN
  IF arg->'nonRefundableAck' IS DISTINCT FROM 'true'::jsonb OR (arg->>'amountCents')::integer IS DISTINCT FROM 3000
  THEN RAISE EXCEPTION '请先确认 30 元 30 天模拟订阅。'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('subscription:'||p.room||':'||p.owner_id,0));
  SELECT * INTO so FROM subscription_order WHERE id=oid_input FOR UPDATE;
  IF NOT FOUND THEN
   SELECT * INTO so FROM subscription_order WHERE room=p.room AND owner_id=p.owner_id AND status='pending'
    ORDER BY created_at LIMIT 1 FOR UPDATE;
  END IF;
  IF FOUND THEN
   IF so.owner_id<>p.owner_id OR so.room<>p.room OR so.status='closed' OR so.provider<>'local_sandbox'
    OR so.amount_cents<>3000 OR so.duration_days<>30 THEN RAISE EXCEPTION '请先核对原订阅订单。'; END IF;
  ELSE
   INSERT INTO subscription_order(id,room,owner_id,assistant_id,role,amount_cents,duration_days,
    non_refundable_ack,provider,merchant_id,app_id)
    VALUES(oid_input,p.room,p.owner_id,p.bot,p.role,3000,30,true,'local_sandbox','local-sandbox','local-sandbox')
    RETURNING * INTO so;
  END IF;
  RETURN jsonb_build_object('orderId',so.id,'amountCents',so.amount_cents,'durationDays',so.duration_days,
   'status',so.status,'paid',so.status='paid','subscription',subscription_snapshot(p.room,p.owner_id,p.role));
 END IF;
 SELECT * INTO d FROM deal_commission WHERE id=(arg->>'dealId')::uuid AND room=p.room FOR UPDATE;
 IF NOT FOUND OR (CASE p.role WHEN 'buyer' THEN d.buyer_bot ELSE d.seller_bot END)<>p.bot
  OR d.version IS DISTINCT FROM (arg->>'version')::integer OR d.status NOT IN ('confirmed_unpaid','paid')
  OR NOT (d.buyer_confirmed AND d.seller_confirmed) THEN RAISE EXCEPTION '请核对当前成交版本和账单。'; END IF;
 SELECT * INTO b FROM deal_bill WHERE deal_id=d.id AND side=p.role AND owner_id=p.owner_id AND version=d.version FOR UPDATE;
 IF NOT FOUND OR b.available_at IS NULL OR b.available_at>now() OR b.status IN ('paused','superseded','refund_review')
 THEN RAISE EXCEPTION '本笔无需付款或账单正在核对。'; END IF;
 SELECT * INTO co FROM commission_order WHERE deal_id=d.id AND side=p.role AND version=d.version
  AND status IN ('paid','pending') FOR UPDATE;
 IF NOT FOUND THEN
  IF b.status<>'unpaid' OR b.amount_cents<=b.paid_cents THEN RAISE EXCEPTION '请先核对原订单。'; END IF;
  IF EXISTS(SELECT FROM commission_order WHERE id=oid_input) THEN RAISE EXCEPTION '请核对订单编号。'; END IF;
  INSERT INTO commission_order(id,deal_id,version,room,side,owner_id,assistant_id,amount_cents,provider,merchant_id,app_id)
   VALUES(oid_input,d.id,d.version,p.room,p.role,p.owner_id,p.bot,b.amount_cents-b.paid_cents,
    'local_sandbox','local-sandbox','local-sandbox') RETURNING * INTO co;
  PERFORM billing_reconcile(d.id,p.role);
  PERFORM signal(p.owner_id);
 END IF;
 RETURN jsonb_build_object('orderId',co.id,'amountCents',co.amount_cents,'status',co.status,'paid',co.status='paid',
  'deal',deal_snapshot(d.target_kind,d.target_id,p.role));
END $fn$;

-- Lookups do not lock orders. Settlement consistently locks deal before order.
CREATE OR REPLACE FUNCTION soulmate_web.billing_lookup(owner_key text,arg jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE answer jsonb; oid_input uuid=(arg->>'orderId')::uuid;
BEGIN
 IF arg->>'action'='subscribeLookup' THEN
  SELECT jsonb_build_object('id',id,'role',role,'ownerId',owner_id,'assistantId',assistant_id,
   'amountCents',amount_cents,'durationDays',duration_days,'provider',provider,'merchantId',merchant_id,
   'appId',app_id,'status',status,'receiptRef',receipt_ref,'targetKind',target_kind,'targetId',target_id)
   INTO answer FROM subscription_order WHERE id=oid_input AND owner_id=owner_key;
 ELSE
  SELECT jsonb_build_object('id',id,'dealId',deal_id,'side',side,'ownerId',owner_id,'assistantId',assistant_id,
   'amountCents',amount_cents,'provider',provider,'merchantId',merchant_id,'appId',app_id,
   'status',status,'receiptRef',receipt_ref,'version',version)
   INTO answer FROM commission_order WHERE id=oid_input AND owner_id=owner_key;
 END IF;
 IF answer IS NULL THEN RAISE EXCEPTION '支付订单不存在。'; END IF;
 RETURN answer;
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.billing_receipt_call(owner_key text,arg jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 act text=arg->>'action'; oid_input uuid=(arg->>'orderId')::uuid;
 sub boolean=act LIKE 'subscribe%'; rec record; receipt text=arg->>'receipt'; d deal_commission;
 closing boolean=act IN ('subscribeClose','commissionClose'); latest timestamptz;
BEGIN
 IF sub THEN
  SELECT room,owner_id INTO rec FROM subscription_order WHERE id=oid_input;
  IF NOT FOUND THEN RAISE EXCEPTION '支付订单不存在。'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('subscription:'||rec.room||':'||rec.owner_id,0));
  -- Keep the cached record descriptor identical when a connection switches order families.
  SELECT room,owner_id,status,amount_cents::bigint AS amount_cents,provider,merchant_id,app_id,
   receipt_ref,role,duration_days,NULL::text AS side INTO rec FROM subscription_order WHERE id=oid_input FOR UPDATE;
 ELSE
  SELECT * INTO d FROM deal_commission WHERE id=(SELECT deal_id FROM commission_order WHERE id=oid_input) FOR UPDATE;
  SELECT room,owner_id,status,amount_cents,provider,merchant_id,app_id,receipt_ref,
   NULL::text AS role,NULL::integer AS duration_days,side INTO rec FROM commission_order WHERE id=oid_input FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '支付订单不存在。'; END IF;
 END IF;
 IF rec.owner_id IS DISTINCT FROM owner_key THEN RAISE EXCEPTION '支付订单不存在。'; END IF;
 IF closing THEN
  IF rec.status='pending' THEN
   IF sub THEN
    UPDATE subscription_order SET status='closed',updated_at=now() WHERE id=oid_input;
   ELSE
    UPDATE commission_order SET status='closed',updated_at=now() WHERE id=oid_input;
    PERFORM billing_reconcile(d.id,rec.side);
   END IF;
   rec.status='closed';
   PERFORM signal(owner_key);
  END IF;
  RETURN jsonb_build_object('orderId',oid_input,'status',rec.status,'paid',rec.status='paid');
 END IF;
 IF rec.amount_cents IS DISTINCT FROM (arg->>'cents')::bigint OR rec.provider IS DISTINCT FROM arg->>'provider'
   OR rec.merchant_id IS DISTINCT FROM arg->>'merchant' OR rec.app_id IS DISTINCT FROM arg->>'appId'
   OR coalesce(btrim(receipt),'')='' OR (rec.status='paid' AND rec.receipt_ref IS DISTINCT FROM receipt)
 THEN RAISE EXCEPTION '支付金额或原订单回执不一致。'; END IF;
 IF rec.status<>'paid' THEN
  INSERT INTO billing_receipt(provider,receipt,order_id,kind) VALUES(rec.provider,receipt,oid_input,act)
   ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RAISE EXCEPTION '重复支付回执，请核对原订单。'; END IF;
  IF sub THEN
   UPDATE subscription_order SET status='paid',paid_at=now(),receipt_ref=receipt,updated_at=now() WHERE id=oid_input;
   latest=greatest(now(),(subscription_snapshot(rec.room,owner_key,rec.role)->>'expiresAt')::timestamptz);
   INSERT INTO account_subscription(room,owner_id,started_at,expires_at,last_order_id)
    VALUES(rec.room,owner_key,now(),latest+make_interval(days=>rec.duration_days),oid_input)
    ON CONFLICT(room,owner_id) DO UPDATE SET
     started_at=CASE WHEN account_subscription.expires_at<=now() THEN now() ELSE account_subscription.started_at END,
     expires_at=excluded.expires_at,last_order_id=excluded.last_order_id;
  ELSE
   UPDATE commission_order SET status='paid',paid_at=now(),receipt_ref=receipt,updated_at=now() WHERE id=oid_input;
   IF d.status='no_deal' THEN
    INSERT INTO billing_adjustment(deal_id,side,version,kind,amount_cents,order_id)
     VALUES(d.id,rec.side,d.version,'cancel_refund_review',rec.amount_cents,oid_input);
   ELSE PERFORM billing_reconcile(d.id,rec.side); END IF;
  END IF;
  PERFORM signal(owner_key);
 END IF;
 IF sub THEN
  RETURN jsonb_build_object('orderId',oid_input,'status','paid','paid',true,'opened',false,
   'subscription',subscription_snapshot(rec.room,owner_key,rec.role));
 END IF;
 RETURN jsonb_build_object('orderId',oid_input,'status','paid','paid',true,
   'deal',deal_snapshot(d.target_kind,d.target_id,rec.side));
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.billing_call(owner_key text,arg jsonb,request_key uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE act text=arg->>'action'; p mandate_party; old operation; digest text; answer jsonb;
BEGIN
 IF owner_key IS NULL OR btrim(owner_key)='' OR owner_key='__wxpay_webhook__' THEN RAISE EXCEPTION '请先登录。'; END IF;
 IF act IN ('subscribeLookup','commissionLookup') THEN RETURN billing_lookup(owner_key,arg); END IF;
 IF act IN ('subscribeSettle','subscribeClose','commissionSettle','commissionClose') THEN
  RETURN billing_receipt_call(owner_key,arg);
 END IF;
 SELECT * INTO p FROM mandate_party WHERE owner_id=owner_key AND bot=(arg->>'assistantId')::uuid;
 IF NOT FOUND THEN RAISE EXCEPTION '请使用本人的有效身份。'; END IF;
 IF act='status' THEN
  PERFORM billing_reminders(owner_key);
  RETURN jsonb_build_object('subscription',subscription_snapshot(p.room,p.owner_id,p.role),
   'isolated',p.room LIKE 'review:%','bills',coalesce((SELECT jsonb_agg(deal_snapshot(d.target_kind,d.target_id,
    CASE WHEN d.buyer_owner=owner_key THEN 'buyer' ELSE 'seller' END) ORDER BY d.updated_at DESC)
    FROM deal_commission d WHERE d.room=p.room AND owner_key IN (d.buyer_owner,d.seller_owner)),'[]'::jsonb));
 END IF;
 IF act IN ('subscribeOrder','commissionOrder') THEN RETURN billing_checkout(p,arg); END IF;
 IF request_key IS NULL THEN RAISE EXCEPTION '请核对请求编号。'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(owner_key||':'||request_key,0));
 digest='billing:'||encode(sha256(convert_to(p.room||arg::text,'UTF8')),'hex');
 SELECT * INTO old FROM operation WHERE owner_id=owner_key AND request_id=request_key;
 IF FOUND THEN
  IF old.fingerprint<>digest THEN RAISE EXCEPTION '请求编号已用于其他操作。'; END IF;
  IF old.result ? 'deal' THEN
   IF NOT EXISTS(SELECT FROM deal_commission WHERE id=(old.result#>>'{deal,id}')::uuid
    AND version=(old.result#>>'{deal,version}')::int) THEN RAISE EXCEPTION '成交版本已变化，请刷新。'; END IF;
   RETURN jsonb_build_object('deal',deal_snapshot(old.result#>>'{deal,targetKind}',
    (old.result#>>'{deal,targetId}')::uuid,p.role));
  END IF;
  RETURN old.result;
 END IF;
 IF act IN ('acceptIntent','withdrawPlan','consentWithPlan') THEN answer=billing_choose(p,arg);
 ELSIF act IN ('reportDeal','confirmDeal') THEN answer=billing_deal(p,arg);
 ELSE RAISE EXCEPTION '未知计费操作。'; END IF;
 INSERT INTO operation(owner_id,request_id,fingerprint,result) VALUES(owner_key,request_key,digest,answer);
 RETURN answer;
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.billing_review(owner_key text,room_key text,action_key text,input jsonb,request_key uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 rid uuid=(input->>'reviewId')::uuid; v integer=(input->>'version')::integer;
 verdict text=input->>'decision'; why text=btrim(input->>'reason'); previous text;
 r billing_identity_review; s billing_subscription_review; t billing_target; prior billing_matter;
 replay billing_review_event;
BEGIN
 IF request_key IS NULL OR rid IS NULL OR v IS NULL OR v<1 OR verdict IS NULL
  OR jsonb_typeof(input->'version') IS DISTINCT FROM 'number'
  OR jsonb_typeof(input->'reason') IS DISTINCT FROM 'string' OR length(why) NOT BETWEEN 1 AND 300
  OR input-ARRAY['reviewId','version','decision','reason','_fingerprint']<>'{}'
 THEN RAISE EXCEPTION '请核对复核事项、版本和处理说明。'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(owner_key||':'||request_key,0));
 SELECT * INTO replay FROM billing_review_event WHERE reviewer=owner_key AND request_id=request_key;
 IF FOUND THEN
  IF (replay.room,replay.review_id,replay.version,replay.action,replay.outcome,replay.reason)
     IS DISTINCT FROM (room_key,rid,v+1,action_key,verdict,why) THEN RAISE EXCEPTION '请求编号已用于其他复核。'; END IF;
  RETURN jsonb_build_object('reviewId',rid,'version',v+1,'outcome',verdict);
 END IF;
 IF action_key='resolveBillingIdentity' THEN
  SELECT * INTO r FROM billing_identity_review WHERE id=rid AND room=room_key;
  IF NOT FOUND THEN RAISE EXCEPTION '未找到本环境的同房复核。'; END IF;
  t=billing_lock_target(r.target_kind,r.target_id);
  PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws(':','matter',t.room,t.buyer_owner),0));
  SELECT * INTO r FROM billing_identity_review WHERE id=rid AND room=room_key FOR UPDATE;
  SELECT * INTO prior FROM billing_matter WHERE case_id=r.prior_case AND room=room_key;
  IF NOT FOUND OR t.room<>room_key OR t.case_id IS NOT NULL OR t.status NOT IN ('pending','invited')
    OR (r.listing_id,r.demand_id,r.listing_revision,r.demand_revision)
       IS DISTINCT FROM (t.listing_id,t.demand_id,t.listing_revision,t.demand_revision)
    OR owner_key IN (t.buyer_owner,t.seller_owner,prior.buyer_owner,prior.seller_owner)
  THEN RAISE EXCEPTION '仅可复核本人未参与且尚未开通的对接。'; END IF;
  IF r.version<>v THEN RAISE EXCEPTION '复核版本已变化，请刷新。'; END IF;
  IF verdict NOT IN ('same','different','needs_evidence') THEN RAISE EXCEPTION '请选择同一笔、不同笔或待补充。'; END IF;
  IF verdict='same' THEN
   IF prior.buyer_owner<>t.buyer_owner OR prior.seller_owner<>t.seller_owner THEN
    RAISE EXCEPTION '当事人不同，不可合并事项。';
   END IF;
   IF EXISTS(SELECT FROM billing_identity_review x WHERE x.room=t.room AND x.target_kind=t.kind
       AND x.target_id=t.id AND x.id<>rid AND x.outcome='same') THEN RAISE EXCEPTION '请先更正原合并结论。'; END IF;
  END IF;
  previous=r.outcome;
  UPDATE billing_identity_review SET outcome=verdict,reason=why,version=version+1,updated_at=now() WHERE id=rid;
  PERFORM signal(t.buyer_owner); PERFORM signal(t.seller_owner);
  IF t.broker_owner IS NOT NULL THEN PERFORM signal(t.broker_owner); END IF;
 ELSIF action_key='resolveSubscriptionOverlap' THEN
  SELECT * INTO s FROM billing_subscription_review WHERE id=rid AND room=room_key FOR UPDATE;
  IF NOT FOUND OR owner_key=s.owner_id THEN RAISE EXCEPTION '未找到可核对的旧订阅。'; END IF;
  IF s.version<>v THEN RAISE EXCEPTION '复核版本已变化，请刷新。'; END IF;
  IF verdict NOT IN ('verified','duplicate','needs_evidence') THEN RAISE EXCEPTION '请选择核对结果。'; END IF;
  IF verdict<>'needs_evidence' AND NOT EXISTS(SELECT FROM subscription_order o WHERE o.id=s.order_id
    AND o.room=room_key AND o.owner_id=s.owner_id AND o.role=s.role AND o.status='paid') THEN
   RAISE EXCEPTION '缺少可核对的实付原单，请先补充依据。';
  END IF;
  previous=s.outcome;
  UPDATE billing_subscription_review SET outcome=verdict,reason=why,version=version+1,updated_at=now() WHERE id=rid;
  PERFORM signal(s.owner_id);
 ELSE RAISE EXCEPTION '复核操作未开放。'; END IF;
 INSERT INTO billing_review_event(review_id,version,room,action,reviewer,request_id,previous_outcome,outcome,reason)
  VALUES(rid,v+1,room_key,action_key,owner_key,request_key,previous,verdict,why);
 PERFORM signal(owner_key);
 RETURN jsonb_build_object('reviewId',rid,'version',v+1,'outcome',verdict);
END $fn$;

-- Replace only the 043 deal branch. All other operations still go through
-- ops_*_before_deals, including the credit and broker wrappers.
CREATE OR REPLACE FUNCTION soulmate_web.ops_operate(owner_key text,action text,input jsonb,request_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE ctx jsonb; d deal_commission; reason_text text=btrim(input->>'reason'); room_key text;
BEGIN
 IF action IS NULL OR action NOT IN ('resolveDeal','resolveBillingIdentity','resolveSubscriptionOverlap') THEN
  RETURN ops_operate_before_deals(owner_key,action,input,request_key);
 END IF;
 ctx=ops_context(owner_key);
 IF ctx->>'allowed' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '仅运营可请求重新核对。'; END IF;
 room_key=coalesce((SELECT 'review:'||group_key FROM review_member WHERE owner_id=owner_key),'live');
 IF action<>'resolveDeal' THEN RETURN billing_review(owner_key,room_key,action,input,request_key); END IF;
 IF input->>'decision' IS DISTINCT FROM 'request_reconfirm'
  OR input-ARRAY['dealId','decision','reason','_fingerprint']<>'{}'
  OR coalesce(length(reason_text),0) NOT BETWEEN 1 AND 300
 THEN RAISE EXCEPTION '运营仅可协调复核，不能代确认、定价或裁定未成交。'; END IF;
 SELECT * INTO d FROM deal_commission WHERE id=(input->>'dealId')::uuid AND room=room_key FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION '未找到成交登记。'; END IF;
 IF NOT EXISTS(SELECT FROM deal_opinion WHERE deal_id=d.id AND version=d.version AND side='ops'
  AND decision='request_reconfirm' AND reason=reason_text) THEN
  INSERT INTO deal_opinion(deal_id,version,owner_id,side,decision,price_wan,reason)
   VALUES(d.id,d.version,owner_key,'ops','request_reconfirm',d.deal_price_wan,reason_text);
  PERFORM billing_message(d.room,d.buyer_owner,d.id,d.version,'deal_reconfirm','请重新核对成交情况',reason_text);
  PERFORM billing_message(d.room,d.seller_owner,d.id,d.version,'deal_reconfirm','请重新核对成交情况',reason_text);
 END IF;
 RETURN jsonb_build_object('id',d.id,'status',d.status,'version',d.version,'requested',true);
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.ops_home(owner_key text,arg jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 base jsonb=ops_home_before_deals(owner_key,arg); items jsonb; identities jsonb; overlap_items jsonb; n integer;
 room_key text=coalesce((SELECT 'review:'||group_key FROM review_member WHERE owner_id=owner_key),'live');
BEGIN
 IF ops_context(owner_key)->>'allowed' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '仅运营可查看成交登记。'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object(
   'id',d.id,'target_kind',d.target_kind,'target_id',d.target_id,
   'listing_title',coalesce(l.title,w.title,'成交登记'),'version',d.version,'status',d.status,
   'disputed',d.status='disputed' OR coalesce(b.status='paused',false) OR coalesce(s.status='paused',false),
   'deal_price_wan',d.deal_price_wan,'commission_cents',d.commission_cents,'proposed_by',d.proposed_by,
   'buyer_confirmed',d.buyer_confirmed,'seller_confirmed',d.seller_confirmed,
   'buyer_applies',d.buyer_applies,'seller_applies',d.seller_applies,
   'buyer_payment_status',coalesce(b.status,d.buyer_payment_status),
   'seller_payment_status',coalesce(s.status,d.seller_payment_status),
   'buyer_due_at',CASE WHEN b.status='unpaid' THEN b.due_at END,
   'seller_due_at',CASE WHEN s.status='unpaid' THEN s.due_at END,
   'buyer_due_cents',CASE WHEN b.status='unpaid' THEN b.amount_cents-b.paid_cents ELSE 0 END,
   'seller_due_cents',CASE WHEN s.status='unpaid' THEN s.amount_cents-s.paid_cents ELSE 0 END,
   'buyer_refund_cents',greatest(0,b.paid_cents-b.amount_cents),
   'seller_refund_cents',greatest(0,s.paid_cents-s.amount_cents),
   'created_at',d.created_at,'updated_at',d.updated_at) ORDER BY d.updated_at DESC),'[]') INTO items
 FROM (SELECT * FROM deal_commission WHERE room=room_key ORDER BY updated_at DESC LIMIT 60) d
 LEFT JOIN billing_target t ON t.kind=d.target_kind AND t.id=d.target_id AND t.room=d.room
 LEFT JOIN anjia.listing l ON d.room='live' AND l.id=t.listing_id
 LEFT JOIN anjia_workbench.listing w ON d.room<>'live' AND w.id=t.listing_id
 LEFT JOIN deal_bill b ON b.deal_id=d.id AND b.side='buyer' AND b.version=d.version
 LEFT JOIN deal_bill s ON s.deal_id=d.id AND s.side='seller' AND s.version=d.version;
 SELECT count(*) INTO n FROM deal_commission WHERE room=room_key AND status IN ('proposed','disputed','confirmed_unpaid');
 SELECT coalesce(jsonb_agg(jsonb_build_object('reviewId',r.id,'version',r.version,'outcome',r.outcome,
   'reason',r.reason,'targetKind',r.target_kind,'targetId',r.target_id,'priorCaseId',r.prior_case,
   'priorLockedAt',m.locked_at,'requestedAt',t.created_at,'updatedAt',r.updated_at,
   'sameParties',m.buyer_owner=t.buyer_owner AND m.seller_owner=t.seller_owner,
   'listingTitle',coalesce(l.title,w.title),'priorListingTitle',coalesce(pl.title,pw.title))
   ORDER BY (r.outcome IN ('review','needs_evidence')) DESC,r.updated_at DESC,r.id),'[]') INTO identities
 FROM billing_identity_review r JOIN billing_target t ON t.kind=r.target_kind AND t.id=r.target_id AND t.room=r.room
 JOIN billing_matter m ON m.case_id=r.prior_case AND m.room=r.room
 LEFT JOIN anjia.listing l ON r.room='live' AND l.id=r.listing_id
 LEFT JOIN anjia_workbench.listing w ON r.room<>'live' AND w.id=r.listing_id
 LEFT JOIN anjia.listing pl ON r.room='live' AND pl.id=m.listing_id
 LEFT JOIN anjia_workbench.listing pw ON r.room<>'live' AND pw.id=m.listing_id
 WHERE r.room=room_key AND t.status IN ('pending','invited')
  AND owner_key NOT IN (t.buyer_owner,t.seller_owner,m.buyer_owner,m.seller_owner);
 SELECT coalesce(jsonb_agg(jsonb_build_object('reviewId',r.id,'version',r.version,'outcome',r.outcome,
   'reason',r.reason,'groupId',r.group_id,'role',r.role,'startedAt',r.started_at,'expiresAt',r.expires_at,'orderId',r.order_id,
   'amountCents',o.amount_cents,'paidAt',o.paid_at,'updatedAt',r.updated_at)
   ORDER BY (r.outcome<>'verified') DESC,r.updated_at DESC,r.id),'[]') INTO overlap_items
 FROM (SELECT src.*,first_value(src.id) OVER (PARTITION BY src.owner_id ORDER BY src.started_at,src.id) group_id
  FROM billing_subscription_review src WHERE src.room=room_key AND src.owner_id<>owner_key) r
 LEFT JOIN subscription_order o ON o.id=r.order_id AND o.room=r.room
  AND o.owner_id=r.owner_id AND o.role=r.role;
 RETURN jsonb_set(base,'{stats,pendingDeals}',to_jsonb(n))||jsonb_build_object('deals',items,
  'billingIdentityReviews',identities,'subscriptionOverlapReviews',overlap_items);
END $fn$;

DO $permissions$
DECLARE obj text;
BEGIN
 FOREACH obj IN ARRAY ARRAY['account_subscription','billing_subscription_migration','billing_subscription_review','billing_matter','billing_identity_review','billing_review_event','deal_opinion',
    'deal_bill','billing_adjustment','billing_receipt'] LOOP
  EXECUTE format('ALTER TABLE soulmate_web.%I ENABLE ROW LEVEL SECURITY',obj);
  EXECUTE format('REVOKE ALL ON soulmate_web.%I FROM PUBLIC,anon,authenticated,service_role',obj);
 END LOOP;
END $permissions$;
REVOKE ALL ON soulmate_web.billing_legacy_subscription,soulmate_web.billing_legacy_overlap,soulmate_web.billing_target FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION
 soulmate_web.billing_review(text,text,text,jsonb,uuid),soulmate_web.billing_backfill_subscriptions(uuid,boolean),
 soulmate_web.billing_lock_target(text,uuid),soulmate_web.billing_agreement(soulmate_web.billing_target),
 soulmate_web.billing_check_identity(soulmate_web.billing_target),soulmate_web.billing_identity_pending(soulmate_web.billing_target),
 soulmate_web.billing_check_target(soulmate_web.billing_target),soulmate_web.billing_open(text,uuid),
 soulmate_web.billing_card(jsonb,text,uuid,text),soulmate_web.billing_choose(soulmate_web.mandate_party,jsonb),
 soulmate_web.billing_message(text,text,uuid,integer,text,text,text),soulmate_web.billing_publish(uuid,integer,text),
 soulmate_web.billing_retire_notice(),soulmate_web.system_messages_list(text),soulmate_web.billing_resume(uuid,integer,text,uuid),
 soulmate_web.billing_reminders(text),soulmate_web.billing_reconcile(uuid,text),
 soulmate_web.billing_checkout(soulmate_web.mandate_party,jsonb),soulmate_web.billing_deal(soulmate_web.mandate_party,jsonb),
 soulmate_web.billing_receipt_call(text,jsonb),soulmate_web.billing_call(text,jsonb,uuid),
 soulmate_web.billing_lookup(text,jsonb),soulmate_web.legacy_order_guard(text,text,jsonb),
 soulmate_web.direct_connect_call(text,jsonb,uuid),soulmate_web.broker_match_call(text,jsonb,uuid),
 soulmate_web.direct_card(soulmate_web.direct_connect,text),soulmate_web.match_card(soulmate_web.broker_match,text),
 soulmate_web.open_direct_chat(soulmate_web.direct_connect),soulmate_web.open_match_group(soulmate_web.broker_match),
 soulmate_web.skip_subscription_receipt()
 FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
