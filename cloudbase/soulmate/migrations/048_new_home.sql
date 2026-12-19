BEGIN;
-- Published versions point at a particular catalog product. An import, a guide
-- or an old availability flag alone never creates a reception desk.
CREATE TABLE soulmate_web.new_home_desk (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), room text NOT NULL,
 project_key text NOT NULL, agency text NOT NULL, receiver uuid NOT NULL REFERENCES soulmate_web.assistant,
 label text NOT NULL, appointed_by uuid NOT NULL, appointed_at timestamptz NOT NULL DEFAULT now(),
 disabled_at timestamptz, disabled_by uuid
);
CREATE UNIQUE INDEX new_home_current_desk ON soulmate_web.new_home_desk(room,project_key,receiver)
 WHERE disabled_at IS NULL;

CREATE TABLE soulmate_web.new_home_offer (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), room text NOT NULL, item_key text NOT NULL,
 project_key text NOT NULL, source jsonb NOT NULL, phase text NOT NULL, layout text NOT NULL,
 sale_batch text NOT NULL, area_sqm numeric NOT NULL CHECK(area_sqm>0),
 total_wan numeric NOT NULL CHECK(total_wan>0), price_basis text NOT NULL,
 desk_id uuid NOT NULL REFERENCES soulmate_web.new_home_desk, agency text NOT NULL,
 scope text NOT NULL, authority_ref text NOT NULL, sale_proof text NOT NULL,
 valid_from timestamptz NOT NULL, valid_until timestamptz NOT NULL, sale_until timestamptz NOT NULL,
 timeout_minutes integer NOT NULL CHECK(timeout_minutes>0), updater text NOT NULL, channel text NOT NULL,
 filed_by uuid NOT NULL, filed_at timestamptz NOT NULL DEFAULT now(),
 approved_by uuid, approved_at timestamptz, review_ref text, stopped_by uuid, stopped_at timestamptz,
 CHECK(valid_from<valid_until)
);
CREATE UNIQUE INDEX new_home_current_offer ON soulmate_web.new_home_offer(room,project_key,phase,layout)
 WHERE stopped_at IS NULL AND approved_at IS NOT NULL;
CREATE INDEX new_home_item ON soulmate_web.new_home_offer(room,item_key);

CREATE TABLE soulmate_web.new_home_case (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), room text NOT NULL,
 offer_id uuid NOT NULL REFERENCES soulmate_web.new_home_offer, project_key text NOT NULL,
 buyer_id uuid NOT NULL, buyer_bot uuid NOT NULL REFERENCES soulmate_web.assistant,
 desk_id uuid NOT NULL REFERENCES soulmate_web.new_home_desk, revision integer NOT NULL DEFAULT 1,
 state text NOT NULL CHECK(state IN ('submitted','transfer','received','verified','consented','pending',
  'registered','scheduled','visited','disputed','withdrawn','ended')),
 created_at timestamptz NOT NULL DEFAULT now(), due_at timestamptz NOT NULL,
 received_at timestamptz, verified_at timestamptz, visit_at timestamptz, meeting_point text, consent jsonb,
 consented_at timestamptz, submitted_at timestamptz, receipt text, acknowledged_at timestamptz,
 scheduled_at timestamptz, arrived_at timestamptz, shown_at timestamptz, ended_at timestamptz,
 outcome text, settlement_ref text, conflict text
);
CREATE UNIQUE INDEX new_home_one_inquiry ON soulmate_web.new_home_case(room,buyer_id,offer_id)
 WHERE ended_at IS NULL;
-- Report ownership is project-wide and survives withdrawal and closing.
CREATE UNIQUE INDEX new_home_one_report ON soulmate_web.new_home_case(room,buyer_id,project_key)
 WHERE submitted_at IS NOT NULL;
CREATE INDEX new_home_inbox ON soulmate_web.new_home_case(desk_id,due_at);
CREATE TABLE soulmate_web.new_home_event (
 case_id uuid NOT NULL REFERENCES soulmate_web.new_home_case, revision integer NOT NULL,
 actor uuid NOT NULL, desk_id uuid NOT NULL REFERENCES soulmate_web.new_home_desk,
 action text NOT NULL, state text NOT NULL, evidence text, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(case_id,revision)
);
ALTER TABLE soulmate_web.new_home_desk ENABLE ROW LEVEL SECURITY;
ALTER TABLE soulmate_web.new_home_offer ENABLE ROW LEVEL SECURITY;
ALTER TABLE soulmate_web.new_home_case ENABLE ROW LEVEL SECURITY;
ALTER TABLE soulmate_web.new_home_event ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE VIEW soulmate_web.new_home_source AS
 SELECT i.key item_key,p.key project_key,jsonb_build_object(
  'project',p.name,'aliases',p.aliases,'city',p.city,'district',p.district,
  'product',i.title,'sourceKey',i.source_key,'batch',i.batch_key,'asOf',to_char(i.source_as_of AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
  'image',photo.sha256,'projectBatch',p.batch_key,'minArea',i.area_min_sqm,'maxArea',i.area_max_sqm,
  'minWan',i.price_min_wan,'maxWan',i.price_max_wan) AS snapshot
 FROM anjia_catalog.item i JOIN anjia_catalog.project p ON p.key=i.project_key
 JOIN anjia_catalog.batch b ON b.key=i.batch_key AND b.active
 JOIN anjia_catalog.batch pb ON pb.key=p.batch_key AND pb.active
 JOIN LATERAL (SELECT m.sha256 FROM soulmate_web.card_media m
  JOIN anjia_catalog.media f ON f.sha256=m.sha256
  WHERE m.project_key=p.key AND m.item_key=i.key AND m.kind='floorplan'
  ORDER BY m.position,m.key LIMIT 1) photo ON true
 WHERE i.kind='new_home_product' AND i.status='active' AND i.availability_verified
 AND i.source_as_of<=now() AND i.city=p.city AND i.district=p.district
 AND btrim(p.name)<>'' AND btrim(p.city)<>'' AND btrim(p.district)<>'' AND btrim(i.title)<>''
 AND btrim(i.source_key)<>'';

-- Before the identity migration, only a rehearsal can have an active desk.
CREATE OR REPLACE FUNCTION soulmate_web.new_home_ready(space text,person uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE ns text:=CASE WHEN space='live' THEN 'anjia' ELSE 'anjia_workbench' END;
BEGIN
 IF to_regclass('soulmate_web.identity_review') IS NULL THEN RETURN space<>'live'; END IF;
 RETURN coalesce((SELECT status='verified' AND valid_until>now()
  FROM identity_review WHERE namespace=ns AND actor=person AND capability='real_name'
  ORDER BY requested_at DESC,id DESC LIMIT 1),false);
END $fn$;

-- Keep the shared broker eligibility checks (including future updates to
-- mandate_broker), then narrow them to the publisher's authorized staff.
CREATE OR REPLACE VIEW soulmate_web.new_home_receiver AS
 SELECT p.* FROM soulmate_web.mandate_broker p
 WHERE btrim(p.organization)<>'' AND soulmate_web.new_home_ready(p.room,p.actor) AND CASE WHEN p.room='live' THEN EXISTS(
   SELECT FROM anjia.broker b WHERE b.account_id=p.actor AND b.broker_type='agency'
   AND coalesce(b.verification->>'provider','') NOT IN ('','sandbox','unavailable'))
 ELSE EXISTS(SELECT FROM anjia_workbench.broker b WHERE b.account_id=p.actor AND b.broker_type='agency') END;

CREATE OR REPLACE VIEW soulmate_web.new_home_staff AS
 SELECT d.*,p.owner_id FROM soulmate_web.new_home_desk d JOIN soulmate_web.new_home_receiver p
 ON p.room=d.room AND p.bot=d.receiver AND p.organization=d.agency
 JOIN anjia_catalog.project pr ON pr.key=d.project_key AND pr.city=p.city
 WHERE d.disabled_at IS NULL;

CREATE OR REPLACE VIEW soulmate_web.new_home_live AS
 SELECT o.*,d.label FROM soulmate_web.new_home_offer o
 JOIN soulmate_web.new_home_source s ON s.item_key=o.item_key AND s.project_key=o.project_key AND s.snapshot=o.source
 JOIN soulmate_web.new_home_staff d ON d.id=o.desk_id AND d.room=o.room AND d.agency=o.agency AND d.project_key=o.project_key
 WHERE o.approved_at IS NOT NULL AND o.stopped_at IS NULL
 AND now()>=o.valid_from AND now()<least(o.valid_until,o.sale_until);

-- No names, contact details, account identifiers, notes or other inquiries go
-- into the report. The subject token is specific to this one inquiry.
CREATE OR REPLACE FUNCTION soulmate_web.new_home_disclosure(o soulmate_web.new_home_offer,c soulmate_web.new_home_case)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $fn$
 SELECT jsonb_build_object('recipient',o.agency,'purpose','本次到访报备','until',c.visit_at,'meetingPoint',c.meeting_point,
  'fields',jsonb_build_array('本次咨询编号','楼盘','分期','户型','到访时间'),
  'payload',jsonb_build_object('reference','NH-'||upper(substr(replace(c.id::text,'-',''),1,16)),'project',o.source->>'project',
    'phase',o.phase,'layout',o.layout,'visitAt',c.visit_at))
$fn$;

CREATE OR REPLACE FUNCTION soulmate_web.new_home_actions(c soulmate_web.new_home_case,viewer text,available boolean)
RETURNS text[] LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $fn$
DECLARE actions text[]:='{}';
BEGIN
 IF c.ended_at IS NOT NULL THEN RETURN actions; END IF;
 IF viewer='ops' THEN
  IF c.state='transfer' AND available THEN RETURN ARRAY['reassign','close']; END IF;
  IF c.state='disputed' OR NOT available OR c.state='transfer' THEN RETURN ARRAY['close']; END IF;
  RETURN actions;
 END IF;
 IF viewer='buyer' THEN
  actions:=ARRAY['withdraw'];
  IF c.state<>'disputed' THEN actions:=actions||ARRAY['dispute']; END IF;
  IF available THEN
   IF c.state='submitted' AND c.due_at<=now() THEN actions:=ARRAY['transfer']||actions;
   ELSIF c.state='verified' AND c.visit_at>now() THEN actions:=ARRAY['consent']||actions;
   ELSIF c.state='registered' AND c.visit_at>now() THEN actions:=ARRAY['schedule']||actions;
   ELSIF c.state='scheduled' AND c.visit_at<=now() AND c.arrived_at IS NULL THEN actions:=ARRAY['arrive']||actions;
   END IF;
  END IF;
 ELSIF viewer='receiver' AND available AND c.state NOT IN ('transfer','disputed') THEN
  actions:=ARRAY['dispute'];
  IF c.state='submitted' AND c.due_at>now() THEN actions:=ARRAY['receive']||actions;
  ELSIF c.state='received' THEN actions:=ARRAY['verify']||actions;
  ELSIF c.state='consented' AND c.visit_at>now() THEN actions:=ARRAY['submit']||actions;
  ELSIF c.state='pending' AND c.visit_at>now() THEN actions:=ARRAY['ack']||actions;
  ELSIF c.state='scheduled' AND c.visit_at<=now() AND c.shown_at IS NULL THEN actions:=ARRAY['show']||actions;
  ELSIF c.state='visited' THEN actions:=ARRAY['finish']||actions;
  END IF;
 END IF;
 RETURN actions;
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.new_home_text(arg jsonb,k text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $fn$
DECLARE v text:=btrim(arg->>k);
BEGIN
 IF jsonb_typeof(arg->k) IS DISTINCT FROM 'string' OR length(v) NOT BETWEEN 1 AND 160
  OR v ~ '[[:cntrl:]]' THEN RAISE EXCEPTION '请补齐新房资料或回执。'; END IF;
 RETURN v;
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.new_home_publish(space text,actor uuid,arg jsonb) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE act text:=arg->>'action'; d new_home_desk; s new_home_source; o new_home_offer;
 target uuid:=(arg->>'id')::uuid; agency_name text; staff_name text;
BEGIN
 IF act='appoint' THEN
  agency_name:=mandate_label(new_home_text(arg,'agency'));
  staff_name:=mandate_label(new_home_text(arg,'label'));
  IF agency_name IS NULL OR staff_name IS NULL OR NOT EXISTS(
    SELECT FROM new_home_receiver p JOIN anjia_catalog.project pr ON pr.city=p.city AND p.name=staff_name
    WHERE p.room=space AND p.bot=(arg->>'receiver')::uuid AND p.organization=agency_name
     AND p.actor<>new_home_publish.actor AND pr.key=arg->>'projectKey') THEN
   RAISE EXCEPTION '请核对机构、项目和同一工作区的接待人。';
  END IF;
  INSERT INTO new_home_desk(room,project_key,agency,receiver,label,appointed_by)
   VALUES(space,arg->>'projectKey',agency_name,(arg->>'receiver')::uuid,staff_name,actor)
   RETURNING id INTO target;
 ELSIF act='disable' THEN
  UPDATE new_home_desk SET disabled_at=now(),disabled_by=actor
   WHERE id=target AND room=space AND disabled_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION '接待人状态已变化。'; END IF;
 ELSIF act='file' THEN
  SELECT * INTO s FROM new_home_source WHERE item_key=arg->>'itemKey';
  SELECT * INTO d FROM new_home_desk WHERE room=space AND id=(arg->>'deskId')::uuid
   AND project_key=s.project_key AND disabled_at IS NULL FOR SHARE;
  IF NOT FOUND OR NOT EXISTS(SELECT FROM new_home_staff WHERE id=d.id) THEN
   RAISE EXCEPTION '请核对在售资料、户型图及项目接待人。';
  END IF;
  INSERT INTO new_home_offer(room,item_key,project_key,source,phase,layout,sale_batch,
    area_sqm,total_wan,price_basis,desk_id,agency,scope,authority_ref,sale_proof,
    valid_from,valid_until,sale_until,timeout_minutes,updater,channel,filed_by)
  VALUES(space,s.item_key,s.project_key,s.snapshot,mandate_label(new_home_text(arg,'phase')),
    mandate_label(new_home_text(arg,'layout')),new_home_text(arg,'saleBatch'),
    (arg->>'areaSqm')::numeric,(arg->>'totalWan')::numeric,new_home_text(arg,'priceBasis'),
    d.id,d.agency,new_home_text(arg,'scope'),new_home_text(arg,'authorityRef'),new_home_text(arg,'saleProof'),
    (arg->>'validFrom')::timestamptz,(arg->>'validUntil')::timestamptz,(arg->>'saleUntil')::timestamptz,
    (arg->>'timeoutMinutes')::integer,new_home_text(arg,'updater'),new_home_text(arg,'channel'),actor)
   RETURNING * INTO o;
  IF NOT isfinite(o.valid_from) OR NOT isfinite(o.valid_until) OR NOT isfinite(o.sale_until)
   OR least(o.valid_until,o.sale_until)<=greatest(now(),o.valid_from)
   OR o.area_sqm NOT BETWEEN coalesce((s.snapshot->>'minArea')::numeric,0) AND coalesce((s.snapshot->>'maxArea')::numeric,o.area_sqm)
   OR o.total_wan NOT BETWEEN coalesce((s.snapshot->>'minWan')::numeric,0) AND coalesce((s.snapshot->>'maxWan')::numeric,o.total_wan)
   OR jsonb_typeof(arg->'totalWan')<>'number' OR jsonb_typeof(arg->'areaSqm')<>'number' THEN
   RAISE EXCEPTION '请核对授权期限、户型面积与可售总价依据。';
  END IF;
  target:=o.id;
 ELSIF act IN ('approve','stop') THEN
  SELECT * INTO o FROM new_home_offer WHERE id=target AND room=space AND stopped_at IS NULL FOR UPDATE;
  IF NOT FOUND OR (o.approved_at IS NULL) IS DISTINCT FROM (arg->>'stage'='pending')
   OR arg->>'stage' NOT IN ('pending','approved') THEN RAISE EXCEPTION '发布版本已变化，请刷新。'; END IF;
  IF act='stop' THEN
   UPDATE new_home_offer SET stopped_at=now(),stopped_by=actor WHERE id=target;
  ELSE
   -- Serialize the first publisher decision, including colliding aliases.
   PERFORM pg_advisory_xact_lock(hashtextextended('new-home-publisher:'||space,0));
   IF o.approved_at IS NOT NULL OR least(o.sale_until,o.valid_until)<=now()
    OR NOT EXISTS(SELECT FROM new_home_source WHERE item_key=o.item_key AND project_key=o.project_key AND snapshot=o.source)
    OR NOT EXISTS(SELECT FROM new_home_staff WHERE id=o.desk_id)
    OR EXISTS(SELECT FROM new_home_offer x WHERE x.room=space AND x.approved_at IS NOT NULL
     AND x.stopped_at IS NULL AND (
      (x.project_key=o.project_key AND x.agency<>o.agency)
      OR (x.project_key<>o.project_key AND x.source->>'city'=o.source->>'city'
       AND x.source->>'district'=o.source->>'district' AND (
        x.source->>'project'=o.source->>'project' OR x.source->'aliases' ? (o.source->>'project')
        OR o.source->'aliases' ? (x.source->>'project'))))) THEN
    RAISE EXCEPTION '授权、接待或同名项目存在冲突，请运营复核。';
   END IF;
   UPDATE new_home_offer SET approved_at=now(),approved_by=actor,review_ref=new_home_text(arg,'reviewRef')
    WHERE id=target;
  END IF;
 ELSE RAISE EXCEPTION '未知发布操作。';
 END IF;
 RETURN target;
END $fn$;

-- Return only authorized products and the current assistant’s cases. The
-- operations ledger is separate from billing and contains no inferred income.
CREATE OR REPLACE FUNCTION soulmate_web.new_home_panel(space text,viewer text,bot uuid,item_filter text)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE offers jsonb; cases jsonb; desks jsonb; products jsonb; receivers jsonb;
BEGIN
 IF viewer='ops' THEN
  SELECT jsonb_agg(jsonb_build_object('itemKey',item_key,'projectKey',project_key,
    'project',snapshot->>'project','city',snapshot->>'city','district',snapshot->>'district',
    'product',snapshot->>'product','asOf',snapshot->>'asOf') ORDER BY snapshot->>'project',item_key)
   INTO products FROM new_home_source;
  SELECT jsonb_agg(jsonb_build_object('bot',p.bot,'label',p.name,'agency',p.organization,'city',p.city)
    ORDER BY p.organization,p.name) INTO receivers FROM new_home_receiver p WHERE p.room=space;
  SELECT jsonb_agg((to_jsonb(d)-'room')||jsonb_build_object('available',EXISTS(SELECT FROM new_home_staff st WHERE st.id=d.id))
    ORDER BY d.appointed_at DESC) INTO desks
    FROM new_home_desk d WHERE d.room=space;
  SELECT jsonb_agg((to_jsonb(o)-'room')||jsonb_build_object('available',l.id IS NOT NULL)
    ORDER BY o.filed_at DESC) INTO offers FROM new_home_offer o
   LEFT JOIN new_home_live l ON l.id=o.id WHERE o.room=space;
 ELSIF viewer='buyer' THEN
  SELECT jsonb_agg(jsonb_build_object('id',o.id,'itemKey',o.item_key,'project',o.source->>'project',
    'phase',o.phase,'layout',o.layout,'areaSqm',o.area_sqm,'totalWan',o.total_wan,'agency',o.agency,
    'receiver',o.label,'until',least(o.sale_until,o.valid_until)) ORDER BY o.total_wan,o.id) INTO offers
  FROM new_home_live o JOIN new_home_staff d ON d.id=o.desk_id
  WHERE o.room=space AND o.item_key=item_filter AND d.owner_id<>(SELECT a.owner_id FROM assistant a WHERE a.id=bot)
   AND NOT EXISTS(SELECT FROM new_home_case x WHERE x.offer_id=o.id AND x.ended_at IS NULL AND x.buyer_bot=bot);
 END IF;
 SELECT jsonb_agg(jsonb_build_object(
  'id',c.id,'revision',c.revision,'state',c.state,'itemKey',o.item_key,'project',o.source->>'project',
  'phase',o.phase,'layout',o.layout,'areaSqm',o.area_sqm,'totalWan',o.total_wan,'agency',o.agency,
  'receiver',d.label,'available',ok.live,'createdAt',c.created_at,'dueAt',c.due_at,'timedOut',c.state='submitted' AND c.due_at<=now(),
  'receivedAt',c.received_at,'verifiedAt',c.verified_at,'visitAt',c.visit_at,'meetingPoint',c.meeting_point,'consentedAt',c.consented_at,
  'submittedAt',c.submitted_at,'acknowledgedAt',c.acknowledged_at,'scheduledAt',c.scheduled_at,
  'arrivedAt',c.arrived_at,'shownAt',c.shown_at,'outcome',c.outcome,'conflict',c.conflict,
  'actions',new_home_actions(c,viewer,ok.live)) ||
  CASE WHEN viewer='ops' THEN jsonb_build_object('offerId',o.id,'deskId',d.id,'channel',o.channel,
    'sourceBatch',o.source->>'batch','saleBatch',o.sale_batch,'updater',o.updater,'receipt',c.receipt,
    'settlementRef',c.settlement_ref,'endedAt',c.ended_at,
    'events',(SELECT jsonb_agg(to_jsonb(e)-'case_id' ORDER BY e.revision) FROM new_home_event e WHERE e.case_id=c.id))
   WHEN viewer='buyer' AND ok.live AND c.state='verified' AND c.visit_at>now()
    THEN jsonb_build_object('disclosure',new_home_disclosure(o,c)-'payload')
   WHEN viewer='receiver' AND ok.live AND c.state='pending' AND c.visit_at>now()
    THEN jsonb_build_object('report',c.consent)
   ELSE '{}'::jsonb END ORDER BY (c.ended_at IS NOT NULL),c.due_at,c.id) INTO cases
 FROM new_home_case c JOIN new_home_offer o ON o.id=c.offer_id JOIN new_home_desk d ON d.id=c.desk_id
 LEFT JOIN new_home_live l ON l.id=o.id LEFT JOIN new_home_staff s ON s.id=d.id
 CROSS JOIN LATERAL (SELECT l.id IS NOT NULL AND s.id IS NOT NULL
   AND new_home_ready(c.room,c.buyer_id) AS live) ok
 WHERE c.room=space AND (viewer='ops' OR (viewer='buyer' AND c.buyer_bot=bot AND (item_filter IS NULL OR o.item_key=item_filter))
  OR (viewer='receiver' AND s.receiver=bot AND c.state NOT IN ('transfer','withdrawn')));
 RETURN jsonb_build_object('role',viewer,'simulation',space<>'live',
   'assigned',viewer='receiver' AND EXISTS(SELECT FROM new_home_staff d WHERE d.receiver=bot AND d.room=space),
   'offers',coalesce(offers,'[]'),
   'cases',coalesce(cases,'[]'))||CASE WHEN viewer='ops' THEN jsonb_build_object('desks',coalesce(desks,'[]'),
    'products',coalesce(products,'[]'),'receivers',coalesce(receivers,'[]')) ELSE '{}' END;
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.new_home_process(space text,viewer text,actor_id uuid,bot_id uuid,arg jsonb)
RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 act text:=arg->>'action'; target uuid:=(arg->>'id')::uuid; o new_home_offer; c new_home_case;
 d new_home_desk; prev_desk uuid; ok boolean; evidence text;
BEGIN
 IF act='inquire' THEN
  IF viewer<>'buyer' THEN RAISE EXCEPTION '请使用买房知己咨询。'; END IF;
  SELECT * INTO o FROM new_home_offer WHERE room=space AND id=target FOR SHARE;
  SELECT * INTO d FROM new_home_desk WHERE id=o.desk_id FOR SHARE;
  IF NOT EXISTS(SELECT FROM new_home_live WHERE id=o.id) OR EXISTS(
    SELECT FROM assistant a JOIN assistant b ON a.owner_id=b.owner_id WHERE a.id=bot_id AND b.id=d.receiver)
   THEN RAISE EXCEPTION '暂无有效授权、可售证明或接待人，暂不可咨询。'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('inquire:'||actor_id||':'||o.id,0));
  SELECT * INTO c FROM new_home_case WHERE offer_id=o.id AND buyer_id=actor_id AND ended_at IS NULL;
  IF FOUND THEN
   IF c.buyer_bot<>bot_id THEN RAISE EXCEPTION '请回到原买房知己查看本次咨询。'; END IF;
   RETURN c.id;
  END IF;
  INSERT INTO new_home_case(room,offer_id,project_key,buyer_id,buyer_bot,desk_id,state,due_at)
   VALUES(space,o.id,o.project_key,actor_id,bot_id,d.id,'submitted',now()+make_interval(mins=>o.timeout_minutes))
   RETURNING * INTO c;
 ELSE
  SELECT x.* INTO c FROM new_home_case x JOIN new_home_desk desk ON desk.id=x.desk_id
   WHERE x.room=space AND x.id=target AND (viewer='ops' OR
     (viewer='buyer' AND x.buyer_bot=bot_id AND x.buyer_id=actor_id)
     OR (viewer='receiver' AND desk.receiver=bot_id AND desk.disabled_at IS NULL))
   FOR UPDATE OF x;
  IF NOT FOUND THEN RAISE EXCEPTION '无权处理该新房咨询。'; END IF;
  IF c.revision IS DISTINCT FROM (arg->>'revision')::integer THEN RAISE EXCEPTION '咨询已更新，请刷新。'; END IF;
  SELECT * INTO o FROM new_home_offer WHERE id=c.offer_id FOR SHARE;
  SELECT * INTO d FROM new_home_desk WHERE id=c.desk_id FOR SHARE;
  prev_desk:=d.id;
  PERFORM 1 FROM new_home_desk WHERE id=o.desk_id FOR SHARE;
  ok:=EXISTS(SELECT FROM new_home_live WHERE id=o.id) AND EXISTS(SELECT FROM new_home_staff WHERE id=d.id)
    AND new_home_ready(c.room,c.buyer_id);
  IF (act=ANY(new_home_actions(c,viewer,ok))) IS NOT TRUE THEN
   RAISE EXCEPTION '当前身份、接待状态或授权不允许此操作。';
  END IF;
  CASE act
  WHEN 'transfer' THEN c.state:='transfer';
  WHEN 'reassign' THEN
   SELECT * INTO d FROM new_home_desk WHERE id=(arg->>'deskId')::uuid AND id<>prev_desk
    AND room=space AND project_key=c.project_key AND agency=o.agency AND disabled_at IS NULL FOR SHARE;
   IF NOT FOUND OR NOT EXISTS(SELECT FROM new_home_staff s JOIN assistant a ON a.id=c.buyer_bot
      WHERE s.id=d.id AND s.owner_id<>a.owner_id) THEN
    RAISE EXCEPTION '只能转接本项目同一机构的其他接待人。';
   END IF;
   evidence:=new_home_text(arg,'handoffRef');
   c.desk_id:=d.id; c.due_at:=now()+make_interval(mins=>o.timeout_minutes); c.state:='submitted';
  WHEN 'receive' THEN c.received_at:=now(); c.state:='received';
  WHEN 'verify' THEN
   evidence:=new_home_text(arg,'verificationRef');
   c.meeting_point:=mandate_label(new_home_text(arg,'meetingPoint'));
   IF c.meeting_point IS NULL THEN RAISE EXCEPTION '请填写不含联系方式的集合地点。'; END IF;
   c.visit_at:=(arg->>'visitAt')::timestamptz;
   IF c.visit_at IS NULL OR c.visit_at<=now() OR c.visit_at>=least(o.valid_until,o.sale_until) THEN
    RAISE EXCEPTION '请在可售和授权有效期内选择到访时间。';
   END IF;
   c.verified_at:=now(); c.state:='verified';
  WHEN 'consent' THEN
   IF arg->'disclosure' IS DISTINCT FROM (new_home_disclosure(o,c)-'payload') THEN
    RAISE EXCEPTION '请重新核对报备对象、字段、用途和到访时间。';
   END IF;
   c.consent:=new_home_disclosure(o,c); c.consented_at:=now(); c.state:='consented';
  WHEN 'submit' THEN
   IF c.consent IS DISTINCT FROM new_home_disclosure(o,c) OR c.consented_at IS NULL THEN
    RAISE EXCEPTION '请先取得客户本次报备许可。';
   END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended('report:'||c.buyer_id||':'||o.project_key,0));
   IF EXISTS(SELECT FROM new_home_case WHERE room=space AND project_key=o.project_key
      AND buyer_id=c.buyer_id AND submitted_at IS NOT NULL) THEN
    c.conflict:='duplicate'; c.state:='disputed';
   ELSE
    c.submitted_at:=now(); c.state:='pending';
   END IF;
  WHEN 'ack' THEN
   evidence:=new_home_text(arg,'receipt');
   c.receipt:=evidence; c.acknowledged_at:=now();
   IF arg->>'decision'='accepted' THEN c.state:='registered';
   ELSIF arg->>'decision' IN ('duplicate','conflict') THEN c.state:='disputed'; c.conflict:=arg->>'decision';
   ELSE RAISE EXCEPTION '请核对机构回执。'; END IF;
  WHEN 'schedule' THEN c.scheduled_at:=now(); c.state:='scheduled';
  WHEN 'arrive' THEN c.arrived_at:=now();
  WHEN 'show' THEN c.shown_at:=now();
  WHEN 'finish' THEN
   c.outcome:=new_home_text(arg,'outcome');
   IF c.outcome NOT IN ('interested','declined','signed','undecided') THEN RAISE EXCEPTION '请选择带看结果。'; END IF;
   c.settlement_ref:=new_home_text(arg,'settlementRef');
   c.ended_at:=now(); c.state:='ended';
  WHEN 'withdraw' THEN c.ended_at:=now(); c.state:='withdrawn';
  WHEN 'dispute' THEN
   c.conflict:=new_home_text(arg,'reason');
   IF c.conflict NOT IN ('ownership','visit','availability') THEN RAISE EXCEPTION '请选择待核实事项。'; END IF;
   c.state:='disputed';
  WHEN 'close' THEN
   evidence:=new_home_text(arg,'resolutionRef');
   c.outcome:='opsClosed'; c.ended_at:=now(); c.state:='ended';
  END CASE;
  IF act IN ('arrive','show') AND c.arrived_at IS NOT NULL AND c.shown_at IS NOT NULL THEN
   c.state:='visited';
  END IF;
  c.revision:=c.revision+1;
  UPDATE new_home_case SET revision=c.revision,state=c.state,desk_id=c.desk_id,due_at=c.due_at,
    received_at=c.received_at,verified_at=c.verified_at,visit_at=c.visit_at,meeting_point=c.meeting_point,consent=c.consent,
    consented_at=c.consented_at,submitted_at=c.submitted_at,receipt=c.receipt,acknowledged_at=c.acknowledged_at,
    scheduled_at=c.scheduled_at,arrived_at=c.arrived_at,shown_at=c.shown_at,ended_at=c.ended_at,
    outcome=c.outcome,settlement_ref=c.settlement_ref,conflict=c.conflict WHERE id=c.id;
 END IF;
 INSERT INTO new_home_event(case_id,revision,actor,desk_id,action,state,evidence)
  VALUES(c.id,c.revision,actor_id,c.desk_id,act,c.state,evidence);
 PERFORM signal(a.owner_id) FROM assistant a WHERE a.id IN (c.buyer_bot,d.receiver)
   OR a.id=(SELECT receiver FROM new_home_desk WHERE id=prev_desk);
 RETURN c.id;
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.new_home_call(owner_key text,arg jsonb,request_key uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 act text:=arg->>'action'; viewer text; space text; who uuid; person mandate_party; ctx jsonb;
 publishing boolean:=act IN ('appoint','disable','file','approve','stop');
 digest text; old operation; target uuid; result_id jsonb;
BEGIN
 IF owner_key IS NULL OR length(btrim(owner_key)) NOT BETWEEN 3 AND 200 OR act IS NULL
  OR NOT EXISTS(SELECT FROM account WHERE owner_id=owner_key) THEN RAISE EXCEPTION '请先登录。'; END IF;
 IF publishing OR act IN ('ops','reassign','close') THEN
  ctx:=ops_context(owner_key);
  IF ctx->>'allowed' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '仅运营人员可执行此操作。'; END IF;
  who:=(ctx->>'actor')::uuid; viewer:='ops';
  space:=coalesce((SELECT 'review:'||group_key FROM review_member WHERE owner_id=owner_key),'live');
 ELSE
  SELECT * INTO person FROM mandate_party WHERE owner_id=owner_key AND bot=(arg->>'assistantId')::uuid;
  IF NOT FOUND OR person.role NOT IN ('buyer','broker') OR person.actor IS NULL THEN
   RAISE EXCEPTION '请使用本人的买房知己或指定接待工作区。';
  END IF;
  who:=person.actor; space:=person.room;
  viewer:=CASE WHEN person.role='buyer' THEN 'buyer' ELSE 'receiver' END;
 END IF;
 IF act IN ('list','ops') THEN RETURN new_home_panel(space,viewer,person.bot,arg->>'itemKey'); END IF;
 IF request_key IS NULL OR arg->'agreed' IS DISTINCT FROM 'true'::jsonb THEN
  RAISE EXCEPTION '请确认本次新房操作。';
 END IF;
 digest:='newHome:'||encode(sha256(convert_to(space||':'||arg::text,'UTF8')),'hex');
 PERFORM pg_advisory_xact_lock(hashtextextended(owner_key||':'||request_key,0));
 SELECT * INTO old FROM operation WHERE owner_id=owner_key AND request_id=request_key;
 IF FOUND THEN
  IF old.fingerprint<>digest THEN RAISE EXCEPTION '操作编号已用于其他请求。'; END IF;
  RETURN old.result;
 END IF;
 IF publishing THEN
  target:=new_home_publish(space,who,arg);
  PERFORM signal(a.owner_id) FROM assistant a WHERE a.id IN (
   SELECT b.buyer_bot FROM new_home_case b JOIN new_home_offer o ON o.id=b.offer_id
    WHERE b.room=space AND target IN (o.id,o.desk_id,b.desk_id) AND b.ended_at IS NULL
   UNION SELECT d.receiver FROM new_home_desk d LEFT JOIN new_home_offer o ON o.desk_id=d.id
     WHERE d.room=space AND target IN (o.id,d.id));
 ELSE
  IF viewer<>'ops' AND act NOT IN ('withdraw','dispute') THEN
   IF to_regprocedure('soulmate_web.require_identity(text,text)') IS NOT NULL THEN
    IF viewer='receiver' OR act NOT IN ('inquire','consent','transfer') THEN
     PERFORM require_identity(owner_key,'real_name');
    END IF;
   ELSIF space='live' THEN
    RAISE EXCEPTION '暂未接通身份核验，无法发起真实接待。';
   END IF;
   PERFORM credit_guard(owner_key,'journey',CASE WHEN act IN ('inquire','transfer') THEN 'open' ELSE 'book' END);
  END IF;
  target:=new_home_process(space,viewer,who,person.bot,arg);
 END IF;
 result_id:=jsonb_build_object('id',target);
 INSERT INTO operation(owner_id,request_id,fingerprint,result) VALUES(owner_key,request_key,digest,result_id);
 RETURN result_id;
EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION '接待或户型已有记录，请复核归属。';
 WHEN invalid_text_representation OR numeric_value_out_of_range OR invalid_datetime_format
  OR datetime_field_overflow OR not_null_violation OR check_violation THEN
  RAISE EXCEPTION '请核对新房资料、时间与操作编号。';
END $fn$;

REVOKE ALL ON soulmate_web.new_home_desk,soulmate_web.new_home_offer,soulmate_web.new_home_case,
 soulmate_web.new_home_event,soulmate_web.new_home_receiver,soulmate_web.new_home_source,soulmate_web.new_home_staff,soulmate_web.new_home_live
 FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION soulmate_web.new_home_ready(text,uuid),soulmate_web.new_home_disclosure(soulmate_web.new_home_offer,soulmate_web.new_home_case),
 soulmate_web.new_home_actions(soulmate_web.new_home_case,text,boolean),soulmate_web.new_home_text(jsonb,text),
 soulmate_web.new_home_publish(text,uuid,jsonb),soulmate_web.new_home_panel(text,text,uuid,text),
 soulmate_web.new_home_process(text,text,uuid,uuid,jsonb),soulmate_web.new_home_call(text,jsonb,uuid)
 FROM PUBLIC,anon,authenticated,service_role;

-- Chain to the actual previous dispatcher, including unrelated parallel work.
DO $wrap_new_home$
BEGIN
 IF to_regprocedure('public.soulmate_web_call_before_new_home(text,text,jsonb,uuid)') IS NOT NULL THEN RETURN; END IF;
 ALTER FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) RENAME TO soulmate_web_call_before_new_home;
CREATE OR REPLACE FUNCTION public.soulmate_web_call(owner_key text,op text,arg jsonb DEFAULT '{}',request_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,soulmate_web AS $fn$
BEGIN
 IF op='newHome' THEN RETURN new_home_call(owner_key,arg,request_key); END IF;
 RETURN public.soulmate_web_call_before_new_home(owner_key,op,arg,request_key);
END $fn$;
REVOKE ALL ON FUNCTION public.soulmate_web_call_before_new_home(text,text,jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) TO service_role;
END $wrap_new_home$;
COMMIT;
