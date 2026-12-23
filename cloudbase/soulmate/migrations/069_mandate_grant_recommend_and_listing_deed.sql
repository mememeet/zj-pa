BEGIN;

-- 1. Allow directed mandate grant (buyer/seller) to atomically enable broker
-- recommendations (and share buyer demand to approved city brokers if needed)
-- in a single user confirmation, eliminating 3-4 redundant consent clicks.
DO $wrap_mandate$
BEGIN
 IF to_regprocedure('soulmate_web.mandate_call_before_069(text,jsonb,uuid)') IS NULL THEN
  ALTER FUNCTION soulmate_web.mandate_call(text,jsonb,uuid) RENAME TO mandate_call_before_069;
  REVOKE ALL ON FUNCTION soulmate_web.mandate_call_before_069(text,jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role;
 END IF;
END $wrap_mandate$;

CREATE OR REPLACE FUNCTION soulmate_web.mandate_call(owner_key text, arg jsonb, request_key uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 act text := arg->>'action';
 enable_rec boolean := false;
 rec_ver int;
 cur_ver int;
 clean_arg jsonb := arg;
 answer jsonb;
 person mandate_party;
 src record;
 target uuid;
 rev int;
 ns text;
 has_handoff boolean;
BEGIN
 IF act = 'grant' AND (arg ? 'enableRecommendations' OR arg ? 'recommendationVersion') THEN
  IF jsonb_typeof(arg->'enableRecommendations') IS DISTINCT FROM 'boolean' THEN
   RAISE EXCEPTION '请核对匹配推荐授权设置。';
  END IF;
  enable_rec := (arg->>'enableRecommendations')::boolean;
  IF enable_rec THEN
   IF jsonb_typeof(arg->'recommendationVersion') IS DISTINCT FROM 'number'
     OR (arg->>'recommendationVersion')::int < 1 THEN
    RAISE EXCEPTION '请核对推荐授权版本。';
   END IF;
   rec_ver := (arg->>'recommendationVersion')::int;
  END IF;
  clean_arg := arg - ARRAY['enableRecommendations', 'recommendationVersion'];
 END IF;

 answer := soulmate_web.mandate_call_before_069(owner_key, clean_arg, request_key);

 IF act = 'grant' AND enable_rec THEN
  SELECT * INTO person FROM mandate_party WHERE owner_id = owner_key AND bot = (arg->>'assistantId')::uuid;
  target := (arg->>'source')::uuid;
  rev := (arg->>'revision')::int;
  ns := CASE WHEN person.room = 'live' THEN 'anjia' ELSE 'anjia_workbench' END;

  SELECT * INTO src FROM mandate_source WHERE bot = person.bot AND source_id = target AND revision = rev;
  IF FOUND THEN
   SELECT version INTO cur_ver FROM mandate_recommendation
    WHERE room = person.room AND kind = person.role AND source_id = target AND revision = rev FOR UPDATE;
   IF coalesce(cur_ver, 1) <> rec_ver THEN
    RAISE EXCEPTION '推荐设置已变化，请重新查看。';
   END IF;
   INSERT INTO mandate_recommendation(room, kind, source_id, revision, principal_bot, version, enabled, changed_at)
    VALUES(person.room, person.role, target, rev, person.bot, 2, true, clock_timestamp())
    ON CONFLICT(room, kind, source_id, revision) DO UPDATE SET
     version = mandate_recommendation.version + 1,
     enabled = true,
     changed_at = excluded.changed_at
    RETURNING version INTO cur_ver;

   -- For buyers, ensure an open city-broker handoff exists so the broker's
   -- matching inbox can immediately see and match this demand.
   IF person.role = 'buyer' AND nullif(btrim(coalesce(src.city, '')), '') IS NOT NULL THEN
    EXECUTE format(
     'SELECT EXISTS(SELECT 1 FROM %I.handoff WHERE demand_id = $1 AND revision = $2 AND closed_at IS NULL AND audience = ''approved_city_brokers'')',
     ns
    ) INTO has_handoff USING target, rev;
    IF NOT has_handoff THEN
     PERFORM soulmate_web.scoped_business(
      owner_key,
      person.bot,
      'business',
      'confirm',
      jsonb_build_object(
       'demand', target,
       'revision', rev,
       'city', src.city,
       'audience', 'approved_city_brokers',
       '_fingerprint', 'mandate-grant-confirm:' || target::text || ':' || rev::text
      ),
      gen_random_uuid()
     );
    END IF;
   END IF;

   PERFORM signal(owner_key);
   answer := answer || jsonb_build_object('recommendations', true, 'recommendationVersion', cur_ver);
  END IF;
 END IF;

 RETURN answer;
END $fn$;

REVOKE ALL ON FUNCTION soulmate_web.mandate_call(text,jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- 2. Expose encrypted ownership deed metadata on opsHome listings and add
-- opsListingEvidence RPC (mirroring opsBrokerMaterial) for on-demand signed preview.
DO $wrap_ops_home$
BEGIN
 IF to_regprocedure('soulmate_web.ops_home_before_069(text,jsonb)') IS NULL THEN
  ALTER FUNCTION soulmate_web.ops_home(text,jsonb) RENAME TO ops_home_before_069;
  REVOKE ALL ON FUNCTION soulmate_web.ops_home_before_069(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
 END IF;
END $wrap_ops_home$;

CREATE OR REPLACE FUNCTION soulmate_web.ops_home(owner_key text, arg jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 base jsonb := soulmate_web.ops_home_before_069(owner_key, arg);
 ctx jsonb := soulmate_web.ops_context(owner_key);
 ns text := ctx->>'schema';
 enriched jsonb;
BEGIN
 IF (ctx->>'allowed') IS DISTINCT FROM 'true' OR jsonb_typeof(base->'listings') IS DISTINCT FROM 'array' THEN
  RETURN base;
 END IF;

 EXECUTE format($sql$
  SELECT coalesce(jsonb_agg(
   item || jsonb_build_object(
    'evidence',
    CASE
     WHEN ev.ref IS NULL OR btrim(ev.ref) = '' THEN NULL
     WHEN ev.ref ~ '^asset:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
      (SELECT jsonb_build_object(
        'kind', 'asset',
        'assetId', a.id,
        'name', a.name,
        'mime', a.mime,
        'uploaded', (a.file_id IS NOT NULL)
       )
       FROM soulmate_web.asset a
       WHERE a.id = substring(ev.ref FROM 7)::uuid)
     ELSE jsonb_build_object('kind', 'text', 'reference', ev.ref)
    END
   ) ORDER BY ord
  ), '[]'::jsonb)
  FROM jsonb_array_elements($1) WITH ORDINALITY AS t(item, ord)
  LEFT JOIN LATERAL (
   SELECT d.body->>'evidence_ref' AS ref
   FROM %1$I.journey_draft d
   WHERE d.listing_id = (t.item->>'id')::uuid
   ORDER BY d.revision DESC, d.created_at DESC
   LIMIT 1
  ) ev ON true
 $sql$, ns) INTO enriched USING base->'listings';

 RETURN jsonb_set(base, '{listings}', coalesce(enriched, '[]'::jsonb));
END $fn$;

REVOKE ALL ON FUNCTION soulmate_web.ops_home(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION soulmate_web.ops_listing_evidence(owner_key text, listing_id uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 ctx jsonb := soulmate_web.ops_context(owner_key);
 ns text := ctx->>'schema';
 isolated boolean := (ctx->>'mode') = 'isolated';
 seller_actor uuid;
 ref text;
 asset_row soulmate_web.asset;
BEGIN
 IF (ctx->>'allowed') IS DISTINCT FROM 'true' THEN
  RAISE EXCEPTION '仅运营人员可查看产权核验材料。';
 END IF;
 EXECUTE format('SELECT seller_id FROM %1$I.listing WHERE id = $1', ns)
  INTO seller_actor USING listing_id;
 IF seller_actor IS NULL THEN
  RAISE EXCEPTION '未找到该挂牌房源。';
 END IF;
 IF isolated AND NOT soulmate_web.review_party(owner_key, seller_actor) THEN
  RAISE EXCEPTION '房源不属于本轮联调。';
 END IF;
 EXECUTE format(
  'SELECT d.body->>''evidence_ref'' FROM %1$I.journey_draft d WHERE d.listing_id = $1 ORDER BY d.revision DESC, d.created_at DESC LIMIT 1',
  ns
 ) INTO ref USING listing_id;
 IF ref IS NULL OR ref !~ '^asset:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
  RAISE EXCEPTION '该房源未上传产权证明文件。';
 END IF;
 SELECT * INTO asset_row FROM soulmate_web.asset WHERE id = substring(ref FROM 7)::uuid;
 IF NOT FOUND OR asset_row.file_id IS NULL OR strpos(asset_row.file_id, '/') < 2 THEN
  RAISE EXCEPTION '产权证明文件暂不可用。';
 END IF;
 RETURN jsonb_build_object(
  'bucket', split_part(asset_row.file_id, '/', 1),
  'path', substring(asset_row.file_id FROM strpos(asset_row.file_id, '/') + 1),
  'mime', coalesce(asset_row.mime, 'image/jpeg'),
  'name', coalesce(asset_row.name, '产权证原件')
 );
END $fn$;

REVOKE ALL ON FUNCTION soulmate_web.ops_listing_evidence(text,uuid) FROM PUBLIC,anon,authenticated,service_role;

DO $wrap_web_call$
BEGIN
 IF to_regprocedure('public.soulmate_web_call_before_069(text,text,jsonb,uuid)') IS NULL THEN
  ALTER FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) RENAME TO soulmate_web_call_before_069;
  REVOKE ALL ON FUNCTION public.soulmate_web_call_before_069(text,text,jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role;
 END IF;
END $wrap_web_call$;

CREATE OR REPLACE FUNCTION public.soulmate_web_call(
 owner_key text,
 op text,
 arg jsonb DEFAULT '{}',
 request_key uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,soulmate_web AS $fn$
BEGIN
 IF op = 'opsListingEvidence' THEN
  IF owner_key IS NULL OR length(owner_key) < 3 OR length(owner_key) > 200 THEN
   RAISE EXCEPTION '请先登录。';
  END IF;
  RETURN soulmate_web.ops_listing_evidence(owner_key, (arg->>'id')::uuid);
 END IF;
 RETURN public.soulmate_web_call_before_069(owner_key, op, arg, request_key);
EXCEPTION WHEN SQLSTATE 'P0001' THEN
 RETURN jsonb_build_object('_soulmate_error', SQLERRM);
END $fn$;

REVOKE ALL ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) TO service_role;

COMMIT;
