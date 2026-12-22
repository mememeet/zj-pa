BEGIN;

-- The owner's receipt already advances their signal. An eligible broker also
-- needs to re-read the lead list, including when the last lead disappears.
CREATE FUNCTION soulmate_web.signal_recommendation_change() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
BEGIN
 IF TG_OP='UPDATE' AND OLD.enabled=NEW.enabled THEN RETURN NEW; END IF;
 PERFORM signal(b.owner_id)
 FROM mandate_source s
 JOIN mandate_broker b ON b.room=s.room AND b.city=s.city AND b.owner_id<>s.owner_id
 WHERE s.room=NEW.room AND s.kind=NEW.kind AND s.source_id=NEW.source_id
   AND s.revision=NEW.revision AND s.bot=NEW.principal_bot
   AND mandate_contact_allowed(s.room,s.kind,s.source_id,b.actor)
   AND CASE WHEN s.kind='seller' THEN mandate_visibility(b.owner_id,s.source_id)>0
     WHEN s.room='live' THEN EXISTS(SELECT FROM anjia.handoff h
      WHERE h.demand_id=s.source_id AND h.revision=s.revision AND h.closed_at IS NULL
        AND h.city=b.city AND h.audience='approved_city_brokers')
     ELSE EXISTS(SELECT FROM anjia_workbench.handoff h
      WHERE h.demand_id=s.source_id AND h.revision=s.revision AND h.closed_at IS NULL
        AND h.city=b.city AND h.audience='approved_city_brokers')
   END
 ORDER BY b.owner_id;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION soulmate_web.signal_recommendation_change() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER recommendation_changes AFTER INSERT OR UPDATE OF enabled ON soulmate_web.mandate_recommendation
 FOR EACH ROW EXECUTE FUNCTION soulmate_web.signal_recommendation_change();

COMMIT;
