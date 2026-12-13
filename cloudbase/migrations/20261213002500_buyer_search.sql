BEGIN;
SELECT pg_advisory_xact_lock(hashtextextended('soulmate-web-migrations',0));
CREATE SCHEMA IF NOT EXISTS soulmate_web;
CREATE TABLE IF NOT EXISTS soulmate_web.migration(name text PRIMARY KEY,sha256 text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE soulmate_web.migration ENABLE ROW LEVEL SECURITY;
DO $soulmate_deploy$ BEGIN
 IF EXISTS(SELECT 1 FROM soulmate_web.migration WHERE name='025_buyer_search.sql') THEN
  IF NOT EXISTS(SELECT 1 FROM soulmate_web.migration WHERE name='025_buyer_search.sql' AND sha256='0f86e4868d3b4730eba8fa62122622d8fcc6efbf90eedc249da4e39cb86a0306') THEN RAISE EXCEPTION 'Applied migration differs from source'; END IF;
  RETURN;
 END IF;
 
-- Read the last attempted search for retries and empty result sets.
-- No new writes, no media or free-form tool arguments exposed.
DO $change$
DECLARE body text; ns text;
BEGIN
 body=pg_get_functiondef('soulmate_web.snapshot(text,uuid)'::regprocedure);
 body=replace(body,'''propertyCards'',CASE', $snapshot$
   'lastSearch',CASE WHEN a.role='buyer' THEN (
     SELECT s.result->'search'||jsonb_build_object('messageId',r.message_id)
     FROM soulmate_web.agent_job j JOIN soulmate_web.run r ON r.id=j.id
     JOIN soulmate_web.tool_step s ON s.job_id=j.id
     WHERE j.assistant_id=a.id AND j.source='chat' AND j.status='completed'
       AND s.tool_name='find_properties' AND s.status IN ('completed','failed') AND s.result ? 'search'
     ORDER BY j.created_at DESC,s.created_at DESC,s.execution_id DESC LIMIT 1
   ) END,'propertyCards',CASE$snapshot$);
 IF strpos(body,'''lastSearch''')=0 THEN RAISE EXCEPTION 'Missing card snapshot'; END IF;
 EXECUTE body;

 -- Keep demand identity, authorization and revision checks, then discard only
 -- the implicit profile fallback for a fully resolved per-turn filter.
 body=pg_get_functiondef('anjia_catalog.anjia_catalog_read(text,text,text,jsonb,text)'::regprocedure);
 body=replace(body,'district_name=coalesce(', $resolved$
   IF arg->>'_resolved'='true' THEN f='{}'; END IF;
   district_name=coalesce($resolved$);
 body=replace(body,'AND (district_name IS NULL OR', $scope$
   AND (NOT arg ? 'districts' OR (arg->'districts') ? regexp_replace(i.district,E'\u533a$',''))
   AND (district_name IS NULL OR$scope$);
 -- A project starting below the budget can still have dearer units. With no
 -- documented upper price, show it separately as unverified, never as a hit.
 body=replace(body,'AND (max_price IS NULL OR i.price_min_wan<=max_price)', $price$
   AND (NOT arg ? 'min_price_wan' OR (i.price_min_wan IS NOT NULL AND coalesce(i.price_max_wan,i.price_min_wan)>=(arg->>'min_price_wan')::numeric))
   AND (max_price IS NULL OR i.price_min_wan<=max_price)$price$);
 body=replace(body,'AND (max_price IS NULL OR i.price_min_wan IS NULL OR', $possible$
   AND (NOT arg ? 'min_price_wan' OR coalesce(i.price_max_wan,i.price_min_wan)>=(arg->>'min_price_wan')::numeric
        OR i.price_min_wan IS NULL OR (i.kind='new_home_product' AND i.price_max_wan IS NULL))
   AND (max_price IS NULL OR i.price_min_wan IS NULL OR$possible$);
 body=replace(body,'OR (max_price IS NOT NULL AND i.price_min_wan IS NULL)', $unknown$
   OR (max_price IS NOT NULL AND i.price_min_wan IS NULL)
   OR (arg ? 'min_price_wan' AND (i.price_min_wan IS NULL OR
      (i.kind='new_home_product' AND i.price_max_wan IS NULL AND i.price_min_wan<(arg->>'min_price_wan')::numeric)))$unknown$);
 body=replace(body,'i.bedrooms=wanted_rooms', $rooms$(i.bedrooms=wanted_rooms OR (arg->'room_options') @> to_jsonb(i.bedrooms))$rooms$);
 body=replace(body,'soulmate_web.unit_match(i.key,wanted_rooms,arg)', $units$EXISTS(
   SELECT FROM jsonb_array_elements_text(coalesce(arg->'room_options',jsonb_build_array(wanted_rooms))) v
   WHERE soulmate_web.unit_match(i.key,v::int,arg))$units$);
 body=replace(body,'(u->>''rooms'')::int=wanted_rooms','(u->>''rooms'')::int=wanted_rooms OR (arg->''room_options'') @> (u->''rooms'')');
 IF strpos(body,'_resolved')=0 OR strpos(body,'room_options')=0 OR strpos(body,'min_price_wan')=0 THEN RAISE EXCEPTION 'Missing catalogue filters'; END IF;
 EXECUTE body;

 FOREACH ns IN ARRAY ARRAY['anjia','anjia_workbench'] LOOP
  IF to_regprocedure(ns||'.read_business(uuid,text,jsonb)') IS NULL THEN CONTINUE; END IF;
  body=pg_get_functiondef((ns||'.read_business(uuid,text,jsonb)')::regprocedure);
  body=replace(body,'AND (CASE WHEN arg ? ''_match'' THEN', $match$
    AND (arg#>>'{_match,kind}' IS DISTINCT FROM 'new_home_product')
    AND (arg#>'{_match,districts}' IS NULL OR (arg#>'{_match,districts}') ? regexp_replace(area,E'\u533a$',''))
    AND (arg#>>'{_match,min_price_wan}' IS NULL OR price_wan>=(arg#>>'{_match,min_price_wan}')::numeric)
    AND (CASE WHEN arg ? '_match' THEN$match$);
  body=replace(body,'CASE WHEN f->>''rooms''=', $layout$
    CASE WHEN arg#>'{_match,room_options}' IS NOT NULL THEN
     EXISTS(SELECT FROM jsonb_array_elements_text(arg#>'{_match,room_options}') v
        WHERE v=translate(left(rooms,1),E'\u4e00\u4e8c\u4e24\u4e09\u56db\u4e94\u516d\u4e03\u516b\u4e5d','1223456789'))
     WHEN NOT (arg->'_match' ? '_resolved') AND f->>'rooms'=$layout$);
  IF strpos(body,'room_options')=0 OR strpos(body,'min_price_wan')=0 THEN RAISE EXCEPTION 'Missing listing filters'; END IF;
  EXECUTE body;
 END LOOP;
END $change$;

 INSERT INTO soulmate_web.migration(name,sha256) VALUES('025_buyer_search.sql','0f86e4868d3b4730eba8fa62122622d8fcc6efbf90eedc249da4e39cb86a0306');
END $soulmate_deploy$;
COMMIT;
