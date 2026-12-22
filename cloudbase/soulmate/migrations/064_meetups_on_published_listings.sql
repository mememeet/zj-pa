-- The existing handler verifies participants and versions. Do not reveal the
-- listing status until it has authorized the conversation.
DO $upgrade$ BEGIN
 IF to_regprocedure('soulmate_web.meeting_before_064(text,jsonb,uuid,boolean)') IS NULL THEN
  ALTER FUNCTION soulmate_web.meeting_followup(text,jsonb,uuid,boolean) RENAME TO meeting_before_064;
 END IF;
END $upgrade$;

CREATE OR REPLACE FUNCTION soulmate_web.meeting_followup(owner_key text,arg jsonb,request_key uuid,is_direct boolean)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 result jsonb;
 active boolean;
 conversation record;
 scheduling boolean := arg->>'action'='createMeetup' OR
   (arg->>'action'='replyMeetup' AND arg->>'decision' IN ('counter','confirm'));
BEGIN
 result := meeting_before_064(owner_key,arg,request_key,is_direct);
 IF result IS NULL OR result ? '_soulmate_error' THEN RETURN result; END IF;
 IF is_direct THEN
  SELECT room,listing_id,seller_id INTO STRICT conversation FROM direct_connect WHERE id=(arg->>'connectId')::uuid;
 ELSE
  SELECT room,listing_id,seller_id INTO STRICT conversation FROM broker_match WHERE id=(arg->>'matchId')::uuid;
 END IF;
 -- Serialize a new booking with withdrawal. A rejected write and its notices
 -- roll back together. Cancellation, decline and history remain available.
 EXECUTE format('SELECT status=''published'' FROM %I.listing WHERE id=$1 AND seller_id=$2%s',
   CASE conversation.room WHEN 'live' THEN 'anjia' ELSE 'anjia_workbench' END,
   CASE WHEN scheduling THEN ' FOR SHARE' ELSE '' END)
 INTO active USING conversation.listing_id,conversation.seller_id;
 IF scheduling AND active IS NOT TRUE THEN
  RAISE EXCEPTION '房源已停止公开，无法新增、确认或改期。';
 END IF;
 RETURN result||jsonb_build_object('canScheduleMeetup',active IS TRUE);
END $fn$;
REVOKE ALL ON FUNCTION soulmate_web.meeting_followup(text,jsonb,uuid,boolean)
 FROM PUBLIC,anon,authenticated,service_role;
