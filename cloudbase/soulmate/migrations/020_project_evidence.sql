BEGIN;
-- Reviewed supplements stay separate from imported records. Never assign one
-- bedroom count or starting price to every layout in a development.
CREATE TABLE soulmate_web.project_guide(
 name text PRIMARY KEY, item_key text UNIQUE, aliases text[] NOT NULL,
 facts jsonb NOT NULL, units jsonb NOT NULL DEFAULT '[]', citation text NOT NULL,
 link text, CHECK(jsonb_typeof(units)='array' AND jsonb_typeof(facts)='object')
);
CREATE TABLE soulmate_web.catalog_preview(
 digest text PRIMARY KEY, file_name text NOT NULL CHECK(file_name ~ '^[a-f0-9]{64}[.]webp$'),
 bytes integer NOT NULL CHECK(bytes>0)
);
ALTER TABLE soulmate_web.project_guide ENABLE ROW LEVEL SECURITY;
ALTER TABLE soulmate_web.catalog_preview ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON soulmate_web.project_guide,soulmate_web.catalog_preview FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION soulmate_web.unit_match(k text,rooms int,filters jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $u$
 SELECT EXISTS(SELECT FROM soulmate_web.project_guide g
  CROSS JOIN LATERAL jsonb_array_elements(g.units) u WHERE g.item_key=k
  AND (u->>'rooms')::int=rooms
  AND (u->>'max')::numeric>=coalesce((filters->>'min_area_sqm')::numeric,0)
  AND (u->>'min')::numeric<=coalesce((filters->>'max_area_sqm')::numeric,100000))
$u$;
REVOKE ALL ON FUNCTION soulmate_web.unit_match(text,int,jsonb) FROM PUBLIC;
-- Previews are derived only for authorized, live originals. Original links
-- remain available for native zoom. Do not write signed links into snapshots.
CREATE VIEW soulmate_web.catalog_media_files AS
 SELECT m.sha256,m.file_id,
  CASE WHEN m.file_id LIKE 'cloud://%/property-catalog/%' AND p.bytes<m.bytes
  THEN regexp_replace(m.file_id,'[^/]+$','previews/'||p.file_name) END AS preview_file_id
 FROM anjia_catalog.media m LEFT JOIN soulmate_web.catalog_preview p ON p.digest=m.sha256;
REVOKE ALL ON soulmate_web.catalog_media_files FROM PUBLIC,anon,authenticated;

DO $migration$
DECLARE body text;
BEGIN
 body=pg_get_functiondef('anjia_catalog.anjia_catalog_read(text,text,text,jsonb,text)'::regprocedure);
 body=replace(body,'wanted_rooms IS NULL OR i.bedrooms=wanted_rooms',
 'wanted_rooms IS NULL OR (i.bedrooms IS NULL AND soulmate_web.unit_match(i.key,wanted_rooms,arg)) OR i.bedrooms=wanted_rooms');
 body=replace(body,'wanted_rooms IS NOT NULL AND i.bedrooms IS NULL)',
 'wanted_rooms IS NOT NULL AND i.bedrooms IS NULL AND NOT soulmate_web.unit_match(i.key,wanted_rooms,arg))');
 -- Rank by the nearest documented size for the selected room count.
 body=replace(body,'THEN greatest(0,area_min_sqm-', $rank$THEN coalesce((
    SELECT min(greatest(0,(u->>'min')::numeric-(arg->>'target_area_sqm')::numeric,
      (arg->>'target_area_sqm')::numeric-(u->>'max')::numeric))
    FROM soulmate_web.project_guide g CROSS JOIN LATERAL jsonb_array_elements(g.units) u
    WHERE g.item_key=eligible.key AND (wanted_rooms IS NULL OR (u->>'rooms')::int=wanted_rooms)
  ),greatest(0,area_min_sqm-$rank$);
 body=replace(body,'area_min_sqm)) END AS distance_sqm','area_min_sqm))) END AS distance_sqm');
 body=replace(body,'FROM soulmate_web.card_media ml JOIN media m','FROM soulmate_web.card_media ml JOIN soulmate_web.catalog_media_files m');
 body=replace(body,'SELECT m.file_id FROM soulmate_web.card_media','SELECT coalesce(m.preview_file_id,m.file_id) FROM soulmate_web.card_media');
 body=replace(body,'SELECT ml.key,m.file_id,','SELECT ml.key,m.file_id,m.preview_file_id,');
 body=replace(body,'SELECT i.*,p.name AS project_name',
 'SELECT i.*,(SELECT units FROM soulmate_web.project_guide WHERE item_key=i.key) AS units,p.name AS project_name');
 body=replace(body,'SELECT to_jsonb(i)||jsonb_build_object(''project''',
 'SELECT to_jsonb(i)||jsonb_build_object(''guide'',(SELECT to_jsonb(g)-''aliases''-''item_key'' FROM soulmate_web.project_guide g WHERE g.item_key=i.key),''project''');
 IF strpos(body,'preview_file_id,ml.kind')=0 OR strpos(body,'AS units')=0 OR strpos(body,'NOT soulmate_web.unit_match')=0 OR strpos(body,'''guide''')=0 THEN RAISE EXCEPTION 'Unexpected catalog version'; END IF;
 EXECUTE body;
 body=pg_get_functiondef('soulmate_web.property_cards(uuid)'::regprocedure);
 body=replace(body,'i.price_min_wan,i.source_as_of,','i.price_min_wan,i.source_as_of,(SELECT units FROM soulmate_web.project_guide WHERE item_key=i.key) AS units,');
 body=replace(body,'photo.images->0->>''file_id'' AS cover_file_id','coalesce(photo.images->0->>''preview_file_id'',photo.images->0->>''file_id'') AS cover_file_id');
 body=replace(replace(body,'SELECT m.file_id,l.kind','SELECT m.file_id,m.preview_file_id,l.kind'),'JOIN anjia_catalog.media m','JOIN soulmate_web.catalog_media_files m');
 IF strpos(body,'m.preview_file_id')=0 OR strpos(body,'AS units')=0 THEN RAISE EXCEPTION 'Unexpected card version'; END IF;
 EXECUTE body;
 body=pg_get_functiondef('soulmate_web.property_history(uuid)'::regprocedure);
 body=replace(replace(body,'SELECT m.file_id,l.kind','SELECT m.file_id,m.preview_file_id,l.kind'),'JOIN anjia_catalog.media m','JOIN soulmate_web.catalog_media_files m');
 IF strpos(body,'m.preview_file_id')=0 THEN RAISE EXCEPTION 'Unexpected history version'; END IF;
 EXECUTE body;
 -- Only enrich a successfully authorized background job, never a public state read.
 body=pg_get_functiondef('public.soulmate_web_call(text,text,jsonb,uuid)'::regprocedure);
 body=replace(body,'RETURN answer;',$guide$
 IF op='jobContext' AND answer#>>'{job,source}'='chat'
 AND answer#>>'{context,state,assistant,role}' IN ('buyer','seller','broker')
 AND NOT EXISTS(SELECT FROM soulmate_web.review_member WHERE owner_id=owner_key) THEN
   answer=jsonb_set(answer,'{context,guides}',coalesce((
    SELECT jsonb_agg(to_jsonb(g)-'link') FROM soulmate_web.project_guide g
    LEFT JOIN anjia_catalog.item i ON i.key=g.item_key
    LEFT JOIN anjia_catalog.batch b ON b.key=i.batch_key
    WHERE (g.item_key IS NULL OR (b.active AND i.status<>'withdrawn'))
     AND (EXISTS(SELECT FROM unnest(g.aliases) a CROSS JOIN LATERAL
       (SELECT m->>'body' AS txt FROM jsonb_array_elements(answer#>'{context,state,messages}') WITH ORDINALITY x(m,n)
        WHERE m->>'kind' IN ('user','assistant') ORDER BY n DESC LIMIT 4) recent WHERE strpos(recent.txt,a)>0)
      OR EXISTS(SELECT FROM jsonb_array_elements(coalesce(nullif(answer#>'{context,state,propertyCards,items}','null'),'[]')) it WHERE it->>'key'=g.item_key))
   ),'[]'));
 END IF;
 RETURN answer;$guide$);
 IF strpos(body,'{context,guides}')=0 THEN RAISE EXCEPTION 'Unexpected job entry'; END IF;
 EXECUTE body;
END $migration$;
COMMIT;
