BEGIN;
-- Only the mini program opts in. An existing or concurrently chosen name always wins.
DO $mini$
DECLARE body text=pg_get_functiondef('soulmate_web.overview_call(text,text,jsonb,uuid)'::regprocedure);
BEGIN
 body=replace(body,'IF op=''overviewState'' THEN RETURN soulmate_web.overview_snapshot(owner_key); END IF;',
 $init$IF op='overviewState' THEN
  IF arg->'useDefaultName'='true'::jsonb THEN
   INSERT INTO overview_profile(owner_id,name) VALUES(owner_key,'小安')
    ON CONFLICT(owner_id) DO NOTHING;
   RETURN soulmate_web.overview_snapshot(owner_key)||jsonb_build_object('draftScope',md5(owner_key));
  END IF;
  RETURN soulmate_web.overview_snapshot(owner_key);
 END IF;$init$);
 IF strpos(body,'useDefaultName')=0 THEN RAISE EXCEPTION 'Unexpected overview handler'; END IF;
 EXECUTE body;
END $mini$;
COMMIT;
