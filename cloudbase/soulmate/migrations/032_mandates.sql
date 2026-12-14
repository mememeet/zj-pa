BEGIN;
-- A mandate is a capability on one existing version, never a copy of a listing,
-- a citywide handoff, or permission to speak in a consultation.
CREATE TABLE soulmate_web.mandate (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 room text NOT NULL, principal_bot uuid NOT NULL REFERENCES soulmate_web.assistant,
 broker_bot uuid NOT NULL REFERENCES soulmate_web.assistant,
 broker_id uuid NOT NULL, client_no integer NOT NULL CHECK(client_no>0),
 kind text NOT NULL CHECK(kind IN ('buyer','seller')), source_id uuid NOT NULL,
 revision integer NOT NULL, consent_version integer NOT NULL,
 scope text NOT NULL CHECK(scope IN ('prepare','post')),
 created_at timestamptz NOT NULL DEFAULT now(), prepared_at timestamptz, focus text,
 posted_at timestamptz, revoked_at timestamptz,
 CHECK ((kind='buyer' AND consent_version=0) OR (kind='seller' AND consent_version>0)),
 CHECK (posted_at IS NULL OR prepared_at IS NOT NULL)
);
CREATE UNIQUE INDEX mandate_one_current ON soulmate_web.mandate(room,kind,source_id) WHERE revoked_at IS NULL;
CREATE INDEX mandate_broker_idx ON soulmate_web.mandate(broker_bot,principal_bot);
CREATE TABLE soulmate_web.mandate_response (
 mandate_id uuid NOT NULL REFERENCES soulmate_web.mandate, listing_id uuid NOT NULL,
 listing_revision integer NOT NULL, seller_bot uuid NOT NULL REFERENCES soulmate_web.assistant,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(mandate_id,listing_id,listing_revision)
);
ALTER TABLE soulmate_web.mandate ENABLE ROW LEVEL SECURITY;
ALTER TABLE soulmate_web.mandate_response ENABLE ROW LEVEL SECURITY;

-- Use the same account mapping as principal()/review_principal(), without
-- creating accounts during reads. The first broker workspace owns new work.
CREATE VIEW soulmate_web.mandate_party AS
 SELECT a.id bot,a.owner_id,a.role,coalesce('review:'||r.group_key,'live') room,
   CASE WHEN r.owner_id IS NULL THEN p.id ELSE w.id END actor
 FROM soulmate_web.assistant a
 LEFT JOIN soulmate_web.review_member r ON r.owner_id=a.owner_id
 LEFT JOIN anjia.account p ON r.owner_id IS NULL AND p.app_id='soulmate-web' AND p.open_id='user:'||a.owner_id
 LEFT JOIN anjia_workbench.account w ON r.owner_id IS NOT NULL AND w.app_id='pc-workbench' AND w.open_id='soulmate-web-review:'||a.owner_id
 WHERE (r.owner_id IS NULL OR r.seat=a.role)
 AND (a.role<>'broker' OR a.id=(SELECT b.id FROM soulmate_web.assistant b WHERE b.owner_id=a.owner_id AND b.role='broker' ORDER BY b.created_at,b.id LIMIT 1));

-- Even reviewed public labels can contain pasted contact information.
CREATE FUNCTION soulmate_web.mandate_label(value text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $fn$
 SELECT CASE WHEN length(value)<=60 AND value !~* '(@|微信|电话|手机|证件|身份证|https?://|[[:cntrl:]])'
   AND length(regexp_replace(value,'[^0-9０-９]','','g'))<7 THEN value END
$fn$;

CREATE VIEW soulmate_web.mandate_broker AS
 SELECT p.*,soulmate_web.mandate_label(b.name) AS name,soulmate_web.mandate_label(b.organization) AS organization,b.city
 FROM soulmate_web.mandate_party p JOIN (
  SELECT true live,account_id,name,organization,city FROM anjia.broker WHERE status='approved'
  UNION ALL SELECT false,account_id,name,organization,city FROM anjia_workbench.broker WHERE status='approved'
 ) b ON b.live=(p.room='live') AND b.account_id=p.actor
 WHERE p.role='broker' AND nullif(btrim(soulmate_web.mandate_label(b.name)),'') IS NOT NULL;

-- Free text, conditions, private notes, documents and contact details never
-- form part of the draft. Show the exact projection before consent.
CREATE FUNCTION soulmate_web.mandate_summary(fields jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $fn$
 SELECT coalesce(jsonb_object_agg(key,value),'{}') FROM jsonb_each_text(fields)
 WHERE CASE key
  WHEN 'city' THEN value COLLATE "C" ~ '^[一-龥]{2,12}$'
  WHEN 'area' THEN value COLLATE "C" ~ '^[一-龥]{2,12}$'
  WHEN 'rooms' THEN value ~ '^[一二两三四五六七八九十0-9室房居厅卫以上下至和或、-]{1,12}$'
  WHEN 'size' THEN value ~ '^[约0-9.平方米㎡左右以上下至以内不少于-]{1,18}$'
  WHEN 'budget' THEN value ~ '^(房款)?[约0-9.万元左右以上下至以内不超过最多-]{1,20}$'
  ELSE false END AND soulmate_web.mandate_label(value) IS NOT NULL AND value NOT IN ('不限','待确认')
$fn$;

CREATE VIEW soulmate_web.mandate_source AS
 SELECT p.bot,p.owner_id,p.room,p.role kind,d.id source_id,d.revision,
   d.fields->>'city' city,soulmate_web.mandate_summary(d.fields) summary
 FROM soulmate_web.mandate_party p
 JOIN soulmate_web.workspace_record b ON b.assistant_id=p.bot AND b.owner_id=p.owner_id AND b.kind='demand'
 JOIN (
   SELECT true live,x.owner_id,x.id,x.revision,v.fields FROM anjia.demand x JOIN anjia.demand_version v ON v.demand_id=x.id AND v.revision=x.revision
   UNION ALL
   SELECT false,x.owner_id,x.id,x.revision,v.fields FROM anjia_workbench.demand x JOIN anjia_workbench.demand_version v ON v.demand_id=x.id AND v.revision=x.revision
 ) d ON d.live=(p.room='live') AND d.owner_id=p.actor AND d.id=b.record_id
 WHERE p.role='buyer' AND soulmate_web.mandate_summary(d.fields) ? 'city'
 UNION ALL
 SELECT p.bot,p.owner_id,p.room,p.role,l.id,l.revision,l.city,
   jsonb_build_object('title',coalesce(soulmate_web.mandate_label(l.title),'在售房源'),'city',l.city,
    'area',coalesce(soulmate_web.mandate_label(l.area),''),'rooms',coalesce(soulmate_web.mandate_label(l.rooms),''),'price',l.price_wan)
 FROM soulmate_web.mandate_party p
 JOIN soulmate_web.workspace_record b ON b.assistant_id=p.bot AND b.owner_id=p.owner_id AND b.kind='listing'
 JOIN (
   SELECT true live,seller_id,id,revision,city,title,area,rooms,price_wan FROM anjia.listing WHERE status='published'
   UNION ALL
   SELECT false,seller_id,id,revision,city,title,area,rooms,price_wan FROM anjia_workbench.listing WHERE status='published'
 ) l ON l.live=(p.room='live') AND l.seller_id=p.actor AND l.id=b.record_id
 WHERE p.role='seller' AND soulmate_web.mandate_label(l.city) IS NOT NULL;

CREATE FUNCTION soulmate_web.mandate_visibility(viewer text,listing_id uuid) RETURNS integer
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
BEGIN
 IF NOT soulmate_web.seller_broker_visible(viewer,listing_id) IS TRUE THEN RETURN 0; END IF;
 RETURN coalesce(soulmate_web.seller_consent_version(viewer,listing_id),0);
END $fn$;

CREATE VIEW soulmate_web.mandate_active AS
 SELECT m.*,s.city,s.summary,s.owner_id,b.name,
  CASE WHEN m.posted_at IS NOT NULL THEN 'posted' WHEN m.prepared_at IS NOT NULL THEN 'prepared' ELSE 'granted' END status
 FROM soulmate_web.mandate m
 JOIN soulmate_web.mandate_source s ON s.bot=m.principal_bot AND s.room=m.room AND s.kind=m.kind
   AND s.source_id=m.source_id AND s.revision=m.revision
 JOIN soulmate_web.mandate_broker b ON b.bot=m.broker_bot AND b.actor=m.broker_id
   AND b.room=m.room AND b.owner_id<>s.owner_id AND b.city=s.city
 WHERE m.revoked_at IS NULL AND CASE WHEN m.kind='seller'
   THEN soulmate_web.mandate_visibility(b.owner_id,m.source_id)=m.consent_version ELSE true END;

CREATE OR REPLACE FUNCTION soulmate_web.seller_broker_posted(owner_key text,listing_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
 SELECT EXISTS(SELECT FROM mandate_active m WHERE m.kind='seller' AND m.source_id=listing_id
   AND m.posted_at IS NOT NULL AND m.room=coalesce((SELECT 'review:'||group_key FROM review_member WHERE owner_id=owner_key),'live'))
$fn$;

-- The market projection contains only the selected fields and an opaque
-- response handle. Each response refers to a currently published listing.
CREATE FUNCTION soulmate_web.mandate_panel(person soulmate_web.mandate_party) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE sources jsonb; work_items jsonb; requests jsonb; market jsonb;
BEGIN
 IF person.role='broker' THEN
  SELECT jsonb_agg(jsonb_build_object('id',m.id,'source',m.source_id,'revision',m.revision,
   'kind',m.kind,'client',m.client_no,'scope',m.scope,'summary',m.summary,'focus',m.focus,
   'status',m.status,'label',CASE WHEN m.posted_at IS NOT NULL THEN '经纪人代发' END)
   ORDER BY m.kind,m.client_no,m.created_at DESC,m.id) INTO work_items
   FROM mandate_active m WHERE m.broker_bot=person.bot;
  -- Visibility alone only grants a read-only summary. No source, seller,
  -- workspace or contact handle is sent to the receiving broker.
  SELECT jsonb_agg(v.summary ORDER BY v.changed_at DESC,v.source_id) INTO market FROM (
   SELECT s.summary,a.changed_at,s.source_id
   FROM mandate_broker b JOIN mandate_source s ON s.room=b.room AND s.kind='seller'
    AND s.city=b.city AND s.owner_id<>b.owner_id
   JOIN seller_access a ON a.assistant_id=s.bot AND a.listing_id=s.source_id
    AND a.revision=s.revision AND a.broker_visible AND a.isolated=(s.room<>'live')
   WHERE b.bot=person.bot AND mandate_visibility(b.owner_id,s.source_id)>0
    AND NOT EXISTS(SELECT FROM mandate_active m WHERE m.broker_bot=b.bot AND m.kind='seller' AND m.source_id=s.source_id)
   ORDER BY a.changed_at DESC,s.source_id LIMIT 20
  ) v;
 ELSE
  SELECT jsonb_agg(jsonb_build_object('source',s.source_id,'kind',s.kind,'revision',s.revision,
   'summary',s.summary,'consentVersion',v.ver,
   'brokers',CASE WHEN a.id IS NULL AND (s.kind='buyer' OR v.ver>0) THEN coalesce((
    SELECT jsonb_agg(jsonb_build_object('id',b.actor,'name',b.name,'organization',b.organization) ORDER BY b.name,b.actor)
    FROM mandate_broker b WHERE b.room=s.room AND b.city=s.city AND b.owner_id<>s.owner_id
     AND CASE WHEN s.kind='seller' THEN mandate_visibility(b.owner_id,s.source_id)=v.ver ELSE true END
   ),'[]') ELSE '[]'::jsonb END,
   'inactiveId',CASE WHEN a.id IS NULL THEN pending.id END,
   'assignment',CASE WHEN a.id IS NOT NULL THEN jsonb_build_object('id',a.id,'scope',a.scope,'name',a.name,
    'status',a.status,'focus',a.focus) END,
   'responses',coalesce((SELECT jsonb_agg(jsonb_build_object('source',l.source_id,'revision',l.revision,'summary',l.summary,'brokerPosted',seller_broker_posted(person.owner_id,l.source_id))
      ORDER BY r.created_at DESC)
    FROM mandate_response r JOIN mandate_source l ON l.bot=r.seller_bot AND l.kind='seller' AND l.source_id=r.listing_id AND l.revision=r.listing_revision
    WHERE r.mandate_id=a.id AND l.room=a.room AND l.city=a.city AND a.posted_at IS NOT NULL),'[]'))
   ORDER BY s.source_id) INTO sources
   FROM mandate_source s
   CROSS JOIN LATERAL (SELECT CASE WHEN s.kind='seller' THEN mandate_visibility(person.owner_id,s.source_id) ELSE 0 END ver) v
   -- The principal can still revoke a suspended broker without reading their profile.
   LEFT JOIN mandate pending ON pending.principal_bot=s.bot AND pending.room=s.room AND pending.kind=s.kind
    AND pending.source_id=s.source_id AND pending.revision=s.revision AND pending.consent_version=v.ver AND pending.revoked_at IS NULL
   LEFT JOIN mandate_active a ON a.id=pending.id
   WHERE s.bot=person.bot;
  IF person.role='seller' THEN
   SELECT jsonb_agg(jsonb_build_object('id',m.id,'revision',m.revision,'summary',m.summary,
      'focus',m.focus,'label','经纪人代发','choices',available.choices) ORDER BY m.posted_at DESC,m.id)
    INTO requests FROM mandate_active m
    CROSS JOIN LATERAL (
     SELECT jsonb_agg(jsonb_build_object('source',l.source_id,'revision',l.revision,'title',l.summary->>'title') ORDER BY l.source_id) choices
     FROM mandate_source l WHERE l.bot=person.bot AND l.city=m.city AND l.kind='seller'
      AND NOT EXISTS(SELECT FROM mandate_response r WHERE r.mandate_id=m.id AND r.listing_id=l.source_id AND r.listing_revision=l.revision)
    ) available
    WHERE m.room=person.room AND m.kind='buyer' AND m.owner_id<>person.owner_id
     AND m.posted_at IS NOT NULL AND available.choices IS NOT NULL;
  END IF;
 END IF;
 RETURN jsonb_build_object('market',coalesce(market,'[]'),'sources',coalesce(sources,'[]'),'work',coalesce(work_items,'[]'),'requests',coalesce(requests,'[]'));
END $fn$;

CREATE FUNCTION soulmate_web.mandate_call(owner_key text,arg jsonb,request_key uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 person mandate_party; src mandate_source; agent mandate_broker; item mandate; live_item mandate_active;
 act text=arg->>'action'; ns text; required text[]; old operation; digest text; answer jsonb;
 target uuid; rev integer; consent integer; client_number integer; locked uuid;
BEGIN
 IF jsonb_typeof(arg) IS DISTINCT FROM 'object' OR act IS NULL OR owner_key IS NULL OR btrim(owner_key)='' THEN
  RAISE EXCEPTION '委托参数无效。';
 END IF;
 SELECT * INTO person FROM mandate_party WHERE owner_id=owner_key AND bot=(arg->>'assistantId')::uuid;
 IF NOT FOUND THEN RAISE EXCEPTION '请从本人的知己入口查看委托。'; END IF;
 IF person.role='broker' AND NOT EXISTS(SELECT FROM mandate_broker WHERE bot=person.bot) THEN
  RAISE EXCEPTION '经纪服务未通过审核或已暂停。';
 END IF;
 IF act='list' THEN
  IF arg-ARRAY['assistantId','action']<>'{}' THEN RAISE EXCEPTION '委托参数无效。'; END IF;
  RETURN mandate_panel(person);
 END IF;
 required=CASE act WHEN 'grant' THEN ARRAY['source','broker','consentVersion','scope']
  WHEN 'prepare' THEN ARRAY['id','focus'] WHEN 'respond' THEN ARRAY['id','listing','listingRevision']
  WHEN 'confirm' THEN ARRAY['id'] WHEN 'post' THEN ARRAY['id'] WHEN 'revoke' THEN ARRAY['id'] END;
 IF required IS NULL OR request_key IS NULL OR arg->'agreed' IS DISTINCT FROM 'true'::jsonb
  OR NOT jsonb_strip_nulls(arg) ?& required OR arg-required-ARRAY['assistantId','action','revision','agreed']<>'{}'
  OR jsonb_typeof(arg->'revision') IS DISTINCT FROM 'number' OR (arg->>'revision')::int<1 THEN
  RAISE EXCEPTION '请核对委托对象、版本和授权范围。';
 END IF;
 rev=(arg->>'revision')::integer;
 ns=CASE WHEN person.room='live' THEN 'anjia' ELSE 'anjia_workbench' END;
 digest='mandates:'||encode(sha256(convert_to(arg::text,'UTF8')),'hex');
 PERFORM pg_advisory_xact_lock(hashtextextended(owner_key||':'||request_key,0));
 SELECT * INTO old FROM operation WHERE owner_id=owner_key AND request_id=request_key;
 IF FOUND THEN
  IF old.fingerprint<>digest THEN RAISE EXCEPTION '操作编号已用于其他请求。'; END IF;
  -- Receipts contain no client data. Never replay a stale capability.
  IF act<>'revoke' AND NOT EXISTS(SELECT FROM mandate_active m WHERE m.id=(old.result->>'id')::uuid AND m.room=person.room
   AND (person.bot IN(m.principal_bot,m.broker_bot) OR (act='respond' AND EXISTS(
    SELECT FROM mandate_source l WHERE l.bot=person.bot AND l.source_id=(arg->>'listing')::uuid
     AND l.revision=(arg->>'listingRevision')::integer AND l.city=m.city)))) THEN
   RAISE EXCEPTION '委托已失效。';
  END IF;
  RETURN old.result;
 END IF;
 IF act='grant' THEN
  IF person.role NOT IN ('buyer','seller') OR arg->>'scope' NOT IN ('prepare','post')
   OR jsonb_typeof(arg->'consentVersion') IS DISTINCT FROM 'number' THEN RAISE EXCEPTION '请选择委托范围。'; END IF;
  target=(arg->>'source')::uuid;
  consent=(arg->>'consentVersion')::integer;
  EXECUTE format('SELECT id FROM %I.%I WHERE id=$1 AND revision=$2 AND %I=$3 FOR UPDATE',ns,
    CASE WHEN person.role='buyer' THEN 'demand' ELSE 'listing' END,
    CASE WHEN person.role='buyer' THEN 'owner_id' ELSE 'seller_id' END)
   INTO locked USING target,rev,person.actor;
  SELECT * INTO src FROM mandate_source WHERE bot=person.bot AND source_id=target AND revision=rev;
  IF locked IS NULL OR NOT FOUND THEN RAISE EXCEPTION '需求或挂牌已变化，请重新打开。'; END IF;
  SELECT * INTO agent FROM mandate_broker WHERE room=person.room AND actor=(arg->>'broker')::uuid
   AND city=src.city AND owner_id<>owner_key;
  IF NOT FOUND THEN RAISE EXCEPTION '请选择已审核的同城经纪人。'; END IF;
  IF (person.role='buyer' AND consent<>0) OR (person.role='seller' AND
    (consent<=0 OR consent<>mandate_visibility(agent.owner_id,target))) THEN
   RAISE EXCEPTION '经纪人可见范围已变化，请重新确认。';
  END IF;
  IF EXISTS(SELECT FROM mandate_active WHERE source_id=target AND principal_bot=person.bot) THEN
   RAISE EXCEPTION '请先撤回原委托。';
  END IF;
  UPDATE mandate SET revoked_at=now() WHERE principal_bot=person.bot AND source_id=target AND revoked_at IS NULL;
  -- Allocate a broker-local, stable client number without exposing an account id.
  PERFORM pg_advisory_xact_lock(hashtextextended('mandate-client:'||agent.bot,0));
  SELECT coalesce(min(m.client_no) FILTER(WHERE a.owner_id=owner_key),coalesce(max(m.client_no),0)+1)
   INTO client_number FROM mandate m JOIN assistant a ON a.id=m.principal_bot
   WHERE m.room=person.room AND m.broker_bot=agent.bot;
  INSERT INTO mandate(room,principal_bot,broker_bot,broker_id,client_no,kind,source_id,revision,consent_version,scope)
   VALUES(person.room,person.bot,agent.bot,agent.actor,client_number,person.role,target,rev,consent,arg->>'scope')
   RETURNING * INTO item;
 ELSE
  SELECT * INTO item FROM mandate m WHERE m.id=(arg->>'id')::uuid AND m.revision=rev AND m.room=person.room
   AND m.revoked_at IS NULL AND CASE WHEN act IN ('revoke','confirm') THEN m.principal_bot=person.bot
    WHEN act='respond' THEN person.role='seller' AND m.kind='buyer' AND m.posted_at IS NOT NULL
    ELSE m.broker_bot=person.bot END FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '委托已失效或不属于当前知己。'; END IF;
  SELECT * INTO live_item FROM mandate_active WHERE id=item.id;
  IF act='revoke' THEN
   UPDATE mandate SET revoked_at=now() WHERE id=item.id;
  ELSIF live_item.id IS NULL THEN RAISE EXCEPTION '资料、委托或经纪人资格已变化。';
  ELSIF act='prepare' THEN
   IF item.prepared_at IS NOT NULL OR arg->>'focus' NOT IN ('area','rooms','price','budget','city')
     OR NOT live_item.summary ? (arg->>'focus') THEN RAISE EXCEPTION '请选择当前摘要中的代发重点。'; END IF;
   UPDATE mandate SET prepared_at=now(),focus=arg->>'focus' WHERE id=item.id;
  ELSIF act IN ('confirm','post') THEN
   IF item.prepared_at IS NULL OR item.posted_at IS NOT NULL OR (act='post')<>(item.scope='post') THEN
    RAISE EXCEPTION '请按委托范围确认代发。';
   END IF;
   UPDATE mandate SET posted_at=now() WHERE id=item.id;
  ELSIF act='respond' THEN
   IF jsonb_typeof(arg->'listingRevision') IS DISTINCT FROM 'number' OR live_item.owner_id=person.owner_id THEN
    RAISE EXCEPTION '请选择本人的同城在售房源。';
   END IF;
   SELECT * INTO src FROM mandate_source WHERE bot=person.bot AND kind='seller' AND city=live_item.city
    AND source_id=(arg->>'listing')::uuid AND revision=(arg->>'listingRevision')::integer;
   IF NOT FOUND THEN RAISE EXCEPTION '请选择本人的同城在售房源。'; END IF;
   INSERT INTO mandate_response(mandate_id,listing_id,listing_revision,seller_bot)
    VALUES(item.id,src.source_id,src.revision,person.bot) ON CONFLICT DO NOTHING;
  END IF;
 END IF;
 IF act<>'revoke' AND NOT EXISTS(SELECT FROM mandate_active WHERE id=item.id) THEN
  RAISE EXCEPTION '资料、委托或经纪人资格已变化。';
 END IF;
 answer=jsonb_build_object('id',item.id);
 INSERT INTO operation(owner_id,request_id,fingerprint,result) VALUES(owner_key,request_key,digest,answer);
 PERFORM signal(a.owner_id) FROM assistant a WHERE a.id IN (item.principal_bot,item.broker_bot);
 RETURN answer;
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
 RAISE EXCEPTION '委托参数无效。';
END $fn$;

REVOKE ALL ON soulmate_web.mandate,soulmate_web.mandate_response,soulmate_web.mandate_party,
 soulmate_web.mandate_broker,soulmate_web.mandate_source,soulmate_web.mandate_active
 FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION soulmate_web.mandate_label(text),soulmate_web.mandate_summary(jsonb),soulmate_web.mandate_visibility(text,uuid),
 soulmate_web.seller_broker_posted(text,uuid),soulmate_web.mandate_panel(soulmate_web.mandate_party),
 soulmate_web.mandate_call(text,jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role;

ALTER FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) RENAME TO soulmate_web_call_before_mandates;
CREATE FUNCTION public.soulmate_web_call(owner_key text,op text,arg jsonb DEFAULT '{}',request_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,soulmate_web AS $fn$
BEGIN
 IF op='mandates' THEN RETURN mandate_call(owner_key,arg,request_key); END IF;
 RETURN public.soulmate_web_call_before_mandates(owner_key,op,arg,request_key);
EXCEPTION WHEN SQLSTATE 'P0001' THEN RETURN jsonb_build_object('_soulmate_error',SQLERRM);
END $fn$;
REVOKE ALL ON FUNCTION public.soulmate_web_call_before_mandates(text,text,jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) TO service_role;
COMMIT;
