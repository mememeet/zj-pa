-- The district expression added in 027 prevented 043's older pattern from matching.
-- Keep that expression, and let the existing published scorer read the canonical area.
DO $upgrade$
DECLARE
 ns text;
 src text;
 old_call text;
BEGIN
 FOREACH ns IN ARRAY ARRAY['anjia','anjia_workbench'] LOOP
  IF to_regprocedure(ns||'.read_business(uuid,text,jsonb)') IS NULL THEN CONTINUE; END IF;
  src := pg_get_functiondef((ns||'.read_business(uuid,text,jsonb)')::regprocedure);
  IF strpos(src,'soulmate_web.buyer_fit_published(')>0 THEN CONTINUE; END IF;
  old_call := substring(src FROM $pattern$soulmate_web\.buyer_fit\(\s*\(arg->'_match'\)\|\|jsonb_build_object\('_district',regexp_replace\(area,[^;]+?,'published',\s*substring\(translate\(rooms,[^;]+?NULL,NULL,price_wan,price_wan\)$pattern$);
  IF old_call IS NULL OR array_length(string_to_array(src,old_call),1)<>2 THEN
   RAISE EXCEPTION 'Expected a single district-aware published score in %.read_business',ns;
  END IF;
  EXECUTE replace(src, old_call, $score$soulmate_web.buyer_fit_published(
    (arg->'_match')||jsonb_build_object('_district',regexp_replace(area,'区$','')),
    rooms,price_wan,profile)$score$);
 END LOOP;
END $upgrade$;
