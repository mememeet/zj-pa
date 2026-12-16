BEGIN;
-- 1. Role-scoped monthly subscriptions (buyer & seller subscribed independently, ¥99/30d, non-refundable).
CREATE TABLE soulmate_web.role_subscription (
 room text NOT NULL,
 owner_id text NOT NULL REFERENCES soulmate_web.account,
 role text NOT NULL CHECK(role IN ('buyer','seller')),
 started_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL,
 auto_renew boolean NOT NULL DEFAULT false,
 last_order_id uuid,
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(room,owner_id,role)
);

CREATE TABLE soulmate_web.subscription_order (
 id uuid PRIMARY KEY,
 room text NOT NULL,
 owner_id text NOT NULL REFERENCES soulmate_web.account,
 assistant_id uuid NOT NULL REFERENCES soulmate_web.assistant,
 role text NOT NULL CHECK(role IN ('buyer','seller')),
 duration_days integer NOT NULL DEFAULT 30 CHECK(duration_days BETWEEN 1 AND 365),
 amount_cents integer NOT NULL DEFAULT 9900 CHECK(amount_cents BETWEEN 1 AND 1000000),
 non_refundable_ack boolean NOT NULL DEFAULT false,
 target_kind text CHECK(target_kind IN ('broker_match','direct_connect')),
 target_id uuid,
 provider text NOT NULL DEFAULT 'wechat_jsapi' CHECK(provider IN ('wechat_jsapi','local_sandbox')),
 merchant_id text NOT NULL DEFAULT '',
 app_id text NOT NULL DEFAULT '',
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','closed')),
 receipt_ref text,
 created_at timestamptz NOT NULL DEFAULT now(),
 paid_at timestamptz,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX subscription_order_owner_idx ON soulmate_web.subscription_order(owner_id,role,created_at DESC);

-- 2. Lock chosen billing mode per side on both broker_match (035) and direct_connect (036).
ALTER TABLE soulmate_web.broker_match
 ADD COLUMN IF NOT EXISTS buyer_billing_mode text CHECK(buyer_billing_mode IN ('subscription','commission_1pm')),
 ADD COLUMN IF NOT EXISTS seller_billing_mode text CHECK(seller_billing_mode IN ('subscription','commission_1pm'));

ALTER TABLE soulmate_web.direct_connect
 ADD COLUMN IF NOT EXISTS buyer_billing_mode text CHECK(buyer_billing_mode IN ('subscription','commission_1pm')),
 ADD COLUMN IF NOT EXISTS seller_billing_mode text CHECK(seller_billing_mode IN ('subscription','commission_1pm'));

-- 3. Post-deal 0.1% (1 permille) commission confirmation & settlement orders.
CREATE TABLE soulmate_web.deal_commission (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 room text NOT NULL,
 target_kind text NOT NULL CHECK(target_kind IN ('broker_match','direct_connect')),
 target_id uuid NOT NULL,
 case_id uuid,
 buyer_bot uuid NOT NULL,
 buyer_owner text NOT NULL,
 seller_bot uuid NOT NULL,
 seller_owner text NOT NULL,
 buyer_applies boolean NOT NULL DEFAULT false,
 seller_applies boolean NOT NULL DEFAULT false,
 deal_price_wan numeric(12,2) NOT NULL CHECK(deal_price_wan > 0 AND deal_price_wan <= 1000000),
 rate_bps integer NOT NULL DEFAULT 10 CHECK(rate_bps = 10),
 commission_cents bigint NOT NULL CHECK(commission_cents > 0),
 proposed_by text NOT NULL CHECK(proposed_by IN ('buyer','seller','broker')),
 buyer_confirmed boolean NOT NULL DEFAULT false,
 seller_confirmed boolean NOT NULL DEFAULT false,
 status text NOT NULL DEFAULT 'proposed' CHECK(status IN ('proposed','confirmed_unpaid','paid','no_deal')),
 buyer_payment_status text NOT NULL DEFAULT 'not_applicable' CHECK(buyer_payment_status IN ('not_applicable','unpaid','pending','paid')),
 seller_payment_status text NOT NULL DEFAULT 'not_applicable' CHECK(seller_payment_status IN ('not_applicable','unpaid','pending','paid')),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(target_kind,target_id)
);

CREATE TABLE soulmate_web.commission_order (
 id uuid PRIMARY KEY,
 deal_id uuid NOT NULL REFERENCES soulmate_web.deal_commission,
 room text NOT NULL,
 side text NOT NULL CHECK(side IN ('buyer','seller')),
 owner_id text NOT NULL REFERENCES soulmate_web.account,
 assistant_id uuid NOT NULL REFERENCES soulmate_web.assistant,
 amount_cents bigint NOT NULL CHECK(amount_cents > 0),
 provider text NOT NULL DEFAULT 'wechat_jsapi' CHECK(provider IN ('wechat_jsapi','local_sandbox')),
 merchant_id text NOT NULL DEFAULT '',
 app_id text NOT NULL DEFAULT '',
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','closed')),
 receipt_ref text,
 created_at timestamptz NOT NULL DEFAULT now(),
 paid_at timestamptz,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX commission_order_active_idx
 ON soulmate_web.commission_order(deal_id,side)
 WHERE status IN ('pending','paid');
CREATE INDEX commission_order_owner_idx ON soulmate_web.commission_order(owner_id,created_at DESC);

ALTER TABLE soulmate_web.role_subscription ENABLE ROW LEVEL SECURITY;
ALTER TABLE soulmate_web.subscription_order ENABLE ROW LEVEL SECURITY;
ALTER TABLE soulmate_web.deal_commission ENABLE ROW LEVEL SECURITY;
ALTER TABLE soulmate_web.commission_order ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON soulmate_web.role_subscription,soulmate_web.subscription_order,
 soulmate_web.deal_commission,soulmate_web.commission_order
 FROM PUBLIC,anon,authenticated,service_role;

-- Helper: current role subscription snapshot.
CREATE FUNCTION soulmate_web.subscription_snapshot(room_key text, owner_key text, role_key text)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 sub role_subscription;
 is_active boolean=false;
 rem_days int=0;
BEGIN
 IF role_key NOT IN ('buyer','seller') THEN
  RETURN jsonb_build_object('role',role_key,'active',false,'expiresAt',NULL,'daysLeft',0,'autoRenew',false,'nonRefundable',true);
 END IF;
 SELECT * INTO sub FROM role_subscription WHERE room=room_key AND owner_id=owner_key AND role=role_key;
 IF FOUND AND sub.expires_at > now() THEN
  is_active=true;
  rem_days=GREATEST(1,CEIL(EXTRACT(EPOCH FROM (sub.expires_at - now())) / 86400.0)::int);
 END IF;
 RETURN jsonb_build_object(
  'role',role_key,
  'active',is_active,
  'startedAt',CASE WHEN FOUND THEN sub.started_at ELSE NULL END,
  'expiresAt',CASE WHEN FOUND THEN sub.expires_at ELSE NULL END,
  'daysLeft',rem_days,
  'autoRenew',CASE WHEN FOUND THEN sub.auto_renew ELSE false END,
  'nonRefundable',true
 );
END $fn$;

-- Helper: serialize deal_commission for viewer role.
CREATE FUNCTION soulmate_web.deal_snapshot(t_kind text, t_id uuid, viewer_role text)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE d deal_commission;
BEGIN
 SELECT * INTO d FROM deal_commission WHERE target_kind=t_kind AND target_id=t_id;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN jsonb_build_object(
  'id',d.id,'targetKind',d.target_kind,'targetId',d.target_id,
  'dealPriceWan',d.deal_price_wan,'rateBps',d.rate_bps,'commissionCents',d.commission_cents,
  'proposedBy',d.proposed_by,'buyerConfirmed',d.buyer_confirmed,'sellerConfirmed',d.seller_confirmed,
  'buyerApplies',d.buyer_applies,'sellerApplies',d.seller_applies,
  'status',d.status,
  'buyerPaymentStatus',d.buyer_payment_status,'sellerPaymentStatus',d.seller_payment_status,
  'myApplies',CASE viewer_role WHEN 'buyer' THEN d.buyer_applies WHEN 'seller' THEN d.seller_applies ELSE false END,
  'myPaymentStatus',CASE viewer_role WHEN 'buyer' THEN d.buyer_payment_status WHEN 'seller' THEN d.seller_payment_status ELSE 'not_applicable' END,
  'updatedAt',d.updated_at
 );
END $fn$;

-- Update open_match_group: allow opening via subscription, commission_1pm, OR legacy paid match_payment.
CREATE OR REPLACE FUNCTION soulmate_web.open_match_group(m soulmate_web.broker_match)
RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 ns text=CASE WHEN m.room='live' THEN 'anjia' ELSE 'anjia_workbench' END;
 c_id uuid; b_grant_id uuid; s_grant_id uuid; grants_sig text;
 p_buyer match_payment; p_seller match_payment;
 b_ready boolean=false; s_ready boolean=false;
 l_title text; d_fields jsonb; j_data jsonb;
BEGIN
 IF m.case_id IS NOT NULL THEN RETURN m.case_id; END IF;
 SELECT * INTO p_buyer FROM match_payment WHERE match_id=m.id AND side='buyer' AND status='paid' LIMIT 1;
 SELECT * INTO p_seller FROM match_payment WHERE match_id=m.id AND side='seller' AND status='paid' LIMIT 1;
 b_ready=(p_buyer.id IS NOT NULL) OR (m.buyer_decision='agreed' AND m.buyer_billing_mode IN ('subscription','commission_1pm'));
 s_ready=(p_seller.id IS NOT NULL) OR (m.seller_decision='agreed' AND m.seller_billing_mode IN ('subscription','commission_1pm'));
 IF NOT b_ready OR NOT s_ready THEN RETURN NULL; END IF;

 EXECUTE format('SELECT title FROM %I.listing WHERE id=$1',ns) INTO l_title USING m.listing_id;
 EXECUTE format('SELECT v.fields FROM %I.demand_version v WHERE v.demand_id=$1 AND v.revision=$2',ns)
  INTO d_fields USING m.demand_id,m.demand_revision;
 j_data=jsonb_build_object(
  'question','经由经纪人撮合，买卖双方已完成确认并开通三方沟通',
  'consult_consent',true,'buyer_confirmed',true,'seller_confirmed',true,
  'conversation_open',true,'opened_at',now(),
  'joint_buyer',true,'joint_seller',true,'match_id',m.id,
  'buyer_billing_mode',coalesce(m.buyer_billing_mode,'legacy_pay'),
  'seller_billing_mode',coalesce(m.seller_billing_mode,'legacy_pay')
 );
 EXECUTE format($sql$
  INSERT INTO %1$I.journey(listing_id,demand_id,buyer_id,seller_id,demand_revision,listing_revision,status,test_mode,expires_at,data)
  VALUES($1,$2,$3,$4,$5,$6,'connected',$7,now()+interval '30 days',$8)
  ON CONFLICT(listing_id,demand_id) DO UPDATE SET
   demand_revision=excluded.demand_revision,listing_revision=excluded.listing_revision,
   status='connected',expires_at=greatest(%1$I.journey.expires_at,now()+interval '30 days'),
   data=%1$I.journey.data||excluded.data,revision=%1$I.journey.revision+1,updated_at=now()
  RETURNING id
 $sql$,ns) INTO c_id USING m.listing_id,m.demand_id,m.buyer_id,m.seller_id,
   m.demand_revision,m.listing_revision,(m.room<>'live'),j_data;

 EXECUTE format($sql$
  INSERT INTO %1$I.journey_grant(case_id,side,client_id,broker_id,fields,accepted_at,expires_at,ended_at,end_reason)
  VALUES($1,'buyer',$2,$3,$4,now(),now()+interval '30 days',NULL,NULL)
  ON CONFLICT(case_id,side) DO UPDATE SET broker_id=excluded.broker_id,fields=excluded.fields,
   accepted_at=now(),expires_at=now()+interval '30 days',ended_at=NULL,end_reason=NULL
  RETURNING id
 $sql$,ns) INTO b_grant_id USING c_id,m.buyer_id,m.broker_id,jsonb_build_object('city',m.city,'summary',coalesce(d_fields,'{}'::jsonb));

 EXECUTE format($sql$
  INSERT INTO %1$I.journey_grant(case_id,side,client_id,broker_id,fields,accepted_at,expires_at,ended_at,end_reason)
  VALUES($1,'seller',$2,$3,$4,now(),now()+interval '30 days',NULL,NULL)
  ON CONFLICT(case_id,side) DO UPDATE SET broker_id=excluded.broker_id,fields=excluded.fields,
   accepted_at=now(),expires_at=now()+interval '30 days',ended_at=NULL,end_reason=NULL
  RETURNING id
 $sql$,ns) INTO s_grant_id USING c_id,m.seller_id,m.broker_id,jsonb_build_object('city',m.city,'title',coalesce(l_title,'在售房源'));

 EXECUTE format($sql$
  SELECT string_agg(g.id::text||':'||g.accepted_at::text,',' ORDER BY g.id)
  FROM %1$I.journey_grant g WHERE g.case_id=$1 AND g.ended_at IS NULL AND g.expires_at>now()
 $sql$,ns) INTO grants_sig USING c_id;

 EXECUTE format('UPDATE %1$I.journey SET data=data||jsonb_build_object(''joint_grants'',$2) WHERE id=$1',ns)
  USING c_id,grants_sig;

 IF p_buyer.id IS NOT NULL THEN
  EXECUTE format($sql$
   INSERT INTO %1$I.journey_payment(case_id,party_id,side,amount_fen,policy,status,receipt_ref,updated_at)
   VALUES($1,$2,'buyer',$3,'WXPAY-V3','paid',$4,now())
   ON CONFLICT(case_id,side) DO UPDATE SET amount_fen=excluded.amount_fen,policy=excluded.policy,
    status='paid',receipt_ref=excluded.receipt_ref,updated_at=now()
  $sql$,ns) USING c_id,m.buyer_id,p_buyer.amount_cents,p_buyer.receipt_ref;
 ELSIF m.buyer_billing_mode='subscription' THEN
  EXECUTE format($sql$
   INSERT INTO %1$I.journey_payment(case_id,party_id,side,amount_fen,policy,status,receipt_ref,updated_at)
   VALUES($1,$2,'buyer',9900,'WXPAY-V3-SUB-99','paid',$3,now())
   ON CONFLICT(case_id,side) DO UPDATE SET amount_fen=excluded.amount_fen,policy=excluded.policy,
    status='paid',receipt_ref=excluded.receipt_ref,updated_at=now()
  $sql$,ns) USING c_id,m.buyer_id,'sub:buyer:'||m.id::text;
 END IF;

 IF p_seller.id IS NOT NULL THEN
  EXECUTE format($sql$
   INSERT INTO %1$I.journey_payment(case_id,party_id,side,amount_fen,policy,status,receipt_ref,updated_at)
   VALUES($1,$2,'seller',$3,'WXPAY-V3','paid',$4,now())
   ON CONFLICT(case_id,side) DO UPDATE SET amount_fen=excluded.amount_fen,policy=excluded.policy,
    status='paid',receipt_ref=excluded.receipt_ref,updated_at=now()
  $sql$,ns) USING c_id,m.seller_id,p_seller.amount_cents,p_seller.receipt_ref;
 ELSIF m.seller_billing_mode='subscription' THEN
  EXECUTE format($sql$
   INSERT INTO %1$I.journey_payment(case_id,party_id,side,amount_fen,policy,status,receipt_ref,updated_at)
   VALUES($1,$2,'seller',9900,'WXPAY-V3-SUB-99','paid',$3,now())
   ON CONFLICT(case_id,side) DO UPDATE SET amount_fen=excluded.amount_fen,policy=excluded.policy,
    status='paid',receipt_ref=excluded.receipt_ref,updated_at=now()
  $sql$,ns) USING c_id,m.seller_id,'sub:seller:'||m.id::text;
 END IF;

 INSERT INTO workspace_record(owner_id,kind,record_id,assistant_id)
  VALUES(m.buyer_owner,'case',c_id,m.buyer_bot),
        (m.seller_owner,'case',c_id,m.seller_bot),
        (m.broker_owner,'case',c_id,m.broker_bot)
  ON CONFLICT DO NOTHING;

 UPDATE broker_match SET status='open',case_id=c_id,opened_at=now(),updated_at=now() WHERE id=m.id;
 RETURN c_id;
END $fn$;

-- Update open_direct_chat: allow opening via subscription, commission_1pm, OR legacy paid direct_payment.
CREATE OR REPLACE FUNCTION soulmate_web.open_direct_chat(dc soulmate_web.direct_connect)
RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 ns text=CASE WHEN dc.room='live' THEN 'anjia' ELSE 'anjia_workbench' END;
 c_id uuid;
 p_buyer direct_payment; p_seller direct_payment;
 b_ready boolean=false; s_ready boolean=false;
 j_data jsonb;
BEGIN
 IF dc.case_id IS NOT NULL THEN RETURN dc.case_id; END IF;
 SELECT * INTO p_buyer FROM direct_payment WHERE connect_id=dc.id AND side='buyer' AND status='paid' LIMIT 1;
 SELECT * INTO p_seller FROM direct_payment WHERE connect_id=dc.id AND side='seller' AND status='paid' LIMIT 1;
 b_ready=(p_buyer.id IS NOT NULL) OR (dc.buyer_decision='agreed' AND dc.buyer_billing_mode IN ('subscription','commission_1pm'));
 s_ready=(p_seller.id IS NOT NULL) OR (dc.seller_decision='agreed' AND dc.seller_billing_mode IN ('subscription','commission_1pm'));
 IF NOT b_ready OR NOT s_ready THEN RETURN NULL; END IF;

 j_data=jsonb_build_object(
  'question',coalesce(nullif(dc.question,''),'买卖双方已完成确认并开通无经纪人直聊'),
  'consult_consent',true,'buyer_confirmed',true,'seller_confirmed',true,
  'conversation_open',true,'opened_at',now(),'direct_connect_id',dc.id,
  'buyer_billing_mode',coalesce(dc.buyer_billing_mode,'legacy_pay'),
  'seller_billing_mode',coalesce(dc.seller_billing_mode,'legacy_pay')
 );
 EXECUTE format($sql$
  INSERT INTO %1$I.journey(listing_id,demand_id,buyer_id,seller_id,demand_revision,listing_revision,status,test_mode,expires_at,data)
  VALUES($1,$2,$3,$4,$5,$6,'connected',$7,now()+interval '30 days',$8)
  ON CONFLICT(listing_id,demand_id) DO UPDATE SET
   demand_revision=excluded.demand_revision,listing_revision=excluded.listing_revision,
   status='connected',expires_at=greatest(%1$I.journey.expires_at,now()+interval '30 days'),
   data=%1$I.journey.data||excluded.data,revision=%1$I.journey.revision+1,updated_at=now()
  RETURNING id
 $sql$,ns) INTO c_id USING dc.listing_id,dc.demand_id,dc.buyer_id,dc.seller_id,
   dc.demand_revision,dc.listing_revision,(dc.room<>'live'),j_data;

 IF p_buyer.id IS NOT NULL THEN
  EXECUTE format($sql$
   INSERT INTO %1$I.journey_payment(case_id,party_id,side,amount_fen,policy,status,receipt_ref,updated_at)
   VALUES($1,$2,'buyer',$3,'WXPAY-V3-DIRECT','paid',$4,now())
   ON CONFLICT(case_id,side) DO UPDATE SET amount_fen=excluded.amount_fen,policy=excluded.policy,
    status='paid',receipt_ref=excluded.receipt_ref,updated_at=now()
  $sql$,ns) USING c_id,dc.buyer_id,p_buyer.amount_cents,p_buyer.receipt_ref;
 ELSIF dc.buyer_billing_mode='subscription' THEN
  EXECUTE format($sql$
   INSERT INTO %1$I.journey_payment(case_id,party_id,side,amount_fen,policy,status,receipt_ref,updated_at)
   VALUES($1,$2,'buyer',9900,'WXPAY-V3-SUB-99','paid',$3,now())
   ON CONFLICT(case_id,side) DO UPDATE SET amount_fen=excluded.amount_fen,policy=excluded.policy,
    status='paid',receipt_ref=excluded.receipt_ref,updated_at=now()
  $sql$,ns) USING c_id,dc.buyer_id,'sub:buyer:'||dc.id::text;
 END IF;

 IF p_seller.id IS NOT NULL THEN
  EXECUTE format($sql$
   INSERT INTO %1$I.journey_payment(case_id,party_id,side,amount_fen,policy,status,receipt_ref,updated_at)
   VALUES($1,$2,'seller',$3,'WXPAY-V3-DIRECT','paid',$4,now())
   ON CONFLICT(case_id,side) DO UPDATE SET amount_fen=excluded.amount_fen,policy=excluded.policy,
    status='paid',receipt_ref=excluded.receipt_ref,updated_at=now()
  $sql$,ns) USING c_id,dc.seller_id,p_seller.amount_cents,p_seller.receipt_ref;
 ELSIF dc.seller_billing_mode='subscription' THEN
  EXECUTE format($sql$
   INSERT INTO %1$I.journey_payment(case_id,party_id,side,amount_fen,policy,status,receipt_ref,updated_at)
   VALUES($1,$2,'seller',9900,'WXPAY-V3-SUB-99','paid',$3,now())
   ON CONFLICT(case_id,side) DO UPDATE SET amount_fen=excluded.amount_fen,policy=excluded.policy,
    status='paid',receipt_ref=excluded.receipt_ref,updated_at=now()
  $sql$,ns) USING c_id,dc.seller_id,'sub:seller:'||dc.id::text;
 END IF;

 INSERT INTO workspace_record(owner_id,kind,record_id,assistant_id)
  VALUES(dc.buyer_owner,'case',c_id,dc.buyer_bot),
        (dc.seller_owner,'case',c_id,dc.seller_bot)
  ON CONFLICT DO NOTHING;

 IF btrim(dc.question)<>'' THEN
  EXECUTE format('INSERT INTO %I.journey_message(case_id,actor_id,kind,body) VALUES($1,$2,''buyer'',$3)',ns)
   USING c_id,dc.buyer_id,dc.question;
 END IF;
 IF btrim(dc.pitch)<>'' THEN
  EXECUTE format('INSERT INTO %I.journey_message(case_id,actor_id,kind,body) VALUES($1,$2,''seller'',$3)',ns)
   USING c_id,dc.seller_id,dc.pitch;
 END IF;

 UPDATE direct_connect SET status='open',case_id=c_id,opened_at=now(),updated_at=now() WHERE id=dc.id;
 RETURN c_id;
END $fn$;

-- Update match_card and direct_card to include billing modes, readiness, and deal settlement info.
CREATE OR REPLACE FUNCTION soulmate_web.match_card(m soulmate_web.broker_match, viewer_role text)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 sandbox boolean=(m.room<>'live');
 l_row jsonb; d_fields jsonb; b_name text; b_org text;
 p_buyer match_payment; p_seller match_payment;
 photos int=0; videos int=0; meetups_count int=0;
 b_ready boolean=false; s_ready boolean=false;
BEGIN
 IF sandbox THEN
  SELECT jsonb_build_object('id',l.id,'revision',l.revision,'title',coalesce(mandate_label(l.title),'在售房源'),
    'city',l.city,'area',coalesce(mandate_label(l.area),''),'rooms',coalesce(mandate_label(l.rooms),''),
    'price',l.price_wan,'facts',coalesce(l.facts,''),'status',l.status) INTO l_row
   FROM anjia_workbench.listing l WHERE l.id=m.listing_id;
  SELECT mandate_summary(v.fields) INTO d_fields
   FROM anjia_workbench.demand d JOIN anjia_workbench.demand_version v ON v.demand_id=d.id AND v.revision=m.demand_revision
   WHERE d.id=m.demand_id;
  SELECT coalesce(mandate_label(b.name),'经纪人'),coalesce(mandate_label(b.organization),'') INTO b_name,b_org
   FROM anjia_workbench.broker b WHERE b.account_id=m.broker_id;
 ELSE
  SELECT jsonb_build_object('id',l.id,'revision',l.revision,'title',coalesce(mandate_label(l.title),'在售房源'),
    'city',l.city,'area',coalesce(mandate_label(l.area),''),'rooms',coalesce(mandate_label(l.rooms),''),
    'price',l.price_wan,'facts',coalesce(l.facts,''),'status',l.status) INTO l_row
   FROM anjia.listing l WHERE l.id=m.listing_id;
  SELECT mandate_summary(v.fields) INTO d_fields
   FROM anjia.demand d JOIN anjia.demand_version v ON v.demand_id=d.id AND v.revision=m.demand_revision
   WHERE d.id=m.demand_id;
  SELECT coalesce(mandate_label(b.name),'经纪人'),coalesce(mandate_label(b.organization),'') INTO b_name,b_org
   FROM anjia.broker b WHERE b.account_id=m.broker_id;
 END IF;
 SELECT coalesce(cardinality(a.photos),0),coalesce(cardinality(a.videos),0) INTO photos,videos
  FROM seller_access a WHERE a.isolated=sandbox AND a.listing_id=m.listing_id AND a.revision=m.listing_revision;
 SELECT * INTO p_buyer FROM match_payment WHERE match_id=m.id AND side='buyer' ORDER BY created_at DESC LIMIT 1;
 SELECT * INTO p_seller FROM match_payment WHERE match_id=m.id AND side='seller' ORDER BY created_at DESC LIMIT 1;
 SELECT count(*) INTO meetups_count FROM group_meetup WHERE match_id=m.id AND status NOT IN ('declined','canceled');
 b_ready=(p_buyer.status='paid') OR (m.buyer_decision='agreed' AND m.buyer_billing_mode IS NOT NULL);
 s_ready=(p_seller.status='paid') OR (m.seller_decision='agreed' AND m.seller_billing_mode IS NOT NULL);
 RETURN jsonb_build_object(
  'id',m.id,'status',m.status,'city',m.city,'score',m.score,'reasons',m.reasons,
  'agentNote',m.agent_note,'brokerNote',m.broker_note,'feeCents',m.fee_cents,
  'caseId',m.case_id,'createdAt',m.created_at,'openedAt',m.opened_at,
  'broker',jsonb_build_object('name',coalesce(b_name,'经纪人'),'organization',coalesce(b_org,'')),
  'listing',coalesce(l_row,'{}'::jsonb)||jsonb_build_object('photoCount',coalesce(photos,0),'videoCount',coalesce(videos,0)),
  'demand',jsonb_build_object('id',m.demand_id,'revision',m.demand_revision,'summary',coalesce(d_fields,'{}'::jsonb)),
  'buyerDecision',m.buyer_decision,'sellerDecision',m.seller_decision,
  'buyerPayment',coalesce(p_buyer.status,'unpaid'),'sellerPayment',coalesce(p_seller.status,'unpaid'),
  'buyerBillingMode',m.buyer_billing_mode,'sellerBillingMode',m.seller_billing_mode,
  'myRole',viewer_role,
  'myPayment',CASE viewer_role WHEN 'buyer' THEN coalesce(p_buyer.status,'unpaid') WHEN 'seller' THEN coalesce(p_seller.status,'unpaid') ELSE 'not_required' END,
  'myBillingMode',CASE viewer_role WHEN 'buyer' THEN m.buyer_billing_mode WHEN 'seller' THEN m.seller_billing_mode ELSE NULL END,
  'peerBillingMode',CASE viewer_role WHEN 'buyer' THEN m.seller_billing_mode WHEN 'seller' THEN m.buyer_billing_mode ELSE NULL END,
  'myReady',CASE viewer_role WHEN 'buyer' THEN b_ready WHEN 'seller' THEN s_ready ELSE true END,
  'peerReady',CASE viewer_role WHEN 'buyer' THEN s_ready WHEN 'seller' THEN b_ready ELSE (b_ready AND s_ready) END,
  'myOrderId',CASE viewer_role WHEN 'buyer' THEN p_buyer.id WHEN 'seller' THEN p_seller.id ELSE NULL END,
  'myDecision',CASE viewer_role WHEN 'buyer' THEN m.buyer_decision WHEN 'seller' THEN m.seller_decision ELSE 'agreed' END,
  'peerDecision',CASE viewer_role WHEN 'buyer' THEN m.seller_decision WHEN 'seller' THEN m.buyer_decision ELSE NULL END,
  'peerPayment',CASE viewer_role WHEN 'buyer' THEN coalesce(p_seller.status,'unpaid') WHEN 'seller' THEN coalesce(p_buyer.status,'unpaid') ELSE NULL END,
  'deal',deal_snapshot('broker_match',m.id,viewer_role),
  'meetupsCount',meetups_count
 );
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.direct_card(dc soulmate_web.direct_connect, viewer_role text)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 sandbox boolean=(dc.room<>'live');
 l_row jsonb; d_fields jsonb;
 p_buyer direct_payment; p_seller direct_payment;
 photos int=0; videos int=0; meetups_count int=0;
 b_ready boolean=false; s_ready boolean=false;
BEGIN
 IF sandbox THEN
  SELECT jsonb_build_object('id',l.id,'revision',l.revision,'title',coalesce(mandate_label(l.title),'在售房源'),
    'city',l.city,'area',coalesce(mandate_label(l.area),''),'rooms',coalesce(mandate_label(l.rooms),''),
    'price',l.price_wan,'facts',coalesce(l.facts,''),'status',l.status) INTO l_row
   FROM anjia_workbench.listing l WHERE l.id=dc.listing_id;
  SELECT mandate_summary(v.fields) INTO d_fields
   FROM anjia_workbench.demand d JOIN anjia_workbench.demand_version v ON v.demand_id=d.id AND v.revision=dc.demand_revision
   WHERE d.id=dc.demand_id;
 ELSE
  SELECT jsonb_build_object('id',l.id,'revision',l.revision,'title',coalesce(mandate_label(l.title),'在售房源'),
    'city',l.city,'area',coalesce(mandate_label(l.area),''),'rooms',coalesce(mandate_label(l.rooms),''),
    'price',l.price_wan,'facts',coalesce(l.facts,''),'status',l.status) INTO l_row
   FROM anjia.listing l WHERE l.id=dc.listing_id;
  SELECT mandate_summary(v.fields) INTO d_fields
   FROM anjia.demand d JOIN anjia.demand_version v ON v.demand_id=d.id AND v.revision=dc.demand_revision
   WHERE d.id=dc.demand_id;
 END IF;
 SELECT coalesce(cardinality(a.photos),0),coalesce(cardinality(a.videos),0) INTO photos,videos
  FROM seller_access a WHERE a.isolated=sandbox AND a.listing_id=dc.listing_id AND a.revision=dc.listing_revision;
 SELECT * INTO p_buyer FROM direct_payment WHERE connect_id=dc.id AND side='buyer' ORDER BY created_at DESC LIMIT 1;
 SELECT * INTO p_seller FROM direct_payment WHERE connect_id=dc.id AND side='seller' ORDER BY created_at DESC LIMIT 1;
 SELECT count(*) INTO meetups_count FROM direct_meetup WHERE connect_id=dc.id AND status NOT IN ('declined','canceled');
 b_ready=(p_buyer.status='paid') OR (dc.buyer_decision='agreed' AND dc.buyer_billing_mode IS NOT NULL);
 s_ready=(p_seller.status='paid') OR (dc.seller_decision='agreed' AND dc.seller_billing_mode IS NOT NULL);
 RETURN jsonb_build_object(
  'id',dc.id,'mode','direct','initiatedBy',dc.initiated_by,'status',dc.status,'city',dc.city,
  'question',dc.question,'pitch',dc.pitch,'feeCents',dc.fee_cents,
  'caseId',dc.case_id,'createdAt',dc.created_at,'openedAt',dc.opened_at,
  'listing',coalesce(l_row,'{}'::jsonb)||jsonb_build_object('photoCount',coalesce(photos,0),'videoCount',coalesce(videos,0)),
  'demand',jsonb_build_object('id',dc.demand_id,'revision',dc.demand_revision,'summary',coalesce(d_fields,'{}'::jsonb)),
  'buyerDecision',dc.buyer_decision,'sellerDecision',dc.seller_decision,
  'buyerPayment',coalesce(p_buyer.status,'unpaid'),'sellerPayment',coalesce(p_seller.status,'unpaid'),
  'buyerBillingMode',dc.buyer_billing_mode,'sellerBillingMode',dc.seller_billing_mode,
  'myRole',viewer_role,
  'myPayment',CASE viewer_role WHEN 'buyer' THEN coalesce(p_buyer.status,'unpaid') ELSE coalesce(p_seller.status,'unpaid') END,
  'myBillingMode',CASE viewer_role WHEN 'buyer' THEN dc.buyer_billing_mode ELSE dc.seller_billing_mode END,
  'peerBillingMode',CASE viewer_role WHEN 'buyer' THEN dc.seller_billing_mode ELSE dc.buyer_billing_mode END,
  'myReady',CASE viewer_role WHEN 'buyer' THEN b_ready ELSE s_ready END,
  'peerReady',CASE viewer_role WHEN 'buyer' THEN s_ready ELSE b_ready END,
  'myOrderId',CASE viewer_role WHEN 'buyer' THEN p_buyer.id ELSE p_seller.id END,
  'myDecision',CASE viewer_role WHEN 'buyer' THEN dc.buyer_decision ELSE dc.seller_decision END,
  'peerDecision',CASE viewer_role WHEN 'buyer' THEN dc.seller_decision ELSE dc.buyer_decision END,
  'peerPayment',CASE viewer_role WHEN 'buyer' THEN coalesce(p_seller.status,'unpaid') ELSE coalesce(p_buyer.status,'unpaid') END,
  'deal',deal_snapshot('direct_connect',dc.id,viewer_role),
  'meetupsCount',meetups_count
 );
END $fn$;

-- 4. Unified billing RPC: role subscriptions (¥99/30d, non-refundable) & 1‰ post-deal commission.
CREATE FUNCTION soulmate_web.billing_call(owner_key text,arg jsonb,request_key uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 act text=arg->>'action';
 person mandate_party;
 so subscription_order; sub role_subscription;
 bm broker_match; dc direct_connect;
 d deal_commission; co commission_order;
 o_id uuid; t_kind text; t_id uuid; b_mode text;
 amt int; big_amt bigint; price_wan numeric; c_cents bigint;
 new_exp timestamptz; card jsonb;
 b_applies boolean; s_applies boolean;
 ns text;
BEGIN
 IF jsonb_typeof(arg) IS DISTINCT FROM 'object' OR act IS NULL THEN
  RAISE EXCEPTION '计费参数无效。';
 END IF;

 -- Internal settlement / lookup for subscription orders (¥99/30d, strictly non-refundable).
 IF act IN ('subscribeLookup','subscribeSettle','subscribeClose') THEN
  o_id=(arg->>'orderId')::uuid;
  SELECT * INTO so FROM subscription_order WHERE id=o_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '支付订单不存在。'; END IF;
  IF owner_key IS NOT NULL AND owner_key<>'__wxpay_webhook__' AND so.owner_id<>owner_key THEN
   IF act='subscribeLookup' THEN RAISE EXCEPTION '支付订单不存在。'; END IF;
   RAISE EXCEPTION '支付订单归属不匹配。';
  END IF;
  IF act='subscribeLookup' THEN
   RETURN jsonb_build_object(
    'id',so.id,'role',so.role,'ownerId',so.owner_id,'assistantId',so.assistant_id,
    'amountCents',so.amount_cents,'durationDays',so.duration_days,
    'provider',so.provider,'merchantId',so.merchant_id,'appId',so.app_id,
    'status',so.status,'receiptRef',so.receipt_ref,
    'targetKind',so.target_kind,'targetId',so.target_id
   );
  ELSIF act='subscribeClose' THEN
   IF so.status='pending' THEN
    UPDATE subscription_order SET status='closed',updated_at=now() WHERE id=so.id;
   END IF;
   RETURN jsonb_build_object('orderId',so.id,'status',(SELECT status FROM subscription_order WHERE id=so.id));
  ELSE
   IF coalesce((arg->>'cents')::int,0)<>so.amount_cents THEN RAISE EXCEPTION '支付金额不一致。'; END IF;
   IF arg->>'provider'='local_sandbox' AND so.provider<>'local_sandbox' THEN RAISE EXCEPTION '该订单需通过微信支付核销。'; END IF;
   IF so.status<>'paid' THEN
    UPDATE subscription_order SET status='paid',receipt_ref=arg->>'receipt',
      merchant_id=coalesce(nullif(arg->>'merchant',''),merchant_id),paid_at=now(),updated_at=now()
     WHERE id=so.id;
    SELECT * INTO sub FROM role_subscription WHERE room=so.room AND owner_id=so.owner_id AND role=so.role FOR UPDATE;
    new_exp=GREATEST(coalesce(sub.expires_at,now()),now()) + make_interval(days => so.duration_days);
    INSERT INTO role_subscription(room,owner_id,role,started_at,expires_at,auto_renew,last_order_id,updated_at)
     VALUES(so.room,so.owner_id,so.role,now(),new_exp,false,so.id,now())
     ON CONFLICT(room,owner_id,role) DO UPDATE SET expires_at=excluded.expires_at,last_order_id=excluded.last_order_id,updated_at=now();
    PERFORM signal(so.owner_id);
   END IF;

   -- If subscription checkout was launched from a specific match/connect, atomically apply subscription consent!
   card=NULL;
   IF so.target_kind='broker_match' AND so.target_id IS NOT NULL THEN
    SELECT * INTO bm FROM broker_match WHERE id=so.target_id AND room=so.room FOR UPDATE;
    IF FOUND AND bm.status='invited' THEN
     IF so.role='buyer' AND bm.buyer_bot=so.assistant_id AND coalesce(bm.buyer_billing_mode,'subscription')='subscription' THEN
      UPDATE broker_match SET buyer_decision='agreed',buyer_billing_mode='subscription',updated_at=now() WHERE id=bm.id RETURNING * INTO bm;
     ELSIF so.role='seller' AND bm.seller_bot=so.assistant_id AND coalesce(bm.seller_billing_mode,'subscription')='subscription' THEN
      UPDATE broker_match SET seller_decision='agreed',seller_billing_mode='subscription',updated_at=now() WHERE id=bm.id RETURNING * INTO bm;
     END IF;
     PERFORM open_match_group(bm);
     SELECT * INTO bm FROM broker_match WHERE id=bm.id;
     PERFORM signal(bm.buyer_owner); PERFORM signal(bm.seller_owner); PERFORM signal(bm.broker_owner);
     card=match_card(bm,so.role);
    END IF;
   ELSIF so.target_kind='direct_connect' AND so.target_id IS NOT NULL THEN
    SELECT * INTO dc FROM direct_connect WHERE id=so.target_id AND room=so.room FOR UPDATE;
    IF FOUND AND dc.status='pending' THEN
     IF so.role='buyer' AND dc.buyer_bot=so.assistant_id AND coalesce(dc.buyer_billing_mode,'subscription')='subscription' THEN
      UPDATE direct_connect SET buyer_decision='agreed',buyer_billing_mode='subscription',updated_at=now() WHERE id=dc.id RETURNING * INTO dc;
     ELSIF so.role='seller' AND dc.seller_bot=so.assistant_id AND coalesce(dc.seller_billing_mode,'subscription')='subscription' THEN
      UPDATE direct_connect SET seller_decision='agreed',seller_billing_mode='subscription',updated_at=now() WHERE id=dc.id RETURNING * INTO dc;
     END IF;
     PERFORM open_direct_chat(dc);
     SELECT * INTO dc FROM direct_connect WHERE id=dc.id;
     PERFORM signal(dc.buyer_owner); PERFORM signal(dc.seller_owner);
     card=direct_card(dc,so.role);
    END IF;
   END IF;

   RETURN jsonb_build_object(
    'orderId',so.id,'paid',true,'status','paid',
    'subscription',subscription_snapshot(so.room,so.owner_id,so.role),
    'opened',coalesce((card->>'status')='open',false),
    'caseId',card->>'caseId',
    'targetKind',so.target_kind,'card',card
   );
  END IF;
 END IF;

 -- Internal settlement / lookup for 1‰ post-deal commission orders.
 IF act IN ('commissionLookup','commissionSettle','commissionClose') THEN
  o_id=(arg->>'orderId')::uuid;
  SELECT * INTO co FROM commission_order WHERE id=o_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '支付订单不存在。'; END IF;
  IF owner_key IS NOT NULL AND owner_key<>'__wxpay_webhook__' AND co.owner_id<>owner_key THEN
   IF act='commissionLookup' THEN RAISE EXCEPTION '支付订单不存在。'; END IF;
   RAISE EXCEPTION '支付订单归属不匹配。';
  END IF;
  SELECT * INTO d FROM deal_commission WHERE id=co.deal_id FOR UPDATE;
  IF act='commissionLookup' THEN
   RETURN jsonb_build_object(
    'id',co.id,'dealId',co.deal_id,'side',co.side,'ownerId',co.owner_id,
    'amountCents',co.amount_cents,'provider',co.provider,'merchantId',co.merchant_id,
    'appId',co.app_id,'status',co.status,'receiptRef',co.receipt_ref
   );
  ELSIF act='commissionClose' THEN
   IF co.status='pending' THEN
    UPDATE commission_order SET status='closed',updated_at=now() WHERE id=co.id;
    IF co.side='buyer' THEN
     UPDATE deal_commission SET buyer_payment_status='unpaid',updated_at=now() WHERE id=d.id AND buyer_payment_status='pending';
    ELSE
     UPDATE deal_commission SET seller_payment_status='unpaid',updated_at=now() WHERE id=d.id AND seller_payment_status='pending';
    END IF;
   END IF;
   RETURN jsonb_build_object('orderId',co.id,'status',(SELECT status FROM commission_order WHERE id=co.id),
     'deal',deal_snapshot(d.target_kind,d.target_id,co.side));
  ELSE
   IF coalesce((arg->>'cents')::bigint,0)<>co.amount_cents THEN RAISE EXCEPTION '支付金额不一致。'; END IF;
   IF arg->>'provider'='local_sandbox' AND co.provider<>'local_sandbox' THEN RAISE EXCEPTION '该订单需通过微信支付核销。'; END IF;
   IF co.status<>'paid' THEN
    UPDATE commission_order SET status='paid',receipt_ref=arg->>'receipt',
      merchant_id=coalesce(nullif(arg->>'merchant',''),merchant_id),paid_at=now(),updated_at=now()
     WHERE id=co.id;
    IF co.side='buyer' THEN
     UPDATE deal_commission SET buyer_payment_status='paid',updated_at=now() WHERE id=d.id RETURNING * INTO d;
    ELSE
     UPDATE deal_commission SET seller_payment_status='paid',updated_at=now() WHERE id=d.id RETURNING * INTO d;
    END IF;
    IF (NOT d.buyer_applies OR d.buyer_payment_status='paid') AND (NOT d.seller_applies OR d.seller_payment_status='paid') THEN
     UPDATE deal_commission SET status='paid',updated_at=now() WHERE id=d.id RETURNING * INTO d;
    END IF;
    IF d.case_id IS NOT NULL THEN
     ns=CASE WHEN d.room='live' THEN 'anjia' ELSE 'anjia_workbench' END;
     EXECUTE format('INSERT INTO %I.journey_message(case_id,actor_id,kind,body) VALUES($1,$2,''meetup_notice'',$3)',ns)
      USING d.case_id,
        CASE WHEN d.room='live' THEN principal(co.owner_id) ELSE review_principal(co.owner_id) END,
        format('已完成千分之一成交手续费支付（¥%s）',to_char(co.amount_cents::numeric/100,'FM999999990.00'));
    END IF;
    PERFORM signal(d.buyer_owner); PERFORM signal(d.seller_owner);
   END IF;
   RETURN jsonb_build_object('orderId',co.id,'paid',true,'status','paid','deal',deal_snapshot(d.target_kind,d.target_id,co.side));
  END IF;
 END IF;

 -- Authenticated assistant-scoped billing operations.
 IF owner_key IS NULL OR btrim(owner_key)='' THEN RAISE EXCEPTION '请先登录。'; END IF;
 SELECT * INTO person FROM mandate_party WHERE owner_id=owner_key AND bot=(arg->>'assistantId')::uuid;
 IF NOT FOUND THEN RAISE EXCEPTION '请使用有效的知己身份。'; END IF;

 IF act='status' THEN
  RETURN jsonb_build_object('subscription',subscription_snapshot(person.room,person.owner_id,person.role));
 END IF;

 IF act='subscribeOrder' THEN
  IF person.role NOT IN ('buyer','seller') THEN RAISE EXCEPTION '仅买家和卖家身份需要开通月度订阅。'; END IF;
  IF (arg->'nonRefundableAck') IS DISTINCT FROM 'true'::jsonb THEN
   RAISE EXCEPTION '请先阅读并确认「月度订阅费一经开通不支持退款」条款。';
  END IF;
  amt=coalesce((arg->>'amountCents')::int,9900);
  t_kind=nullif(arg->>'targetKind','');
  t_id=CASE WHEN nullif(arg->>'targetId','') IS NOT NULL THEN (arg->>'targetId')::uuid ELSE NULL END;
  IF t_kind IS NOT NULL THEN
   IF t_kind NOT IN ('broker_match','direct_connect') OR t_id IS NULL THEN RAISE EXCEPTION '对接目标无效。'; END IF;
   IF t_kind='broker_match' THEN
    SELECT * INTO bm FROM broker_match WHERE id=t_id AND room=person.room;
    IF NOT FOUND OR (person.role='buyer' AND bm.buyer_bot<>person.bot) OR (person.role='seller' AND bm.seller_bot<>person.bot) THEN
     RAISE EXCEPTION '未找到对应的撮合邀请。';
    END IF;
    IF (person.role='buyer' AND bm.buyer_billing_mode='commission_1pm') OR (person.role='seller' AND bm.seller_billing_mode='commission_1pm') THEN
     RAISE EXCEPTION '本次对接已锁定按成交价千分之一结算，无法更改为月度订阅。';
    END IF;
   ELSE
    SELECT * INTO dc FROM direct_connect WHERE id=t_id AND room=person.room;
    IF NOT FOUND OR (person.role='buyer' AND dc.buyer_bot<>person.bot) OR (person.role='seller' AND dc.seller_bot<>person.bot) THEN
     RAISE EXCEPTION '未找到对应的直连请求。';
    END IF;
    IF (person.role='buyer' AND dc.buyer_billing_mode='commission_1pm') OR (person.role='seller' AND dc.seller_billing_mode='commission_1pm') THEN
     RAISE EXCEPTION '本次对接已锁定按成交价千分之一结算，无法更改为月度订阅。';
    END IF;
   END IF;
  END IF;

  o_id=coalesce((arg->>'orderId')::uuid,gen_random_uuid());
  SELECT * INTO so FROM subscription_order WHERE id=o_id AND owner_id=owner_key FOR UPDATE;
  IF FOUND THEN
   RETURN jsonb_build_object(
    'orderId',so.id,'amountCents',so.amount_cents,'status',so.status,'paid',so.status='paid',
    'provider',so.provider,'merchantId',so.merchant_id,'appId',so.app_id,
    'subscription',subscription_snapshot(person.room,person.owner_id,person.role)
   );
  END IF;
  INSERT INTO subscription_order(
   id,room,owner_id,assistant_id,role,duration_days,amount_cents,non_refundable_ack,
   target_kind,target_id,provider,merchant_id,app_id,status
  ) VALUES (
   o_id,person.room,owner_key,person.bot,person.role,30,amt,true,
   t_kind,t_id,coalesce(nullif(arg->>'provider',''),'wechat_jsapi'),
   coalesce(arg->>'merchant',''),coalesce(arg->>'appId',''),'pending'
  ) RETURNING * INTO so;
  RETURN jsonb_build_object(
   'orderId',so.id,'amountCents',so.amount_cents,'status',so.status,'paid',false,
   'provider',so.provider,'merchantId',so.merchant_id,'appId',so.app_id,
   'subscription',subscription_snapshot(person.room,person.owner_id,person.role)
  );
 END IF;

 -- Consent to enter a match or direct_connect using either active role subscription OR 1‰ post-deal commission.
 IF act='consentWithPlan' THEN
  IF person.role NOT IN ('buyer','seller') THEN RAISE EXCEPTION '仅买家和卖家可确认对接方案。'; END IF;
  t_kind=arg->>'targetKind';
  t_id=(arg->>'targetId')::uuid;
  b_mode=arg->>'mode';
  IF t_kind NOT IN ('broker_match','direct_connect') OR b_mode NOT IN ('subscription','commission_1pm') THEN
   RAISE EXCEPTION '请选择有效的对接计费方案。';
  END IF;
  IF (arg->'agreed') IS DISTINCT FROM 'true'::jsonb THEN
   RAISE EXCEPTION '请先勾选确认本次对接规则。';
  END IF;

  IF b_mode='subscription' THEN
   SELECT * INTO sub FROM role_subscription WHERE room=person.room AND owner_id=owner_key AND role=person.role AND expires_at>now();
   IF NOT FOUND THEN
    RAISE EXCEPTION '当前身份暂无有效月度订阅，请先开通 ¥99/月 订阅或选择成交后 1‰ 方案。';
   END IF;
  END IF;

  IF t_kind='broker_match' THEN
   SELECT * INTO bm FROM broker_match WHERE id=t_id AND room=person.room FOR UPDATE;
   IF NOT FOUND OR (person.role='buyer' AND bm.buyer_bot<>person.bot) OR (person.role='seller' AND bm.seller_bot<>person.bot) THEN
    RAISE EXCEPTION '未找到对应的撮合邀请。';
   END IF;
   IF bm.status NOT IN ('invited','open') THEN RAISE EXCEPTION '该撮合邀请已结束，无法确认。'; END IF;
   IF person.role='buyer' THEN
    IF bm.buyer_billing_mode IS NOT NULL AND bm.buyer_billing_mode<>b_mode THEN
     RAISE EXCEPTION '本次对接已锁定计费方案，无法变更。';
    END IF;
    UPDATE broker_match SET buyer_decision='agreed',buyer_billing_mode=b_mode,updated_at=now() WHERE id=bm.id RETURNING * INTO bm;
   ELSE
    IF bm.seller_billing_mode IS NOT NULL AND bm.seller_billing_mode<>b_mode THEN
     RAISE EXCEPTION '本次对接已锁定计费方案，无法变更。';
    END IF;
    UPDATE broker_match SET seller_decision='agreed',seller_billing_mode=b_mode,updated_at=now() WHERE id=bm.id RETURNING * INTO bm;
   END IF;
   PERFORM open_match_group(bm);
   SELECT * INTO bm FROM broker_match WHERE id=bm.id;
   PERFORM signal(bm.buyer_owner); PERFORM signal(bm.seller_owner); PERFORM signal(bm.broker_owner);
   RETURN jsonb_build_object(
    'opened',bm.status='open','caseId',bm.case_id,'card',match_card(bm,person.role),
    'subscription',subscription_snapshot(person.room,person.owner_id,person.role)
   );
  ELSE
   SELECT * INTO dc FROM direct_connect WHERE id=t_id AND room=person.room FOR UPDATE;
   IF NOT FOUND OR (person.role='buyer' AND dc.buyer_bot<>person.bot) OR (person.role='seller' AND dc.seller_bot<>person.bot) THEN
    RAISE EXCEPTION '未找到对应的直连请求。';
   END IF;
   IF dc.status NOT IN ('pending','open') THEN RAISE EXCEPTION '该直连请求已结束，无法确认。'; END IF;
   IF person.role='buyer' THEN
    IF dc.buyer_billing_mode IS NOT NULL AND dc.buyer_billing_mode<>b_mode THEN
     RAISE EXCEPTION '本次对接已锁定计费方案，无法变更。';
    END IF;
    UPDATE direct_connect SET buyer_decision='agreed',buyer_billing_mode=b_mode,updated_at=now() WHERE id=dc.id RETURNING * INTO dc;
   ELSE
    IF dc.seller_billing_mode IS NOT NULL AND dc.seller_billing_mode<>b_mode THEN
     RAISE EXCEPTION '本次对接已锁定计费方案，无法变更。';
    END IF;
    UPDATE direct_connect SET seller_decision='agreed',seller_billing_mode=b_mode,updated_at=now() WHERE id=dc.id RETURNING * INTO dc;
   END IF;
   PERFORM open_direct_chat(dc);
   SELECT * INTO dc FROM direct_connect WHERE id=dc.id;
   PERFORM signal(dc.buyer_owner); PERFORM signal(dc.seller_owner);
   RETURN jsonb_build_object(
    'opened',dc.status='open','caseId',dc.case_id,'card',direct_card(dc,person.role),
    'subscription',subscription_snapshot(person.room,person.owner_id,person.role)
   );
  END IF;
 END IF;

 -- Report real deal price to settle 1‰ (0.1%) commission for parties who locked commission_1pm.
 IF act='reportDeal' THEN
  t_kind=arg->>'targetKind'; t_id=(arg->>'targetId')::uuid;
  price_wan=(arg->>'dealPriceWan')::numeric;
  IF price_wan IS NULL OR price_wan<=0 OR price_wan>1000000 THEN
   RAISE EXCEPTION '请填写有效的成交总价（万元）。';
  END IF;
  c_cents=ROUND(price_wan * 1000)::bigint;
  IF c_cents<=0 THEN RAISE EXCEPTION '成交总价过小。'; END IF;

  IF t_kind='broker_match' THEN
   SELECT * INTO bm FROM broker_match WHERE id=t_id AND room=person.room FOR UPDATE;
   IF NOT FOUND OR bm.status<>'open' THEN RAISE EXCEPTION '三方群聊尚未开通。'; END IF;
   IF (person.role='buyer' AND bm.buyer_bot<>person.bot) OR (person.role='seller' AND bm.seller_bot<>person.bot) OR (person.role='broker' AND bm.broker_bot<>person.bot) THEN
    RAISE EXCEPTION '无权操作该成交单。';
   END IF;
   b_applies=(bm.buyer_billing_mode='commission_1pm');
   s_applies=(bm.seller_billing_mode='commission_1pm');
   IF NOT b_applies AND NOT s_applies THEN
    RAISE EXCEPTION '本次对接双方均已使用月度订阅，无需另付成交手续费。';
   END IF;
   INSERT INTO deal_commission(
    room,target_kind,target_id,case_id,buyer_bot,buyer_owner,seller_bot,seller_owner,
    buyer_applies,seller_applies,deal_price_wan,commission_cents,proposed_by,
    buyer_confirmed,seller_confirmed,status,buyer_payment_status,seller_payment_status
   ) VALUES (
    bm.room,'broker_match',bm.id,bm.case_id,bm.buyer_bot,bm.buyer_owner,bm.seller_bot,bm.seller_owner,
    b_applies,s_applies,price_wan,c_cents,person.role,
    (person.role='buyer'),(person.role='seller'),'proposed',
    CASE WHEN b_applies THEN 'unpaid' ELSE 'not_applicable' END,
    CASE WHEN s_applies THEN 'unpaid' ELSE 'not_applicable' END
   ) ON CONFLICT(target_kind,target_id) DO UPDATE SET
    deal_price_wan=excluded.deal_price_wan,commission_cents=excluded.commission_cents,
    proposed_by=excluded.proposed_by,buyer_confirmed=excluded.buyer_confirmed,
    seller_confirmed=excluded.seller_confirmed,status='proposed',updated_at=now()
   WHERE deal_commission.status IN ('proposed','no_deal')
   RETURNING * INTO d;
   IF NOT FOUND THEN RAISE EXCEPTION '该成交单已确认或已完成结算。'; END IF;
   ns=CASE WHEN bm.room='live' THEN 'anjia' ELSE 'anjia_workbench' END;
   EXECUTE format('INSERT INTO %I.journey_message(case_id,actor_id,kind,body) VALUES($1,$2,''meetup_notice'',$3)',ns)
    USING bm.case_id,person.actor,format('发起了成交价确认（%s 万元，千分之一手续费 ¥%s）',rtrim(rtrim(to_char(price_wan,'FM999999990.00'),'0'),'.'),to_char(c_cents::numeric/100,'FM999999990.00'));
   PERFORM signal(bm.buyer_owner); PERFORM signal(bm.seller_owner); PERFORM signal(bm.broker_owner);
  ELSIF t_kind='direct_connect' THEN
   SELECT * INTO dc FROM direct_connect WHERE id=t_id AND room=person.room FOR UPDATE;
   IF NOT FOUND OR dc.status<>'open' THEN RAISE EXCEPTION '买卖直聊尚未开通。'; END IF;
   IF (person.role='buyer' AND dc.buyer_bot<>person.bot) OR (person.role='seller' AND dc.seller_bot<>person.bot) OR person.role='broker' THEN
    RAISE EXCEPTION '无权操作该成交单。';
   END IF;
   b_applies=(dc.buyer_billing_mode='commission_1pm');
   s_applies=(dc.seller_billing_mode='commission_1pm');
   IF NOT b_applies AND NOT s_applies THEN
    RAISE EXCEPTION '本次直连双方均已使用月度订阅，无需另付成交手续费。';
   END IF;
   INSERT INTO deal_commission(
    room,target_kind,target_id,case_id,buyer_bot,buyer_owner,seller_bot,seller_owner,
    buyer_applies,seller_applies,deal_price_wan,commission_cents,proposed_by,
    buyer_confirmed,seller_confirmed,status,buyer_payment_status,seller_payment_status
   ) VALUES (
    dc.room,'direct_connect',dc.id,dc.case_id,dc.buyer_bot,dc.buyer_owner,dc.seller_bot,dc.seller_owner,
    b_applies,s_applies,price_wan,c_cents,person.role,
    (person.role='buyer'),(person.role='seller'),'proposed',
    CASE WHEN b_applies THEN 'unpaid' ELSE 'not_applicable' END,
    CASE WHEN s_applies THEN 'unpaid' ELSE 'not_applicable' END
   ) ON CONFLICT(target_kind,target_id) DO UPDATE SET
    deal_price_wan=excluded.deal_price_wan,commission_cents=excluded.commission_cents,
    proposed_by=excluded.proposed_by,buyer_confirmed=excluded.buyer_confirmed,
    seller_confirmed=excluded.seller_confirmed,status='proposed',updated_at=now()
   WHERE deal_commission.status IN ('proposed','no_deal')
   RETURNING * INTO d;
   IF NOT FOUND THEN RAISE EXCEPTION '该成交单已确认或已完成结算。'; END IF;
   ns=CASE WHEN dc.room='live' THEN 'anjia' ELSE 'anjia_workbench' END;
   EXECUTE format('INSERT INTO %I.journey_message(case_id,actor_id,kind,body) VALUES($1,$2,''meetup_notice'',$3)',ns)
    USING dc.case_id,person.actor,format('发起了成交价确认（%s 万元，千分之一手续费 ¥%s）',rtrim(rtrim(to_char(price_wan,'FM999999990.00'),'0'),'.'),to_char(c_cents::numeric/100,'FM999999990.00'));
   PERFORM signal(dc.buyer_owner); PERFORM signal(dc.seller_owner);
  ELSE
   RAISE EXCEPTION '成交目标无效。';
  END IF;
  RETURN jsonb_build_object('deal',deal_snapshot(d.target_kind,d.target_id,person.role));
 END IF;

 IF act='confirmDeal' THEN
  IF person.role NOT IN ('buyer','seller') THEN RAISE EXCEPTION '需由买家和卖家本人确认成交价。'; END IF;
  SELECT * INTO d FROM deal_commission WHERE id=(arg->>'dealId')::uuid AND room=person.room FOR UPDATE;
  IF NOT FOUND OR (person.role='buyer' AND d.buyer_bot<>person.bot) OR (person.role='seller' AND d.seller_bot<>person.bot) THEN
   RAISE EXCEPTION '未找到对应的成交确认单。';
  END IF;
  IF d.status<>'proposed' THEN RAISE EXCEPTION '该成交单状态不可再修改。'; END IF;
  IF arg->>'decision'='no_deal' THEN
   UPDATE deal_commission SET status='no_deal',updated_at=now() WHERE id=d.id RETURNING * INTO d;
   IF d.case_id IS NOT NULL THEN
    ns=CASE WHEN d.room='live' THEN 'anjia' ELSE 'anjia_workbench' END;
    EXECUTE format('INSERT INTO %I.journey_message(case_id,actor_id,kind,body) VALUES($1,$2,''meetup_notice'',$3)',ns)
     USING d.case_id,person.actor,'标记本次暂未成交（千分之一手续费 ¥0）';
   END IF;
  ELSIF arg->>'decision'='confirm' THEN
   IF person.role='buyer' THEN d.buyer_confirmed=true; ELSE d.seller_confirmed=true; END IF;
   IF d.buyer_confirmed AND d.seller_confirmed THEN d.status='confirmed_unpaid'; END IF;
   UPDATE deal_commission SET buyer_confirmed=d.buyer_confirmed,seller_confirmed=d.seller_confirmed,
     status=d.status,updated_at=now() WHERE id=d.id RETURNING * INTO d;
   IF d.case_id IS NOT NULL THEN
    ns=CASE WHEN d.room='live' THEN 'anjia' ELSE 'anjia_workbench' END;
    EXECUTE format('INSERT INTO %I.journey_message(case_id,actor_id,kind,body) VALUES($1,$2,''meetup_notice'',$3)',ns)
     USING d.case_id,person.actor,format('已确认成交价 %s 万元',rtrim(rtrim(to_char(d.deal_price_wan,'FM999999990.00'),'0'),'.'));
   END IF;
  ELSE
   RAISE EXCEPTION '请选择有效的成交确认操作。';
  END IF;
  PERFORM signal(d.buyer_owner); PERFORM signal(d.seller_owner);
  RETURN jsonb_build_object('deal',deal_snapshot(d.target_kind,d.target_id,person.role));
 END IF;

 IF act='commissionOrder' THEN
  IF person.role NOT IN ('buyer','seller') THEN RAISE EXCEPTION '仅买家或卖家可支付成交手续费。'; END IF;
  SELECT * INTO d FROM deal_commission WHERE id=(arg->>'dealId')::uuid AND room=person.room FOR UPDATE;
  IF NOT FOUND OR (person.role='buyer' AND d.buyer_bot<>person.bot) OR (person.role='seller' AND d.seller_bot<>person.bot) THEN
   RAISE EXCEPTION '未找到对应的成交结算单。';
  END IF;
  IF d.status NOT IN ('confirmed_unpaid','paid') THEN RAISE EXCEPTION '请等待买卖双方确认成交价后再支付手续费。'; END IF;
  IF (person.role='buyer' AND NOT d.buyer_applies) OR (person.role='seller' AND NOT d.seller_applies) THEN
   RAISE EXCEPTION '你本次使用的是月度订阅，无需支付千分之一成交手续费。';
  END IF;
  SELECT * INTO co FROM commission_order WHERE deal_id=d.id AND side=person.role AND status IN ('pending','paid') FOR UPDATE;
  IF FOUND THEN
   RETURN jsonb_build_object('orderId',co.id,'amountCents',co.amount_cents,'status',co.status,
     'paid',co.status='paid','provider',co.provider,'merchantId',co.merchant_id,'appId',co.app_id,
     'deal',deal_snapshot(d.target_kind,d.target_id,person.role));
  END IF;
  o_id=coalesce((arg->>'orderId')::uuid,gen_random_uuid());
  INSERT INTO commission_order(id,deal_id,room,side,owner_id,assistant_id,amount_cents,provider,merchant_id,app_id,status)
   VALUES(o_id,d.id,d.room,person.role,owner_key,person.bot,d.commission_cents,
     coalesce(nullif(arg->>'provider',''),'wechat_jsapi'),
     coalesce(arg->>'merchant',''),coalesce(arg->>'appId',''),'pending')
   RETURNING * INTO co;
  IF person.role='buyer' THEN
   UPDATE deal_commission SET buyer_payment_status='pending',updated_at=now() WHERE id=d.id;
  ELSE
   UPDATE deal_commission SET seller_payment_status='pending',updated_at=now() WHERE id=d.id;
  END IF;
  RETURN jsonb_build_object('orderId',co.id,'amountCents',co.amount_cents,'status',co.status,
    'paid',false,'provider',co.provider,'merchantId',co.merchant_id,'appId',co.app_id,
    'deal',deal_snapshot(d.target_kind,d.target_id,person.role));
 END IF;

 RAISE EXCEPTION '未知计费操作。';
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
 RAISE EXCEPTION '计费参数格式无效。';
END $fn$;

ALTER FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) RENAME TO soulmate_web_call_before_billing;
CREATE FUNCTION public.soulmate_web_call(owner_key text,op text,arg jsonb DEFAULT '{}',request_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,soulmate_web AS $fn$
BEGIN
 IF op='billing' THEN RETURN billing_call(owner_key,arg,request_key); END IF;
 RETURN public.soulmate_web_call_before_billing(owner_key,op,arg,request_key);
EXCEPTION WHEN SQLSTATE 'P0001' THEN RETURN jsonb_build_object('_soulmate_error',SQLERRM);
END $fn$;

REVOKE ALL ON FUNCTION
 soulmate_web.subscription_snapshot(text,text,text),
 soulmate_web.deal_snapshot(text,uuid,text),
 soulmate_web.billing_call(text,jsonb,uuid),
 public.soulmate_web_call_before_billing(text,text,jsonb,uuid),
 public.soulmate_web_call(text,text,jsonb,uuid)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) TO service_role;
COMMIT;
