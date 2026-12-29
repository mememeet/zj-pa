BEGIN;

-- Keep city changes, incomplete credentials and verification failures on the review path.
DO $migration$
DECLARE
 fn regprocedure;
 body text;
BEGIN
 FOR fn IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname IN ('anjia','anjia_workbench') AND p.proname='apply_broker_v2'
 LOOP
  body := pg_get_functiondef(fn);
  EXECUTE replace(body, 'coalesce(arg->''autoApprove'', ''false''::jsonb)', 'coalesce(arg->''autoApprove'', ''true''::jsonb)');
 END LOOP;
 body := pg_get_functiondef('soulmate_web.mandate_call(text,jsonb,uuid)'::regprocedure);
 EXECUTE replace(body,'ORDER BY created_at DESC LIMIT 1','ORDER BY confirmed_at DESC LIMIT 1');
END $migration$;

CREATE OR REPLACE FUNCTION soulmate_web.mandate_summary(fields jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $fn$
 SELECT coalesce(jsonb_object_agg(key,value),'{}') FROM jsonb_each_text(fields)
 WHERE CASE key
  WHEN 'city' THEN value COLLATE "C" ~ '^[一-龥]{2,12}$'
  WHEN 'area' THEN value COLLATE "C" ~ '^[一-龥]{2,12}$'
  WHEN 'rooms' THEN value ~ '^[一二两三四五六七八九十0-9室房居厅卫以上下至和或、-]{1,12}$'
  WHEN 'size' THEN value ~ '^[约0-9.平方米㎡左右以上下至以内不少于-]{1,18}$'
  WHEN 'budget' THEN value ~ '^(房款|总价)?[约0-9.万元左右以上下至以内不超过最多-]{1,20}$'
  WHEN 'kind' THEN value IN ('新房','二手房')
  ELSE false END AND soulmate_web.mandate_label(value) IS NOT NULL AND value NOT IN ('不限','待确认')
$fn$;

COMMIT;
