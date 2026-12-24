BEGIN;
-- The original ledger preserves the amounts and rules applicable at the time.
DO $v3$
DECLARE ns text;
BEGIN
 FOREACH ns IN ARRAY ARRAY['anjia','anjia_workbench'] LOOP
 EXECUTE replace($ddl$
 CREATE TABLE __ns__.community_vote(
  case_id uuid NOT NULL REFERENCES __ns__.journey, voter uuid NOT NULL REFERENCES __ns__.account,
  subject uuid NOT NULL REFERENCES __ns__.account, kind text NOT NULL CHECK(kind IN ('approve','false_info','regret')),
  reason text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(case_id,voter,kind), CHECK(voter<>subject)
 );
 ALTER TABLE __ns__.community_vote ENABLE ROW LEVEL SECURITY;
 REVOKE ALL ON __ns__.community_vote FROM PUBLIC,anon,authenticated,service_role;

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
      IF e.decision->>'charter'='v3' THEN
       points:=CASE WHEN soulmate_web.credit_month(prior)=soulmate_web.credit_month(e.happened)
         AND e.decision @> '{"verified_vote":true}' THEN -1 ELSE 0 END;
      ELSE
       points:=CASE WHEN prior + interval '12 months' > e.happened THEN -5 ELSE 0 END;
      END IF;
      prior:=e.happened; last_case:=e.case_id;
     ELSIF e.event_code='regret_vote' THEN
      points:=CASE WHEN EXISTS(SELECT FROM credit_ledger original WHERE original.account_id=acct_id
       AND original.case_id=e.case_id AND original.event_code='deal_regret_repeat' AND original.appeal_status<>'approved')
       AND EXISTS(SELECT FROM credit_ledger earlier WHERE earlier.account_id=acct_id AND earlier.case_id<>e.case_id
        AND earlier.event_code IN ('deal_regret_first','deal_regret_repeat') AND earlier.appeal_status<>'approved'
        AND earlier.occurred_at<=e.happened AND soulmate_web.credit_month(earlier.occurred_at)=soulmate_web.credit_month(e.happened))
       THEN -1 ELSE 0 END;
     ELSIF e.event_code='false_info' THEN points:=-1;
     ELSIF e.event_code='deal_completed' THEN points:=1;
     ELSIF e.event_code='chat_misconduct' THEN
      points:=CASE WHEN no_show THEN -3 ELSE 0 END; no_show:=true;
     ELSE
      points:=0;
      IF e.event_code='fake_info_expel' THEN st:='expelled';
      ELSIF e.event_code='payment_overdue' AND e.released_at IS NULL AND st<>'expelled' THEN
       st:=CASE WHEN e.decision->>'charter'='v3' THEN 'expelled' ELSE 'restricted' END;
      ELSIF e.event_code='concealed_deal' THEN st:='expelled';
      END IF;
     END IF;
     points:=least(100-total,greatest(-total,points));
     IF e.effective_delta IS DISTINCT FROM points THEN
      UPDATE credit_ledger SET effective_delta=points WHERE id=e.id;
     END IF;
     total:=total+points;
    END LOOP;
    IF total<60 THEN st:='expelled'; END IF;
    UPDATE account_credit SET score=total,status=st,restricted_until=NULL,
     regret_used=coalesce(soulmate_web.credit_month(prior)=soulmate_web.credit_month(now()),false),regret_used_at=prior,
     regret_case_id=last_case,updated_at=now() WHERE account_id=acct_id;
    RETURN total;
   END $fn$;

CREATE OR REPLACE FUNCTION __ns__.credit_appealable(l __ns__.credit_ledger) RETURNS boolean
   LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $fn$
    SELECT l.reversal_of IS NULL AND l.appeal_status<>'approved' AND
     (l.delta<0 OR l.event_code IN ('regret_vote','false_info','concealed_deal','deal_regret_first','deal_regret_repeat','payment_overdue','fake_info_expel','chat_misconduct'))
   $fn$;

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
        AND coalesce(occurred_at,created_at)<=happened AND soulmate_web.credit_month(occurred_at)=soulmate_web.credit_month(happened))
       INTO previous;
      code:=CASE WHEN previous THEN 'deal_regret_repeat' ELSE 'deal_regret_first' END;
      title:='单方反悔'; pts:=CASE WHEN previous AND opts#>>'{decision,verified_vote}'='true' THEN -1 ELSE 0 END;
     WHEN 'regret_vote' THEN pts:=-1; title:='核实当月再次反悔';
     WHEN 'false_info' THEN pts:=-1; title:='核实信息失实';
     WHEN 'concealed_deal' THEN title:='核实隐瞒成交，账号停用';
     WHEN 'deal_completed' THEN pts:=1; title:='合规履约';
     WHEN 'chat_misconduct' THEN
      IF EXISTS(SELECT FROM credit_ledger WHERE account_id=acct_id AND event_code=code
        AND occurred_at<=happened AND appeal_status<>'approved') THEN pts:=-3; END IF;
      title:='已核实无故爽约';
     WHEN 'payment_overdue' THEN title:='核实故意拒付，账号停用';
     WHEN 'fake_info_expel' THEN title:='严重造假，已停用';
     WHEN 'info_inaccurate' THEN title:='请核实并更新房源资料';
     ELSE RAISE EXCEPTION '此行为不适用信用调整。';
    END CASE;
    INSERT INTO credit_ledger(account_id,case_id,role_context,event_code,label,base_points,delta,
      score_before,score_after,reason,evidence_ref,decided_by,idempotency_key,occurred_at,notified_at,decision,created_at)
    VALUES(acct_id,cid,coalesce(opts->>'role_context','general'),code,title,pts,0,r.score,r.score,
      opts->>'reason',fact,actor,key,happened,now(),coalesce(opts->'decision','{}')||'{"charter":"v3"}',clock_timestamp()) RETURNING id INTO row_id;
    SELECT effective_delta,score_after INTO diff,pts FROM credit_ledger WHERE id=row_id;
    RETURN jsonb_build_object('applied',true,'ledger_id',row_id,'delta',diff,'score_after',pts,
      'summary',credit_summary_json(acct_id));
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
    IF ev IN ('deal_regret_repeat','payment_overdue','chat_misconduct','false_info','concealed_deal') THEN
     SELECT * INTO j FROM journey WHERE id=cid AND acct IN (buyer_id,seller_id);
     IF NOT FOUND THEN RAISE EXCEPTION '未找到本人参与的事项。'; END IF;
     party_side:=CASE WHEN j.buyer_id=acct THEN 'buyer' ELSE 'seller' END;
    ELSE cid:=NULL; END IF;
    IF ev='deal_regret_repeat' AND j.data->>'cancelled_by'=acct::text THEN
     SELECT occurred_at INTO at_time FROM credit_ledger WHERE account_id=acct AND case_id=cid
       AND event_code='deal_regret_repeat' AND appeal_status<>'approved' AND decision->>'charter'='v3';
     IF at_time IS NULL OR NOT reportable_regret(j,acct) OR body->>'responsibility' IS DISTINCT FROM 'unilateral'
      OR NOT EXISTS(SELECT FROM community_vote WHERE case_id=cid AND subject=acct AND kind='regret')
      THEN RAISE EXCEPTION '首次取消免责，再次取消须对方投票后核实。'; END IF;
     RETURN apply_credit_event(acct,'regret_vote','',0,jsonb_build_object('verified',true,'case_id',cid,
      'role_context',party_side,'decided_by',reviewer_id,'evidence_ref',fact,'reason',explanation,
      'occurred_at',at_time,'idempotency_key','vote:'||cid||':'||acct));
    END IF;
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
      IF (CASE WHEN party_side='buyer' THEN d.seller_payment_status ELSE d.buyer_payment_status END) IN ('pending','paid')
        OR EXISTS(SELECT FROM journey_evidence WHERE case_id=cid AND kind='funds' AND created_at<=at_time)
        OR j.status='completed' THEN RAISE EXCEPTION '对方已付款或交易已完成，不能单方反悔。'; END IF;
      IF EXISTS(SELECT FROM community_vote WHERE case_id=cid AND subject=acct AND kind='regret') THEN
       details:=details||'{"verified_vote":true}';
      ELSIF EXISTS(SELECT FROM credit_ledger WHERE account_id=acct AND case_id<>cid
         AND event_code IN ('deal_regret_first','deal_regret_repeat') AND appeal_status<>'approved'
         AND occurred_at<=at_time AND soulmate_web.credit_month(occurred_at)=soulmate_web.credit_month(at_time)) THEN
       RAISE EXCEPTION '本月再次反悔须有对方投票后核实。';
      END IF;
      key:='regret:'||cid||':'||acct;
      IF EXISTS(SELECT FROM credit_ledger WHERE idempotency_key=key AND occurred_at IS NULL AND appeal_status='approved')
       THEN key:='verified:'||key; END IF;
     WHEN 'false_info' THEN
      IF NOT EXISTS(SELECT FROM community_vote WHERE case_id=cid AND subject=acct AND kind='false_info')
       THEN RAISE EXCEPTION '须有对方的信息失实投票。'; END IF;
      key:='false-info:'||cid||':'||acct;
     WHEN 'concealed_deal' THEN
      IF NOT body @> '{"intentional":true,"objectionChecked":true,"receiptChecked":true}'
       OR nullif(btrim(body->>'writtenNotice'),'') IS NULL THEN RAISE EXCEPTION '请核实隐瞒成交的证据、异议和告知记录。'; END IF;
      key:='concealed:'||cid||':'||acct;
      details:=jsonb_build_object('written_notice',body->>'writtenNotice','restriction_scope','expelled',
        'recovery','账号已停用，仍可查账和申诉，核实纠错后恢复。');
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
      details:=details||jsonb_build_object('written_notice',body->>'writtenNotice','restriction_scope','expelled',
       'recovery','账号停用，结清此账单或纠错后解除本项限制。仍可查账、退款和申诉。');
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

CREATE OR REPLACE FUNCTION __ns__.credit_fulfill(cid uuid) RETURNS void
   LANGUAGE plpgsql SET search_path=pg_catalog,__ns__ AS $fn$
   DECLARE j journey; participant record;
   BEGIN
    SELECT * INTO j FROM journey WHERE id=cid;
    IF NOT FOUND OR (SELECT count(DISTINCT voter) FROM community_vote
       WHERE case_id=cid AND kind='approve' AND voter IN (j.buyer_id,j.seller_id))<>2
      OR j.status<>'completed' OR NOT j.data @> '{"result_buyer":true,"result_seller":true}'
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
     ) p ORDER BY acct,pos
    LOOP
     PERFORM apply_credit_event(participant.acct,'deal_completed','合规履约',1,jsonb_build_object(
      'verified',true,'case_id',cid,'role_context',participant.role,'reason','已完成交割、核清费用并互评认可。',
      'idempotency_key','deal:'||cid||':'||participant.acct));
    END LOOP;
   END $fn$;

 -- A first cancellation is exempt, even when the counterparty wants to report it.
 CREATE FUNCTION __ns__.reportable_regret(j __ns__.journey, peer uuid) RETURNS boolean
 LANGUAGE sql STABLE SET search_path=pg_catalog,__ns__ AS $fn$
  SELECT CASE WHEN j.data->>'cancelled_by' IS NOT NULL THEN
   j.data->>'cancelled_by'=peer::text AND EXISTS(
    SELECT FROM credit_ledger q JOIN credit_ledger prior ON prior.account_id=q.account_id AND prior.case_id<>q.case_id
     WHERE q.case_id=j.id AND q.account_id=peer AND q.appeal_status<>'approved' AND q.event_code='deal_regret_repeat'
      AND prior.event_code IN ('deal_regret_first','deal_regret_repeat') AND prior.appeal_status<>'approved'
      AND prior.occurred_at<=q.occurred_at AND soulmate_web.credit_month(prior.occurred_at)=soulmate_web.credit_month(q.occurred_at))
   ELSE j.status NOT IN ('closed','completed','dispute') AND EXISTS(
    SELECT FROM soulmate_web.deal_commission c WHERE c.case_id=j.id AND credit_deal_verified(j,c)
     AND (CASE WHEN peer=j.buyer_id THEN c.seller_payment_status ELSE c.buyer_payment_status END) NOT IN ('pending','paid'))
    AND NOT EXISTS(SELECT FROM journey_evidence WHERE case_id=j.id AND kind='funds')
    AND EXISTS(SELECT FROM credit_ledger prior WHERE prior.account_id=peer AND prior.case_id<>j.id
     AND prior.event_code IN ('deal_regret_first','deal_regret_repeat') AND prior.appeal_status<>'approved'
     AND soulmate_web.credit_month(prior.occurred_at)=soulmate_web.credit_month(now()))
   END
 $fn$;
 REVOKE ALL ON FUNCTION __ns__.reportable_regret(__ns__.journey,uuid) FROM PUBLIC,anon,authenticated,service_role;

 CREATE FUNCTION __ns__.community_action(acct uuid, op text, body jsonb) RETURNS void
 LANGUAGE plpgsql SET search_path=pg_catalog,__ns__ AS $fn$
 DECLARE j journey; d soulmate_web.deal_commission; peer uuid; choice text:=body->>'kind';
  why text:=btrim(coalesce(body->>'reason','')); repeated boolean;
 BEGIN
  SELECT * INTO j FROM journey WHERE id=(body->>'caseId')::uuid AND acct IN (buyer_id,seller_id) FOR UPDATE;
  IF NOT FOUND OR j.buyer_id=j.seller_id THEN RAISE EXCEPTION '只能操作自己参与的事项。'; END IF;
  peer:=CASE WHEN acct=j.buyer_id THEN j.seller_id ELSE j.buyer_id END;
  IF op='communityVote' THEN
   IF choice IS NULL OR choice NOT IN ('approve','false_info','regret') OR
      (choice<>'approve' AND length(why) NOT BETWEEN 1 AND 500)
      OR (choice='approve' AND j.status<>'completed')
      OR (choice='regret' AND NOT reportable_regret(j,peer))
    THEN RAISE EXCEPTION '请核对评价类型、事项进度和理由。'; END IF;
   INSERT INTO community_vote(case_id,voter,subject,kind,reason) VALUES(j.id,acct,peer,choice,why)
    ON CONFLICT DO NOTHING;
   IF choice='approve' THEN PERFORM credit_fulfill(j.id); END IF;
  ELSIF op='cancelCommitment' THEN
   IF j.data->>'cancelled_by'=acct::text THEN RETURN; END IF;
   SELECT * INTO d FROM soulmate_web.deal_commission c WHERE c.case_id=j.id AND credit_deal_verified(j,c) FOR UPDATE;
   IF NOT FOUND OR j.status IN ('completed','dispute','closed') OR body->'confirmed' IS DISTINCT FROM 'true'::jsonb
      OR d.version IS DISTINCT FROM (body->>'version')::int OR j.data @> '{"disputed":true}'
      OR (CASE WHEN acct=j.buyer_id THEN d.seller_payment_status ELSE d.buyer_payment_status END) IN ('paid','pending')
      OR EXISTS(SELECT FROM journey_evidence WHERE case_id=j.id AND kind='funds')
      OR EXISTS(SELECT FROM soulmate_web.commission_order WHERE deal_id=d.id AND status='pending')
     THEN RAISE EXCEPTION '仅双方确认后、对方正式付款前可取消承诺，请核对最新状态。'; END IF;
   PERFORM ensure_account_credit(acct);
   PERFORM 1 FROM account_credit WHERE account_id=acct FOR UPDATE;
   SELECT EXISTS(SELECT FROM credit_ledger WHERE account_id=acct AND appeal_status<>'approved'
     AND event_code IN ('deal_regret_first','deal_regret_repeat')
     AND soulmate_web.credit_month(occurred_at)=soulmate_web.credit_month(now())) INTO repeated;
   INSERT INTO credit_ledger(account_id,case_id,role_context,event_code,label,base_points,delta,
     score_before,score_after,reason,idempotency_key,occurred_at,notified_at,decision,created_at)
   SELECT acct,j.id,CASE WHEN acct=j.buyer_id THEN 'buyer' ELSE 'seller' END,
     CASE WHEN repeated THEN 'deal_regret_repeat' ELSE 'deal_regret_first' END,'取消承诺',0,0,
     score,score,CASE WHEN repeated THEN '本月再次取消，对方可投票申请核实。' ELSE '本月首次取消免责。' END,
     'regret:'||j.id||':'||acct,now(),now(),jsonb_build_object('charter','v3','deal_id',d.id,'version',d.version),clock_timestamp()
     FROM account_credit WHERE account_id=acct;
   UPDATE journey SET status='closed',revision=revision+1,updated_at=now(),
     data=data||jsonb_build_object('conversation_open',false,'close_reason','regret','cancelled_by',acct) WHERE id=j.id;
   UPDATE soulmate_web.direct_connect SET status='closed',updated_at=now() WHERE case_id=j.id AND status='open';
   UPDATE soulmate_web.broker_match SET status='closed',updated_at=now() WHERE case_id=j.id AND status='open';
   UPDATE journey_grant SET ended_at=now(),end_reason='case_closed' WHERE case_id=j.id AND ended_at IS NULL;
   UPDATE journey_task SET state='canceled' WHERE case_id=j.id AND state IN ('queued','running');
   UPDATE soulmate_web.deal_bill SET status=CASE WHEN status='paid' THEN 'refund_review' ELSE 'superseded' END
     WHERE deal_id=d.id AND version=d.version AND status IN ('paid','pending','unpaid','paused');
   UPDATE soulmate_web.deal_commission SET status='no_deal',updated_at=now() WHERE id=d.id;
   INSERT INTO system_message(account_id,category,severity,title,body,event_code,case_id)
    VALUES(peer,'trade','info','对方已取消承诺',CASE WHEN repeated THEN '本月再次取消，可在信用页申请核实。'
     ELSE '对方本月首次取消，按公约免责。' END,'commitment_cancelled',j.id);
  ELSE RAISE EXCEPTION '操作不可用。'; END IF;
  PERFORM soulmate_web.signal(soulmate_web.owner_for_actor('__ns__',peer));
 END $fn$;
 REVOKE ALL ON FUNCTION __ns__.community_action(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
 $ddl$,'__ns__',ns);
 END LOOP;
END $v3$;
COMMIT;
