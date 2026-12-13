BEGIN;
ALTER FUNCTION public.anjia_business(text,text,text,jsonb,uuid) SET SCHEMA anjia;
CREATE FUNCTION public.anjia_business(app_key text,user_key text,op text,arg jsonb,request_key uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN
  RETURN anjia.anjia_business(app_key,user_key,op,arg,request_key);
EXCEPTION WHEN raise_exception THEN
  -- Preserve domain denials across the CloudBase gateway. The failed operation
  -- rolls back inside this block before returning a user-facing error.
  RETURN jsonb_build_object('_business_error',SQLERRM);
END $fn$;
REVOKE ALL ON FUNCTION public.anjia_business(text,text,text,jsonb,uuid) FROM PUBLIC;
DO $acl$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION public.anjia_business(text,text,text,jsonb,uuid) FROM %I',role_name);
    END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN
    GRANT EXECUTE ON FUNCTION public.anjia_business(text,text,text,jsonb,uuid) TO service_role;
    REVOKE ALL ON FUNCTION anjia.anjia_business(text,text,text,jsonb,uuid) FROM service_role;
  END IF;
END $acl$;
NOTIFY pgrst, 'reload schema';
COMMIT;
