BEGIN;
-- Compare common room-count spellings without changing the user's saved wording.
CREATE FUNCTION soulmate_web.room_key(value text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog AS $fn$
 SELECT CASE WHEN btrim(value) ~ '^[一二两三四五六七八九1-9](居|室|房)$'
  THEN translate(left(btrim(value),1),'一二两三四五六七八九','1223456789')
  ELSE btrim(value) END
$fn$;
DO $room_alias$
DECLARE schema_key text; target regprocedure; body text; old_clause text; new_clause text;
BEGIN
 FOREACH schema_key IN ARRAY ARRAY['anjia','anjia_workbench'] LOOP
  target=to_regprocedure(format('%I.read_business(uuid,text,jsonb)',schema_key));
  body=pg_get_functiondef(target);
  old_clause='OR rooms=f->>''rooms''';
  new_clause='OR soulmate_web.room_key(rooms)=soulmate_web.room_key(f->>''rooms'')';
  IF body IS NULL OR strpos(body,old_clause)=0 THEN RAISE EXCEPTION 'Room filter patch target missing: %',target; END IF;
  EXECUTE replace(body,old_clause,new_clause);
  target=to_regprocedure(format('public.%I(text,text,text,jsonb,uuid)',schema_key||'_journey'));
  body=pg_get_functiondef(target);
  old_clause='OR pub.rooms=fields->>''rooms''';
  new_clause='OR soulmate_web.room_key(pub.rooms)=soulmate_web.room_key(fields->>''rooms'')';
  IF body IS NULL OR strpos(body,old_clause)=0 THEN RAISE EXCEPTION 'Journey room filter patch target missing: %',target; END IF;
  EXECUTE replace(body,old_clause,new_clause);
 END LOOP;
END $room_alias$;
COMMIT;
