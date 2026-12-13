BEGIN;
-- Classification is maintained separately from imported files. A changed file
-- loses its previous classification. No customer or catalogue data in migrations.
CREATE TABLE soulmate_web.media_review (
 link_key text PRIMARY KEY, digest text NOT NULL, category text NOT NULL,
 label text NOT NULL, note text NOT NULL DEFAULT '', priority integer NOT NULL
);
ALTER TABLE soulmate_web.media_review ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON soulmate_web.media_review FROM PUBLIC,anon,authenticated;
CREATE VIEW soulmate_web.card_media AS
 SELECT ml.key,ml.sha256,ml.project_key,ml.item_key,ml.source_url,
   coalesce(r.category,ml.kind) AS kind,coalesce(r.label,'') AS caption,
   r.note,coalesce(r.priority,1000+ml.position) AS position
 FROM anjia_catalog.media_link ml JOIN anjia_catalog.batch batch ON batch.key=ml.batch_key AND batch.active
 LEFT JOIN soulmate_web.media_review r ON r.link_key=ml.key AND r.digest=ml.sha256
 WHERE (r.priority>0 OR (r.priority IS NULL AND ml.kind IN ('floorplan','showroom','interior','exterior')))
   AND NOT EXISTS (SELECT FROM soulmate_web.media_review blocked JOIN anjia_catalog.media_link b ON b.key=blocked.link_key
       WHERE blocked.priority<0 AND b.project_key=ml.project_key);
REVOKE ALL ON soulmate_web.card_media FROM PUBLIC,anon,authenticated;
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
 -- Keep the same cover and ordering on chat, search, paging and details.
 body=replace(body,'FROM media_link ml JOIN media m','FROM soulmate_web.card_media ml JOIN media m');
 body=replace(body,'ml.caption,ml.position','ml.caption,ml.note,ml.position');
 body=replace(body,'FROM eligible ORDER BY distance_price', $order$
   ,CASE WHEN max_price IS NULL AND wanted_rooms IS NULL AND NOT arg ?| ARRAY['target_price_wan','target_area_sqm','min_area_sqm','max_area_sqm']
       THEN (SELECT min(v.position) FROM soulmate_web.card_media v WHERE v.project_key=eligible.project_key AND (v.item_key IS NULL OR v.item_key=eligible.key)) END AS photo_rank
   FROM eligible ORDER BY photo_rank NULLS LAST,distance_price$order$);
 body=replace(body,'ORDER BY x.distance_price','ORDER BY x.photo_rank NULLS LAST,x.distance_price');
 body=replace(body,'to_jsonb(x)-''distance_price''','to_jsonb(x)-''photo_rank''-''distance_price''');
 IF strpos(body,'ml.note')=0 OR strpos(body,'AS photo_rank')=0 THEN RAISE EXCEPTION 'Unexpected media query'; END IF;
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
 ), followup AS (
  SELECT r.message_id,s.result->>'key' AS item_key,s.result->>'view' AS category
  FROM agent_job j JOIN run r ON r.id=j.id JOIN tool_step s ON s.job_id=j.id AND s.tool_name='read_property'
  WHERE j.assistant_id=bot AND j.status='completed' AND j.source='chat'
   AND j.created_at>(SELECT created_at FROM agent_job WHERE id=(SELECT id FROM recent))
  ORDER BY j.created_at DESC,s.created_at DESC LIMIT 1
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
   i.attributes->>'station' AS station,photo.images->0->>'file_id' AS cover_file_id,photo.images->0->>'kind' AS cover_kind,
   photo.images AS media, CASE WHEN f.item_key=i.key THEN f.message_id END AS focus_id,
   CASE WHEN f.item_key=i.key THEN f.category END AS focus_kind
  FROM choices c JOIN anjia_catalog.item i ON i.key=c.item_key AND i.status<>'withdrawn'
  JOIN anjia_catalog.batch b ON b.key=i.batch_key AND b.active
  LEFT JOIN followup f ON f.item_key=i.key
  LEFT JOIN LATERAL (
   SELECT jsonb_agg(img) AS images FROM (
   SELECT m.file_id,l.kind,l.caption,l.note FROM soulmate_web.card_media l JOIN anjia_catalog.media m ON m.sha256=l.sha256
   WHERE l.project_key=i.project_key AND (l.item_key=i.key OR l.item_key IS NULL)
   ORDER BY l.item_key IS NULL,l.position,l.key LIMIT 32) img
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
COMMIT;
