BEGIN;
-- A SELECT alias must stand alone in the ORDER BY of its own query.
DO $change$
DECLARE body text=pg_get_functiondef('anjia_catalog.anjia_catalog_read(text,text,text,jsonb,text)'::regprocedure);
BEGIN
 body=replace(body,'ORDER BY (availability IS NOT NULL),photo_rank','ORDER BY availability NULLS FIRST,photo_rank');
 body=replace(body,'ORDER BY (x.availability IS NOT NULL),x.photo_rank','ORDER BY x.availability NULLS FIRST,x.photo_rank');
 IF strpos(body,'ORDER BY availability NULLS FIRST')=0 THEN RAISE EXCEPTION 'Unexpected search version'; END IF;
 EXECUTE body;
END $change$;
COMMIT;
