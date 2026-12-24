BEGIN;

-- 1. Preserve explicit housing kind ('新房' | '二手房') in mandate_summary so
-- direct-connect and broker matching can exclude resale listings when a buyer
-- explicitly requests new homes only ('新房'). '不限' remains omitted.
CREATE OR REPLACE FUNCTION soulmate_web.mandate_summary(fields jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $fn$
 SELECT coalesce(jsonb_object_agg(key,value),'{}') FROM jsonb_each_text(fields)
 WHERE CASE key
  WHEN 'city' THEN value COLLATE "C" ~ '^[一-龥]{2,12}$'
  WHEN 'area' THEN value COLLATE "C" ~ '^[一-龥]{2,12}$'
  WHEN 'rooms' THEN value ~ '^[一二两三四五六七八九十0-9室房居厅卫以上下至和或、-]{1,12}$'
  WHEN 'size' THEN value ~ '^[约0-9.平方米㎡左右以上下至以内不少于-]{1,18}$'
  WHEN 'budget' THEN value ~ '^(房款)?[约0-9.万元左右以上下至以内不超过最多-]{1,20}$'
  WHEN 'kind' THEN value IN ('新房','二手房')
  ELSE false END AND soulmate_web.mandate_label(value) IS NOT NULL AND value NOT IN ('不限','待确认')
$fn$;

-- 2. Filter out resale direct listings for new-home-only buyers and exclude
-- new-home-only buyers from sellers' resale buyerLeads.
DO $wrap_direct_070$
BEGIN
 IF to_regprocedure('soulmate_web.direct_before_070(text,jsonb,uuid)') IS NULL THEN
  ALTER FUNCTION soulmate_web.direct_connect_call(text,jsonb,uuid) RENAME TO direct_before_070;
  REVOKE ALL ON FUNCTION soulmate_web.direct_before_070(text,jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role;
 END IF;
END $wrap_direct_070$;

CREATE OR REPLACE FUNCTION soulmate_web.direct_connect_call(owner_key text, arg jsonb, request_key uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 answer jsonb := soulmate_web.direct_before_070(owner_key, arg, request_key);
 filtered_leads jsonb;
BEGIN
 IF arg->>'action' = 'overview' THEN
  IF answer->>'role' = 'buyer' AND coalesce(answer->'demandSummary'->>'kind', '') = '新房' THEN
   answer := answer || jsonb_build_object('directListings', '[]'::jsonb);
  ELSIF answer->>'role' = 'seller' AND jsonb_typeof(answer->'buyerLeads') = 'array' THEN
   SELECT coalesce(jsonb_agg(item), '[]'::jsonb) INTO filtered_leads
    FROM jsonb_array_elements(answer->'buyerLeads') AS item
    WHERE coalesce(item->'summary'->>'kind', '') <> '新房';
   answer := answer || jsonb_build_object('buyerLeads', filtered_leads);
  END IF;
 END IF;
 RETURN answer;
END $fn$;

REVOKE ALL ON FUNCTION soulmate_web.direct_connect_call(text,jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- 3. Allow buyer recommendations toggle to atomically synchronize demand sharing
-- (confirm handoff when enabling; withdraw handoff when disabling) when syncShare=true.
DO $wrap_mandate_070$
BEGIN
 IF to_regprocedure('soulmate_web.mandate_call_before_070(text,jsonb,uuid)') IS NULL THEN
  ALTER FUNCTION soulmate_web.mandate_call(text,jsonb,uuid) RENAME TO mandate_call_before_070;
  REVOKE ALL ON FUNCTION soulmate_web.mandate_call_before_070(text,jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role;
 END IF;
END $wrap_mandate_070$;

CREATE OR REPLACE FUNCTION soulmate_web.mandate_call(owner_key text, arg jsonb, request_key uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 act text := arg->>'action';
 sync_share boolean := false;
 clean_arg jsonb := arg;
 answer jsonb;
 person mandate_party;
 src record;
 target uuid;
 rev int;
 wants boolean;
 ns text;
 has_handoff boolean;
 open_handoff uuid;
BEGIN
 IF act = 'recommendations' AND arg ? 'syncShare' THEN
  IF jsonb_typeof(arg->'syncShare') IS DISTINCT FROM 'boolean' THEN
   RAISE EXCEPTION '请核对共享与推荐同步参数。';
  END IF;
  sync_share := (arg->>'syncShare')::boolean;
  clean_arg := arg - 'syncShare';
 END IF;

 answer := soulmate_web.mandate_call_before_070(owner_key, clean_arg, request_key);

 IF act = 'recommendations' AND sync_share THEN
  SELECT * INTO person FROM mandate_party WHERE owner_id = owner_key AND bot = (arg->>'assistantId')::uuid;
  IF FOUND AND person.role = 'buyer' THEN
   target := (arg->>'source')::uuid;
   rev := (arg->>'revision')::int;
   wants := (arg->>'enabled')::boolean;
   ns := CASE WHEN person.room = 'live' THEN 'anjia' ELSE 'anjia_workbench' END;
   IF wants THEN
    SELECT * INTO src FROM mandate_source WHERE bot = person.bot AND source_id = target AND revision = rev;
    IF FOUND AND nullif(btrim(coalesce(src.city, '')), '') IS NOT NULL THEN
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
        '_fingerprint', 'mandate-rec-confirm:' || target::text || ':' || rev::text
       ),
       gen_random_uuid()
      );
     END IF;
    END IF;
   ELSE
    EXECUTE format(
     'SELECT id FROM %I.handoff WHERE demand_id = $1 AND revision = $2 AND closed_at IS NULL AND audience = ''approved_city_brokers'' ORDER BY created_at DESC LIMIT 1',
     ns
    ) INTO open_handoff USING target, rev;
    IF open_handoff IS NOT NULL THEN
     PERFORM soulmate_web.scoped_business(
      owner_key,
      person.bot,
      'business',
      'withdraw',
      jsonb_build_object(
       'demand', target,
       'revision', rev,
       'handoff', open_handoff,
       '_fingerprint', 'mandate-rec-withdraw:' || target::text || ':' || rev::text || ':' || open_handoff::text
      ),
      gen_random_uuid()
     );
    END IF;
   END IF;
   PERFORM signal(owner_key);
  END IF;
 END IF;

 RETURN answer;
END $fn$;

REVOKE ALL ON FUNCTION soulmate_web.mandate_call(text,jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role;

COMMIT;
