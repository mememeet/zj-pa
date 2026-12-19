BEGIN;
-- Consultation messages remain in the case. Only an explicit choice keeps a
-- private copy, tied to the listing revision, outside the published profile.
CREATE TABLE IF NOT EXISTS soulmate_web.private_answer (
 namespace text NOT NULL, owner_id uuid NOT NULL, case_id uuid NOT NULL,
 listing_id uuid NOT NULL, listing_revision integer NOT NULL,
 reply_id uuid NOT NULL, question text NOT NULL, answer text NOT NULL,
 saved_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(namespace,reply_id)
);
CREATE INDEX IF NOT EXISTS private_answer_case ON soulmate_web.private_answer(namespace,owner_id,case_id);
CREATE TABLE IF NOT EXISTS soulmate_web.viewing_result (
 namespace text NOT NULL, buyer_id uuid NOT NULL, case_id uuid NOT NULL,
 demand_id uuid NOT NULL, demand_revision integer NOT NULL, listing_id uuid NOT NULL,
 appointment_revision integer NOT NULL, meetup_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
 choice text NOT NULL CHECK(choice IN ('discuss','skip','pause','report','finish')),
 recorded_at timestamptz NOT NULL DEFAULT now(), resumed_at timestamptz,
 PRIMARY KEY(namespace,case_id,demand_revision,appointment_revision,meetup_id)
);
CREATE INDEX IF NOT EXISTS viewing_result_demand ON soulmate_web.viewing_result(namespace,buyer_id,demand_id,demand_revision);
REVOKE ALL ON soulmate_web.private_answer,soulmate_web.viewing_result FROM PUBLIC,anon,authenticated;

DO $migration$
DECLARE ns text; proc regprocedure; src text; marker text; patch text;
BEGIN
 FOREACH ns IN ARRAY ARRAY['anjia','anjia_workbench'] LOOP
  proc=to_regprocedure(format('public.%I(text,text,text,jsonb,uuid)',ns||'_journey'));
  src=pg_get_functiondef(proc);
  IF strpos(src,'soulmate_web.private_answer')=0 THEN
   marker=format($old$INSERT INTO journey_message(case_id,actor_id,kind,body) VALUES(c.id,who,'seller_verified',body->>'text'); IF coalesce(body->>'sync_to_profile','true')<>'false' THEN PERFORM soulmate_web.sync_verified_answer_to_listing(%L,l.id,coalesce(nullif(body->>'question',''),c.data->>'question',''),body->>'text',body); END IF;$old$,ns);
   IF strpos(src,marker)=0 THEN RAISE EXCEPTION 'Missing seller answer guard in %',ns; END IF;
   patch=format($new$
     IF btrim(body->>'text')='' THEN RAISE EXCEPTION '请填写本次答复。'; END IF;
     WITH reply AS (
       INSERT INTO journey_message(case_id,actor_id,kind,body)
       VALUES(c.id,who,'seller_verified',body->>'text') RETURNING id
     )
     INSERT INTO soulmate_web.private_answer(namespace,owner_id,case_id,listing_id,listing_revision,reply_id,question,answer)
     SELECT %L,who,c.id,l.id,l.revision,reply.id,coalesce(c.data->>'question',''),body->>'text'
     FROM reply WHERE body->>'archive'='private';
   $new$,ns);
   src=replace(src,marker,patch);
   marker=$old$c.data=jsonb_set(c.data,ARRAY['visit_'||side],body->'text');$old$;
   IF strpos(src,marker)=0 THEN RAISE EXCEPTION 'Missing viewing guard in %',ns; END IF;
   patch=format($new$
     IF c.data ? ('visit_'||side) THEN RAISE EXCEPTION '本次看房已反馈。'; END IF;
     IF body ? 'followup' THEN
       IF side IS DISTINCT FROM 'buyer' OR coalesce(body->>'followup','') NOT IN ('discuss','skip','pause','report','finish')
          OR (body->>'followup'='finish' AND body->'consent' IS DISTINCT FROM 'true'::jsonb)
       THEN RAISE EXCEPTION '请买家本人确认本次看房进展。'; END IF;
       INSERT INTO soulmate_web.viewing_result(namespace,buyer_id,case_id,demand_id,demand_revision,listing_id,appointment_revision,choice)
       VALUES(%L,who,c.id,c.demand_id,c.demand_revision,l.id,coalesce((fields->>'revision')::integer,0),body->>'followup');
       IF body->>'followup' IN ('pause','finish') THEN
         c.data=c.data||'{"buyer_search":"paused"}';
         UPDATE journey_task SET state='canceled' WHERE case_id=c.id AND kind='buyer_consult' AND state IN ('queued','running');
       END IF;
       -- A report is a navigation choice only. It never confirms a deal.
       c.data=jsonb_set(c.data,'{visit_buyer}','"已看房"'::jsonb);
     ELSE
       c.data=jsonb_set(c.data,ARRAY['visit_'||side],body->'text');
     END IF;
   $new$,ns);
   src=replace(src,marker,patch);
   marker=$old$IF side='buyer' THEN c.data=c.data||'{"buyer_search":"active"}';$old$;
   IF strpos(src,marker)=0 THEN RAISE EXCEPTION 'Missing resume guard in %',ns; END IF;
   src=replace(src,marker,marker||format($new$
     UPDATE soulmate_web.viewing_result SET resumed_at=now()
      WHERE namespace=%L AND buyer_id=who AND case_id=c.id AND resumed_at IS NULL AND choice IN ('pause','finish');
   $new$,ns));
   src=replace(src,'已委托该需求，恢复自主找房须由本人明确选择。','这条需求已暂停，请先恢复自主找房。');
   EXECUTE src;
  END IF;
  proc=to_regprocedure(format('%I.journey_snapshot(%I.journey,uuid)',ns,ns));
  src=pg_get_functiondef(proc);
  IF strpos(src,'soulmate_web.private_answer')=0 THEN
   marker=$old$RETURN snap||jsonb_build_object('listing_city',city_name);$old$;
   IF strpos(src,marker)=0 THEN RAISE EXCEPTION 'Missing snapshot in %',ns; END IF;
   src=replace(src,marker,format($new$
    IF who=c.seller_id THEN
     snap=jsonb_set(snap,'{data,private_answers}',coalesce((SELECT jsonb_agg(jsonb_build_object(
       'question',q.question,'answer',q.answer,'revision',q.listing_revision) ORDER BY q.saved_at DESC)
       FROM soulmate_web.private_answer q WHERE q.namespace=%1$L AND q.owner_id=who AND q.case_id=c.id),'[]'));
    ELSIF who=c.buyer_id THEN
     snap=jsonb_set(snap,'{data,followup}',coalesce((SELECT to_jsonb(v.choice) FROM soulmate_web.viewing_result v
       WHERE v.namespace=%1$L AND v.buyer_id=who AND v.case_id=c.id AND v.demand_revision=c.demand_revision
        AND v.meetup_id='00000000-0000-0000-0000-000000000000' AND v.appointment_revision=coalesce((c.data#>>'{appointment,revision}')::int,0)),'null'));
    END IF;
   $new$,ns)||marker);
   EXECUTE src;
  END IF;
 END LOOP;
END $migration$;
COMMIT;
