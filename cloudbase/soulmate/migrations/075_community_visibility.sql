BEGIN;

-- Active exclusivity hides the underlying offer from new contacts. Its owner
-- and the assigned broker still use the original grant and can end it.
CREATE FUNCTION soulmate_web.exclusive_hidden(kind_key text, source_key uuid, viewer uuid DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
 SELECT EXISTS(SELECT FROM mandate m JOIN mandate_exclusive e ON e.mandate_id=m.id
  WHERE m.source_id=source_key AND m.kind=kind_key AND m.revoked_at IS NULL AND m.invalid_reason IS NULL
    AND m.broker_id IS DISTINCT FROM viewer AND e.started_at<=statement_timestamp()
    AND e.ended_at IS NULL AND e.expires_at>statement_timestamp() AND mandate_source_open(m.room,m.kind,m.source_id))
$fn$;

CREATE TABLE soulmate_web.contact_deadline(
 room text NOT NULL, kind text NOT NULL CHECK(kind IN ('buyer','seller')), source_id uuid NOT NULL,
 revision integer NOT NULL, recipient uuid NOT NULL, request_id uuid NOT NULL, due_at timestamptz NOT NULL,
 answered_at timestamptz, resolved boolean NOT NULL DEFAULT false,
 PRIMARY KEY(room,kind,request_id)
);
CREATE INDEX contact_due ON soulmate_web.contact_deadline(room,due_at) WHERE NOT resolved AND answered_at IS NULL;
CREATE INDEX contact_source ON soulmate_web.contact_deadline(room,kind,source_id,revision) WHERE NOT resolved;
ALTER TABLE soulmate_web.contact_deadline ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON soulmate_web.contact_deadline FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION soulmate_web.record_contact(room_key text, k text, source_key uuid, rev int, person uuid,
 req uuid, asked timestamptz, answered boolean) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
BEGIN
 IF answered THEN
  UPDATE contact_deadline SET answered_at=now() WHERE room=room_key AND kind=k
   AND request_id=req AND answered_at IS NULL AND NOT resolved;
 ELSE
  INSERT INTO contact_deadline(room,kind,source_id,revision,recipient,request_id,due_at)
   VALUES(room_key,k,source_key,rev,person,req,asked+interval '48 hours') ON CONFLICT DO NOTHING;
 END IF;
END $fn$;

CREATE FUNCTION soulmate_web.contact_change() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE direct boolean:=TG_TABLE_NAME='direct_connect'; sender text:=to_jsonb(NEW)->>'initiated_by';
BEGIN
 IF TG_OP='INSERT' AND direct AND (exclusive_hidden('seller',NEW.listing_id) OR exclusive_hidden('buyer',NEW.demand_id))
  THEN RAISE EXCEPTION '专属服务期间暂不接受新直连。'; END IF;
 IF TG_OP='INSERT' OR NEW.seller_intent OR NEW.seller_decision IN ('agreed','declined') THEN
  IF NOT direct OR sender='buyer' THEN
   PERFORM record_contact(NEW.room,'seller',NEW.listing_id,NEW.listing_revision,NEW.seller_id,NEW.id,NEW.created_at,TG_OP='UPDATE');
  END IF;
 END IF;
 IF TG_OP='INSERT' OR NEW.buyer_intent OR NEW.buyer_decision IN ('agreed','declined') THEN
  IF NOT direct OR sender='seller' THEN
   PERFORM record_contact(NEW.room,'buyer',NEW.demand_id,NEW.demand_revision,NEW.buyer_id,NEW.id,NEW.created_at,TG_OP='UPDATE');
  END IF;
 END IF;
 IF TG_OP='UPDATE' AND NEW.status IN ('closed','declined','open') THEN
  UPDATE contact_deadline SET resolved=true WHERE request_id=NEW.id AND room=NEW.room AND answered_at IS NULL;
 END IF;
 RETURN NEW;
END $fn$;

CREATE TRIGGER direct_reply AFTER INSERT OR UPDATE ON soulmate_web.direct_connect
 FOR EACH ROW EXECUTE FUNCTION soulmate_web.contact_change();
CREATE TRIGGER broker_reply AFTER INSERT OR UPDATE ON soulmate_web.broker_match
 FOR EACH ROW EXECUTE FUNCTION soulmate_web.contact_change();

CREATE FUNCTION soulmate_web.inquiry_change() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE person uuid; room_key text:='live';
BEGIN
 IF TG_OP='INSERT' AND exclusive_hidden('seller',NEW.listing_id) THEN
  RAISE EXCEPTION '专属服务期间暂不接受新咨询。'; END IF;
 EXECUTE format('SELECT seller_id FROM %I.listing WHERE id=$1',TG_TABLE_SCHEMA) INTO person USING NEW.listing_id;
 IF TG_TABLE_SCHEMA='anjia_workbench' THEN
  SELECT 'review:'||group_key INTO room_key FROM review_member WHERE owner_id=owner_for_actor(TG_TABLE_SCHEMA,person);
  IF room_key IS NULL THEN RETURN NEW; END IF;
 END IF;
 IF TG_OP='INSERT' OR NEW.answer IS NOT NULL THEN
  PERFORM record_contact(room_key,'seller',NEW.listing_id,NEW.listing_revision,person,NEW.id,NEW.asked_at,TG_OP='UPDATE');
 END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER inquiry_reply AFTER INSERT OR UPDATE OF answer ON anjia.inquiry
 FOR EACH ROW EXECUTE FUNCTION soulmate_web.inquiry_change();
CREATE TRIGGER inquiry_reply AFTER INSERT OR UPDATE OF answer ON anjia_workbench.inquiry
 FOR EACH ROW EXECUTE FUNCTION soulmate_web.inquiry_change();

-- Recheck under lock before closing. A concurrent reply resets the count.
CREATE FUNCTION soulmate_web.close_unanswered(room_key text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE item record; ns text:=CASE WHEN room_key='live' THEN 'anjia' ELSE 'anjia_workbench' END;
 owner_key text; changed int;
BEGIN
 FOR item IN
  SELECT room,kind,source_id,revision,recipient FROM contact_deadline
   WHERE room=room_key AND NOT resolved AND due_at<now() AND answered_at IS NULL
   GROUP BY room,kind,source_id,revision,recipient
   HAVING count(*)>=3
   ORDER BY source_id,revision
 LOOP
  PERFORM 1 FROM contact_deadline WHERE room=room_key AND kind=item.kind AND source_id=item.source_id
   AND revision=item.revision AND NOT resolved ORDER BY request_id FOR UPDATE;
  IF NOT (SELECT count(*) FILTER(WHERE answered_at IS NULL AND due_at<now())>=3
    AND (array_agg(due_at ORDER BY due_at DESC) FILTER(WHERE answered_at IS NULL AND due_at<now()))[3]
      > coalesce(max(answered_at),'-infinity'::timestamptz)
    FROM contact_deadline WHERE room=room_key AND kind=item.kind AND source_id=item.source_id
     AND revision=item.revision AND NOT resolved) THEN CONTINUE; END IF;
  UPDATE contact_deadline SET resolved=true WHERE room=room_key AND kind=item.kind AND source_id=item.source_id
   AND revision=item.revision AND NOT resolved;
  IF item.kind='seller' THEN
   EXECUTE format($q$UPDATE %I.listing SET status='withdrawn',revision=revision+1,updated_at=now()
     WHERE id=$1 AND revision=$2 AND seller_id=$3 AND status='published'$q$,ns)
     USING item.source_id,item.revision,item.recipient;
   GET DIAGNOSTICS changed=ROW_COUNT;
   IF changed=0 THEN CONTINUE; END IF;
  ELSE
   EXECUTE format('SELECT count(*) FROM %I.demand WHERE id=$1 AND revision=$2 AND owner_id=$3',ns)
     INTO changed USING item.source_id,item.revision,item.recipient;
   IF changed=0 THEN CONTINUE; END IF;
   UPDATE buyer_seller_share SET seller_visible=false,changed_at=now() WHERE room=room_key
    AND demand_id=item.source_id AND revision=item.revision;
   EXECUTE format('UPDATE %I.handoff SET closed_at=now() WHERE demand_id=$1 AND revision=$2 AND closed_at IS NULL',ns)
    USING item.source_id,item.revision;
  END IF;
  UPDATE mandate_recommendation SET enabled=false,version=version+1,changed_at=now()
    WHERE room=room_key AND kind=item.kind AND source_id=item.source_id AND revision=item.revision AND enabled;
  UPDATE mandate SET revoked_at=now() WHERE room=room_key AND kind=item.kind AND source_id=item.source_id
    AND revision=item.revision AND revoked_at IS NULL;
  UPDATE direct_connect SET status='closed',updated_at=now() WHERE room=room_key AND status='pending' AND
    CASE WHEN item.kind='seller' THEN listing_id=item.source_id AND listing_revision=item.revision
      ELSE demand_id=item.source_id AND demand_revision=item.revision END;
  UPDATE broker_match SET status='closed',updated_at=now() WHERE room=room_key AND status='invited' AND
    CASE WHEN item.kind='seller' THEN listing_id=item.source_id AND listing_revision=item.revision
      ELSE demand_id=item.source_id AND demand_revision=item.revision END;
  EXECUTE format($q$INSERT INTO %I.system_message(account_id,category,severity,title,body,event_code)
    VALUES($1,'charter','warning','已关闭一条发布信息','连续 3 个独立请求超过 48 小时未回复。仅关闭对应信息，私人资料仍保留。','unanswered_closed')$q$,ns)
    USING item.recipient;
  owner_key:=owner_for_actor(ns,item.recipient);
  IF owner_key IS NOT NULL THEN PERFORM signal(owner_key); END IF;
 END LOOP;
END $fn$;

DO $visibility$
DECLARE body text; ns text;
BEGIN
 body:=pg_get_functiondef('soulmate_web.direct_before_046(text,jsonb,uuid)'::regprocedure);
 IF strpos(body,'seller_id<>person.actor')=0 OR strpos(body,'bs.seller_visible AND')=0 THEN RAISE EXCEPTION 'Direct discovery changed'; END IF;
 body:=replace(body,'seller_id<>person.actor',$q$seller_id<>person.actor AND NOT exclusive_hidden('seller',id)$q$);
 EXECUTE replace(body,'bs.seller_visible AND',$q$bs.seller_visible AND NOT exclusive_hidden('buyer',bs.demand_id) AND$q$);
 body:=pg_get_functiondef('soulmate_web.agent_call_v8(text,text,jsonb,uuid)'::regprocedure);
 EXECUTE replace(body,$q$FROM %I.listing WHERE status=''published''$q$,
   $q$FROM %I.listing WHERE status=''published'' AND NOT soulmate_web.exclusive_hidden(''seller'',id)$q$);
 body:=pg_get_functiondef('soulmate_web.seller_comparables(text,boolean,uuid,jsonb)'::regprocedure);
 EXECUTE replace(body,$q$seller_id<>actor AND status='published'$q$,
   $q$seller_id<>actor AND status='published' AND NOT soulmate_web.exclusive_hidden('seller',id)$q$);
 FOREACH ns IN ARRAY ARRAY['anjia','anjia_workbench'] LOOP
  body:=pg_get_functiondef(format('%I.read_business(uuid,text,jsonb)',ns)::regprocedure);
  body:=replace(body,'seller_id<>actor AND NOT assigned',$q$seller_id<>actor AND NOT assigned AND NOT soulmate_web.exclusive_hidden('seller',id)$q$);
  EXECUTE replace(body,'h.city=city_name AND h.confirmed_by<>actor',$q$h.city=city_name AND h.confirmed_by<>actor AND NOT soulmate_web.exclusive_hidden('buyer',h.demand_id,actor)$q$);
  body:=pg_get_functiondef(format('public.%I(text,text,text,jsonb,uuid)',ns||'_journey')::regprocedure);
  body:=replace(body,'pub.seller_id<>who',$q$pub.seller_id<>who AND NOT soulmate_web.exclusive_hidden('seller',pub.id)$q$);
  EXECUTE replace(body,$q$WHERE id=(arg->>'listing')::uuid AND status='published' FOR SHARE$q$,
    $q$WHERE id=(arg->>'listing')::uuid AND status='published' AND NOT soulmate_web.exclusive_hidden('seller',id) FOR SHARE$q$);
 END LOOP;
END $visibility$;
REVOKE ALL ON FUNCTION soulmate_web.exclusive_hidden(text,uuid,uuid),soulmate_web.close_unanswered(text),
 soulmate_web.contact_change(),soulmate_web.inquiry_change(),
 soulmate_web.record_contact(text,text,uuid,integer,uuid,uuid,timestamptz,boolean)
 FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
