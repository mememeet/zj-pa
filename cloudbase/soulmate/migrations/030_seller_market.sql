BEGIN;
-- A new listing revision never inherits permission. Toggling permission must
-- not change the listing revision referenced by consultations and bookings.
CREATE TABLE soulmate_web.seller_access (
 isolated boolean NOT NULL,
 listing_id uuid NOT NULL,
 revision integer NOT NULL,
 assistant_id uuid NOT NULL REFERENCES soulmate_web.assistant,
 broker_visible boolean NOT NULL DEFAULT false,
 consent_version integer NOT NULL DEFAULT 0,
 changed_at timestamptz NOT NULL DEFAULT now(),
 photos uuid[] NOT NULL DEFAULT '{}',
 correction uuid,
 PRIMARY KEY(isolated,listing_id,revision)
);
ALTER TABLE soulmate_web.seller_access ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON soulmate_web.seller_access FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION soulmate_web.seller_consent_version(owner_key text,listing_id uuid) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
 SELECT coalesce((
  SELECT a.consent_version FROM seller_access a
  WHERE a.listing_id=$2 AND a.broker_visible AND EXISTS(SELECT FROM account WHERE owner_id=$1)
  AND a.isolated=EXISTS(SELECT FROM review_member WHERE owner_id=$1)
  AND CASE WHEN a.isolated THEN EXISTS(
   SELECT FROM anjia_workbench.listing l WHERE l.id=$2 AND l.revision=a.revision AND l.status='published'
    AND review_party($1,l.seller_id))
  ELSE EXISTS(SELECT FROM anjia.listing l WHERE l.id=$2 AND l.revision=a.revision AND l.status='published') END
 ),0)
$fn$;
CREATE FUNCTION soulmate_web.seller_broker_visible(owner_key text,listing_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $fn$
 SELECT soulmate_web.seller_consent_version($1,$2)>0
$fn$;
-- The mandate migration replaces this predicate when broker posting is enabled.
CREATE FUNCTION soulmate_web.seller_broker_posted(owner_key text,listing_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $fn$ SELECT false $fn$;

CREATE FUNCTION soulmate_web.seller_can_correct(isolated boolean,target uuid,stage text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $fn$
 SELECT stage IN ('rejected','withdrawn') AND CASE WHEN isolated THEN
  NOT EXISTS(SELECT FROM anjia_workbench.journey j WHERE j.listing_id=target)
  AND NOT EXISTS(SELECT FROM anjia_workbench.journey_draft d WHERE d.listing_id=target AND d.broker_id IS NOT NULL)
 ELSE
  NOT EXISTS(SELECT FROM anjia.journey j WHERE j.listing_id=target)
  AND NOT EXISTS(SELECT FROM anjia.journey_draft d WHERE d.listing_id=target AND d.broker_id IS NOT NULL)
 END
$fn$;

CREATE FUNCTION soulmate_web.seller_contact(value text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $fn$
 SELECT value ~* '(@|＠|https?://|微信(号)?[[:space:]:：]*[a-z0-9_-]+|身份证号|([0-9０-９][[:space:]()-]*){7})'
$fn$;

-- Capture only the seller's explicit per-image selection in the same transaction
-- as draftSubmit. The draft, including documents, stays in the owner's workspace.
ALTER FUNCTION soulmate_web.scoped_business(text,uuid,text,text,jsonb,uuid) RENAME TO scoped_business_before_market;
CREATE FUNCTION soulmate_web.scoped_business(owner_key text,bot_key uuid,channel text,action text,input jsonb,request_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE result jsonb; sandbox boolean; selected uuid[]; entries jsonb; source jsonb; published_text text; evidence text;
BEGIN
 result=scoped_business_before_market(owner_key,bot_key,channel,action,input,request_key);
 IF NOT ((channel='business' AND action IN ('sellerHome','listings','publish')) OR
   (channel='journey' AND action='draftSubmit')) THEN RETURN result; END IF;
 sandbox=EXISTS(SELECT FROM review_member WHERE owner_id=owner_key);
 IF action IN ('draftSubmit','publish') THEN
  -- Check the actual public projection, including older clients without a review form.
  SELECT concat_ws('|',title,city,area,rooms,facts) INTO published_text FROM (
   SELECT title,city,area,rooms,facts FROM anjia.listing WHERE NOT sandbox AND id=coalesce(result->>'listing_id',result->>'id')::uuid
   UNION ALL
   SELECT title,city,area,rooms,facts FROM anjia_workbench.listing WHERE sandbox AND id=coalesce(result->>'listing_id',result->>'id')::uuid
  ) l;
  evidence=btrim(result#>>'{body,evidence_ref}');
  IF seller_contact(published_text) OR (length(evidence)>=6 AND strpos(published_text,evidence)>0) THEN
   RAISE EXCEPTION '请从公开挂牌内容中移除联系方式、链接和核验凭据。';
  END IF;
  IF action='publish' OR NOT input ? 'approvedPhotos' THEN RETURN result; END IF;
  IF jsonb_typeof(input->'approvedPhotos') IS DISTINCT FROM 'array'
   OR jsonb_array_length(input->'approvedPhotos')>8 OR NOT input ? 'review'
   OR input->'data' IS DISTINCT FROM '{"identity_confirmed":true,"rights_confirmed":true,"share_confirmed":true}'::jsonb
   OR (input->'review') ?| ARRAY['photoAssetIds','videoAssetIds','documentAssetIds'] THEN
   RAISE EXCEPTION '请本人确认公开照片。';
  END IF;
  source=result->'body';
  SELECT array_agg(a.id ORDER BY p.ord) INTO selected
   FROM jsonb_array_elements_text(input->'approvedPhotos') WITH ORDINALITY p(id,ord)
   JOIN asset a ON a.id::text=p.id AND a.assistant_id=bot_key AND a.file_id=a.cloud_path
   WHERE a.mime IN ('image/jpeg','image/png','image/webp')
    AND source->'photoAssetIds' @> jsonb_build_array(p.id)
    AND NOT coalesce(source->'documentAssetIds' ? p.id,false)
    AND NOT coalesce(source->'videoAssetIds' ? p.id,false);
  IF (SELECT count(DISTINCT id) FROM unnest(selected) id)<>jsonb_array_length(input->'approvedPhotos')
    THEN RAISE EXCEPTION '仅可选择这套房屋中已上传的照片。'; END IF;
  IF cardinality(selected)>0 THEN
   INSERT INTO seller_access(isolated,listing_id,revision,assistant_id,photos)
    VALUES(sandbox,(result->>'listing_id')::uuid,1,bot_key,selected);
  END IF;
 ELSE
  SELECT coalesce(jsonb_agg(e.item||jsonb_build_object(
     'photoCount',coalesce(cardinality(a.photos),0),
     'brokerPosted',seller_broker_posted(owner_key,(e.item->>'id')::uuid))
    ||CASE WHEN action='sellerHome' THEN jsonb_build_object(
     'brokerVisible',e.item->>'status'='published' AND coalesce(a.broker_visible,false),
     'consentVersion',coalesce(a.consent_version,0),'corrected',a.correction IS NOT NULL,
     'canCorrect',a.correction IS NULL AND seller_can_correct(sandbox,(e.item->>'id')::uuid,e.item->>'status'))
    ELSE '{}'::jsonb END ORDER BY e.ord),'[]') INTO entries
   FROM jsonb_array_elements(result->'list') WITH ORDINALITY e(item,ord)
   LEFT JOIN seller_access a ON a.isolated=sandbox AND a.listing_id=(e.item->>'id')::uuid
    AND a.revision=(e.item->>'revision')::int;
  result=jsonb_set(result,'{list}',entries);
 END IF;
 RETURN result;
END $fn$;

-- Summaries have no owner, contact, evidence, media path or arbitrary JSON fields.
CREATE FUNCTION soulmate_web.seller_comparables(owner_key text,sandbox boolean,actor uuid,home jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE city_name text=regexp_replace(btrim(home->>'city'),'市$','');
 district_name text=regexp_replace(home->>'area','区$','');
 beds text=substring(translate(home->>'rooms','一二两三四五六七八九','1223456789') FROM '^([0-9]{1,2})');
 amount text=coalesce(home->>'askingWan',CASE WHEN home->>'intake' IS DISTINCT FROM 'true' THEN home->>'price' END);
 asking numeric; listings jsonb; catalog jsonb;
BEGIN
 IF coalesce(city_name,'')='' THEN RAISE EXCEPTION '请先补充房屋所在城市。'; END IF;
 IF amount ~ '^[0-9]{1,8}([.][0-9]{1,2})?$' THEN asking=amount::numeric; END IF;
 WITH market AS (
  SELECT id,title,city,area,rooms,price_wan FROM anjia.listing
   WHERE NOT sandbox AND seller_id<>actor AND status='published' AND city IN (city_name,city_name||'市')
  UNION ALL
  SELECT id,title,city,area,rooms,price_wan FROM anjia_workbench.listing
   WHERE sandbox AND seller_id<>actor AND status='published' AND city IN (city_name,city_name||'市')
    AND review_party(owner_key,seller_id)
 ), ranked AS (
  SELECT *,row_number() OVER (ORDER BY
   (regexp_replace(area,'区$','')=district_name) DESC NULLS LAST,
   (substring(translate(rooms,'一二两三四五六七八九','1223456789') FROM '^([0-9]{1,2})')=beds) DESC NULLS LAST,
   abs(price_wan-asking),id) AS pos FROM market
   WHERE NOT seller_contact(concat_ws('|',title,city,area,rooms))
 )
 SELECT jsonb_agg(jsonb_build_object('title',title,'city',city,'area',area,'rooms',rooms,
  'price_wan',price_wan,'brokerPosted',seller_broker_posted(owner_key,id)) ORDER BY pos)
 INTO listings FROM ranked WHERE pos<=6;

 IF NOT sandbox THEN
  SELECT jsonb_agg(to_jsonb(c)-'pos' ORDER BY c.pos) INTO catalog FROM (
   SELECT i.title,i.city,i.district AS area,i.bedrooms,i.kind,i.price_min_wan,i.price_max_wan,i.area_min_sqm,
    row_number() OVER (ORDER BY (regexp_replace(i.district,'区$','')=district_name) DESC NULLS LAST,
       (i.bedrooms::text=beds) DESC NULLS LAST,abs(i.price_min_wan-asking),i.key) AS pos
   FROM anjia_catalog.item i JOIN anjia_catalog.batch b ON b.key=i.batch_key AND b.active
   JOIN anjia_catalog.project p ON p.key=i.project_key JOIN anjia_catalog.batch pb ON pb.key=p.batch_key AND pb.active
   WHERE i.city IN (city_name,city_name||'市') AND i.status IN ('reference','active')
    AND NOT seller_contact(concat_ws('|',i.title,i.city,i.district))
   ORDER BY pos LIMIT 6
  ) c;
 END IF;
 RETURN jsonb_build_object('city',city_name,'list',coalesce(listings,'[]'),'catalog',coalesce(catalog,'[]'));
END $fn$;

CREATE FUNCTION soulmate_web.seller_market(owner_key text,arg jsonb,request_key uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 bot uuid=(arg->>'assistantId')::uuid; target uuid=(arg->>'listing')::uuid; draft_id uuid=(arg->>'draft')::uuid;
 verb text=arg->>'action'; ver integer=(arg->>'revision')::integer; viewer text; seat_name text; sandbox boolean;
 actor uuid; house anjia.listing; source jsonb; archived jsonb; result jsonb; receipt operation; stamp text;
 consent integer; desired boolean; position_idx integer; write_op boolean=verb IN ('visibility','correct');
BEGIN
 IF verb IS NULL OR verb NOT IN ('compare','visibility','correct','photo') OR ver IS NULL OR ver<1
  OR (target IS NULL AND (verb<>'compare' OR draft_id IS NULL)) OR (target IS NOT NULL AND draft_id IS NOT NULL)
  OR (arg-ARRAY['assistantId','action','revision','listing','draft']-
    CASE verb WHEN 'visibility' THEN ARRAY['brokerVisible','consentVersion'] WHEN 'photo' THEN ARRAY['index'] ELSE ARRAY[]::text[] END)<>'{}'
 THEN RAISE EXCEPTION '请核对房屋操作。'; END IF;
 IF write_op THEN
  IF request_key IS NULL THEN RAISE EXCEPTION '缺少操作编号。'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(owner_key||':'||request_key,0));
 END IF;
 SELECT role INTO viewer FROM assistant WHERE id=bot AND owner_id=owner_key FOR SHARE;
 SELECT seat INTO seat_name FROM review_member WHERE owner_id=owner_key;
 sandbox=FOUND;
 IF viewer IS DISTINCT FROM (CASE WHEN verb='photo' THEN 'buyer' ELSE 'seller' END)
    OR (sandbox AND seat_name<>viewer) THEN RAISE EXCEPTION '请使用本人的对应知己。'; END IF;
 IF sandbox THEN actor=review_principal(owner_key); ELSE actor=principal(owner_key); END IF;
 IF draft_id IS NOT NULL THEN
  IF bound(bot,'draft',draft_id) THEN
   IF sandbox THEN
    SELECT body INTO source FROM anjia_workbench.journey_draft
     WHERE id=draft_id AND seller_id=actor AND revision=ver AND listing_id IS NULL;
   ELSE
    SELECT body INTO source FROM anjia.journey_draft
     WHERE id=draft_id AND seller_id=actor AND revision=ver AND listing_id IS NULL;
   END IF;
  END IF;
  IF source IS NULL THEN RAISE EXCEPTION '房屋资料已变化，请重新打开。'; END IF;
  RETURN seller_comparables(owner_key,sandbox,actor,source);
 END IF;
 IF sandbox THEN
  SELECT * INTO house FROM anjia_workbench.listing l WHERE l.id=target AND review_party(owner_key,l.seller_id) FOR UPDATE;
 ELSE
  SELECT * INTO house FROM anjia.listing l WHERE l.id=target FOR UPDATE;
 END IF;
 IF house.id IS NULL OR house.revision<>ver THEN RAISE EXCEPTION '挂牌已变化，请重新打开房屋详情。'; END IF;
 IF verb='photo' THEN
  position_idx=(arg->>'index')::int;
  IF house.status='published' AND house.seller_id<>actor AND position_idx BETWEEN 0 AND 7 THEN
   SELECT jsonb_build_object('bucket',o.bucket_id,'path',o.name) INTO result
    FROM seller_access a JOIN asset f ON f.id=a.photos[position_idx+1] AND a.assistant_id=f.assistant_id
    JOIN storage.objects o ON o.bucket_id='soulmate-web-assets' AND o.bucket_id||'/'||o.name=f.cloud_path
    WHERE a.isolated=sandbox AND a.listing_id=target AND a.revision=ver AND f.file_id=f.cloud_path
     AND f.mime IN ('image/jpeg','image/png','image/webp') AND split_part(o.metadata->>'mimetype',';',1)=f.mime
     AND (o.metadata->>'size')::bigint=f.size_bytes;
  END IF;
  IF result IS NULL THEN RAISE EXCEPTION '挂牌已变化或照片不可见。'; END IF;
  RETURN result;
 END IF;
 IF house.seller_id<>actor OR NOT bound(bot,'listing',target) THEN RAISE EXCEPTION '房屋不属于当前知己。'; END IF;
 IF verb='compare' THEN
  RETURN seller_comparables(owner_key,sandbox,actor,jsonb_build_object('city',house.city,'area',house.area,
   'rooms',house.rooms,'price',house.price_wan));
 END IF;
 stamp=encode(sha256(convert_to('sellerMarket:'||sandbox::text||arg::text,'UTF8')),'hex');
 SELECT * INTO receipt FROM operation WHERE owner_id=owner_key AND request_id=request_key;
 IF FOUND THEN
  IF receipt.fingerprint<>stamp THEN RAISE EXCEPTION '操作编号已用于其他内容。'; END IF;
  RETURN receipt.result;
 END IF;
 INSERT INTO seller_access(isolated,listing_id,revision,assistant_id)
 VALUES(sandbox,target,ver,bot) ON CONFLICT DO NOTHING;
 IF verb='visibility' THEN
  IF house.status<>'published' OR jsonb_typeof(arg->'brokerVisible') IS DISTINCT FROM 'boolean'
    OR jsonb_typeof(arg->'consentVersion') IS DISTINCT FROM 'number' THEN
   RAISE EXCEPTION '仅可调整已生效挂牌的可见范围。';
  END IF;
  desired=(arg->>'brokerVisible')::boolean;
  UPDATE seller_access SET broker_visible=desired,consent_version=consent_version+1,changed_at=now()
   WHERE isolated=sandbox AND listing_id=target AND revision=ver AND assistant_id=bot
    AND consent_version=(arg->>'consentVersion')::integer AND broker_visible<>desired
   RETURNING consent_version INTO consent;
  IF NOT FOUND THEN RAISE EXCEPTION '授权状态已变化，请重新打开。'; END IF;
  result=jsonb_build_object('brokerVisible',desired,'consentVersion',consent);
 ELSE
  IF NOT seller_can_correct(sandbox,target,house.status) OR seller_broker_posted(owner_key,target) THEN
   RAISE EXCEPTION '这套房屋当前不能重新送审。';
  END IF;
  -- Keep the old listing and its review history immutable. Copy public facts
  -- into a private draft. Evidence and sharing choices must be supplied anew.
  SELECT d.body INTO archived FROM (
   SELECT id,body FROM anjia.journey_draft WHERE NOT sandbox AND listing_id=target AND seller_id=actor AND author_id=actor
   UNION ALL
   SELECT id,body FROM anjia_workbench.journey_draft WHERE sandbox AND listing_id=target AND seller_id=actor AND author_id=actor
  ) d WHERE bound(bot,'draft',d.id);
  source=jsonb_strip_nulls(jsonb_build_object('title',house.title,'city',house.city,'area',house.area,'rooms',house.rooms,
    'price',house.price_wan,'facts',house.facts,'photoAssetIds',archived->'photoAssetIds',
    'videoAssetIds',archived->'videoAssetIds','documentAssetIds',archived->'documentAssetIds'));
  result=scoped_business(owner_key,bot,'journey','draftCreate',
    jsonb_build_object('op','draftCreate','data',source),gen_random_uuid());
  UPDATE seller_access SET correction=(result->>'id')::uuid
   WHERE isolated=sandbox AND listing_id=target AND revision=ver AND assistant_id=bot AND correction IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION '已有补正草稿，请重新打开。'; END IF;
  result=jsonb_build_object('draft',result->'id');
 END IF;
 INSERT INTO operation(owner_id,request_id,fingerprint,result) VALUES(owner_key,request_key,stamp,result);
 RETURN result;
END $fn$;

ALTER FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) RENAME TO soulmate_web_call_before_seller_market;
CREATE FUNCTION public.soulmate_web_call(owner_key text,op text,arg jsonb DEFAULT '{}',request_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,soulmate_web AS $fn$
BEGIN
 IF op='sellerMarket' THEN RETURN seller_market(owner_key,arg,request_key); END IF;
 RETURN public.soulmate_web_call_before_seller_market(owner_key,op,arg,request_key);
EXCEPTION WHEN SQLSTATE 'P0001' THEN RETURN jsonb_build_object('_soulmate_error',SQLERRM);
END $fn$;
REVOKE ALL ON FUNCTION soulmate_web.seller_contact(text),soulmate_web.seller_consent_version(text,uuid),soulmate_web.seller_broker_visible(text,uuid),
 soulmate_web.seller_broker_posted(text,uuid),soulmate_web.seller_can_correct(boolean,uuid,text),
 soulmate_web.scoped_business(text,uuid,text,text,jsonb,uuid),
 soulmate_web.seller_comparables(text,boolean,uuid,jsonb),soulmate_web.seller_market(text,jsonb,uuid),
 public.soulmate_web_call_before_seller_market(text,text,jsonb,uuid),public.soulmate_web_call(text,text,jsonb,uuid)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) TO service_role;
COMMIT;
