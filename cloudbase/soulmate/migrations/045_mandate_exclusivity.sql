BEGIN;

-- 032's unique (room,kind,source_id) current mandate remains the object lock.
-- A version is one round of consent, not the revision of the public summary.
-- Old grants, posts, case grants and broker offers never create a round.
CREATE TABLE soulmate_web.mandate_exclusive (
 mandate_id uuid NOT NULL REFERENCES soulmate_web.mandate,
 version integer NOT NULL CHECK (version > 0),
 accepted_at timestamptz, confirmed_at timestamptz,
 started_at timestamptz, expires_at timestamptz,
 ended_at timestamptz, end_reason text,
 PRIMARY KEY (mandate_id,version),
 CHECK ((started_at IS NOT NULL) = (accepted_at IS NOT NULL AND confirmed_at IS NOT NULL)),
 CHECK ((started_at IS NULL) = (expires_at IS NULL)),
 CHECK (started_at = greatest(accepted_at,confirmed_at) AND expires_at = started_at + interval '72 hours'),
 CHECK ((ended_at IS NULL) = (end_reason IS NULL))
);
CREATE UNIQUE INDEX mandate_exclusive_one_round ON soulmate_web.mandate_exclusive(mandate_id) WHERE ended_at IS NULL;
CREATE TABLE soulmate_web.mandate_recommendation (
 room text NOT NULL, kind text NOT NULL CHECK (kind IN ('buyer','seller')),
 source_id uuid NOT NULL, revision integer NOT NULL,
 principal_bot uuid NOT NULL REFERENCES soulmate_web.assistant,
 version integer NOT NULL CHECK (version>0), enabled boolean NOT NULL, changed_at timestamptz NOT NULL,
 PRIMARY KEY(room,kind,source_id,revision)
);
ALTER TABLE soulmate_web.mandate_exclusive ENABLE ROW LEVEL SECURITY;
ALTER TABLE soulmate_web.mandate_recommendation ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON soulmate_web.mandate_exclusive,soulmate_web.mandate_recommendation
 FROM PUBLIC,anon,authenticated,service_role;

-- Read confirmed business outcomes only. A proposal or a single closed
-- conversation cannot stop the client's other consultations.
CREATE OR REPLACE FUNCTION soulmate_web.mandate_closed_at(room_key text,source_kind text,target uuid)
RETURNS timestamptz LANGUAGE sql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
 SELECT min(finished) FROM (
  SELECT updated_at finished FROM anjia.journey WHERE room_key='live' AND status='completed'
    AND CASE WHEN source_kind='buyer' THEN demand_id ELSE listing_id END=target
  UNION ALL
  SELECT updated_at FROM anjia_workbench.journey WHERE room_key<>'live' AND status='completed'
    AND CASE WHEN source_kind='buyer' THEN demand_id ELSE listing_id END=target
  UNION ALL
  SELECT coalesce((to_jsonb(d)->>'confirmed_at')::timestamptz,d.updated_at)
   FROM deal_commission d JOIN (
    SELECT 'broker_match' kind,id,room,demand_id,listing_id FROM broker_match
    UNION ALL SELECT 'direct_connect',id,room,demand_id,listing_id FROM direct_connect
   ) t ON t.kind=d.target_kind AND t.room=d.room AND t.id=d.target_id
   WHERE d.room=room_key AND d.buyer_confirmed AND d.seller_confirmed
    AND d.status IN ('confirmed_unpaid','confirmed_free','paid')
    AND CASE WHEN source_kind='buyer' THEN t.demand_id ELSE t.listing_id END=target
 ) outcomes
$fn$;

CREATE OR REPLACE FUNCTION soulmate_web.mandate_source_open(room_key text,source_kind text,target uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $fn$
 SELECT soulmate_web.mandate_closed_at(room_key,source_kind,target) IS NULL
$fn$;

-- Invalidated grants remain revocable by their owner even while the broker is suspended.
ALTER TABLE soulmate_web.mandate ADD COLUMN invalid_reason text;
ALTER VIEW soulmate_web.mandate_active RENAME TO mandate_before_exclusivity;
CREATE VIEW soulmate_web.mandate_active AS
 SELECT g.* FROM soulmate_web.mandate_before_exclusivity g JOIN soulmate_web.mandate m ON m.id=g.id
 WHERE m.invalid_reason IS NULL AND soulmate_web.mandate_source_open(m.room,m.kind,m.source_id);
REVOKE ALL ON soulmate_web.mandate_active,soulmate_web.mandate_before_exclusivity
 FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION soulmate_web.exclusive_state(target uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
 SELECT jsonb_build_object(
  'version',coalesce(e.version,1),
  'status',CASE WHEN e.version IS NULL THEN 'none'
    WHEN e.end_reason='expired' OR (e.ended_at IS NULL AND e.expires_at<=least(c.closed_at,statement_timestamp())) THEN 'expired'
    WHEN e.ended_at IS NOT NULL OR c.closed_at IS NOT NULL THEN 'released'
    WHEN e.accepted_at IS NULL THEN 'awaitingBroker'
    WHEN e.confirmed_at IS NULL THEN 'awaitingPrincipal'
    ELSE 'active' END,
  'acceptedAt',e.accepted_at,'confirmedAt',e.confirmed_at,
  'startedAt',e.started_at,'expiresAt',e.expires_at,
  'endedAt',coalesce(e.ended_at,least(c.closed_at,CASE WHEN e.expires_at<=statement_timestamp() THEN e.expires_at END)),
  'endReason',coalesce(e.end_reason,CASE WHEN e.expires_at<=least(c.closed_at,statement_timestamp()) THEN 'expired'
    WHEN c.closed_at IS NOT NULL THEN 'completed' END))
 FROM (SELECT mandate_closed_at(room,kind,source_id) AS closed_at FROM mandate WHERE id=target) c LEFT JOIN LATERAL (
   SELECT * FROM mandate_exclusive WHERE mandate_id=target ORDER BY version DESC LIMIT 1
 ) e ON true
$fn$;

-- This is a veto only. Never use it instead of a visibility, city, version or delegation check.
-- The clock belongs to the object even if a price edit invalidates its old summary.
CREATE OR REPLACE FUNCTION soulmate_web.mandate_contact_allowed(
 room_key text, source_kind text, target uuid, agent uuid
) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
 SELECT agent IS NOT NULL AND mandate_source_open(room_key,source_kind,target) AND NOT EXISTS(
  SELECT FROM mandate m JOIN mandate_exclusive e ON e.mandate_id=m.id
  JOIN mandate_broker b ON b.room=m.room AND b.bot=m.broker_bot AND b.actor=m.broker_id
  WHERE m.room=room_key AND m.kind=source_kind AND m.source_id=target
   AND m.revoked_at IS NULL AND m.invalid_reason IS NULL AND m.broker_id<>agent
   AND e.ended_at IS NULL AND e.expires_at>statement_timestamp()
 )
$fn$;

CREATE OR REPLACE FUNCTION soulmate_web.lock_mandate_source(
 room_key text, source_kind text, target uuid
) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
DECLARE found_id uuid;
BEGIN
 EXECUTE format('SELECT id FROM %I.%I WHERE id=$1 FOR UPDATE',
  CASE WHEN room_key='live' THEN 'anjia' ELSE 'anjia_workbench' END,
  CASE WHEN source_kind='buyer' THEN 'demand' ELSE 'listing' END)
 INTO found_id USING target;
 IF found_id IS NULL THEN RAISE EXCEPTION '需求或挂牌已变化，请重新打开。'; END IF;
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.end_mandate_round() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE at_time timestamptz=clock_timestamp();
BEGIN
 UPDATE mandate_exclusive SET
  ended_at=least(expires_at,at_time),
  end_reason=CASE WHEN expires_at<=at_time THEN 'expired' ELSE coalesce(NEW.invalid_reason,'revoked') END
 WHERE mandate_id=NEW.id AND ended_at IS NULL;
 PERFORM signal(a.owner_id) FROM assistant a WHERE a.id IN (NEW.principal_bot,NEW.broker_bot);
 RETURN NEW;
END $fn$;
CREATE TRIGGER mandate_end_round AFTER UPDATE OF revoked_at,invalid_reason ON soulmate_web.mandate
 FOR EACH ROW WHEN (NEW.revoked_at IS NOT NULL OR NEW.invalid_reason IS NOT NULL)
 EXECUTE FUNCTION soulmate_web.end_mandate_round();

CREATE OR REPLACE FUNCTION soulmate_web.invalidate_mandate() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE isolated boolean=TG_TABLE_SCHEMA='anjia_workbench'; target uuid; side text; why text;
BEGIN
 IF TG_TABLE_NAME='broker' THEN
  UPDATE mandate SET invalid_reason='suspended' WHERE broker_id=OLD.account_id
   AND (room<>'live')=isolated AND revoked_at IS NULL AND invalid_reason IS NULL;
  RETURN NEW;
 ELSIF TG_TABLE_NAME='seller_access' THEN
  UPDATE mandate SET invalid_reason='visibility'
   WHERE kind='seller' AND source_id=OLD.listing_id AND principal_bot=OLD.assistant_id
    AND (room<>'live')=OLD.isolated AND revision=OLD.revision AND consent_version=OLD.consent_version
    AND revoked_at IS NULL AND invalid_reason IS NULL;
  RETURN NEW;
 ELSIF TG_TABLE_NAME='listing' THEN
  target=OLD.id; side='seller'; why='withdrawn';
 ELSIF TG_TABLE_NAME='demand' THEN
  target=OLD.id; side='buyer'; why='changed';
 ELSE
  target=NEW.demand_id; side='buyer'; why='completed';
 END IF;
 UPDATE mandate SET invalid_reason=why WHERE source_id=target AND kind=side AND (room<>'live')=isolated
   AND revoked_at IS NULL AND invalid_reason IS NULL;
 UPDATE mandate_recommendation SET enabled=false,version=version+1,changed_at=clock_timestamp()
  WHERE source_id=target AND kind=side AND (room<>'live')=isolated AND enabled;
 RETURN NEW;
END $fn$;

CREATE TRIGGER mandate_access_changed AFTER UPDATE ON soulmate_web.seller_access
 FOR EACH ROW WHEN (OLD.broker_visible AND (NOT NEW.broker_visible OR NEW.consent_version<>OLD.consent_version))
 EXECUTE FUNCTION soulmate_web.invalidate_mandate();
DO $triggers$
DECLARE ns text;
BEGIN
 FOREACH ns IN ARRAY ARRAY['anjia','anjia_workbench'] LOOP
  EXECUTE format($create$
   CREATE TRIGGER mandate_broker_changed AFTER UPDATE ON %1$I.broker
    FOR EACH ROW WHEN (OLD.status='approved' AND (NEW.status<>'approved' OR OLD.city<>NEW.city))
    EXECUTE FUNCTION soulmate_web.invalidate_mandate();
   CREATE TRIGGER mandate_listing_changed AFTER UPDATE ON %1$I.listing
    FOR EACH ROW WHEN (OLD.status='published' AND (NEW.status<>'published' OR NEW.seller_id<>OLD.seller_id OR NEW.city<>OLD.city))
    EXECUTE FUNCTION soulmate_web.invalidate_mandate();
   CREATE TRIGGER mandate_demand_changed AFTER UPDATE ON %1$I.demand
    FOR EACH ROW WHEN (OLD.revision<>NEW.revision OR OLD.owner_id<>NEW.owner_id)
    EXECUTE FUNCTION soulmate_web.invalidate_mandate();
   CREATE TRIGGER mandate_completed AFTER UPDATE ON %1$I.journey
    FOR EACH ROW WHEN (NEW.status='completed' AND OLD.status<>'completed')
    EXECUTE FUNCTION soulmate_web.invalidate_mandate();
  $create$,ns);
 END LOOP;
END $triggers$;

-- The owner still sees their own visibility setting. Broker media, market and
-- cached job candidates all pass through this predicate.
CREATE OR REPLACE FUNCTION soulmate_web.seller_broker_visible(owner_key text,listing_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
 SELECT seller_consent_version($1,$2)>0
 AND mandate_source_open(coalesce((SELECT 'review:'||group_key FROM review_member WHERE owner_id=$1),'live'),'seller',$2)
 AND NOT EXISTS(
   SELECT FROM mandate_party b WHERE b.owner_id=$1 AND b.role='broker'
    AND NOT mandate_contact_allowed(b.room,'seller',$2,b.actor)
    AND NOT EXISTS(SELECT FROM mandate_source s WHERE s.owner_id=$1 AND s.kind='seller' AND s.source_id=$2)
 )
$fn$;

ALTER FUNCTION soulmate_web.mandate_panel(soulmate_web.mandate_party) RENAME TO mandate_panel_032;
CREATE OR REPLACE FUNCTION soulmate_web.mandate_panel(person soulmate_web.mandate_party) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE panel jsonb=mandate_panel_032(person); items jsonb; history jsonb;
BEGIN
 IF person.role='broker' THEN
  SELECT coalesce(jsonb_agg(item||jsonb_build_object('exclusive',exclusive_state((item->>'id')::uuid)) ORDER BY ord),'[]')
   INTO items FROM jsonb_array_elements(panel->'work') WITH ORDINALITY w(item,ord);
  panel=jsonb_set(panel,'{work}',items);
 ELSE
  SELECT coalesce(jsonb_agg(
    (CASE WHEN item#>>'{assignment,id}' IS NULL THEN item ELSE
      jsonb_set(item,'{assignment,exclusive}',exclusive_state((item#>>'{assignment,id}')::uuid)) END)
    ||jsonb_build_object('recommendations',coalesce(r.enabled,false),'recommendationVersion',coalesce(r.version,1))
    ORDER BY ord),'[]')
  INTO items FROM jsonb_array_elements(panel->'sources') WITH ORDINALITY s(item,ord)
  LEFT JOIN mandate_recommendation r ON r.room=person.room AND r.kind=person.role AND r.principal_bot=person.bot
    AND r.source_id=(item->>'source')::uuid AND r.revision=(item->>'revision')::int
  WHERE mandate_source_open(person.room,person.role,(item->>'source')::uuid);
  panel=jsonb_set(panel,'{sources}',items);
 END IF;
 -- No current summary or new-revision data in a historical receipt.
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',m.id,'kind',m.kind,'revision',m.revision,
   'source',m.source_id,'exclusive',exclusive_state(m.id)) ORDER BY m.created_at DESC),'[]') INTO history
 FROM mandate m WHERE m.room=person.room AND person.bot IN (m.principal_bot,m.broker_bot)
  AND EXISTS(SELECT FROM mandate_exclusive e WHERE e.mandate_id=m.id)
  AND NOT EXISTS(SELECT FROM mandate_active a WHERE a.id=m.id);
 RETURN panel||jsonb_build_object('history',history);
END $fn$;

ALTER FUNCTION soulmate_web.mandate_call(text,jsonb,uuid) RENAME TO mandate_call_032;
CREATE OR REPLACE FUNCTION soulmate_web.mandate_call(owner_key text,arg jsonb,request_key uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 act text=arg->>'action'; person mandate_party; m mandate; e mandate_exclusive;
 old operation; digest text; answer jsonb; expected int; rev int; target uuid; ns text;
 at_time timestamptz; eligible uuid; current_version int; wants boolean; agent_action boolean;
BEGIN
 IF act NOT IN ('accept','confirmExclusive','releaseExclusive','renewExclusive','resign','recommendations','grant') THEN
  RETURN mandate_call_032(owner_key,arg,request_key);
 END IF;
 SELECT * INTO person FROM mandate_party WHERE owner_id=owner_key AND bot=(arg->>'assistantId')::uuid;
 IF NOT FOUND THEN RAISE EXCEPTION '请从本人的知己入口查看委托。'; END IF;
 IF act='grant' THEN
  target=(arg->>'source')::uuid;
  PERFORM lock_mandate_source(person.room,person.role,target);
  IF NOT mandate_source_open(person.room,person.role,target) THEN RAISE EXCEPTION '事项已结束。'; END IF;
  IF EXISTS(SELECT FROM mandate a JOIN mandate_exclusive x ON x.mandate_id=a.id
    WHERE a.room=person.room AND a.kind=person.role AND a.source_id=target AND a.revoked_at IS NULL
     AND x.ended_at IS NULL AND x.expires_at>statement_timestamp()
     AND NOT EXISTS(SELECT FROM mandate_active v WHERE v.id=a.id))
  THEN RAISE EXCEPTION '请先撤回原专属服务。'; END IF;
  RETURN mandate_call_032(owner_key,arg,request_key);
 END IF;
 IF act IS NULL OR request_key IS NULL OR arg->'agreed' IS DISTINCT FROM 'true'::jsonb
   OR jsonb_typeof(arg->'revision') IS DISTINCT FROM 'number' OR (arg->>'revision')::int<1
   OR arg-ARRAY['assistantId','action','agreed','revision']-
     (CASE WHEN act='recommendations' THEN ARRAY['source','enabled','recommendationVersion']
      ELSE ARRAY['id','exclusiveVersion'] END)<>'{}' THEN
  RAISE EXCEPTION '请核对委托对象、版本和授权范围。';
 END IF;
 rev=(arg->>'revision')::int;
 ns=CASE WHEN person.room='live' THEN 'anjia' ELSE 'anjia_workbench' END;
 digest='mandates:'||encode(sha256(convert_to(arg::text,'UTF8')),'hex');
 PERFORM pg_advisory_xact_lock(hashtextextended(owner_key||':'||request_key,0));
 SELECT * INTO old FROM operation WHERE owner_id=owner_key AND request_id=request_key;
 IF FOUND THEN
  IF old.fingerprint<>digest THEN RAISE EXCEPTION '操作编号已用于其他请求。'; END IF;
  RETURN old.result;
 END IF;
 IF act='recommendations' THEN
  IF person.role NOT IN ('buyer','seller') OR jsonb_typeof(arg->'enabled') IS DISTINCT FROM 'boolean'
    OR jsonb_typeof(arg->'recommendationVersion') IS DISTINCT FROM 'number'
   THEN RAISE EXCEPTION '请本人确认推荐范围。'; END IF;
  target=(arg->>'source')::uuid;
  wants=(arg->>'enabled')::boolean;
  PERFORM lock_mandate_source(person.room,person.role,target);
  IF NOT EXISTS(SELECT FROM mandate_source s WHERE s.bot=person.bot AND s.source_id=target AND s.revision=rev)
     OR NOT mandate_source_open(person.room,person.role,target)
   THEN RAISE EXCEPTION '需求或挂牌已变化，请重新打开。'; END IF;
  SELECT version INTO current_version FROM mandate_recommendation
   WHERE room=person.room AND kind=person.role AND source_id=target AND revision=rev FOR UPDATE;
  IF coalesce(current_version,1)<>(arg->>'recommendationVersion')::int
   THEN RAISE EXCEPTION '推荐设置已变化，请重新查看。'; END IF;
  INSERT INTO mandate_recommendation(room,kind,source_id,revision,principal_bot,version,enabled,changed_at)
   VALUES(person.room,person.role,target,rev,person.bot,2,wants,clock_timestamp())
   ON CONFLICT(room,kind,source_id,revision) DO UPDATE SET
    version=mandate_recommendation.version+1,enabled=excluded.enabled,changed_at=excluded.changed_at
   RETURNING version INTO current_version;
  answer=jsonb_build_object('recommendations',wants,'recommendationVersion',current_version);
  PERFORM signal(owner_key);
 ELSE
  agent_action=act IN ('accept','resign');
  IF jsonb_typeof(arg->'exclusiveVersion') IS DISTINCT FROM 'number' THEN RAISE EXCEPTION '请重新确认专属版本。'; END IF;
  expected=(arg->>'exclusiveVersion')::int;
  SELECT * INTO m FROM mandate WHERE id=(arg->>'id')::uuid AND room=person.room AND revision=rev
    AND (CASE WHEN agent_action THEN broker_bot ELSE principal_bot END)=person.bot;
  IF NOT FOUND THEN RAISE EXCEPTION '委托已失效或不属于当前知己。'; END IF;
  PERFORM lock_mandate_source(m.room,m.kind,m.source_id);
  EXECUTE format('SELECT account_id FROM %I.broker WHERE account_id=$1 AND status=''approved'' FOR SHARE',ns)
   INTO eligible USING m.broker_id;
  IF m.kind='seller' THEN
   PERFORM 1 FROM seller_access WHERE isolated=(m.room<>'live') AND listing_id=m.source_id AND revision=m.revision FOR SHARE;
  END IF;
  SELECT * INTO m FROM mandate WHERE id=(arg->>'id')::uuid AND revoked_at IS NULL AND invalid_reason IS NULL FOR UPDATE;
  IF NOT FOUND OR eligible IS NULL OR (act NOT IN ('releaseExclusive','resign') AND
   (NOT EXISTS(SELECT FROM mandate_active a WHERE a.id=m.id) OR NOT mandate_source_open(m.room,m.kind,m.source_id)))
   THEN RAISE EXCEPTION '资料、委托或经纪人资格已变化。'; END IF;
  SELECT * INTO e FROM mandate_exclusive WHERE mandate_id=m.id ORDER BY version DESC LIMIT 1 FOR UPDATE;
  IF expected<>coalesce(e.version,1) THEN RAISE EXCEPTION '专属版本已变化，请重新查看。'; END IF;
  at_time=clock_timestamp();
  IF act='resign' THEN
   UPDATE mandate SET revoked_at=at_time,invalid_reason='resigned' WHERE id=m.id;
  ELSIF act='releaseExclusive' THEN
   IF e.confirmed_at IS NULL OR e.ended_at IS NOT NULL OR e.expires_at<=at_time
    THEN RAISE EXCEPTION '当前没有可撤回的专属服务。'; END IF;
   UPDATE mandate_exclusive SET ended_at=at_time,end_reason='released' WHERE mandate_id=m.id AND version=expected;
  ELSIF act='renewExclusive' THEN
   IF e.version IS NULL OR (e.ended_at IS NULL AND (e.expires_at IS NULL OR e.expires_at>at_time))
    THEN RAISE EXCEPTION '请在原专属服务结束后重新确认。'; END IF;
   UPDATE mandate_exclusive SET ended_at=expires_at,end_reason='expired'
    WHERE mandate_id=m.id AND version=expected AND ended_at IS NULL;
   INSERT INTO mandate_exclusive(mandate_id,version,confirmed_at) VALUES(m.id,expected+1,at_time);
  ELSE
   IF e.ended_at IS NOT NULL OR e.expires_at<=at_time
    THEN RAISE EXCEPTION '原专属服务已结束，请本人重新确认。'; END IF;
   IF act='accept' THEN e.accepted_at=coalesce(e.accepted_at,at_time);
   ELSE e.confirmed_at=coalesce(e.confirmed_at,at_time); END IF;
   IF e.accepted_at IS NOT NULL AND e.confirmed_at IS NOT NULL THEN
    e.started_at=greatest(e.accepted_at,e.confirmed_at);
    e.expires_at=e.started_at+interval '72 hours';
   END IF;
   INSERT INTO mandate_exclusive(mandate_id,version,accepted_at,confirmed_at,started_at,expires_at)
    VALUES(m.id,expected,e.accepted_at,e.confirmed_at,e.started_at,e.expires_at)
    ON CONFLICT(mandate_id,version) DO UPDATE SET accepted_at=excluded.accepted_at,confirmed_at=excluded.confirmed_at,
      started_at=excluded.started_at,expires_at=excluded.expires_at;
  END IF;
  answer=jsonb_build_object('id',m.id,'exclusive',exclusive_state(m.id));
  IF act<>'resign' THEN PERFORM signal(a.owner_id) FROM assistant a WHERE a.id IN (m.principal_bot,m.broker_bot); END IF;
 END IF;
 INSERT INTO operation(owner_id,request_id,fingerprint,result) VALUES(owner_key,request_key,digest,answer);
 RETURN answer;
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN RAISE EXCEPTION '委托参数无效。';
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.mandate_recommendable(
 room_key text,source_kind text,target uuid,rev int,agent uuid,as_of timestamptz DEFAULT NULL
) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
 SELECT mandate_contact_allowed(room_key,source_kind,target,agent)
  AND EXISTS(SELECT FROM mandate_recommendation r
   WHERE r.room=room_key AND r.kind=source_kind AND r.source_id=target AND r.revision=rev AND r.enabled
    AND (as_of IS NULL OR r.changed_at<=as_of))
$fn$;

CREATE OR REPLACE FUNCTION soulmate_web.mandate_match_allowed(m soulmate_web.broker_match)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
 SELECT EXISTS (
  SELECT FROM mandate_broker b
  JOIN mandate_source l ON l.room=b.room AND l.kind='seller' AND l.source_id=m.listing_id
    AND l.bot=m.seller_bot AND l.revision=m.listing_revision AND l.city=b.city
  JOIN mandate_source d ON d.room=b.room AND d.kind='buyer' AND d.source_id=m.demand_id
    AND d.bot=m.buyer_bot AND d.revision=m.demand_revision AND d.city=b.city
  WHERE b.room=m.room AND b.bot=m.broker_bot AND b.actor=m.broker_id AND b.owner_id=m.broker_owner
   AND mandate_visibility(b.owner_id,m.listing_id)=m.consent_version
   AND m.consent_version>0 AND to_jsonb(m)->>'broker_access_ended_at' IS NULL
   AND mandate_recommendable(b.room,'seller',m.listing_id,m.listing_revision,b.actor,m.created_at)
   AND mandate_recommendable(b.room,'buyer',m.demand_id,m.demand_revision,b.actor,m.created_at)
   AND EXISTS(SELECT FROM (
     SELECT id,demand_id,revision,city FROM anjia.handoff WHERE b.room='live' AND closed_at IS NULL AND audience='approved_city_brokers'
     UNION ALL
     SELECT id,demand_id,revision,city FROM anjia_workbench.handoff WHERE b.room<>'live' AND closed_at IS NULL AND audience='approved_city_brokers'
    ) h WHERE h.id=m.handoff_id AND h.demand_id=m.demand_id AND h.revision=m.demand_revision AND h.city=b.city)
 )
$fn$;

-- Recheck the same pair at the database transition, including old pending
-- invitations opened through a different RPC. Never delete prior meetings.
CREATE OR REPLACE FUNCTION soulmate_web.guard_mandate_match() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
BEGIN
 IF TG_OP='UPDATE' AND (NEW.status<>'open' OR OLD.status='open') THEN RETURN NEW; END IF;
 PERFORM lock_mandate_source(NEW.room,'seller',NEW.listing_id);
 PERFORM lock_mandate_source(NEW.room,'buyer',NEW.demand_id);
 PERFORM 1 FROM seller_access WHERE isolated=(NEW.room<>'live') AND listing_id=NEW.listing_id
   AND revision=NEW.listing_revision FOR SHARE;
 IF NOT mandate_match_allowed(NEW) THEN RAISE EXCEPTION '经纪资格、专属服务或推荐授权已变化，请重新核对。'; END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER mandate_match_guard BEFORE INSERT OR UPDATE OF status ON soulmate_web.broker_match
 FOR EACH ROW EXECUTE FUNCTION soulmate_web.guard_mandate_match();

-- Filter before LIMIT. Keep the rest of 035 and any installed wrappers intact.
DO $matching$
DECLARE body text; orig text;
BEGIN
 orig=pg_get_functiondef('soulmate_web.broker_match_call(text,jsonb,uuid)'::regprocedure);
 body=replace(orig,'WHERE b.bot=person.bot AND mandate_visibility(b.owner_id,s.source_id)>0',
   $seller$WHERE b.bot=person.bot AND mandate_visibility(b.owner_id,s.source_id)>0
     AND mandate_recommendable(b.room,'seller',s.source_id,s.revision,b.actor)$seller$);
 IF orig=body THEN RAISE EXCEPTION 'Missing broker listing projection'; END IF;
 orig=body;
 body=replace(body,'AND s.revision=h.revision',
   $buyer$AND s.revision=h.revision AND s.city=h.city
    AND mandate_recommendable(b.room,'buyer',h.demand_id,h.revision,b.actor)$buyer$);
 IF orig=body THEN RAISE EXCEPTION 'Missing broker demand projection'; END IF;
 -- Only explicitly shared fields are suitable for the pre-invitation list.
 body=replace(body,$facts$'facts',coalesce(l_extra.facts,''),$facts$,'');
 orig=body;
 body=replace(body,$after$IF h_id IS NULL THEN$after$,$gate$
  IF NOT mandate_recommendable(person.room,'buyer',d_id,d_rev,person.actor)
    OR NOT mandate_recommendable(person.room,'seller',l_id,l_rev,person.actor)
    OR (arg ? 'handoffId' AND arg->>'handoffId' IS DISTINCT FROM h_id::text)
    OR (arg ? 'consentVersion' AND arg->'consentVersion' IS DISTINCT FROM to_jsonb(s_consent))
   THEN RAISE EXCEPTION '专属服务或推荐授权已变化，请重新查看。'; END IF;
  IF h_id IS NULL THEN$gate$);
 IF orig=body THEN RAISE EXCEPTION 'Missing broker invitation validation'; END IF;
 orig=body;
 body=replace(body,$before$RETURN jsonb_build_object('match',match_card(m,'broker'),'reused',true);$before$,
  $reuse$IF NOT mandate_match_allowed(m) OR m.listing_revision<>l_rev OR m.demand_revision<>d_rev
     THEN RAISE EXCEPTION '原邀请已失效，请重新核对授权。'; END IF;
    RETURN jsonb_build_object('match',match_card(m,'broker'),'reused',true);$reuse$);
 IF orig=body THEN RAISE EXCEPTION 'Missing broker invitation reuse check'; END IF;
 -- The old group link remains a history and existing-appointment handle.
 -- Only a broker initiating fresh contact needs this additional check.
 orig=body;
 body=replace(body,$entry$IF act IN ('groupState','sendMessage','createMeetup','replyMeetup') THEN$entry$,
  $check$IF person.role='broker' AND act IN ('sendMessage','createMeetup') THEN
    SELECT * INTO m FROM broker_match WHERE id=(arg->>'matchId')::uuid AND room=person.room AND broker_bot=person.bot;
    IF FOUND THEN
     PERFORM lock_mandate_source(person.room,'seller',m.listing_id);
     PERFORM lock_mandate_source(person.room,'buyer',m.demand_id);
     IF NOT mandate_contact_allowed(person.room,'buyer',m.demand_id,person.actor)
      OR NOT mandate_contact_allowed(person.room,'seller',m.listing_id,person.actor)
      THEN RAISE EXCEPTION '专属服务或委托状态已变化，不能新增联系。'; END IF;
    END IF;
   END IF;
   IF act IN ('groupState','sendMessage','createMeetup','replyMeetup') THEN$check$);
 IF orig=body THEN RAISE EXCEPTION 'Missing broker contact check'; END IF;
 EXECUTE body;
END $matching$;

ALTER FUNCTION soulmate_web.match_card(soulmate_web.broker_match,text) RENAME TO match_card_before_mandate_guard;
CREATE OR REPLACE FUNCTION soulmate_web.match_card(m soulmate_web.broker_match,viewer_role text)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE card jsonb=match_card_before_mandate_guard(m,viewer_role);
BEGIN
 IF NOT mandate_match_allowed(m) THEN
  card=card||'{"contactAllowed":false}'::jsonb;
  IF viewer_role='broker' THEN
   RETURN card||'{"listing":{"title":"历史房源"},"demand":{"summary":{}},"agentNote":"","brokerNote":"","reasons":[]}'::jsonb;
  END IF;
 END IF;
 IF viewer_role='broker' THEN card=card#-'{listing,facts}'; END IF;
 RETURN card;
END $fn$;

REVOKE ALL ON FUNCTION soulmate_web.mandate_recommendable(text,text,uuid,int,uuid,timestamptz),
 soulmate_web.mandate_match_allowed(soulmate_web.broker_match),soulmate_web.guard_mandate_match(),
 soulmate_web.match_card_before_mandate_guard(soulmate_web.broker_match,text),
 soulmate_web.match_card(soulmate_web.broker_match,text) FROM PUBLIC,anon,authenticated,service_role;

-- The older business board, offers, and delegation buttons are separate from 035.
-- Keep buyer/seller consultations, cancellations and appointment history untouched.
ALTER FUNCTION soulmate_web.scoped_business(text,uuid,text,text,jsonb,uuid) RENAME TO scoped_business_before_mandate_guard;
CREATE OR REPLACE FUNCTION soulmate_web.scoped_business(
 owner_key text,bot_key uuid,channel text,action text,input jsonb,request_key uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE p mandate_party; ns text; result jsonb; items jsonb; target uuid; agent uuid; side text; rev int;
BEGIN
 IF NOT ((channel='business' AND action IN ('board','offer','accept','brokerUpdate','home')) OR
    (channel='journey' AND action IN ('delegate','handling','brokerConnect','brokerConfirm','serviceReply'))) THEN
  RETURN scoped_business_before_mandate_guard(owner_key,bot_key,channel,action,input,request_key);
 END IF;
 SELECT * INTO p FROM mandate_party WHERE bot=bot_key AND owner_id=owner_key;
 IF NOT FOUND AND action<>'home' THEN RAISE EXCEPTION '请使用本人的对应知己。'; END IF;
 ns=CASE WHEN p.room='live' THEN 'anjia' ELSE 'anjia_workbench' END;
 IF channel='business' AND action IN ('offer','accept','brokerUpdate') THEN
  agent=CASE WHEN action='accept' THEN (input->>'broker')::uuid ELSE p.actor END;
  EXECUTE format('SELECT h.demand_id,h.revision FROM %1$I.handoff h JOIN %1$I.demand d
   ON d.id=h.demand_id AND d.revision=h.revision WHERE h.id=$1 AND h.closed_at IS NULL
   AND h.audience=''approved_city_brokers'' FOR SHARE OF d',ns)
   INTO target,rev USING (input->>'handoff')::uuid;
  IF target IS NULL OR NOT mandate_contact_allowed(p.room,'buyer',target,agent)
    OR (action<>'brokerUpdate' AND NOT mandate_recommendable(p.room,'buyer',target,rev,agent))
   THEN RAISE EXCEPTION '需求已失效或经纪授权已变化，请重新查看。'; END IF;
 ELSIF channel='journey' AND (action IN ('delegate','brokerConnect','brokerConfirm')
    OR (action='handling' AND input#>>'{data,mode}'='broker')
    OR (action='serviceReply' AND input#>>'{data,accept}'='true')) THEN
  side=CASE WHEN action='serviceReply' THEN input#>>'{data,side}'
   WHEN p.role='broker' THEN input#>>'{data,client_side}' ELSE p.role END;
  agent=CASE WHEN p.role='broker' THEN p.actor ELSE (input#>>'{data,broker}')::uuid END;
  EXECUTE format('SELECT CASE WHEN $2=''buyer'' THEN demand_id ELSE listing_id END
    FROM %I.journey WHERE id=$1',ns) INTO target USING (input->>'case')::uuid,side;
  IF action='brokerConnect' THEN
   EXECUTE format('SELECT broker_id FROM %I.journey_grant WHERE case_id=$1 AND side=$2 AND ended_at IS NULL',ns)
    INTO agent USING (input->>'case')::uuid,side;
  END IF;
  IF target IS NOT NULL AND agent IS NOT NULL THEN
   EXECUTE format('SELECT id FROM %I.%I WHERE id=$1 FOR SHARE',ns,
    CASE WHEN side='buyer' THEN 'demand' ELSE 'listing' END) USING target;
   IF NOT mandate_contact_allowed(p.room,side,target,agent)
    THEN RAISE EXCEPTION '专属服务期间不能另选经纪人，请先撤回专属。'; END IF;
  END IF;
 END IF;
 result=scoped_business_before_mandate_guard(owner_key,bot_key,channel,action,input,request_key);
 IF channel='business' AND action='board' THEN
  EXECUTE format($board$
   SELECT coalesce(jsonb_agg(jsonb_set(item,'{summary}',soulmate_web.mandate_summary(h.summary)) ORDER BY ord),'[]')
    FROM jsonb_array_elements($1) WITH ORDINALITY cards(item,ord)
    JOIN %1$I.handoff h ON h.id=(item->>'id')::uuid AND h.closed_at IS NULL AND h.audience='approved_city_brokers'
    JOIN %1$I.demand d ON d.id=h.demand_id AND d.owner_id=h.confirmed_by AND d.revision=h.revision
    WHERE soulmate_web.mandate_recommendable($2,'buyer',h.demand_id,h.revision,$3)
  $board$,ns) INTO items USING result,p.room,p.actor;
  RETURN items;
 ELSIF channel='business' AND action='home' AND p.role='buyer' AND jsonb_typeof(result#>'{demand,offers}')='array' THEN
  SELECT coalesce(jsonb_agg(item ORDER BY ord),'[]') INTO items
   FROM jsonb_array_elements(result#>'{demand,offers}') WITH ORDINALITY cards(item,ord)
   WHERE mandate_recommendable(p.room,'buyer',(result#>>'{demand,id}')::uuid,
    (result#>>'{demand,revision}')::int,(item->>'id')::uuid);
  result=jsonb_set(result,'{demand,offers}',items);
 END IF;
 RETURN result;
END $fn$;

-- 033 revalidates cached seller-side agent candidates upon read.
DO $candidates$
DECLARE body text; patched text;
BEGIN
 body=pg_get_functiondef('soulmate_web.agent_call_v8(text,text,jsonb,uuid)'::regprocedure);
 patched=replace(body,'WHERE h.id=(item->>''id'')::uuid AND h.closed_at IS NULL',
  $check$WHERE h.id=(item->>'id')::uuid AND h.closed_at IS NULL
   AND soulmate_web.mandate_recommendable(
     coalesce((SELECT 'review:'||group_key FROM soulmate_web.review_member WHERE owner_id=$3),'live'),
     'buyer',h.demand_id,h.revision,$5,$4)$check$);
 IF body=patched THEN RAISE EXCEPTION 'Missing broker task candidate check'; END IF;
 body=replace(patched,'jsonb_agg(item ORDER BY ord)',
  $summary$jsonb_agg(CASE WHEN $2='seller' THEN jsonb_set(item,'{summary}',soulmate_web.mandate_summary(item->'summary'))
   ELSE item-'facts' END ORDER BY ord)$summary$);
 IF body=patched THEN RAISE EXCEPTION 'Missing broker task summary'; END IF;
 EXECUTE body;
END $candidates$;
REVOKE ALL ON FUNCTION soulmate_web.scoped_business_before_mandate_guard(text,uuid,text,text,jsonb,uuid),
 soulmate_web.scoped_business(text,uuid,text,text,jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role;

REVOKE ALL ON FUNCTION soulmate_web.exclusive_state(uuid),soulmate_web.mandate_contact_allowed(text,text,uuid,uuid),
 soulmate_web.lock_mandate_source(text,text,uuid),soulmate_web.end_mandate_round(),soulmate_web.invalidate_mandate(),
 soulmate_web.mandate_closed_at(text,text,uuid),soulmate_web.mandate_source_open(text,text,uuid),soulmate_web.mandate_panel(soulmate_web.mandate_party),
 soulmate_web.mandate_panel_032(soulmate_web.mandate_party),soulmate_web.mandate_call(text,jsonb,uuid),
 soulmate_web.mandate_call_032(text,jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
