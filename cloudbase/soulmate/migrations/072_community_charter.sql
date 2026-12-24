BEGIN;

CREATE OR REPLACE FUNCTION soulmate_web.required_charter() RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$SELECT 'v3'::text$$;

CREATE OR REPLACE FUNCTION soulmate_web.accept_charter(owner_key text,arg jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE ctx jsonb:=credit_actor(owner_key); ns text:=ctx->>'schema'; actor uuid:=(ctx->>'actor')::uuid;
BEGIN
 IF arg->'agreed' IS DISTINCT FROM 'true'::jsonb OR arg->>'version' IS DISTINCT FROM soulmate_web.required_charter() THEN
  RAISE EXCEPTION '请阅读并同意新版《知己社区公约》。';
 END IF;
 EXECUTE format('SELECT %I.ensure_account_credit($1)',ns) USING actor;
 EXECUTE format($sql$
  INSERT INTO %I.credit_charter_consent VALUES($1,soulmate_web.required_charter(),now()) ON CONFLICT DO NOTHING
 $sql$,ns) USING actor;
 EXECUTE format($sql$
  UPDATE %1$I.account_credit c SET charter_version=a.version,charter_accepted_at=a.accepted_at,updated_at=now()
   FROM %1$I.credit_charter_consent a WHERE a.account_id=$1 AND c.account_id=$1 AND a.version=soulmate_web.required_charter()
   AND (c.charter_version,c.charter_accepted_at) IS DISTINCT FROM (a.version,a.accepted_at)
 $sql$,ns) USING actor;
 RETURN jsonb_build_object('credit',credit_summary_for_owner(owner_key));
END $fn$;

CREATE FUNCTION soulmate_web.credit_month(at_time timestamptz) RETURNS date
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT date_trunc('month',at_time AT TIME ZONE 'Asia/Shanghai')::date
$$;
REVOKE ALL ON FUNCTION soulmate_web.credit_month(timestamptz) FROM PUBLIC,anon,authenticated,service_role;

DO $change$
DECLARE ns text; body text;
BEGIN
 FOREACH ns IN ARRAY ARRAY['anjia','anjia_workbench'] LOOP
  EXECUTE replace($ddl$
CREATE OR REPLACE FUNCTION __ns__.credit_summary_json(acct_id uuid) RETURNS jsonb
   LANGUAGE plpgsql SET search_path=pg_catalog,__ns__ AS $fn$
   DECLARE r account_credit:=ensure_account_credit(acct_id); t jsonb;
    regrets int; fulfilled int; last_regret timestamptz;
   BEGIN
    SELECT count(*) FILTER(WHERE event_code LIKE 'deal_regret_%' AND soulmate_web.credit_month(happened)=soulmate_web.credit_month(now())),
     max(happened) FILTER(WHERE event_code LIKE 'deal_regret_%' AND soulmate_web.credit_month(happened)=soulmate_web.credit_month(now())),
     count(*) FILTER(WHERE event_code='deal_completed')
    INTO regrets,last_regret,fulfilled FROM (
     SELECT event_code,coalesce(occurred_at,created_at) happened FROM credit_ledger
      WHERE account_id=acct_id AND appeal_status<>'approved' AND reversal_of IS NULL
       AND (occurred_at IS NOT NULL OR event_code='deal_completed')
    ) events;
    t:=credit_tier_info(r.score,r.status);
    RETURN jsonb_build_object('account_id',acct_id,'score',greatest(60,r.score),'score_text',credit_format_score(r.score),
     'tier',t->>'tier','tier_label',CASE WHEN r.status='expelled' THEN '已停用' ELSE t->>'label' END,'status',r.status,'restricted_until',r.restricted_until,
     'charter_version',r.charter_version,'charter_accepted',r.charter_version=soulmate_web.required_charter() AND r.charter_accepted_at IS NOT NULL,
     'charter_accepted_at',r.charter_accepted_at,'fulfillment_count',fulfilled,'regret_count_month',regrets,
     'regret_used',regrets>0,'regret_remaining',CASE WHEN regrets>0 THEN 0 ELSE 1 END,
     'regret_used_at',last_regret,'next_fee_multiplier',1);
   END $fn$;
  $ddl$,'__ns__',ns);
  body:=pg_get_functiondef(format('%I.credit_format_score(numeric)',ns)::regprocedure);
  EXECUTE replace(body,'greatest(0, coalesce(val','greatest(60, coalesce(val');
  body:=pg_get_functiondef(format('%I.case_participant_credits(uuid,uuid)',ns)::regprocedure);
  EXECUTE replace(body,$old$'score',score,$old$,$new$'score',greatest(60,score),$new$);
  body:=pg_get_functiondef(format('%I.case_participant_credits(uuid,uuid)',ns)::regprocedure);
  EXECUTE replace(body,$old$ELSE '{}'::jsonb END ORDER BY pos,acct$old$,
    $new$ELSE jsonb_build_object('score_text',credit_format_score(score)) END ORDER BY pos,acct$new$);
 END LOOP;
END $change$;

CREATE OR REPLACE FUNCTION soulmate_web.identity_requirement(owner_key text, op text, arg jsonb)
RETURNS text LANGUAGE plpgsql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE payload jsonb=CASE WHEN op='commitProposal' THEN arg->'business' ELSE arg END;
 act text=payload->>'action';
BEGIN
 IF op IN ('business','businessRead','commitProposal') THEN
  IF act IN ('publish','draftSubmit','confirm','accept','delegate','connectConfirm','brokerConnect',
     'brokerConfirm','payRequest','brokerPayRequest','open') OR
     (act='handling' AND payload#>>'{input,data,mode}'='broker') THEN RETURN 'real_name'; END IF;
  IF act IN ('applyBroker','ask','answer',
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
  IF arg->'nonRefundableAck' IS DISTINCT FROM 'true'::jsonb OR (arg->>'amountCents')::integer IS DISTINCT FROM 2900
  THEN RAISE EXCEPTION '请先确认 29 元 30 天模拟订阅。'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('subscription:'||p.room||':'||p.owner_id,0));
  SELECT * INTO so FROM subscription_order WHERE id=oid_input FOR UPDATE;
  IF NOT FOUND THEN
   SELECT * INTO so FROM subscription_order WHERE room=p.room AND owner_id=p.owner_id AND status='pending' AND amount_cents=2900
    ORDER BY created_at LIMIT 1 FOR UPDATE;
  END IF;
  IF FOUND THEN
   IF so.owner_id<>p.owner_id OR so.room<>p.room OR so.status='closed' OR so.provider<>'local_sandbox'
    OR so.amount_cents<>2900 OR so.duration_days<>30 THEN RAISE EXCEPTION '请先核对原订阅订单。'; END IF;
  ELSE
   INSERT INTO subscription_order(id,room,owner_id,assistant_id,role,amount_cents,duration_days,
    non_refundable_ack,provider,merchant_id,app_id)
    VALUES(oid_input,p.room,p.owner_id,p.bot,p.role,2900,30,true,'local_sandbox','local-sandbox','local-sandbox')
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

-- A score is only disclosed to another participant on their own connection card.
CREATE FUNCTION soulmate_web.peer_score(room_key text, actor uuid) RETURNS text
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE score_text text;
BEGIN
 IF actor IS NULL THEN RETURN NULL; END IF;
 IF room_key='live' THEN
  SELECT anjia.credit_format_score(c.score) INTO score_text FROM anjia.account_credit c WHERE c.account_id=actor;
 ELSE
  SELECT anjia_workbench.credit_format_score(c.score) INTO score_text FROM anjia_workbench.account_credit c WHERE c.account_id=actor;
 END IF;
 RETURN coalesce(score_text,'80分');
END $fn$;
REVOKE ALL ON FUNCTION soulmate_web.peer_score(text,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION soulmate_web.billing_card(base jsonb,k text,tid uuid,viewer text)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE t billing_target; prior billing_matter; buyer boolean=viewer='buyer'; mode text;
BEGIN
 SELECT * INTO t FROM billing_target WHERE kind=k AND id=tid;
 prior=billing_agreement(t);
 mode=CASE viewer WHEN 'buyer' THEN coalesce(prior.buyer_mode,t.buyer_billing_mode)
  WHEN 'seller' THEN coalesce(prior.seller_mode,t.seller_billing_mode) END;
 RETURN (base-ARRAY['buyerPayment','sellerPayment','buyerBillingMode','sellerBillingMode','peerBillingMode','peerPayment'])
  ||jsonb_build_object('peerCredit',CASE WHEN viewer IN ('buyer','seller') THEN
      peer_score(t.room,CASE WHEN buyer THEN t.seller_id ELSE t.buyer_id END) END,
    'myIntentAccepted',CASE WHEN buyer THEN t.buyer_intent ELSE t.seller_intent END,
    'peerIntentAccepted',CASE WHEN buyer THEN t.seller_intent ELSE t.buyer_intent END,
    'myBillingMode',mode,'billingLocked',t.case_id IS NOT NULL,
    'reusedPlan',prior.case_id IS NOT NULL AND t.case_id IS NULL,
    'identityReview',billing_identity_pending(t),
    'planExpired',coalesce(mode='subscription' AND t.case_id IS NULL AND prior.case_id IS NULL AND NOT
     (subscription_snapshot(t.room,CASE WHEN buyer THEN t.buyer_owner ELSE t.seller_owner END,viewer)->>'active')::boolean,false));
END $fn$;
COMMIT;
