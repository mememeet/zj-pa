BEGIN;
-- An approval snapshots only reviewed public fields. Re-import, expiration,
-- withdrawal and changes to the reviewed facts invalidate both search and links.
CREATE TABLE soulmate_web.discovery_approval (
 ticket uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 item_key text NOT NULL,
 batch_key text NOT NULL,
 project_key text NOT NULL,
 name text NOT NULL CHECK (length(name) BETWEEN 1 AND 48 AND name !~ '[0-9]{7}|[/:@]'),
 city text NOT NULL CHECK (length(city) BETWEEN 1 AND 30 AND city !~ '[0-9/:@]'),
 district text NOT NULL CHECK (length(district) BETWEEN 1 AND 30 AND district !~ '[0-9/:@]'),
 min_wan numeric CHECK(min_wan>0),
 reviewed_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL CHECK(expires_at>reviewed_at),
 revoked_at timestamptz
);
ALTER TABLE soulmate_web.discovery_approval ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON soulmate_web.discovery_approval FROM PUBLIC,anon,authenticated,service_role;
CREATE UNIQUE INDEX discovery_current ON soulmate_web.discovery_approval(item_key) WHERE revoked_at IS NULL;
ALTER FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) RENAME TO soulmate_web_call_before_discovery;
CREATE FUNCTION public.soulmate_web_call(owner_key text,op text,arg jsonb DEFAULT '{}',request_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE result jsonb;
BEGIN
 IF op IN ('discoverySearch','discoveryResolve') THEN
  IF nullif(btrim(owner_key),'') IS NULL THEN RAISE EXCEPTION '请先进入小程序。'; END IF;
  IF EXISTS(SELECT FROM review_member WHERE owner_id=owner_key) THEN RETURN '{"items":[]}'::jsonb; END IF;
  SELECT coalesce(jsonb_agg(summary ORDER BY name,ticket),'[]'::jsonb) INTO result FROM (
   SELECT DISTINCT ON (a.name,a.project_key) a.ticket,a.name,
    jsonb_build_object('name',a.name,'city',a.city,'district',a.district,'fromWan',a.min_wan,
     'asOf',to_char(a.reviewed_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD')) ||
     CASE WHEN op='discoveryResolve' THEN jsonb_build_object('key',a.item_key)
     ELSE jsonb_build_object('path','pages/discover/index?ref='||a.ticket::text) END AS summary
   FROM discovery_approval a
   JOIN anjia_catalog.item i ON i.key=a.item_key AND i.batch_key=a.batch_key AND i.project_key=a.project_key
   JOIN anjia_catalog.batch b ON b.key=i.batch_key AND b.active
   JOIN anjia_catalog.project p ON p.key=i.project_key AND p.batch_key=b.key
   LEFT JOIN project_guide g ON g.item_key=i.key
   WHERE a.revoked_at IS NULL AND a.reviewed_at<=now() AND a.expires_at>now()
    AND i.kind='new_home_product' AND i.status<>'withdrawn' AND nullif(g.facts->>'供应','') IS NULL
    AND (p.name,p.city,p.district)=(a.name,a.city,a.district)
    AND (i.city,i.district)=(a.city,a.district) AND i.price_min_wan IS NOT DISTINCT FROM a.min_wan
    AND CASE WHEN op='discoveryResolve' THEN a.ticket::text=arg->>'ref'
     ELSE a.city=arg->>'city' AND (NOT arg ? 'district' OR a.district=arg->>'district')
      AND (NOT arg ? 'project' OR strpos(a.name,arg->>'project')>0) END
   ORDER BY a.name,a.project_key,a.min_wan,a.ticket LIMIT 3
  ) candidates;
  RETURN jsonb_build_object('items',result);
 END IF;
 RETURN public.soulmate_web_call_before_discovery(owner_key,op,arg,request_key);
END $fn$;
REVOKE ALL ON FUNCTION public.soulmate_web_call_before_discovery(text,text,jsonb,uuid),
 public.soulmate_web_call(text,text,jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) TO service_role;
COMMIT;
