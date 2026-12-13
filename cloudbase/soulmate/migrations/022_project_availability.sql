BEGIN;
-- A conflicting public status is a warning, not a catalog withdrawal.
-- Keep explicitly requested projects reachable and preserve every search filter.
DO $change$
DECLARE body text;
BEGIN
 body=pg_get_functiondef('anjia_catalog.anjia_catalog_read(text,text,text,jsonb,text)'::regprocedure);
 body=replace(body,'END AS photo_rank','END AS photo_rank,
   (SELECT facts->>''供应'' FROM soulmate_web.project_guide WHERE item_key=eligible.key) AS availability');
 body=replace(body,'FROM eligible ORDER BY photo_rank','FROM eligible ORDER BY (availability IS NOT NULL),photo_rank');
 body=replace(body,'ORDER BY x.photo_rank','ORDER BY (x.availability IS NOT NULL),x.photo_rank');
 IF strpos(body,'x.availability IS NOT NULL')=0 OR strpos(body,'AS availability')=0 THEN RAISE EXCEPTION 'Unexpected catalog order'; END IF;
 EXECUTE body;
 body=pg_get_functiondef('soulmate_web.property_cards(uuid)'::regprocedure);
 body=replace(body,' AS units,',' AS units,(SELECT facts->>''供应'' FROM soulmate_web.project_guide WHERE item_key=i.key) AS availability,');
 IF strpos(body,'AS availability')=0 THEN RAISE EXCEPTION 'Unexpected card version'; END IF;
 EXECUTE body;
END $change$;
COMMIT;
