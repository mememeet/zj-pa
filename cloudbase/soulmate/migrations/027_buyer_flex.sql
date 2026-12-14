BEGIN;
-- Store auxiliary answers outside demand versions and handoffs, under the
-- same run, owner and attempt checks as the existing profile write.
ALTER TABLE soulmate_web.assistant ADD COLUMN buyer_private jsonb NOT NULL DEFAULT '{}';
DO $store$
DECLARE body text; marker text='PERFORM soulmate_web.collect_profile(owner_key,r.assistant_id,arg->''profilePatch'');';
BEGIN
 body=pg_get_functiondef('public.soulmate_web_call(text,text,jsonb,uuid)'::regprocedure);
 IF strpos(body,marker)=0 THEN RAISE EXCEPTION 'Missing guarded intake'; END IF;
 EXECUTE replace(body,marker,marker||$private$
   IF jsonb_typeof(arg->'buyerPrivate')='object' THEN
    UPDATE assistant SET buyer_private=jsonb_build_object(
      'id',scoped_business(owner_key,r.assistant_id,'business','home','{}',NULL)#>'{demand,id}',
      'fields',arg->'buyerPrivate')
    WHERE id=r.assistant_id AND owner_id=owner_key AND role='buyer';
   END IF;
 $private$);
END $store$;

CREATE OR REPLACE FUNCTION soulmate_web.buyer_fit(q jsonb, product text, beds int, sqm numeric, largest numeric,
 cost numeric, highest numeric, layouts jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $fit$
DECLARE
 wanted jsonb=coalesce(q->'room_options',jsonb_build_array((q->>'bedrooms')::integer));
 low_price numeric=(q->>'min_price_wan')::numeric; high_price numeric=(q->>'max_price_wan')::numeric;
 price_goal numeric=(q->>'target_price_wan')::numeric;
 low_size numeric=(q->>'min_area_sqm')::numeric; high_size numeric=(q->>'max_area_sqm')::numeric;
 size_goal numeric=(q->>'target_area_sqm')::numeric;
 changes integer=0; missing text[]='{}'; why text=''; penalty numeric=0;
 checks jsonb=coalesce(q->'checks','[]'); mode text; distance_m numeric; limit_m numeric;
 delta numeric; ratio numeric; best jsonb;
BEGIN
 -- Evaluate one floorplan at a time, never combine facts from two layouts.
 IF jsonb_array_length(layouts)>0 AND q ?| ARRAY['bedrooms','room_options','min_area_sqm','max_area_sqm','target_area_sqm'] THEN
  SELECT f INTO best FROM (
   SELECT soulmate_web.buyer_fit(q,product,(u->>'rooms')::int,(u->>'min')::numeric,
     (u->>'max')::numeric,cost,highest) f FROM jsonb_array_elements(layouts) u
  ) choices WHERE f IS NOT NULL ORDER BY f->>'tier',(f->>'score')::numeric,f->>'rooms' LIMIT 1;
  RETURN best;
 END IF;
 IF q->>'preferred_district'<>q->>'_district' THEN
  changes=1; why='扩区至'||(q->>'_district')||'，原选'||(q->>'preferred_district');
 END IF;
 IF q ? 'bedrooms' OR q ? 'room_options' THEN
  IF beds IS NULL THEN missing=array_append(missing,'户型');
  ELSIF NOT (wanted @> to_jsonb(beds)) THEN
   SELECT beds-max(v::int) INTO delta FROM jsonb_array_elements_text(wanted) v;
   IF delta<=0 OR q ? 'fixed_rooms' THEN RETURN NULL; END IF;
   IF NOT q ? 'min_rooms' THEN
    IF delta<>1 THEN RETURN NULL; END IF;
    changes=changes+1; why=beds||'房，比需求多1间';
   END IF;
   penalty=penalty+0.2*delta;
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
  IF highest IS NULL AND cost<price_goal THEN missing=array_append(missing,'目标户型总价');
  ELSIF delta>(CASE WHEN price_goal>=1000 THEN price_goal*0.20 ELSE 100 END) OR (delta>0 AND q ? 'fixed_price') THEN RETURN NULL;
  ELSIF cost>price_goal OR ratio>0.10 THEN
   changes=changes+1;
   why=(CASE WHEN product='new_home_product' THEN '项目起价' WHEN product='published' THEN '业主报价' ELSE '参考总价' END)
    ||(CASE WHEN cost>price_goal THEN '比目标高出' ELSE '比目标低' END)||trim_scale(delta)||'万';
  END IF;
 END IF;
 IF product='published' AND sqm IS NULL AND size_goal IS NOT NULL AND low_size IS NULL AND high_size IS NULL THEN
  checks=checks||jsonb_build_array('面积');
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
    IF ratio>0.20 OR q ? 'fixed_area' THEN RETURN NULL; END IF;
    changes=changes+1;
    why=(CASE WHEN sqm>size_goal THEN '比目标大' ELSE '比目标小' END)||trim_scale(delta)||'㎡';
   END IF;
  END IF;
 END IF;
 IF changes>1 OR (q->>'strict'='true' AND changes>0) THEN RETURN NULL; END IF;
 -- Rank only within the existing tier. An unverified quality never becomes a match.
 IF q->>'priority'='price' AND cost IS NOT NULL THEN
   penalty=penalty+cost/greatest(1,coalesce(price_goal,high_price,1000))*0.25;
 ELSIF q->>'priority'='environment' THEN
   IF q->'_attributes'->>'green_ratio_pct' ~ '^([0-9]{1,2}([.][0-9]+)?|100)$' THEN
     penalty=penalty+(100-(q->'_attributes'->>'green_ratio_pct')::numeric)/1000;
   ELSE
     penalty=penalty+0.1;
   END IF;
 END IF;
 -- Station names and route diagrams are not measured distances.
 FOREACH mode IN ARRAY ARRAY['metro','bus'] LOOP
  limit_m=(q->>(mode||'_max_m'))::numeric;
  IF limit_m IS NOT NULL AND (q->'_attributes'->>(mode||'_distance_m')) ~ '^[0-9]+([.][0-9]+)?$' THEN
   distance_m=(q->'_attributes'->>(mode||'_distance_m'))::numeric;
   IF distance_m>limit_m THEN RETURN NULL; END IF;
   checks=checks-(CASE mode WHEN 'metro' THEN '地铁距离' ELSE '公交距离' END);
   penalty=penalty+distance_m/greatest(1,limit_m)*0.01;
  ELSIF limit_m IS NOT NULL THEN penalty=penalty+0.02;
  END IF;
 END LOOP;
 RETURN jsonb_strip_nulls(jsonb_build_object(
  'tier',CASE WHEN changes>0 THEN 'similar' WHEN cardinality(missing)>0 THEN 'pending' ELSE 'match' END,
  'score',penalty+cardinality(missing),'reason',nullif(why,''),'missing',to_jsonb(missing),
  'rooms',beds,'area',sqm,'largest',largest,'checks',checks));
END $fit$;
REVOKE ALL ON FUNCTION soulmate_web.buyer_fit(jsonb,text,int,numeric,numeric,numeric,numeric,jsonb) FROM PUBLIC;

-- Add evidence before pagination without changing authorization or inventory predicates.
DO $search$
DECLARE body text; ns text; marker text;
BEGIN
 body=pg_get_functiondef('anjia_catalog.anjia_catalog_read(text,text,text,jsonb,text)'::regprocedure);
 marker='soulmate_web.buyer_fit(arg,i.kind';
 IF strpos(body,marker)=0 THEN RAISE EXCEPTION 'Missing catalog scoring'; END IF;
 EXECUTE replace(body,marker,$catalog$soulmate_web.buyer_fit(
     arg||jsonb_build_object('_district',regexp_replace(i.district,'区$',''),'_attributes',i.attributes),i.kind$catalog$);
 FOREACH ns IN ARRAY ARRAY['anjia','anjia_workbench'] LOOP
  IF to_regprocedure(ns||'.read_business(uuid,text,jsonb)') IS NULL THEN CONTINUE; END IF;
  body=pg_get_functiondef((ns||'.read_business(uuid,text,jsonb)')::regprocedure);
  marker='soulmate_web.buyer_fit(arg->''_match'',''published''';
  IF strpos(body,marker)=0 THEN RAISE EXCEPTION 'Missing listing scoring'; END IF;
  EXECUTE replace(body,marker,$listing$soulmate_web.buyer_fit(
        (arg->'_match')||jsonb_build_object('_district',regexp_replace(area,'区$','')),'published'$listing$);
 END LOOP;
END $search$;
COMMIT;
