BEGIN;
-- Native WeChat uploads use a server-issued, path-specific PG Storage signature.
-- Such objects have no auth.uid(). The existing intent and exact random path are
-- the ownership proof; retain all assistant, bucket, size and MIME checks.
DO $native_assets$
DECLARE target regprocedure; body text; old_clause text; new_clause text;
BEGIN
 target='public.soulmate_web_call_internal(text,text,jsonb,uuid)'::regprocedure;
 body=pg_get_functiondef(target);
 old_clause='AND o.owner_id=owner_key AND (o.metadata->>''size'')::bigint=f.size_bytes';
 new_clause='AND (o.owner_id=owner_key OR (o.owner_id IS NULL AND owner_key ~ ''^wechat:[a-f0-9]{64}$'' AND split_part(o.name,''/'',1)=md5(owner_key))) AND (o.metadata->>''size'')::bigint=f.size_bytes';
 IF strpos(body,old_clause)=0 THEN RAISE EXCEPTION 'Native asset patch target missing'; END IF;
 EXECUTE replace(body,old_clause,new_clause);
END $native_assets$;
COMMIT;
