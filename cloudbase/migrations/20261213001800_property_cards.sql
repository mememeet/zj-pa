BEGIN;
SELECT pg_advisory_xact_lock(hashtextextended('soulmate-web-migrations',0));
CREATE SCHEMA IF NOT EXISTS soulmate_web;
CREATE TABLE IF NOT EXISTS soulmate_web.migration(name text PRIMARY KEY,sha256 text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE soulmate_web.migration ENABLE ROW LEVEL SECURITY;
DO $soulmate_deploy$ BEGIN
 IF EXISTS(SELECT 1 FROM soulmate_web.migration WHERE name='018_property_cards.sql') THEN
  IF NOT EXISTS(SELECT 1 FROM soulmate_web.migration WHERE name='018_property_cards.sql' AND sha256='89a3723544192929a0b1e49ebd4cfbb182bfce6a6677bc0b5d5c055be67ab269') THEN RAISE EXCEPTION 'Applied migration differs from source'; END IF;
  RETURN;
 END IF;

-- Keep exact totals and paging unchanged for existing clients. Reuse the
-- catalogue's unknown-field predicate and ordering for a separate first page.
DO $cards$
DECLARE
 body text=pg_get_functiondef('anjia_catalog.anjia_catalog_read(text,text,text,jsonb,text)'::regprocedure);
 unknown_query text; ordered_page text; secondary text;
BEGIN
 unknown_query=split_part(split_part(body,'SELECT count(*) INTO unknown_total FROM ',2),';',1);
 ordered_page=split_part(split_part(body,'), page AS (',2),';',1);
 IF unknown_query NOT LIKE '%i.bedrooms IS NULL%' OR ordered_page NOT LIKE '%distance_sqm%FROM page%' THEN
   RAISE EXCEPTION 'Unexpected catalogue search definition';
 END IF;
 secondary='WITH eligible AS (SELECT i.* FROM '||unknown_query||'), page AS ('||
   replace(replace(replace(ordered_page,'OFFSET skip','OFFSET 0'),'INTO result','INTO uncertain'),'LIMIT lim','LIMIT least(lim,12)')||';';
 body=replace(body,'unknown_total bigint;', 'unknown_total bigint; uncertain jsonb;');
 body=replace(body,'RETURN result||jsonb_build_object(''fields''',
   'IF skip=0 AND unknown_total>0 THEN '||secondary||
   ' END IF; RETURN result||jsonb_build_object(''pending'',coalesce(uncertain->''list'',''[]''::jsonb),''fields''');
 IF strpos(body,'INTO uncertain')=0 THEN RAISE EXCEPTION 'Missing candidate query'; END IF;
 EXECUTE body;
END $cards$;

-- Derive the latest visible order from the completed search within this chat.
-- Recheck withdrawal and media association. Never expose raw tool arguments,
-- historical file URLs, private observations or another assistant's choices.
CREATE FUNCTION soulmate_web.property_cards(bot uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
 WITH recent AS (
  SELECT s.result, r.message_id,j.id FROM agent_job j JOIN run r ON r.id=j.id
  JOIN tool_step s ON s.job_id=j.id AND s.tool_name='find_properties'
  WHERE j.assistant_id=bot AND j.source='chat' AND j.status='completed'
  ORDER BY j.created_at DESC,s.created_at DESC,s.execution_id DESC LIMIT 1
 ), choices AS (
  SELECT ref->>'key' AS item_key,ord,ord>jsonb_array_length(coalesce(result#>'{reference,list}','[]')) AS pending
  FROM recent CROSS JOIN LATERAL jsonb_array_elements(
    coalesce(result#>'{reference,list}','[]')||coalesce(result#>'{reference,pending}','[]')
  ) WITH ORDINALITY AS q(ref,ord)
  WHERE coalesce(result->>'ok','true')<>'false'
  ORDER BY ord LIMIT 3
 ), live AS (
  SELECT c.ord,c.pending,i.key,i.title,i.kind,i.city,i.district,i.bedrooms,i.area_min_sqm,i.area_max_sqm,
   i.price_min_wan,i.source_as_of,
   CASE WHEN i.attributes#>>'{gcj02,verified}'='true' THEN jsonb_build_object('gcj02',jsonb_build_object(
    'verified',true,'latitude',i.attributes#>'{gcj02,latitude}','longitude',i.attributes#>'{gcj02,longitude}')) END AS attributes,
   i.attributes->>'subdistrict' AS block,
   i.attributes->>'station' AS station,photo.file_id AS cover_file_id,photo.kind AS cover_kind
  FROM choices c JOIN anjia_catalog.item i ON i.key=c.item_key AND i.status<>'withdrawn'
  JOIN anjia_catalog.batch b ON b.key=i.batch_key AND b.active
  LEFT JOIN LATERAL (
   SELECT m.file_id,l.kind FROM anjia_catalog.media_link l JOIN anjia_catalog.media m ON m.sha256=l.sha256
   WHERE l.project_key=i.project_key AND (l.item_key=i.key OR l.item_key IS NULL)
   ORDER BY l.item_key IS NULL,l.position,l.key LIMIT 1
  ) photo ON true
 )
 SELECT jsonb_build_object('messageId',message_id,'applied',result->'applied','query',result->>'query',
   'items',(SELECT jsonb_agg(to_jsonb(live) ORDER BY ord) FROM live))
 FROM recent WHERE EXISTS(SELECT FROM live)
$fn$;
REVOKE ALL ON FUNCTION soulmate_web.property_cards(uuid) FROM PUBLIC;
DO $snapshot$
DECLARE body text=pg_get_functiondef('soulmate_web.snapshot(text,uuid)'::regprocedure);
BEGIN
 body=replace(body,'''business'',business,''journeys'',journeys',
   '''business'',business,''journeys'',journeys,''propertyCards'',CASE WHEN a.role=''buyer'' THEN soulmate_web.property_cards(a.id) END');
 IF strpos(body,'soulmate_web.property_cards')=0 THEN RAISE EXCEPTION 'Unexpected chat snapshot'; END IF;
 EXECUTE body;
END $snapshot$;

 INSERT INTO soulmate_web.migration(name,sha256) VALUES('018_property_cards.sql','89a3723544192929a0b1e49ebd4cfbb182bfce6a6677bc0b5d5c055be67ab269');
END $soulmate_deploy$;
COMMIT;