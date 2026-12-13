BEGIN;
ALTER FUNCTION public.anjia_catalog_read(text,text,text,jsonb,text) SET SCHEMA anjia_catalog;
CREATE FUNCTION public.anjia_catalog_read(app_key text,user_key text,op text,arg jsonb,workspace_role text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN
  RETURN anjia_catalog.anjia_catalog_read(app_key,user_key,op,arg,workspace_role);
EXCEPTION WHEN raise_exception THEN
  RETURN jsonb_build_object('_business_error',SQLERRM);
END $fn$;
REVOKE ALL ON FUNCTION public.anjia_catalog_read(text,text,text,jsonb,text) FROM PUBLIC;
DO $acl$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION public.anjia_catalog_read(text,text,text,jsonb,text) FROM %I',role_name);
    END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN
    GRANT EXECUTE ON FUNCTION public.anjia_catalog_read(text,text,text,jsonb,text) TO service_role;
    REVOKE ALL ON FUNCTION anjia_catalog.anjia_catalog_read(text,text,text,jsonb,text) FROM service_role;
  END IF;
END $acl$;
NOTIFY pgrst, 'reload schema';
COMMIT;
