BEGIN;
-- Keep the link to the documented project even when there are no approved
-- photos. All existing batch, withdrawal and assistant filters still apply.
DO $change$
DECLARE body text=pg_get_functiondef('soulmate_web.property_history(uuid)'::regprocedure);
BEGIN
 IF strpos(body,'photos WHERE photos.images IS NOT NULL')=0 THEN RAISE EXCEPTION 'Unexpected history'; END IF;
 EXECUTE replace(body,'photos WHERE photos.images IS NOT NULL','photos');
END $change$;
COMMIT;
