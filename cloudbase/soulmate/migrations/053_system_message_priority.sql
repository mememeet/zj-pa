BEGIN;
-- A receipt belongs to a person, a room and one version of one event. The
-- projection below is recomputed from current grants, even for read messages.
CREATE TABLE IF NOT EXISTS soulmate_web.notice_read (
 room text NOT NULL, account_id uuid NOT NULL, message_id uuid NOT NULL,
 read_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(room,account_id,message_id)
);
ALTER TABLE soulmate_web.notice_read ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON soulmate_web.notice_read FROM PUBLIC,anon,authenticated,service_role;

-- Preserve 042 delivery evidence. Skip retries at insertion, including retries
-- after the message was read. A reissued bill has its own availability window.
CREATE OR REPLACE FUNCTION soulmate_web.notice_delivery() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 owner_key text:=owner_for_actor(TG_TABLE_SCHEMA,NEW.account_id);
 subject text:=coalesce(NEW.ledger_id::text,NEW.meta->>'dealId',NEW.meta->>'deal_id',
   NEW.meta->>'meetupId',NEW.meta->>'match_id',NEW.meta->>'demandId',NEW.meta->>'matterId',NEW.case_id::text);
 ver text:=coalesce(NEW.meta->>'version',NEW.meta->>'revision');
 period text; duplicate boolean;
BEGIN
 IF NEW.event_code IN ('deal_bill_issued','deal_bill_due') THEN
  SELECT extract(epoch FROM b.issued_at)::text INTO period FROM deal_bill b
   WHERE b.deal_id::text=subject AND b.version::text=ver AND b.owner_id=owner_key;
  NEW.meta:=NEW.meta||jsonb_build_object('period',period);
 ELSIF NEW.event_code='listing_changed' AND ver IS NULL THEN
  ver:=md5(NEW.body);
 ELSIF NEW.event_code='contact_feedback_reviewed' THEN
  ver:=coalesce(ver,NEW.created_at::text);
 ELSIF NEW.event_code IN ('candidate','candidate_update','new_candidate') THEN
  subject:=concat_ws(':',subject,NEW.meta->>'listingId');
 ELSIF NEW.event_code='broker_interrupted' THEN
  subject:='broker'; ver:=NEW.created_at::text;
 END IF;
 IF subject IS NOT NULL AND NEW.event_code<>'' THEN
  NEW.delivery_key:=md5(jsonb_build_array(NEW.category,NEW.event_code,subject,ver,period,
    CASE WHEN NEW.event_code='appeal_rejected' THEN NEW.created_at END)::text);
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.account_id::text||NEW.delivery_key,0));
  EXECUTE format('SELECT EXISTS(SELECT FROM %I.system_message WHERE account_id=$1 AND delivery_key=$2)',TG_TABLE_SCHEMA)
   INTO duplicate USING NEW.account_id,NEW.delivery_key;
  IF duplicate THEN RETURN NULL; END IF;
 END IF;
 IF owner_key IS NOT NULL THEN
  NEW.delivery_room:=coalesce((SELECT 'review:'||group_key FROM review_member WHERE owner_id=owner_key),'live');
  PERFORM signal(owner_key);
 END IF;
 RETURN NEW;
END $fn$;
DO $install$
DECLARE ns text;
BEGIN
 FOREACH ns IN ARRAY ARRAY['anjia','anjia_workbench'] LOOP
  EXECUTE format('ALTER TABLE %I.system_message ADD COLUMN IF NOT EXISTS delivery_key text,
    ADD COLUMN IF NOT EXISTS delivery_room text',ns);
  EXECUTE format('CREATE UNIQUE INDEX IF NOT EXISTS system_message_once ON %I.system_message(account_id,delivery_key)
    WHERE delivery_key IS NOT NULL',ns);
  EXECUTE format('CREATE OR REPLACE TRIGGER system_message_delivery BEFORE INSERT ON %I.system_message
    FOR EACH ROW EXECUTE FUNCTION soulmate_web.notice_delivery()',ns);
 END LOOP;
END $install$;

CREATE OR REPLACE FUNCTION soulmate_web.notice_stored(viewer text,space text,ns text,person uuid)
RETURNS SETOF jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE m jsonb; info jsonb; code text; priority text; dest jsonb; d deal_commission;
 b deal_bill; bm broker_match; chosen_bot uuid; did text; candidate mandate_source;
BEGIN
 FOR m IN EXECUTE format('SELECT %1$I.system_message_json(x) FROM %1$I.system_message x
   WHERE account_id=$1 AND (delivery_room IS NULL OR delivery_room=$2) AND meta->>''retired'' IS DISTINCT FROM ''true''',ns)
  USING person,space
 LOOP
  code:=m->>'event_code'; info:=m->'meta'; dest:=NULL; priority:='normal';
  IF m->>'category' IN ('credit','charter') THEN
   dest:=jsonb_build_object('kind','credit');
   IF m->>'severity'='danger' THEN priority:='urgent';
   ELSIF code IN ('appeal_rejected','appeal_approved','payment_released') OR info->>'can_appeal'='true'
    THEN priority:='action'; END IF;
  ELSIF code='broker_interrupted' THEN
   priority:='urgent'; dest:=jsonb_build_object('kind','progress');
  ELSIF code IN ('deal_bill_issued','deal_bill_due','deal_reconfirm','ops_deal_resolved') THEN
   did:=coalesce(info->>'dealId',info->>'deal_id');
   SELECT * INTO d FROM deal_commission WHERE id::text=did AND room=space
    AND viewer IN (buyer_owner,seller_owner) AND (NOT info ? 'version' OR version::text=info->>'version');
   IF NOT FOUND THEN CONTINUE; END IF;
   chosen_bot:=CASE WHEN d.buyer_owner=viewer THEN d.buyer_bot ELSE d.seller_bot END;
   IF NOT EXISTS(SELECT FROM mandate_party WHERE owner_id=viewer AND room=space AND actor=person AND mandate_party.bot=chosen_bot)
    THEN CONTINUE; END IF;
   IF code IN ('deal_bill_issued','deal_bill_due') THEN
    SELECT * INTO b FROM deal_bill WHERE deal_id=d.id AND version=d.version AND owner_id=viewer;
    IF NOT FOUND OR d.status<>'confirmed_unpaid' OR b.status<>'unpaid' OR b.amount_cents<=b.paid_cents
     OR b.issued_at IS NULL OR b.due_at IS NULL OR b.due_at<=now()
     OR (info ? 'period' AND info->>'period' IS DISTINCT FROM extract(epoch FROM b.issued_at)::text)
     OR (code='deal_bill_issued' AND b.reminded_at IS NOT NULL)
     OR (code='deal_bill_due' AND (b.reminded_at IS NULL OR b.due_at>now()+interval '24 hours'))
     OR EXISTS(SELECT FROM commission_order co WHERE co.deal_id=d.id AND co.side=b.side AND co.status='pending')
     THEN CONTINUE; END IF;
   ELSIF code='deal_reconfirm' AND (d.status NOT IN ('proposed','disputed')
    OR EXISTS(SELECT FROM deal_opinion v WHERE v.deal_id=d.id AND v.version=d.version
      AND v.owner_id=viewer AND v.created_at>(m->>'created_at')::timestamptz)) THEN CONTINUE;
   END IF;
   priority:=CASE WHEN code='deal_reconfirm' THEN 'urgent' ELSE 'action' END;
   dest:=jsonb_strip_nulls(jsonb_build_object('kind',d.target_kind,'id',d.target_id,
    'caseId',d.case_id,'assistantId',chosen_bot));
  ELSIF code='listing_changed' THEN
   SELECT * INTO bm FROM broker_match x WHERE x.id::text=info->>'match_id' AND x.room=space
    AND x.listing_id::text=info->>'listing_id' AND viewer IN (x.buyer_owner,x.broker_owner,x.seller_owner)
    AND x.status IN ('invited','open') AND x.broker_access_ended_at IS NULL AND mandate_match_allowed(x);
   IF NOT FOUND THEN CONTINUE; END IF;
   chosen_bot:=CASE viewer WHEN bm.broker_owner THEN bm.broker_bot WHEN bm.buyer_owner THEN bm.buyer_bot ELSE bm.seller_bot END;
   priority:='urgent';
   dest:=jsonb_strip_nulls(jsonb_build_object('kind',CASE WHEN bm.status='open' THEN 'broker_match' ELSE 'chat' END,
    'id',bm.id,'caseId',bm.case_id,'assistantId',chosen_bot));
  ELSIF code IN ('candidate','candidate_update','new_candidate') THEN
   SELECT * INTO candidate FROM mandate_source s WHERE s.kind='buyer' AND s.room=space AND s.owner_id=viewer
     AND s.source_id::text=info->>'demandId' AND s.revision::text=coalesce(info->>'version',info->>'revision')
     AND mandate_source_open(s.room,s.kind,s.source_id);
   IF NOT FOUND OR (info ? 'listingId' AND NOT EXISTS(
      SELECT FROM mandate_source l WHERE l.room=space AND l.kind='seller' AND l.source_id::text=info->>'listingId'
        AND l.city=candidate.city AND (NOT info ? 'listingRevision' OR l.revision::text=info->>'listingRevision')))
    OR EXISTS(SELECT FROM viewing_result v WHERE v.namespace=ns AND v.buyer_id=person
     AND v.demand_id=candidate.source_id AND v.demand_revision=candidate.revision
     AND (v.listing_id::text=info->>'listingId' OR (v.choice IN ('pause','finish') AND v.resumed_at IS NULL)))
    OR EXISTS(SELECT FROM recommendation_feedback f WHERE f.bot=candidate.bot AND f.demand_id=candidate.source_id
      AND f.demand_revision=candidate.revision AND (info->>'listingId')=ANY(f.skipped::text[])) THEN CONTINUE; END IF;
   dest:=jsonb_build_object('kind','properties','assistantId',candidate.bot,'id',candidate.source_id);
   m:=m||jsonb_build_object('id',md5(jsonb_build_array(person,candidate.source_id,'candidate_update',candidate.revision::text)::text)::uuid,
    'title','找房需求有新候选','body','查看当前符合条件的房源。','meta',
    jsonb_build_object('demandId',candidate.source_id,'version',candidate.revision));
  ELSIF m->>'case_id' IS NOT NULL THEN
   SELECT a.bot INTO chosen_bot FROM workspace_record w JOIN mandate_party a ON a.bot=w.assistant_id
    JOIN notice_case j ON j.ns=CASE WHEN space='live' THEN 'anjia' ELSE 'anjia_workbench' END AND j.id=w.record_id
    WHERE w.owner_id=viewer AND a.owner_id=viewer AND a.room=space AND w.kind='case'
     AND w.record_id::text=m->>'case_id' AND a.actor=person
     AND (space='live' OR (review_party(viewer,j.buyer_id) AND review_party(viewer,j.seller_id)))
     AND CASE a.role WHEN 'buyer' THEN person=j.buyer_id WHEN 'seller' THEN person=j.seller_id
       ELSE j.joint AND j.joint_broker=person AND EXISTS(SELECT FROM mandate_broker mb WHERE mb.bot=a.bot) END;
   IF NOT FOUND THEN CONTINUE; END IF;
   dest:=jsonb_build_object('kind','case','id',m->>'case_id','assistantId',chosen_bot);
   priority:=CASE WHEN m->>'severity' IN ('danger','warning') THEN 'urgent' ELSE 'action' END;
  ELSIF m->>'category'='trade' THEN
   -- Unknown trade references never inherit the credit route or a stale payload.
   IF info ?| ARRAY['dealId','deal_id','match_id','meetupId','demandId','listingId','caseId','assistantId'] THEN CONTINUE; END IF;
   dest:=jsonb_build_object('kind','progress');
  END IF;
  IF m->>'severity'='danger' THEN priority:='urgent'; END IF;
  RETURN NEXT m||jsonb_build_object('priority',priority,'target',dest);
 END LOOP;
END $fn$;

-- Both appointment engines expose the same minimal case facts. The broker's
-- job, a prior consent or an expired half of a joint grant is insufficient.
CREATE OR REPLACE VIEW soulmate_web.notice_case AS
 SELECT 'anjia' ns,j.id,j.buyer_id,j.seller_id,j.data,j.updated_at,anjia.joint_active(j) joint,
  (SELECT g.broker_id FROM anjia.journey_grant g WHERE g.case_id=j.id
    AND g.ended_at IS NULL AND g.expires_at>now() GROUP BY g.broker_id HAVING count(DISTINCT g.side)=2) joint_broker
 FROM anjia.journey j JOIN anjia.listing l ON l.id=j.listing_id AND l.seller_id=j.seller_id
 JOIN anjia.demand d ON d.id=j.demand_id AND d.owner_id=j.buyer_id
 WHERE j.status NOT IN ('closed','completed','dispute','withdrawal_review')
 AND l.status='published' AND l.revision=j.listing_revision AND d.revision=j.demand_revision
 UNION ALL
 SELECT 'anjia_workbench',j.id,j.buyer_id,j.seller_id,j.data,j.updated_at,anjia_workbench.joint_active(j),
  (SELECT g.broker_id FROM anjia_workbench.journey_grant g WHERE g.case_id=j.id
    AND g.ended_at IS NULL AND g.expires_at>now() GROUP BY g.broker_id HAVING count(DISTINCT g.side)=2) joint_broker
 FROM anjia_workbench.journey j JOIN anjia_workbench.listing l ON l.id=j.listing_id AND l.seller_id=j.seller_id
 JOIN anjia_workbench.demand d ON d.id=j.demand_id AND d.owner_id=j.buyer_id
 WHERE j.status NOT IN ('closed','completed','dispute','withdrawal_review')
 AND l.status='published' AND l.revision=j.listing_revision AND d.revision=j.demand_revision;
REVOKE ALL ON soulmate_web.notice_case FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION soulmate_web.notice_item(person uuid,subject uuid,ver text,code text,
 priority text,title text,body text,stamp timestamptz,dest jsonb)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $fn$
 SELECT jsonb_build_object('id',md5(jsonb_build_array(person,subject,code,ver)::text)::uuid,
  'account_id',person,'category','trade','severity',CASE WHEN priority='urgent' THEN 'warning' ELSE 'info' END,
  'title',title,'body',body,'event_code',code,'case_id',dest->'caseId','ledger_id',NULL,
  'meta',jsonb_build_object('version',ver),'created_at',stamp,'read_at',NULL,'priority',priority,'target',dest)
$fn$;

CREATE OR REPLACE FUNCTION soulmate_web.notice_meetings(viewer text,space text,namespace text,person uuid)
RETURNS SETOF jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE r record; a jsonb; phase text; code text; title text; priority text; when_at timestamptz;
BEGIN
 FOR r IN
  WITH mine AS MATERIALIZED (
   SELECT p.bot,p.role,j.id,j.data,j.joint,j.joint_broker,j.updated_at FROM workspace_record w
   JOIN mandate_party p ON p.bot=w.assistant_id AND p.owner_id=w.owner_id AND p.room=space AND p.actor=person
   JOIN notice_case j ON j.ns=namespace AND j.id=w.record_id
   WHERE w.owner_id=viewer AND w.kind='case' AND (namespace='anjia'
     OR (review_party(viewer,j.buyer_id) AND review_party(viewer,j.seller_id)))
    AND CASE p.role WHEN 'buyer' THEN j.buyer_id=person WHEN 'seller' THEN j.seller_id=person
      ELSE j.joint AND j.joint_broker=person AND EXISTS(SELECT FROM mandate_broker mb WHERE mb.bot=p.bot) END
    AND NOT j.data ? ('visit_'||p.role)
  )
  SELECT x.id subject,x.id case_id,x.bot,x.role,x.updated_at,appointment_state(x.data,x.joint) info,
   'case' kind,x.id target FROM mine x
   WHERE x.data ? 'appointment' AND x.data->>'conversation_open'='true' AND x.role<>'broker'
  UNION ALL
  SELECT mt.id,x.id,x.bot,x.role,mt.updated_at,to_jsonb(mt),'direct_connect',dc.id
   FROM mine x JOIN direct_connect dc ON dc.case_id=x.id AND dc.room=space AND dc.status='open'
   JOIN direct_meetup mt ON mt.room=dc.room AND mt.connect_id=dc.id AND mt.case_id=x.id
   WHERE x.bot IN (dc.buyer_bot,dc.seller_bot)
  UNION ALL
  SELECT mt.id,x.id,x.bot,x.role,mt.updated_at,to_jsonb(mt),'broker_match',bm.id
   FROM mine x JOIN broker_match bm ON bm.case_id=x.id AND bm.room=space AND bm.status='open'
   JOIN group_meetup mt ON mt.room=bm.room AND mt.match_id=bm.id AND mt.case_id=x.id
   WHERE x.bot IN (bm.buyer_bot,bm.seller_bot,bm.broker_bot)
    AND (mt.combination='all_three' OR x.role=ANY(string_to_array(mt.combination,'_')))
    AND (mt.combination='buyer_seller' OR (x.joint AND x.joint_broker=bm.broker_id AND bm.broker_access_ended_at IS NULL
      AND EXISTS(SELECT FROM mandate_broker mb WHERE mb.bot=bm.broker_bot AND mb.room=space)))
 LOOP
  a:=r.info; phase:=a->>'status';
  IF phase IS NULL OR phase NOT IN ('confirmed','proposed','countered','declined','canceled') THEN CONTINUE; END IF;
  BEGIN
   when_at:=coalesce(a->>'scheduled_at',a->>'time')::timestamptz;
  EXCEPTION WHEN data_exception THEN CONTINUE;
  END;
  IF when_at IS NULL OR when_at<=now() THEN CONTINUE; END IF;
  IF phase IN ('declined','canceled') THEN
   IF a->>'ended_by' IN (r.role,'both') THEN CONTINUE; END IF;
   code:='appointment_canceled'; title:='本次约看已取消'; priority:='urgent';
  ELSIF phase='confirmed' THEN
   IF (a->>'combination' IN ('broker_buyer','broker_seller','all_three') AND a->>'broker_confirmed'<>'true')
    OR (coalesce(a->>'combination','buyer_seller')<>'broker_seller' AND a->>'buyer_confirmed'='false')
    OR (coalesce(a->>'combination','buyer_seller')<>'broker_buyer' AND a->>'seller_confirmed'='false') THEN CONTINUE; END IF;
   code:='appointment_confirmed'; title:='约看已确认'; priority:='normal';
  ELSE
   IF a->>(r.role||'_confirmed') IS DISTINCT FROM 'false' THEN CONTINUE; END IF;
   code:=CASE WHEN phase='countered' THEN 'appointment_changed' ELSE 'appointment_request' END;
   title:=CASE WHEN phase='countered' THEN '约看时间有变，请重新确认' ELSE '有一项约看待确认' END;
   priority:=CASE WHEN phase='countered' THEN 'urgent' ELSE 'action' END;
  END IF;
  RETURN NEXT notice_item(person,r.subject,coalesce(a->>'revision',a->>'time'),code,priority,title,
    to_char(when_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI')||'（北京时间）',
    r.updated_at,jsonb_build_object('kind',r.kind,'id',r.target,'caseId',r.case_id,'assistantId',r.bot,'appointmentId',r.subject));
 END LOOP;
END $fn$;

-- Emit tasks only while the current recipient can still act on them. No sweep
-- or client polling is needed when a confirmation or grant expires.
CREATE OR REPLACE FUNCTION soulmate_web.notice_tasks(viewer text,space text,person uuid)
RETURNS SETOF jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE r record;
BEGIN
 FOR r IN SELECT d.*,p.bot FROM deal_commission d JOIN mandate_party p ON p.room=d.room
   AND p.owner_id=viewer AND p.actor=person AND p.bot IN (d.buyer_bot,d.seller_bot)
   WHERE d.room=space AND d.status='proposed' AND NOT EXISTS(
     SELECT FROM deal_opinion v WHERE v.deal_id=d.id AND v.version=d.version AND v.side='ops')
    AND ((d.buyer_owner=viewer AND NOT d.buyer_confirmed) OR (d.seller_owner=viewer AND NOT d.seller_confirmed))
 LOOP
  RETURN NEXT notice_item(person,r.id,r.version::text,'deal_confirmation','action','请核对成交情况',
   '对方已提交成交意见，请核对本次金额。',r.updated_at,
   jsonb_strip_nulls(jsonb_build_object('kind',r.target_kind,'id',r.target_id,'caseId',r.case_id,'assistantId',r.bot)));
 END LOOP;
 -- A seller can respond only to an active posting. Group responses by the
 -- same demand revision so a second response never reopens a read prompt.
 FOR r IN SELECT m.source_id,m.revision,m.principal_bot,max(a.created_at) stamp
   FROM mandate_active m JOIN mandate_response a ON a.mandate_id=m.id
   JOIN mandate_source l ON l.bot=a.seller_bot AND l.kind='seller' AND l.room=m.room AND l.city=m.city
    AND l.source_id=a.listing_id AND l.revision=a.listing_revision
   WHERE m.kind='buyer' AND m.owner_id=viewer AND m.room=space AND m.posted_at IS NOT NULL
    AND NOT EXISTS(SELECT FROM recommendation_feedback f WHERE f.bot=m.principal_bot AND f.demand_id=m.source_id
      AND f.demand_revision=m.revision AND a.listing_id=ANY(f.skipped))
    AND NOT EXISTS(SELECT FROM viewing_result v WHERE v.buyer_id=person AND v.demand_id=m.source_id
      AND v.namespace=CASE WHEN space='live' THEN 'anjia' ELSE 'anjia_workbench' END
      AND v.demand_revision=m.revision AND (v.listing_id=a.listing_id OR (v.choice IN ('pause','finish') AND v.resumed_at IS NULL)))
   GROUP BY m.source_id,m.revision,m.principal_bot
 LOOP
  RETURN NEXT notice_item(person,r.source_id,r.revision::text,'candidate_update','normal','找房需求有新候选',
    '查看本次委托收到的房源。',r.stamp,jsonb_build_object('kind','demand','assistantId',r.principal_bot,'id',r.source_id))
    ||jsonb_build_object('meta',jsonb_build_object('demandId',r.source_id,'version',r.revision));
 END LOOP;
 FOR r IN SELECT m.id,m.created_at,p.bot,p.role,e.accepted_at,coalesce(e.version,1) ver
   FROM mandate_active m JOIN mandate_party p ON p.bot IN (m.broker_bot,m.principal_bot) AND p.room=m.room
   LEFT JOIN LATERAL (SELECT * FROM mandate_exclusive v WHERE v.mandate_id=m.id ORDER BY version DESC LIMIT 1) e ON true
   WHERE m.room=space AND p.owner_id=viewer AND p.actor=person AND e.ended_at IS NULL
    AND (e.expires_at IS NULL OR e.expires_at>now()) AND ((p.bot=m.broker_bot AND e.accepted_at IS NULL)
     OR (p.bot=m.principal_bot AND e.accepted_at IS NOT NULL AND e.confirmed_at IS NULL))
 LOOP
  RETURN NEXT notice_item(person,r.id,r.ver::text,CASE WHEN r.role='broker' THEN 'mandate_accept' ELSE 'mandate_confirm' END,
    'action',CASE WHEN r.role='broker' THEN '有一项委托待接单' ELSE '请确认是否开启专属服务' END,
    '请核对本次委托范围。',coalesce(r.accepted_at,r.created_at),jsonb_build_object('kind',
      CASE r.role WHEN 'buyer' THEN 'demand' ELSE r.role END,'assistantId',r.bot,'id',r.id));
 END LOOP;
 FOR r IN SELECT t.id,t.kind,t.demand_revision,t.listing_revision,p.bot,t.buyer_intent,t.seller_intent,
   CASE WHEN t.kind='direct_connect' THEN dc.created_at ELSE bm.created_at END stamp
  FROM billing_target t JOIN mandate_party p ON p.room=t.room AND p.owner_id=viewer AND p.actor=person
   AND p.bot IN (t.buyer_bot,t.seller_bot)
  LEFT JOIN direct_connect dc ON dc.id=t.id AND t.kind='direct_connect'
  LEFT JOIN broker_match bm ON bm.id=t.id AND t.kind='broker_match'
  WHERE t.room=space AND t.status IN ('invited','pending')
   AND ((p.bot=t.buyer_bot AND NOT t.buyer_intent) OR (p.bot=t.seller_bot AND NOT t.seller_intent))
   AND CASE WHEN t.kind='broker_match' THEN mandate_match_allowed(bm)
     ELSE dc.initiated_by='buyer' OR EXISTS(SELECT FROM buyer_seller_share sh WHERE sh.room=space
      AND sh.assistant_id=dc.buyer_bot AND sh.demand_id=t.demand_id AND sh.revision=t.demand_revision AND sh.seller_visible) END
   AND mandate_source_open(t.room,'buyer',t.demand_id) AND mandate_source_open(t.room,'seller',t.listing_id)
   AND EXISTS(SELECT FROM mandate_source s WHERE s.bot=t.buyer_bot AND s.kind='buyer' AND s.source_id=t.demand_id AND s.revision=t.demand_revision)
   AND EXISTS(SELECT FROM mandate_source s WHERE s.bot=t.seller_bot AND s.kind='seller' AND s.source_id=t.listing_id AND s.revision=t.listing_revision)
 LOOP
  RETURN NEXT notice_item(person,r.id,r.demand_revision||':'||r.listing_revision,'connect_invitation','action',
    '有一项对接邀请待确认','请查看邀请，再决定是否接受。',r.stamp,
    jsonb_build_object('kind','chat','id',r.id,'assistantId',r.bot));
 END LOOP;
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.notice_feed(viewer text,space text,namespace text,person uuid)
RETURNS SETOF jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
 WITH messages(item) AS (
  SELECT * FROM notice_stored(viewer,space,namespace,person)
  UNION ALL SELECT * FROM notice_meetings(viewer,space,namespace,person)
  UNION ALL SELECT * FROM notice_tasks(viewer,space,person)
 ), grouped AS (
  SELECT DISTINCT ON (k) item FROM messages
   CROSS JOIN LATERAL (SELECT CASE WHEN item->>'event_code' IN ('candidate','candidate_update','new_candidate')
     THEN 'demand:'||(item#>>'{meta,demandId}') ELSE item->>'id' END k) g
   ORDER BY k,(item->>'created_at')::timestamptz DESC,item->>'id'
 )
 SELECT CASE WHEN r.read_at IS NULL THEN item ELSE item||jsonb_build_object('read_at',r.read_at) END
  FROM grouped LEFT JOIN notice_read r ON r.room=space AND r.account_id=person AND r.message_id=(item->>'id')::uuid
$fn$;

CREATE OR REPLACE FUNCTION soulmate_web.notice_inbox(owner_key text,summary_only boolean,mark jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 ctx jsonb:=credit_actor(owner_key); ns text:=ctx->>'schema'; person uuid:=(ctx->>'actor')::uuid;
 space text:=coalesce((SELECT 'review:'||group_key FROM review_member WHERE owner_id=owner_key),'live');
 target uuid:=(mark->>'id')::uuid; ids uuid[]; opened jsonb; answer jsonb;
BEGIN
 PERFORM billing_reminders(owner_key);
 IF mark IS NOT NULL THEN
  IF target IS NULL AND mark->'all' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION '请选择要标记的消息。'; END IF;
  SELECT array_agg((item->>'id')::uuid) FILTER (WHERE item->>'read_at' IS NULL),
    (jsonb_agg(item) FILTER (WHERE target IS NOT NULL))->0 INTO ids,opened
   FROM notice_feed(owner_key,space,ns,person) item WHERE target IS NULL OR item->>'id'=target::text;
  IF cardinality(ids)>0 THEN
   INSERT INTO notice_read(room,account_id,message_id) SELECT space,person,id FROM unnest(ids) id ON CONFLICT DO NOTHING;
   EXECUTE format('UPDATE %I.system_message SET read_at=now() WHERE account_id=$1 AND id=ANY($2) AND read_at IS NULL',ns)
    USING person,ids;
   PERFORM signal(owner_key);
  END IF;
 END IF;
 WITH ordered AS (
  SELECT item,row_number() OVER (ORDER BY (item->>'read_at' IS NOT NULL),
    CASE item->>'priority' WHEN 'urgent' THEN 0 WHEN 'action' THEN 1 ELSE 2 END,
    (item->>'created_at')::timestamptz DESC,item->>'id') pos
   FROM notice_feed(owner_key,space,ns,person) item
 )
 SELECT jsonb_build_object('unread_count',count(*) FILTER(WHERE item->>'read_at' IS NULL),
  'latest_unread',(jsonb_agg(item) FILTER(WHERE pos=1 AND item->>'read_at' IS NULL))->0,
  'items',coalesce(jsonb_agg(item ORDER BY pos) FILTER(WHERE NOT summary_only AND pos<=50),'[]'))
  INTO answer FROM ordered;
 IF target IS NOT NULL THEN
  answer:=answer||jsonb_build_object('opened',CASE WHEN opened IS NOT NULL THEN
    opened||jsonb_build_object('read_at',coalesce(opened->>'read_at',now()::text)) END);
 END IF;
 RETURN CASE WHEN summary_only THEN answer-'items' ELSE answer END;
EXCEPTION WHEN invalid_text_representation THEN RAISE EXCEPTION '请核对消息编号。';
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.system_messages_summary(owner_key text) RETURNS jsonb
LANGUAGE sql SET search_path=pg_catalog,soulmate_web AS $fn$ SELECT notice_inbox(owner_key,true) $fn$;
CREATE OR REPLACE FUNCTION soulmate_web.system_messages_list(owner_key text) RETURNS jsonb
LANGUAGE sql SET search_path=pg_catalog,soulmate_web AS $fn$ SELECT notice_inbox(owner_key,false) $fn$;
CREATE OR REPLACE FUNCTION soulmate_web.mark_system_messages_read(owner_key text,arg jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE sql SET search_path=pg_catalog,soulmate_web AS $fn$ SELECT notice_inbox(owner_key,false,arg) $fn$;

REVOKE ALL ON FUNCTION soulmate_web.notice_delivery(),soulmate_web.notice_stored(text,text,text,uuid),
 soulmate_web.notice_item(uuid,uuid,text,text,text,text,text,timestamptz,jsonb),
 soulmate_web.notice_meetings(text,text,text,uuid),soulmate_web.notice_tasks(text,text,uuid),
 soulmate_web.notice_feed(text,text,text,uuid),soulmate_web.notice_inbox(text,boolean,jsonb),
 soulmate_web.system_messages_summary(text),soulmate_web.system_messages_list(text),
 soulmate_web.mark_system_messages_read(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
