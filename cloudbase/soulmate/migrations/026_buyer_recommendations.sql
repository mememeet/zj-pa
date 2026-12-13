BEGIN;
-- Pick one documented layout. Never combine the bedroom count from one
-- floorplan with the size of a different floorplan in the same development.
CREATE FUNCTION soulmate_web.buyer_fit(q jsonb, product text, beds int, sqm numeric, largest numeric,
 cost numeric, highest numeric, layouts jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $fit$
DECLARE
 wanted jsonb=coalesce(q->'room_options',jsonb_build_array((q->>'bedrooms')::integer));
 low_price numeric=(q->>'min_price_wan')::numeric; high_price numeric=(q->>'max_price_wan')::numeric;
 price_goal numeric=(q->>'target_price_wan')::numeric;
 low_size numeric=(q->>'min_area_sqm')::numeric; high_size numeric=(q->>'max_area_sqm')::numeric;
 size_goal numeric=(q->>'target_area_sqm')::numeric;
 changes integer=0; missing text[]='{}'; why text=''; penalty numeric=0;
 delta numeric; ratio numeric; best jsonb; strict_all boolean=coalesce((q->>'strict')::boolean,false);
BEGIN
 IF jsonb_array_length(layouts)>0 AND q ?| ARRAY['bedrooms','min_area_sqm','max_area_sqm','target_area_sqm'] THEN
  SELECT f INTO best FROM (
   SELECT soulmate_web.buyer_fit(q,product,(u->>'rooms')::int,(u->>'min')::numeric,
     (u->>'max')::numeric,cost,highest) f FROM jsonb_array_elements(layouts) u
  ) choices WHERE f IS NOT NULL ORDER BY f->>'tier',(f->>'score')::numeric,f->>'rooms' LIMIT 1;
  RETURN best;
 END IF;
 IF q ? 'bedrooms' THEN
  IF beds IS NULL THEN missing=array_append(missing,'户型');
  ELSIF NOT (wanted @> to_jsonb(beds)) THEN
   SELECT min(abs(v::int-beds)) INTO delta FROM jsonb_array_elements_text(wanted) v;
   IF delta>1 OR q ? 'fixed_rooms' THEN RETURN NULL; END IF;
   changes=changes+1; penalty=penalty+0.2; why=beds||'房，与需求相差1间';
  END IF;
 END IF;
 IF product<>'new_home_product' THEN highest=coalesce(highest,cost); largest=coalesce(largest,sqm); END IF;
 IF cost IS NULL AND coalesce(low_price,high_price,price_goal) IS NOT NULL THEN
  missing=array_append(missing,'价格');
 ELSIF cost>high_price OR highest<low_price THEN
  delta=CASE WHEN cost>high_price THEN cost-high_price ELSE low_price-highest END;
  ratio=delta/greatest(1,CASE WHEN cost>high_price THEN high_price ELSE low_price END);
  IF ratio>0.10 OR q ? 'fixed_price' THEN RETURN NULL; END IF;
  changes=changes+1; penalty=penalty+ratio;
  why=(CASE WHEN cost>high_price THEN CASE WHEN product='new_home_product' THEN '起价超预算' ELSE '超预算' END ELSE '低于预算下限' END)||trim_scale(delta)||'万';
 ELSIF cost<low_price AND highest IS NULL THEN missing=array_append(missing,'目标户型总价');
 ELSIF price_goal IS NOT NULL THEN
  delta=greatest(0,cost-price_goal,price_goal-coalesce(highest,cost));
  ratio=delta/greatest(1,price_goal); penalty=penalty+ratio;
  IF ratio>0.10 THEN
   IF highest IS NULL AND cost<price_goal THEN missing=array_append(missing,'目标户型总价');
   ELSIF ratio>0.20 OR q ? 'fixed_price' THEN RETURN NULL;
   ELSE changes=changes+1; why='与目标总价相差'||trim_scale(delta)||'万'; END IF;
  END IF;
 END IF;
 IF product='published' AND low_size IS NULL AND high_size IS NULL THEN NULL;
 ELSIF coalesce(low_size,high_size,size_goal) IS NOT NULL THEN
  IF sqm IS NULL OR (largest IS NULL AND (sqm<low_size OR sqm<size_goal)) THEN
   missing=array_append(missing,'面积');
  ELSIF sqm>high_size OR largest<low_size THEN
   delta=CASE WHEN sqm>high_size THEN sqm-high_size ELSE low_size-largest END;
   ratio=delta/greatest(1,CASE WHEN sqm>high_size THEN high_size ELSE low_size END);
   IF ratio>0.10 OR q ? 'fixed_area' THEN RETURN NULL; END IF;
   changes=changes+1; penalty=penalty+ratio;
   why=(CASE WHEN sqm>high_size THEN '比面积上限多' ELSE '比面积下限少' END)||trim_scale(delta)||'㎡';
  ELSIF size_goal IS NOT NULL THEN
   delta=greatest(0,sqm-size_goal,size_goal-coalesce(largest,sqm));
   ratio=delta/greatest(1,size_goal); penalty=penalty+ratio;
   IF ratio>0.10 AND q ? 'approx_area' THEN
    IF ratio>0.25 OR q ? 'fixed_area' THEN RETURN NULL; END IF;
    changes=changes+1;
    why=(CASE WHEN sqm>size_goal THEN '比目标大' ELSE '比目标小' END)||trim_scale(delta)||'㎡';
   END IF;
  END IF;
 END IF;
 IF changes>1 OR (strict_all AND changes>0) THEN RETURN NULL; END IF;
 RETURN jsonb_strip_nulls(jsonb_build_object(
  'tier',CASE WHEN changes>0 THEN 'similar' WHEN cardinality(missing)>0 THEN 'pending' ELSE 'match' END,
  'score',penalty+cardinality(missing),'reason',nullif(why,''),'missing',to_jsonb(missing),
  'rooms',beds,'area',sqm,'largest',largest,'checks',coalesce(q->'checks','[]')||CASE WHEN product='published' AND size_goal IS NOT NULL THEN jsonb_build_array('面积') ELSE '[]'::jsonb END));
END $fit$;
REVOKE ALL ON FUNCTION soulmate_web.buyer_fit(jsonb,text,int,numeric,numeric,numeric,numeric,jsonb) FROM PUBLIC;

-- Use the existing authenticated search after its demand and version checks.
-- Classify before pagination. Only load covers for visible rows.
DO $change$
DECLARE body text; ns text; marker text;
BEGIN
 body=pg_get_functiondef('anjia_catalog.anjia_catalog_read(text,text,text,jsonb,text)'::regprocedure);
 body=replace(body,E'WITH eligible AS (\n    SELECT i.* FROM item i JOIN batch b', $search$
 IF arg->>'_tiered'='true' THEN
  WITH scored AS MATERIALIZED (
    SELECT i.key,i.price_min_wan,
     soulmate_web.buyer_fit(arg,i.kind,i.bedrooms,i.area_min_sqm,i.area_max_sqm,i.price_min_wan,i.price_max_wan,g.units) fit,
     CASE WHEN NOT arg ?| ARRAY['bedrooms','min_price_wan','max_price_wan','target_price_wan','target_area_sqm','min_area_sqm','max_area_sqm']
      THEN (SELECT min(v.position) FROM soulmate_web.card_media v WHERE v.project_key=i.project_key AND (v.item_key IS NULL OR v.item_key=i.key)) END photo_rank
    FROM item i JOIN batch b ON b.key=i.batch_key AND b.active JOIN project p ON p.key=i.project_key
    LEFT JOIN soulmate_web.project_guide g ON g.item_key=i.key
    WHERE i.city=city_name AND i.status<>'withdrawn' AND nullif(g.facts->>'供应','') IS NULL
     AND (nullif(arg->>'kind','') IS NULL OR i.kind=arg->>'kind')
     AND (NOT arg ? 'districts' OR (arg->'districts') ? regexp_replace(i.district,'区$',''))
     AND (district_name IS NULL OR regexp_replace(i.district,'区$','')=district_name OR i.attributes->>'subdistrict'=district_name)
     AND (nullif(arg->>'query','') IS NULL OR position(lower(arg->>'query') in lower(i.title||' '||p.name||' '||p.aliases::text||' '||p.address))>0)
  ), ranked AS (
    SELECT key,fit,fit->>'tier' tier,row_number() OVER(PARTITION BY fit->>'tier'
      ORDER BY (fit->>'score')::numeric,photo_rank NULLS LAST,price_min_wan NULLS LAST,key) AS pos
    FROM scored WHERE fit IS NOT NULL AND (NOT arg ? 'similar_only' OR fit->>'tier'='similar')
  ), chosen AS (
    SELECT * FROM ranked WHERE (tier='match' AND pos>skip AND pos<=skip+lim)
      OR (skip=0 AND ((tier='pending' AND pos<=12) OR (tier='similar' AND pos<=6)))
  ), page AS (
    SELECT i.*,c.pos,c.tier,c.fit-'score' fit,g.units,p.name AS project_name,p.address,
     CASE WHEN i.kind='new_home_product' THEN '新房产品参考' ELSE '二手房来源挂牌' END AS kind_label,
     (SELECT coalesce(m.preview_file_id,m.file_id) FROM soulmate_web.card_media ml JOIN soulmate_web.catalog_media_files m ON m.sha256=ml.sha256
        WHERE ml.project_key=i.project_key AND (ml.item_key IS NULL OR ml.item_key=i.key) ORDER BY ml.position,ml.key LIMIT 1) AS cover_file_id,
     (SELECT s.url FROM source s WHERE s.source_key=i.source_key ORDER BY s.observed_at DESC LIMIT 1) AS source_url
    FROM chosen c JOIN item i ON i.key=c.key JOIN project p ON p.key=i.project_key LEFT JOIN soulmate_web.project_guide g ON g.item_key=i.key
  )
  SELECT jsonb_build_object('total',(SELECT count(*) FROM ranked WHERE tier='match'),'offset',skip,'limit',lim,
   'unknown_excluded',(SELECT count(*) FROM ranked WHERE tier='pending'),
   'list',coalesce(jsonb_agg(to_jsonb(x)-'pos'-'tier' ORDER BY pos) FILTER(WHERE tier='match'),'[]'),
   'pending',coalesce(jsonb_agg(to_jsonb(x)-'pos'-'tier' ORDER BY pos) FILTER(WHERE tier='pending'),'[]'),
   'similar',coalesce(jsonb_agg(to_jsonb(x)-'pos'-'tier' ORDER BY pos) FILTER(WHERE tier='similar'),'[]')) INTO result FROM page x;
  RETURN result;
 END IF;
 WITH eligible AS (
    SELECT i.* FROM item i JOIN batch b$search$);
 IF strpos(body,'WITH scored AS MATERIALIZED')=0 THEN RAISE EXCEPTION 'Missing catalog search'; END IF;
 EXECUTE body;

 FOREACH ns IN ARRAY ARRAY['anjia','anjia_workbench'] LOOP
  IF to_regprocedure(ns||'.read_business(uuid,text,jsonb)') IS NULL THEN CONTINUE; END IF;
  body=pg_get_functiondef((ns||'.read_business(uuid,text,jsonb)')::regprocedure);
  marker='SELECT jsonb_agg(to_jsonb(x) ORDER BY x.price_wan,x.id) INTO items FROM';
  body=replace(body,marker,$published$
    IF arg#>>'{_match,_tiered}'='true' THEN
     WITH scored AS MATERIALIZED (
      SELECT id,revision,title,city,area,rooms,price_wan,facts,
       soulmate_web.buyer_fit(arg->'_match','published',
        substring(translate(rooms,'一二两三四五六七八九','1223456789') FROM '^([0-9]+)')::int,
        NULL,NULL,price_wan,price_wan) fit
      FROM listing WHERE city=city_name AND status='published' AND seller_id<>actor AND NOT assigned
       AND (nullif(arg#>>'{_match,query}','') IS NULL OR position(lower(arg#>>'{_match,query}') in lower(title))>0)
       AND (arg#>>'{_match,kind}' IS DISTINCT FROM 'new_home_product')
       AND (arg#>'{_match,districts}' IS NULL OR (arg#>'{_match,districts}') ? regexp_replace(area,'区$',''))
       AND (nullif(arg#>>'{_match,district}','') IS NULL OR regexp_replace(area,'区$','')=regexp_replace(arg#>>'{_match,district}','区$',''))
     ), ranked AS (
      SELECT *,row_number() OVER (PARTITION BY fit->>'tier' ORDER BY (fit->>'score')::numeric,price_wan,id) pos FROM scored WHERE fit IS NOT NULL AND (NOT (arg->'_match') ? 'similar_only' OR fit->>'tier'='similar')
     )
     SELECT jsonb_agg(to_jsonb(x)-'pos' ORDER BY fit->>'tier',pos) INTO items FROM ranked x
      WHERE pos<=CASE fit->>'tier' WHEN 'match' THEN 50 WHEN 'pending' THEN 12 ELSE 6 END;
    ELSE
  $published$||marker);
  body=replace(body,'ORDER BY price_wan,id LIMIT 50) x;','ORDER BY price_wan,id LIMIT 50) x; END IF;');
  IF strpos(body,'WITH scored AS MATERIALIZED')=0 THEN RAISE EXCEPTION 'Missing authorized listings'; END IF;
  EXECUTE body;
 END LOOP;

 body=pg_get_functiondef('soulmate_web.property_cards(uuid)'::regprocedure);
 body=replace(body,'ord,ord>jsonb_array_length(coalesce(result#>''{reference,list}'',''[]'')) AS pending',
   $card$ord,ref->'fit' AS fit,coalesce(ref#>>'{fit,tier}'='pending',ord>jsonb_array_length(coalesce(result#>'{reference,list}','[]'))) AS pending$card$);
 body=replace(body,'||coalesce(result#>''{reference,pending}'',''[]'')',
   $more$||coalesce(result#>'{reference,pending}','[]')||coalesce(result#>'{reference,similar}','[]')$more$);
 body=replace(body,'c.ord,c.pending,i.key','c.ord,c.pending,c.fit,i.key');
 IF strpos(body,'c.fit')=0 OR strpos(body,'{reference,similar}')=0 OR strpos(body,'ref->''fit''')=0 THEN RAISE EXCEPTION 'Missing card tiers'; END IF;
 EXECUTE body;
END $change$;
COMMIT;
