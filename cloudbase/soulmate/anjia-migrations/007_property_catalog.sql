BEGIN;
-- Imported reference data is shared by the mini program and its isolated workbench.
-- It never manufactures a seller account, a consent timestamp or a verified listing.
CREATE SCHEMA IF NOT EXISTS anjia_catalog;
CREATE TABLE IF NOT EXISTS anjia_catalog.batch (
  key text PRIMARY KEY, active boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz, report jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS anjia_catalog.source (
  key text PRIMARY KEY, source_key text NOT NULL, kind text NOT NULL, url text NOT NULL DEFAULT '',
  source_updated_at timestamptz, observed_at timestamptz NOT NULL, sha256 text NOT NULL CHECK(length(sha256)=64),
  batch_key text NOT NULL REFERENCES anjia_catalog.batch
);
CREATE INDEX IF NOT EXISTS catalog_source_lookup ON anjia_catalog.source(source_key,observed_at DESC);
CREATE TABLE IF NOT EXISTS anjia_catalog.project (
  key text PRIMARY KEY, name text NOT NULL, city text NOT NULL, district text NOT NULL,
  aliases jsonb NOT NULL DEFAULT '[]', address text NOT NULL DEFAULT '', attributes jsonb NOT NULL DEFAULT '{}',
  batch_key text NOT NULL REFERENCES anjia_catalog.batch
);
CREATE TABLE IF NOT EXISTS anjia_catalog.item (
  key text PRIMARY KEY, project_key text NOT NULL REFERENCES anjia_catalog.project,
  kind text NOT NULL CHECK(kind IN ('new_home_product','resale_listing')),
  title text NOT NULL, city text NOT NULL, district text NOT NULL, product_type text NOT NULL DEFAULT '',
  bedrooms integer CHECK(bedrooms BETWEEN 0 AND 30),
  area_min_sqm numeric CHECK(area_min_sqm>0), area_max_sqm numeric CHECK(area_max_sqm>0),
  price_min_wan numeric CHECK(price_min_wan>0), price_max_wan numeric CHECK(price_max_wan>0),
  unit_price_yuan numeric CHECK(unit_price_yuan>0),
  status text NOT NULL CHECK(status IN ('reference','active','withdrawn')),
  availability_verified boolean NOT NULL DEFAULT false,
  source_key text NOT NULL, source_as_of timestamptz, attributes jsonb NOT NULL DEFAULT '{}',
  batch_key text NOT NULL REFERENCES anjia_catalog.batch, imported_at timestamptz NOT NULL DEFAULT now(),
  CHECK(area_min_sqm<=area_max_sqm), CHECK(price_min_wan<=price_max_wan)
);
CREATE INDEX IF NOT EXISTS catalog_item_search ON anjia_catalog.item(city,kind,district,price_min_wan,key) WHERE status<>'withdrawn';
CREATE TABLE IF NOT EXISTS anjia_catalog.observation (
  key text PRIMARY KEY, project_key text NOT NULL REFERENCES anjia_catalog.project,
  item_key text REFERENCES anjia_catalog.item, source_key text NOT NULL,
  source_sha256 text NOT NULL, fields jsonb NOT NULL, locator text NOT NULL DEFAULT '',
  batch_key text NOT NULL REFERENCES anjia_catalog.batch, observed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS catalog_observation_project ON anjia_catalog.observation(project_key);
CREATE TABLE IF NOT EXISTS anjia_catalog.media (
  sha256 text PRIMARY KEY CHECK(length(sha256)=64), file_id text NOT NULL CHECK(file_id LIKE 'cloud://%'),
  mime text NOT NULL CHECK(mime LIKE 'image/%'), bytes bigint NOT NULL CHECK(bytes>0),
  width integer, height integer, batch_key text NOT NULL REFERENCES anjia_catalog.batch
);
CREATE TABLE IF NOT EXISTS anjia_catalog.media_link (
  key text PRIMARY KEY, sha256 text NOT NULL REFERENCES anjia_catalog.media,
  project_key text NOT NULL REFERENCES anjia_catalog.project, item_key text REFERENCES anjia_catalog.item,
  source_key text NOT NULL, source_url text NOT NULL CHECK(source_url LIKE 'https://%'),
  kind text NOT NULL CHECK(kind IN ('floorplan','showroom','project_reference','interior','exterior','unclassified')),
  caption text NOT NULL DEFAULT '', position integer NOT NULL DEFAULT 0,
  batch_key text NOT NULL REFERENCES anjia_catalog.batch
);
CREATE INDEX IF NOT EXISTS catalog_media_project ON anjia_catalog.media_link(project_key,item_key,position);
CREATE TABLE IF NOT EXISTS anjia_catalog.import_receipt (
  batch_key text NOT NULL REFERENCES anjia_catalog.batch, chunk_key text NOT NULL,
  sha256 text NOT NULL, result jsonb NOT NULL, imported_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(batch_key,chunk_key)
);

CREATE OR REPLACE FUNCTION public.anjia_catalog_admin(app_key text,user_key text,op text,payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,anjia_catalog AS $fn$
DECLARE row jsonb; batch_id text=payload->>'batch_key'; chunk_id text=payload->>'chunk_key';
  fingerprint text; previous import_receipt%ROWTYPE; result jsonb; allowed boolean=false;
BEGIN
  IF nullif(app_key,'') IS NULL OR nullif(user_key,'') IS NULL THEN RAISE EXCEPTION '请从微信登录。'; END IF;
  SELECT EXISTS(SELECT 1 FROM anjia.account a JOIN anjia.operator o ON o.account_id=a.id WHERE a.app_id=app_key AND a.open_id=user_key) INTO allowed;
  IF NOT allowed AND to_regclass('anjia_workbench.developer') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS(SELECT 1 FROM anjia_workbench.developer WHERE fingerprint=encode(sha256(convert_to($1||'':''||$2,''UTF8'')),''hex''))' INTO allowed USING app_key,user_key;
  END IF;
  IF NOT allowed THEN RAISE EXCEPTION '仅受信运营或已登记的开发者可以导入。'; END IF;
  IF op='stats' THEN
    RETURN jsonb_build_object('projects',(SELECT count(*) FROM project),'items',(SELECT count(*) FROM item),
      'sources',(SELECT count(*) FROM source),'observations',(SELECT count(*) FROM observation),
      'media',(SELECT count(*) FROM media),'media_links',(SELECT count(*) FROM media_link),
      'batches',(SELECT coalesce(jsonb_agg(to_jsonb(b)),'[]') FROM batch b));
  END IF;
  IF batch_id IS NULL OR length(batch_id)>120 THEN RAISE EXCEPTION '导入批次无效。'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('catalog:'||batch_id,0));
  IF op='deactivate' THEN
    UPDATE batch SET active=false WHERE key=batch_id;
    RETURN jsonb_build_object('batch_key',batch_id,'active',false);
  ELSIF op='complete' THEN
    UPDATE batch SET active=true,completed_at=now(),report=coalesce(payload->'report','{}') WHERE key=batch_id;
    IF NOT FOUND THEN RAISE EXCEPTION '请先导入批次。'; END IF;
    RETURN jsonb_build_object('batch_key',batch_id,'active',true);
  ELSIF op<>'import' THEN RAISE EXCEPTION '未知导入操作。'; END IF;
  IF chunk_id IS NULL OR octet_length(payload::text)>2500000 THEN RAISE EXCEPTION '导入分片无效或过大。'; END IF;
  fingerprint=encode(sha256(convert_to(payload::text,'UTF8')),'hex');
  SELECT * INTO previous FROM import_receipt WHERE batch_key=batch_id AND chunk_key=chunk_id;
  IF FOUND THEN
    IF previous.sha256<>fingerprint THEN RAISE EXCEPTION '分片内容已变化，请使用新分片编号。'; END IF;
    RETURN previous.result;
  END IF;
  INSERT INTO batch(key) VALUES(batch_id) ON CONFLICT DO NOTHING;
  FOR row IN SELECT * FROM jsonb_array_elements(coalesce(payload->'sources','[]')) LOOP
    INSERT INTO source(key,source_key,kind,url,source_updated_at,observed_at,sha256,batch_key)
      VALUES((row->>'key')||':'||(row->>'sha256'),row->>'key',row->>'kind',coalesce(row->>'url',''),
      nullif(row->>'source_updated_at','')::timestamptz,(row->>'observed_at')::timestamptz,row->>'sha256',batch_id)
      ON CONFLICT DO NOTHING;
  END LOOP;
  FOR row IN SELECT * FROM jsonb_array_elements(coalesce(payload->'projects','[]')) LOOP
    INSERT INTO project VALUES(row->>'key',row->>'name',row->>'city',coalesce(row->>'district',''),
      coalesce(row->'aliases','[]'),coalesce(row->>'address',''),coalesce(row->'attributes','{}'),batch_id)
      ON CONFLICT(key) DO UPDATE SET name=excluded.name,aliases=excluded.aliases,address=excluded.address,attributes=excluded.attributes,batch_key=excluded.batch_key;
  END LOOP;
  FOR row IN SELECT * FROM jsonb_array_elements(coalesce(payload->'items','[]')) LOOP
    INSERT INTO item(key,project_key,kind,title,city,district,product_type,bedrooms,area_min_sqm,area_max_sqm,
      price_min_wan,price_max_wan,unit_price_yuan,status,availability_verified,source_key,source_as_of,attributes,batch_key)
      VALUES(row->>'key',row->>'project_key',row->>'kind',row->>'title',row->>'city',coalesce(row->>'district',''),coalesce(row->>'product_type',''),
      (row->>'bedrooms')::integer,(row->>'area_min_sqm')::numeric,(row->>'area_max_sqm')::numeric,
      (row->>'price_min_wan')::numeric,(row->>'price_max_wan')::numeric,(row->>'unit_price_yuan')::numeric,
      coalesce(row->>'status','reference'),false,row->>'source_key',nullif(row->>'source_as_of','')::timestamptz,coalesce(row->'attributes','{}'),batch_id)
      ON CONFLICT(key) DO UPDATE SET title=excluded.title,bedrooms=excluded.bedrooms,area_min_sqm=excluded.area_min_sqm,area_max_sqm=excluded.area_max_sqm,
      price_min_wan=excluded.price_min_wan,price_max_wan=excluded.price_max_wan,unit_price_yuan=excluded.unit_price_yuan,status=excluded.status,
      source_key=excluded.source_key,source_as_of=excluded.source_as_of,attributes=excluded.attributes,batch_key=excluded.batch_key,imported_at=now()
      WHERE item.source_as_of IS NULL OR excluded.source_as_of>=item.source_as_of;
  END LOOP;
  FOR row IN SELECT * FROM jsonb_array_elements(coalesce(payload->'observations','[]')) LOOP
    INSERT INTO observation(key,project_key,item_key,source_key,source_sha256,fields,locator,batch_key)
      VALUES(row->>'key',row->>'project_key',row->>'item_key',row->>'source_key',row->>'source_sha256',row->'fields',coalesce(row->>'locator',''),batch_id)
      ON CONFLICT DO NOTHING;
  END LOOP;
  FOR row IN SELECT * FROM jsonb_array_elements(coalesce(payload->'media','[]')) LOOP
    INSERT INTO media VALUES(row->>'sha256',row->>'file_id',row->>'mime',(row->>'bytes')::bigint,(row->>'width')::integer,(row->>'height')::integer,batch_id)
      ON CONFLICT(sha256) DO UPDATE SET file_id=excluded.file_id;
  END LOOP;
  FOR row IN SELECT * FROM jsonb_array_elements(coalesce(payload->'media_links','[]')) LOOP
    INSERT INTO media_link VALUES(row->>'key',row->>'sha256',row->>'project_key',row->>'item_key',row->>'source_key',row->>'source_url',row->>'kind',
      coalesce(row->>'caption',''),coalesce((row->>'position')::integer,0),batch_id) ON CONFLICT DO NOTHING;
  END LOOP;
  result=jsonb_build_object('batch_key',batch_id,'chunk_key',chunk_id,'accepted',true);
  INSERT INTO import_receipt VALUES(batch_id,chunk_id,fingerprint,result,now());
  RETURN result;
END $fn$;

CREATE OR REPLACE FUNCTION public.anjia_catalog_read(app_key text,user_key text,op text,arg jsonb,workspace_role text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,anjia_catalog AS $fn$
DECLARE f jsonb='{}'; result jsonb; city_name text=regexp_replace(coalesce(arg->>'city','上海'),'市$','');
  district_name text; max_price numeric; wanted_rooms integer; target uuid=(arg->>'demand')::uuid;
  current_revision integer; allowed boolean; rows_total bigint; lim integer=least(greatest(coalesce((arg->>'limit')::integer,20),1),50);
  skip integer=greatest(coalesce((arg->>'offset')::integer,0),0); unknown_total bigint;
BEGIN
  IF nullif(app_key,'') IS NULL OR nullif(user_key,'') IS NULL THEN RAISE EXCEPTION '请从微信登录。'; END IF;
  IF workspace_role IS NOT NULL THEN
    IF workspace_role<>'buyer' OR to_regclass('anjia_workbench.developer') IS NULL THEN RAISE EXCEPTION '该席位不能查询买家房源。'; END IF;
    EXECUTE 'SELECT EXISTS(SELECT 1 FROM anjia_workbench.developer WHERE fingerprint=encode(sha256(convert_to($1||'':''||$2,''UTF8'')),''hex''))' INTO allowed USING app_key,user_key;
    IF NOT allowed THEN RAISE EXCEPTION '当前微信身份未开通此开发工作区'; END IF;
    IF target IS NOT NULL THEN
      EXECUTE 'SELECT v.fields,d.revision FROM anjia_workbench.demand d JOIN anjia_workbench.demand_version v ON (v.demand_id,v.revision)=(d.id,d.revision) JOIN anjia_workbench.account a ON a.id=d.owner_id WHERE d.id=$1 AND a.app_id=''pc-workbench'' AND a.open_id=''buyer'''
        INTO f,current_revision USING target;
    END IF;
  ELSIF target IS NOT NULL THEN
    SELECT v.fields,d.revision INTO f,current_revision FROM anjia.demand d JOIN anjia.demand_version v ON (v.demand_id,v.revision)=(d.id,d.revision)
      JOIN anjia.account a ON a.id=d.owner_id WHERE d.id=target AND a.app_id=app_key AND a.open_id=user_key;
  END IF;
  IF target IS NOT NULL AND current_revision IS NULL THEN RAISE EXCEPTION '仅可使用本人的需求筛选。'; END IF;
  IF arg ? 'revision' AND current_revision IS DISTINCT FROM (arg->>'revision')::integer THEN RAISE EXCEPTION '需求已更新，请刷新后再找房。'; END IF;
  district_name=coalesce(nullif(arg->>'district',''),nullif(f->>'area',''));
  IF district_name IN ('不限','待确认') THEN district_name=NULL; END IF;
  district_name=regexp_replace(district_name,'区$','');
  max_price=coalesce((arg->>'max_price_wan')::numeric,substring(f->>'budget' FROM '([0-9]+(?:[.][0-9]+)?)万(?:以内|以下|之内)')::numeric);
  wanted_rooms=coalesce((arg->>'bedrooms')::integer,CASE substring(f->>'rooms' FROM '^([一二两三四五六七八九1-9])')
    WHEN '一' THEN 1 WHEN '二' THEN 2 WHEN '两' THEN 2 WHEN '三' THEN 3 WHEN '四' THEN 4 WHEN '五' THEN 5 WHEN '六' THEN 6
    WHEN '七' THEN 7 WHEN '八' THEN 8 WHEN '九' THEN 9 ELSE substring(f->>'rooms' FROM '^([1-9])')::integer END);
  IF op='detail' THEN
    SELECT to_jsonb(i)||jsonb_build_object('project',to_jsonb(p)-'batch_key','source',
      (SELECT jsonb_build_object('url',s.url,'kind',s.kind,'observed_at',s.observed_at,'source_updated_at',s.source_updated_at) FROM source s WHERE s.source_key=i.source_key ORDER BY s.observed_at DESC LIMIT 1),
      'observations',(SELECT coalesce(jsonb_agg(jsonb_build_object('fields',o.fields,'source_key',o.source_key,'locator',o.locator,'source_sha256',o.source_sha256)),'[]') FROM observation o WHERE o.project_key=i.project_key),
      'media',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.position,x.key),'[]') FROM
        (SELECT ml.key,m.file_id,ml.kind,ml.caption,ml.position,ml.source_url FROM media_link ml JOIN media m ON m.sha256=ml.sha256
         WHERE ml.project_key=i.project_key AND (ml.item_key IS NULL OR ml.item_key=i.key) ORDER BY ml.position,ml.key LIMIT 150) x)) INTO result
      FROM item i JOIN project p ON p.key=i.project_key JOIN batch b ON b.key=i.batch_key WHERE i.key=arg->>'key' AND b.active AND i.status<>'withdrawn';
    IF result IS NULL THEN RAISE EXCEPTION '房源资料不存在或已撤下。'; END IF;
    RETURN result;
  ELSIF op<>'search' THEN RAISE EXCEPTION '未知房源查询。'; END IF;
  WITH eligible AS (
    SELECT i.* FROM item i JOIN batch b ON b.key=i.batch_key JOIN project p ON p.key=i.project_key
    WHERE b.active AND i.status<>'withdrawn' AND i.city=city_name
      AND (nullif(arg->>'kind','') IS NULL OR i.kind=arg->>'kind')
      AND (district_name IS NULL OR regexp_replace(i.district,'区$','')=district_name OR i.attributes->>'subdistrict'=district_name)
      AND (nullif(arg->>'query','') IS NULL OR position(lower(arg->>'query') in lower(i.title||' '||p.name||' '||p.aliases::text||' '||p.address))>0)
      AND (max_price IS NULL OR i.price_min_wan<=max_price)
      AND (wanted_rooms IS NULL OR i.bedrooms=wanted_rooms OR (f->>'rooms'='四居以上' AND i.bedrooms>=4))
      AND ((arg->>'min_area_sqm') IS NULL OR i.area_max_sqm>=(arg->>'min_area_sqm')::numeric)
      AND ((arg->>'max_area_sqm') IS NULL OR i.area_min_sqm<=(arg->>'max_area_sqm')::numeric)
  ), page AS (SELECT * FROM eligible ORDER BY price_min_wan NULLS LAST,key LIMIT lim OFFSET skip)
  SELECT jsonb_build_object('total',(SELECT count(*) FROM eligible),'offset',skip,'limit',lim,'list',coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.price_min_wan NULLS LAST,x.key),'[]')) INTO result FROM
    (SELECT i.*,p.name AS project_name,p.address,
      CASE WHEN i.kind='new_home_product' THEN '新房产品参考' ELSE '二手房来源挂牌' END AS kind_label,
      (SELECT m.file_id FROM media_link ml JOIN media m ON m.sha256=ml.sha256 WHERE ml.project_key=i.project_key AND (ml.item_key IS NULL OR ml.item_key=i.key) ORDER BY ml.position,ml.key LIMIT 1) AS cover_file_id,
      (SELECT s.url FROM source s WHERE s.source_key=i.source_key ORDER BY s.observed_at DESC LIMIT 1) AS source_url
    FROM page i JOIN project p ON p.key=i.project_key) x;
  SELECT count(*) INTO unknown_total FROM item i JOIN batch b ON b.key=i.batch_key WHERE b.active AND i.city=city_name AND i.status<>'withdrawn'
    AND (district_name IS NULL OR regexp_replace(i.district,'区$','')=district_name)
    AND ((wanted_rooms IS NOT NULL AND i.bedrooms IS NULL) OR (max_price IS NOT NULL AND i.price_min_wan IS NULL));
  RETURN result||jsonb_build_object('fields',coalesce(f,'{}'),'unknown_excluded',unknown_total,
    'filters',jsonb_build_object('city',city_name,'district',district_name,'max_price_wan',max_price,'bedrooms',wanted_rooms),
    'notice','来源资料仅供找房参考。在售、价格、房况与通勤尚需核实；未知字段不视为满足条件。');
END $fn$;

REVOKE ALL ON SCHEMA anjia_catalog FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA anjia_catalog FROM PUBLIC;
REVOKE ALL ON FUNCTION public.anjia_catalog_admin(text,text,text,jsonb),public.anjia_catalog_read(text,text,text,jsonb,text) FROM PUBLIC;
DO $acl$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL ON SCHEMA anjia_catalog FROM %I',r);
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA anjia_catalog FROM %I',r);
      EXECUTE format('REVOKE ALL ON FUNCTION public.anjia_catalog_admin(text,text,text,jsonb),public.anjia_catalog_read(text,text,text,jsonb,text) FROM %I',r);
    END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN
    GRANT EXECUTE ON FUNCTION public.anjia_catalog_admin(text,text,text,jsonb),public.anjia_catalog_read(text,text,text,jsonb,text) TO service_role;
  END IF;
END $acl$;
NOTIFY pgrst,'reload schema';
COMMIT;
