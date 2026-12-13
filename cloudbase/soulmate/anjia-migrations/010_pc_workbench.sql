BEGIN;
CREATE SCHEMA anjia_pc;
REVOKE ALL ON SCHEMA anjia_pc FROM PUBLIC;
CREATE TABLE anjia_pc.node(
  key text PRIMARY KEY CHECK(length(key) BETWEEN 1 AND 100),public_key text NOT NULL,
  developer_fingerprint text NOT NULL CHECK(length(developer_fingerprint)=64),
  enabled boolean NOT NULL DEFAULT true,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE anjia_pc.request_nonce(
  node_key text NOT NULL REFERENCES anjia_pc.node,nonce uuid NOT NULL,expires_at timestamptz NOT NULL,
  PRIMARY KEY(node_key,nonce)
);
CREATE FUNCTION public.anjia_pc_node(node_key text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN
  RETURN (SELECT jsonb_build_object('key',n.key,'public_key',n.public_key)
    FROM anjia_pc.node n JOIN anjia_workbench.developer d ON d.fingerprint=n.developer_fingerprint
    WHERE n.key=node_key AND n.enabled);
END $fn$;
CREATE FUNCTION public.anjia_pc_session(node_key text,nonce_key uuid,expires_at timestamptz) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE identity jsonb;
BEGIN
  IF expires_at<=now() OR expires_at>now()+interval '2 minutes' THEN RAISE EXCEPTION '工作台请求已过期，请重试。'; END IF;
  SELECT jsonb_build_object('app',a.app_id,'open',a.open_id) INTO identity
    FROM anjia_pc.node n JOIN anjia_workbench.developer d ON d.fingerprint=n.developer_fingerprint
    JOIN anjia.account a ON encode(sha256(convert_to(a.app_id||':'||a.open_id,'UTF8')),'hex')=d.fingerprint
    WHERE n.key=node_key AND n.enabled;
  IF identity IS NULL THEN RAISE EXCEPTION '此工作台未获授权或已停用。'; END IF;
  DELETE FROM anjia_pc.request_nonce r WHERE r.expires_at<now()-interval '1 minute';
  INSERT INTO anjia_pc.request_nonce VALUES(node_key,nonce_key,expires_at) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RAISE EXCEPTION '工作台请求已处理，请使用新的请求签名。'; END IF;
  RETURN identity;
EXCEPTION WHEN raise_exception THEN
  RETURN jsonb_build_object('_business_error',SQLERRM);
END $fn$;
REVOKE ALL ON FUNCTION public.anjia_pc_node(text),public.anjia_pc_session(text,uuid,timestamptz) FROM PUBLIC;
DO $acl$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION public.anjia_pc_node(text),public.anjia_pc_session(text,uuid,timestamptz) FROM %I',role_name);
    END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN
    GRANT EXECUTE ON FUNCTION public.anjia_pc_node(text),public.anjia_pc_session(text,uuid,timestamptz) TO service_role;
  END IF;
END $acl$;
NOTIFY pgrst, 'reload schema';
COMMIT;
