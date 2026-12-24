BEGIN;

DO $v3$
DECLARE ns text; body text;
BEGIN
 FOREACH ns IN ARRAY ARRAY['anjia','anjia_workbench'] LOOP
 EXECUTE replace($ddl$
 CREATE TABLE __ns__.jury_seat (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ledger_id uuid NOT NULL REFERENCES __ns__.credit_ledger,
  juror uuid NOT NULL REFERENCES __ns__.account, vote boolean, voted_at timestamptz,
  UNIQUE(ledger_id,juror)
 );
 ALTER TABLE __ns__.jury_seat ENABLE ROW LEVEL SECURITY;
 REVOKE ALL ON __ns__.jury_seat FROM PUBLIC,anon,authenticated,service_role;
 CREATE FUNCTION __ns__.jury_action(acct uuid, op text, body jsonb) RETURNS void
 LANGUAGE plpgsql SET search_path=pg_catalog,__ns__ AS $fn$
 DECLARE l credit_ledger; target uuid; seat jury_seat; verdict boolean; n int; winner uuid;
 BEGIN
  IF op='requestJury' THEN
   target:=(body->>'ledgerId')::uuid;
  ELSE
   SELECT ledger_id INTO target FROM jury_seat WHERE id=(body->>'seatId')::uuid AND juror=acct;
  END IF;
  PERFORM 1 FROM account_credit WHERE account_id=(SELECT account_id FROM credit_ledger WHERE id=target) FOR UPDATE;
  SELECT * INTO l FROM credit_ledger WHERE id=target FOR UPDATE;
  IF NOT FOUND OR l.appeal_status<>'rejected' OR NOT credit_appealable(l)
    OR now()>=l.notified_at+interval '14 days' THEN RAISE EXCEPTION '请核对初审结果和 14 天申诉期限。'; END IF;
  IF op='requestJury' THEN
   IF acct<>l.account_id THEN RAISE EXCEPTION '只能申请复核本人记录。'; END IF;
   IF EXISTS(SELECT FROM jury_seat WHERE ledger_id=l.id) THEN RETURN; END IF;
   FOR seat IN
    INSERT INTO jury_seat(ledger_id,juror)
    SELECT l.id,c.account_id FROM account_credit c
     WHERE c.status='active' AND c.score>=90 AND c.account_id<>acct
      AND c.charter_version=soulmate_web.required_charter() AND c.charter_accepted_at IS NOT NULL
      AND c.account_id IS DISTINCT FROM l.decided_by AND c.account_id IS DISTINCT FROM l.appeal_reviewed_by
      AND c.account_id::text IS DISTINCT FROM l.decision->>'first_reviewer'
      AND NOT EXISTS(SELECT FROM operator WHERE account_id=c.account_id)
      AND NOT EXISTS(SELECT FROM journey WHERE id=l.case_id AND c.account_id IN (buyer_id,seller_id))
      AND NOT EXISTS(SELECT FROM journey_grant WHERE case_id=l.case_id AND broker_id=c.account_id)
      AND NOT EXISTS(SELECT FROM community_vote WHERE case_id=l.case_id AND voter=c.account_id)
      AND ('__ns__'='anjia' OR EXISTS(
       SELECT FROM soulmate_web.review_member a JOIN soulmate_web.review_member b USING(group_key)
       WHERE a.owner_id=soulmate_web.owner_for_actor('__ns__',acct)
         AND b.owner_id=soulmate_web.owner_for_actor('__ns__',c.account_id)))
     ORDER BY random() LIMIT 3 RETURNING *
   LOOP
    INSERT INTO system_message(account_id,category,severity,title,body,event_code)
     VALUES(seat.juror,'credit','info','信用陪审邀请','请在我的信用分中查看匿名争议摘要。','jury_invite');
    PERFORM soulmate_web.signal(soulmate_web.owner_for_actor('__ns__',seat.juror));
   END LOOP;
   IF (SELECT count(*) FROM jury_seat WHERE ledger_id=l.id)<>3 THEN
    RAISE EXCEPTION '暂时不足 3 名符合条件的陪审员，请稍后重试。'; END IF;
   RETURN;
  END IF;
  IF op<>'juryVote' OR jsonb_typeof(body->'approve') IS DISTINCT FROM 'boolean'
     OR NOT EXISTS(SELECT FROM account_credit WHERE account_id=acct AND score>=90 AND status='active')
     OR EXISTS(SELECT FROM operator WHERE account_id=acct) THEN RAISE EXCEPTION '请核对陪审资格和意见。'; END IF;
  IF (SELECT count(*) FROM jury_seat WHERE ledger_id=l.id GROUP BY vote HAVING vote IS NOT NULL AND count(*)>=2) IS NOT NULL
     THEN RAISE EXCEPTION '陪审已结束。'; END IF;
  UPDATE jury_seat SET vote=(body->>'approve')::boolean,voted_at=now()
   WHERE id=(body->>'seatId')::uuid AND juror=acct AND ledger_id=l.id AND vote IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION '不能重复投票。'; END IF;
  SELECT vote,count(*),(array_agg(juror ORDER BY voted_at))[1] INTO verdict,n,winner
   FROM jury_seat WHERE ledger_id=l.id AND vote IS NOT NULL GROUP BY vote HAVING count(*)>=2;
  IF n>=2 THEN
   UPDATE credit_ledger SET appeal_status='pending' WHERE id=l.id;
   PERFORM credit_review(l.id,winner,jsonb_build_object('approve',verdict,'reason',
     CASE WHEN verdict THEN '陪审多数同意纠正，已重算。' ELSE '陪审多数维持原处理。如仍有异议，请整理证据向线下司法机关提出。' END));
   PERFORM soulmate_web.signal(soulmate_web.owner_for_actor('__ns__',l.account_id));
  END IF;
 END $fn$;
 REVOKE ALL ON FUNCTION __ns__.jury_action(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

 CREATE FUNCTION __ns__.community_profile(acct uuid) RETURNS jsonb
 LANGUAGE sql SET search_path=pg_catalog,__ns__ AS $fn$
 SELECT jsonb_build_object(
 'community_cases',coalesce((SELECT jsonb_agg(jsonb_build_object(
   'caseId',j.id,'title',l.title,'at',j.created_at,'version',d.version,
   'canCancel',d.id IS NOT NULL AND j.status NOT IN ('completed','closed','dispute') AND
     (CASE WHEN j.buyer_id=acct THEN d.seller_payment_status ELSE d.buyer_payment_status END) NOT IN ('paid','pending')
     AND NOT EXISTS(SELECT FROM journey_evidence WHERE case_id=j.id AND kind='funds')
     AND NOT (j.data @> '{"disputed":true}') AND NOT EXISTS(SELECT FROM soulmate_web.commission_order WHERE deal_id=d.id AND status='pending'),
   'completed',j.status='completed','canReportRegret',reportable_regret(j,CASE WHEN j.buyer_id=acct THEN j.seller_id ELSE j.buyer_id END),
   'voted',ARRAY(SELECT kind FROM community_vote WHERE case_id=j.id AND voter=acct)) ORDER BY j.updated_at DESC)
   FROM journey j JOIN listing l ON l.id=j.listing_id
    LEFT JOIN soulmate_web.deal_commission d ON d.case_id=j.id AND credit_deal_verified(j,d)
   WHERE acct IN (j.buyer_id,j.seller_id) AND j.buyer_id<>j.seller_id),'[]'::jsonb),
 'jury',coalesce((SELECT jsonb_agg(jsonb_build_object('seatId',s.id,
  'label',CASE l.event_code WHEN 'false_info' THEN '信息失实' WHEN 'payment_overdue' THEN '故意拒付'
   WHEN 'concealed_deal' THEN '隐瞒成交' WHEN 'fake_info_expel' THEN '严重造假'
   WHEN 'chat_misconduct' THEN '无故爽约' WHEN 'regret_vote' THEN '当月再次反悔'
   WHEN 'deal_regret_first' THEN '首次取消' WHEN 'deal_regret_repeat' THEN '再次取消' ELSE '信用处理' END,
  'facts',concat_ws('，','初审维持原处理',
   (SELECT CASE WHEN j.status='completed' THEN '交易已完成'
     WHEN j.data->>'cancelled_by'=l.account_id::text THEN '申诉方已取消承诺'
     WHEN j.status='closed' THEN '事项已结束' ELSE '交易未完成' END FROM journey j WHERE j.id=l.case_id),
   CASE WHEN EXISTS(SELECT FROM soulmate_web.deal_commission d WHERE d.case_id=l.case_id
    AND d.buyer_confirmed AND d.seller_confirmed) THEN '双方已确认成交' END,
   CASE WHEN EXISTS(SELECT FROM journey_evidence WHERE case_id=l.case_id AND kind='funds')
    THEN '有付款凭据' END,
   CASE WHEN l.event_code IN ('regret_vote','deal_regret_repeat') THEN
    CASE WHEN EXISTS(SELECT FROM credit_ledger p WHERE p.account_id=l.account_id AND p.case_id<>l.case_id
     AND p.event_code IN ('deal_regret_first','deal_regret_repeat') AND p.appeal_status<>'approved'
     AND p.occurred_at<=l.occurred_at AND soulmate_web.credit_month(p.occurred_at)=soulmate_web.credit_month(l.occurred_at))
     THEN '当月已有其他取消记录' ELSE '当月无更早的取消记录' END END,
   CASE WHEN l.decision ? 'written_notice' THEN '已书面告知' END,
   CASE WHEN l.released_at IS NOT NULL THEN '本项限制已解除' END),
  'delta',l.effective_delta,'deadline',l.notified_at+interval '14 days',
  'messages',(SELECT count(*) FROM journey_message WHERE case_id=l.case_id),
  'evidence',(SELECT count(*) FROM journey_evidence WHERE case_id=l.case_id),
  'hasVote',EXISTS(SELECT FROM community_vote WHERE case_id=l.case_id AND subject=l.account_id AND kind<>'approve')))
   FROM jury_seat s JOIN credit_ledger l ON l.id=s.ledger_id
   WHERE s.juror=acct AND s.vote IS NULL
    AND EXISTS(SELECT FROM account_credit WHERE account_id=acct AND status='active' AND score>=90)
    AND NOT EXISTS(SELECT FROM operator WHERE account_id=acct) AND l.appeal_status='rejected' AND now()<l.notified_at+interval '14 days'
    AND NOT EXISTS(SELECT FROM jury_seat WHERE ledger_id=l.id AND vote IS NOT NULL GROUP BY vote HAVING count(*)>=2)),'[]'::jsonb),
 'appealStages',coalesce((SELECT jsonb_object_agg(l.id,CASE
   WHEN EXISTS(SELECT FROM jury_seat WHERE ledger_id=l.id AND vote IS NOT NULL GROUP BY vote HAVING count(*)>=2)
    OR now()>=l.notified_at+interval '14 days' THEN 'offline'
   WHEN EXISTS(SELECT FROM jury_seat WHERE ledger_id=l.id) THEN 'waiting'
   ELSE 'eligible' END) FROM credit_ledger l WHERE l.account_id=acct AND l.appeal_status='rejected'),'{}'::jsonb))
 $fn$;
 REVOKE ALL ON FUNCTION __ns__.community_profile(uuid) FROM PUBLIC,anon,authenticated,service_role;
 $ddl$,'__ns__',ns);
 -- Once reviewed, the next step is the jury. Keep legacy evidence handling for old decisions.
 body:=pg_get_functiondef(format('%I.credit_appeal(uuid,jsonb)',ns)::regprocedure);
 EXECUTE replace(body,'IF NOT extra AND',$q$IF l.decision->>'charter'='v3' AND
     (l.appeal_status IN ('rejected','approved') OR now()>=l.notified_at+interval '14 days')
     THEN RAISE EXCEPTION '初审已结束或已超过 14 天申诉期。'; END IF;
    IF NOT extra AND$q$);
 body:=pg_get_functiondef(format('%I.credit_profile_v2(uuid)',ns)::regprocedure);
 EXECUTE replace(body,$q$'can_supplement',credit_appealable(l) AND$q$,
   $q$'can_supplement',credit_appealable(l) AND (l.decision->>'charter' IS DISTINCT FROM 'v3'
     OR (l.appeal_status='pending' AND now()<deadline)) AND$q$);
 END LOOP;
END $v3$;

CREATE OR REPLACE FUNCTION soulmate_web.credit_profile(owner_key text) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE ctx jsonb:=credit_actor(owner_key); res jsonb;
BEGIN
 EXECUTE format('SELECT %1$I.credit_profile_v2($1)||%1$I.community_profile($1)',ctx->>'schema')
  INTO res USING (ctx->>'actor')::uuid;
 RETURN res;
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.ops_home_before_deals(owner_key text,arg jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE home jsonb:=ops_home_before_credit_v2(owner_key,arg); ctx jsonb:=ops_context(owner_key); items jsonb; appeals jsonb;
BEGIN
 EXECUTE format($sql$
  SELECT coalesce(jsonb_agg(c||jsonb_build_object('charter_accepted',a.charter_version=soulmate_web.required_charter() AND a.charter_accepted_at IS NOT NULL,
    'regret_count_month',s.n,'regret_used',s.n>0,'fulfillment_count',s.fulfilled,'violation_count',s.violations,
    'legacy_reviews',s.legacy,'subjects',subjects.choices)),'[]')
   FROM jsonb_array_elements($1) c LEFT JOIN %1$I.account_credit a ON a.account_id=(c->>'account_id')::uuid
   CROSS JOIN LATERAL (
    SELECT count(*) FILTER(WHERE event_code LIKE 'deal_regret_%%' AND soulmate_web.credit_month(occurred_at)=soulmate_web.credit_month(now())) n,
     count(*) FILTER(WHERE event_code='deal_completed') fulfilled,
     count(*) FILTER(WHERE coalesce(effective_delta,delta)<0) violations,
     coalesce(jsonb_agg(jsonb_build_object('id',id,'reason',reason,'delta',delta,'created_at',created_at) ORDER BY created_at)
      FILTER(WHERE occurred_at IS NULL AND event_code IN ('deal_regret_first','deal_regret_repeat') AND appeal_status='none'),'[]') legacy
    FROM %1$I.credit_ledger WHERE account_id=a.account_id AND appeal_status<>'approved' AND reversal_of IS NULL
   ) s
   CROSS JOIN LATERAL (
    SELECT coalesce(jsonb_agg(choice ORDER BY stamp DESC),'[]') choices FROM (
     SELECT jsonb_build_object('case_id',j.id,'title',l.title,'time',j.updated_at,'deal_id',d.id,
       'reports',(SELECT coalesce(jsonb_agg(jsonb_build_object('kind',v.kind,'reason',v.reason)),'[]')
         FROM %1$I.community_vote v WHERE v.case_id=j.id AND v.subject=(c->>'account_id')::uuid AND v.kind<>'approve')) choice,j.updated_at stamp
      FROM %1$I.journey j JOIN %1$I.listing l ON l.id=j.listing_id
      LEFT JOIN soulmate_web.deal_commission d ON d.case_id=j.id AND d.room=$2 AND d.buyer_confirmed AND d.seller_confirmed
      WHERE (c->>'account_id')::uuid IN (j.buyer_id,j.seller_id)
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
 -- Only attach messages for an appeal already in the operator's pending review scope.
 EXECUTE format($sql$
   SELECT coalesce(jsonb_agg(a||jsonb_build_object('dialogue',(
    SELECT coalesce(jsonb_agg(jsonb_build_object('role',m.role,'text',m.body) ORDER BY m.created_at,m.id),'[]')
     FROM (SELECT msg.id,msg.created_at,msg.body,CASE msg.actor_id WHEN j.buyer_id THEN 'buyer'
       WHEN j.seller_id THEN 'seller' ELSE 'broker' END role
      FROM %1$I.journey_message msg JOIN %1$I.journey j ON j.id=msg.case_id
      WHERE msg.case_id=l.case_id AND msg.kind IN ('buyer','seller','broker','seller_verified')
      ORDER BY msg.created_at DESC,msg.id DESC LIMIT 50) m
   ))),'[]')
   FROM jsonb_array_elements($1) a JOIN %1$I.credit_ledger l ON l.id=(a->>'id')::uuid
    AND l.account_id=(a->>'account_id')::uuid AND l.appeal_status='pending'
 $sql$,ctx->>'schema') INTO appeals USING home->'appeals';
 RETURN home||jsonb_build_object('credits',items,'appeals',appeals);
END $fn$;
COMMIT;
