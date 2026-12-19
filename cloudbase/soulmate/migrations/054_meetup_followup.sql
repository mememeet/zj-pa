BEGIN;
-- Preserve the authorizing chat path for both direct and mediated meetings.
-- No follow-up is written to shared chat messages or fee decisions.
DO $m$ BEGIN
 IF to_regprocedure('soulmate_web.direct_before_054(text,jsonb,uuid)') IS NULL THEN
   ALTER FUNCTION soulmate_web.direct_connect_call(text,jsonb,uuid) RENAME TO direct_before_054;
   ALTER FUNCTION soulmate_web.broker_match_call(text,jsonb,uuid) RENAME TO match_before_054;
 END IF;
END $m$;

CREATE OR REPLACE FUNCTION soulmate_web.meeting_followup(owner_key text,arg jsonb,request_key uuid,is_direct boolean)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 action_name text=arg->>'action'; feedback text=arg->>'choice'; writing boolean=action_name='viewingFeedback';
 payload jsonb=arg; state jsonb; card jsonb; source record; ns text; saved viewing_result;
BEGIN
 IF writing THEN
   payload=jsonb_build_object('assistantId',arg->'assistantId','action',CASE WHEN is_direct THEN 'chatState' ELSE 'groupState' END,
     CASE WHEN is_direct THEN 'connectId' ELSE 'matchId' END, arg->(CASE WHEN is_direct THEN 'connectId' ELSE 'matchId' END));
 END IF;
 IF is_direct THEN
   state=direct_before_054(owner_key,payload,request_key);
   card=state->'connect';
 ELSE
   state=match_before_054(owner_key,payload,request_key);
   card=state->'match';
 END IF;
 IF NOT writing AND (card->>'myRole' IS DISTINCT FROM 'buyer' OR jsonb_typeof(state->'meetups') IS DISTINCT FROM 'array') THEN RETURN state; END IF;
 IF writing THEN
   IF card->>'myRole' IS DISTINCT FROM 'buyer' OR coalesce(feedback,'') NOT IN ('skip','discuss','report','pause','finish','resume')
     OR (feedback='finish' AND arg->'confirmed' IS DISTINCT FROM 'true'::jsonb)
     THEN RAISE EXCEPTION '请买家本人确认本次反馈。'; END IF;
   EXECUTE format('SELECT t.room,t.buyer_id,t.demand_id,t.demand_revision,t.listing_id,t.case_id,m.id,m.revision
     FROM %I t JOIN %I m ON m.%I=t.id AND m.case_id=t.case_id
     WHERE t.id=$1 AND t.buyer_owner=$2 AND t.buyer_bot=$3 AND t.status=''open'' AND m.id=$4 AND m.revision=$5
      AND m.status=''confirmed'' AND m.buyer_confirmed AND m.combination<>''broker_seller'' AND m.scheduled_at<=now()
     FOR UPDATE OF m,t', CASE WHEN is_direct THEN 'direct_connect' ELSE 'broker_match' END,
       CASE WHEN is_direct THEN 'direct_meetup' ELSE 'group_meetup' END,
       CASE WHEN is_direct THEN 'connect_id' ELSE 'match_id' END)
     INTO source USING (card->>'id')::uuid,owner_key,(arg->>'assistantId')::uuid,(arg->>'meetupId')::uuid,(arg->>'revision')::int;
   IF source.id IS NULL THEN RAISE EXCEPTION '预约已更新或还未到看房时间。'; END IF;
   ns=CASE source.room WHEN 'live' THEN 'anjia' ELSE 'anjia_workbench' END;
   SELECT * INTO saved FROM viewing_result v WHERE v.namespace=ns AND v.meetup_id=source.id AND v.appointment_revision=source.revision;
   IF feedback='resume' THEN
     IF saved.choice IS NULL OR saved.choice NOT IN ('pause','finish') THEN RAISE EXCEPTION '该需求未暂停。'; END IF;
     UPDATE viewing_result SET resumed_at=coalesce(resumed_at,now()) WHERE namespace=ns AND meetup_id=source.id AND appointment_revision=source.revision;
   ELSIF saved.choice IS NOT NULL THEN
     IF saved.choice<>feedback THEN RAISE EXCEPTION '本次看房已反馈。'; END IF;
   ELSE
     INSERT INTO viewing_result(namespace,buyer_id,case_id,demand_id,demand_revision,listing_id,appointment_revision,meetup_id,choice)
       VALUES(ns,source.buyer_id,source.case_id,source.demand_id,source.demand_revision,source.listing_id,source.revision,source.id,feedback);
   END IF;
 END IF;
 RETURN jsonb_set(state,'{meetups}',coalesce((
   SELECT jsonb_agg(x||jsonb_strip_nulls(jsonb_build_object('followup',v.choice,'resumedAt',v.resumed_at)) ORDER BY n)
   FROM jsonb_array_elements(state->'meetups') WITH ORDINALITY a(x,n)
   LEFT JOIN viewing_result v ON v.meetup_id=(x->>'id')::uuid AND v.appointment_revision=(x->>'revision')::int
    AND EXISTS(SELECT FROM mandate_party p WHERE p.owner_id=owner_key AND p.bot=(arg->>'assistantId')::uuid
      AND p.actor=v.buyer_id AND v.namespace=CASE p.room WHEN 'live' THEN 'anjia' ELSE 'anjia_workbench' END)
 ),'[]'));
END $fn$;
CREATE OR REPLACE FUNCTION soulmate_web.direct_connect_call(owner_key text,arg jsonb,request_key uuid)
RETURNS jsonb LANGUAGE sql SET search_path=pg_catalog,soulmate_web AS $fn$
 SELECT CASE WHEN arg->>'action' IN ('chatState','viewingFeedback','replyMeetup','createMeetup','sendMessage')
 THEN meeting_followup(owner_key,arg,request_key,true) ELSE direct_before_054(owner_key,arg,request_key) END
$fn$;
CREATE OR REPLACE FUNCTION soulmate_web.broker_match_call(owner_key text,arg jsonb,request_key uuid)
RETURNS jsonb LANGUAGE sql SET search_path=pg_catalog,soulmate_web AS $fn$
 SELECT CASE WHEN arg->>'action' IN ('groupState','viewingFeedback','replyMeetup','createMeetup','sendMessage')
 THEN meeting_followup(owner_key,arg,request_key,false) ELSE match_before_054(owner_key,arg,request_key) END
$fn$;
CREATE INDEX IF NOT EXISTS viewing_meeting ON soulmate_web.viewing_result(meetup_id,appointment_revision);
REVOKE ALL ON FUNCTION soulmate_web.direct_connect_call(text,jsonb,uuid),soulmate_web.broker_match_call(text,jsonb,uuid),
 soulmate_web.direct_before_054(text,jsonb,uuid),soulmate_web.match_before_054(text,jsonb,uuid),
 soulmate_web.meeting_followup(text,jsonb,uuid,boolean) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
