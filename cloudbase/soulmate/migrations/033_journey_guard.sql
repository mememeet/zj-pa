BEGIN;
-- A proposal binds exactly one time. A principal proposing it consents to that
-- time only. A delegate can suggest a time but cannot vote for either party.
CREATE FUNCTION soulmate_web.next_appointment(current_data jsonb, speaker text, action text, payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
DECLARE
 a jsonb=current_data->'appointment';
 phase text=a->>'status';
 decision text=payload->>'decision';
 version integer=coalesce((a->>'revision')::integer,0);
 proposed text=payload->>'time';
BEGIN
 IF current_data->'conversation_open' IS DISTINCT FROM 'true'::jsonb THEN
  RAISE EXCEPTION '请先开通共同会话。';
 END IF;
 IF payload ? 'appointment_revision' AND payload->'appointment_revision' IS DISTINCT FROM to_jsonb(version) THEN
  RAISE EXCEPTION '预约已更新，请重新查看。';
 END IF;
 IF action='visit' THEN
  IF speaker='broker' OR phase IS DISTINCT FROM 'confirmed' OR
     jsonb_typeof(payload->'text') IS DISTINCT FROM 'string' OR length(btrim(payload->>'text')) NOT BETWEEN 1 AND 1000 THEN
   RAISE EXCEPTION '请先确认预约，再由本人填写反馈。';
  END IF;
  RETURN a;
 END IF;
 IF current_data ?| ARRAY['visit_buyer','visit_seller','terms'] THEN RAISE EXCEPTION '已记录看房结果，不能修改预约。'; END IF;
 IF action='book' THEN
  IF phase IS NOT NULL AND phase NOT IN ('declined','canceled','expired') THEN RAISE EXCEPTION '已有预约，请在原预约中回复。'; END IF;
  decision='propose';
 ELSE
  IF speaker='broker' THEN RAISE EXCEPTION '仅买卖双方本人可以回复预约。'; END IF;
  IF phase='confirmed' AND (a->>'time')::timestamptz<=clock_timestamp() THEN
   RAISE EXCEPTION '约定时间已过，不能再更改预约。';
  END IF;
  IF phase='expired' THEN RAISE EXCEPTION '预约时间或授权已失效。'; END IF;
  IF phase IS NULL OR phase NOT IN ('proposed','countered','confirmed') THEN RAISE EXCEPTION '没有可回复的预约。'; END IF;
  IF action='bookingAccept' THEN
   IF speaker<>'buyer' OR phase<>'countered' OR jsonb_typeof(payload->'accept') IS DISTINCT FROM 'boolean' THEN
    RAISE EXCEPTION '请买家本人确认本次改期。';
   END IF;
   decision=CASE WHEN payload->'accept'='true'::jsonb THEN 'confirm' ELSE 'cancel' END;
  END IF;
  IF decision IS NULL OR decision NOT IN ('counter','confirm','decline','cancel') THEN RAISE EXCEPTION '请选择预约回复。'; END IF;
  -- The original transport uses cancel to end a request. Before the
  -- recipient has agreed this is a refusal, after agreement a cancellation.
  IF action='bookingReply' AND decision='cancel' AND phase<>'confirmed' AND a ? 'proposed_by'
     AND a->>(speaker||'_confirmed')='false' THEN decision='decline'; END IF;
  IF decision IN ('confirm','decline') AND (phase='confirmed' OR a->>(speaker||'_confirmed')='true') THEN
   RAISE EXCEPTION '你已确认该时间，可以改期或取消。';
  END IF;
 END IF;
 IF decision IN ('propose','counter') THEN
  IF proposed IS NULL OR proposed !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]{1,6})?)?(Z|[+-][0-9]{2}:[0-9]{2})$'
     OR proposed::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION '请指定未来的看房时间和时区。'; END IF;
  IF decision='counter' AND proposed::timestamptz=(a->>'time')::timestamptz THEN RAISE EXCEPTION '请选择不同的改期时间。'; END IF;
  a=jsonb_build_object('time',proposed,'status',CASE WHEN decision='counter' THEN 'countered' ELSE 'proposed' END,
    'proposed_by',speaker,'buyer_confirmed',speaker='buyer','seller_confirmed',speaker='seller');
  IF speaker='broker' THEN a=a||jsonb_build_object('grant_version',md5(current_data->>'joint_grants')); END IF;
 ELSIF decision='confirm' THEN
  IF a->>'time' IS NULL OR (a->>'time')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION '时间已过，请重新约看。'; END IF;
  a=jsonb_set(a,ARRAY[speaker||'_confirmed'],'true');
  IF a @> '{"buyer_confirmed":true,"seller_confirmed":true}' THEN
   a=(a-'grant_version')||'{"status":"confirmed"}';
  END IF;
 ELSE
  a=(a-'grant_version')||jsonb_build_object('status',CASE WHEN decision='decline' THEN 'declined' ELSE 'canceled' END,'ended_by',speaker);
 END IF;
 RETURN a||jsonb_build_object('revision',version+1);
EXCEPTION WHEN data_exception THEN RAISE EXCEPTION '请核对预约时间和版本。';
END $fn$;
REVOKE ALL ON FUNCTION soulmate_web.next_appointment(jsonb,text,text,jsonb) FROM PUBLIC;

-- Older rows used an implicit buyer proposal / seller counteroffer. Expire
-- outstanding broker suggestions when the precise joint consent ends.
CREATE FUNCTION soulmate_web.appointment_state(data jsonb, joint boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $fn$
DECLARE a jsonb=data->'appointment';
BEGIN
 IF a IS NULL THEN RETURN NULL; END IF;
 IF a->>'status' IN ('proposed','countered') THEN
  IF a->>'proposed_by' IS NULL THEN
   a=a||jsonb_build_object('buyer_confirmed',a->>'status'='proposed','seller_confirmed',a->>'status'='countered');
  END IF;
  IF (a->>'proposed_by'='broker' AND (NOT joint OR a->>'grant_version' IS DISTINCT FROM md5(data->>'joint_grants')))
     OR a->>'time' IS NULL OR (a->>'time')::timestamptz<=now() THEN
   a=a||'{"status":"expired"}';
  END IF;
 END IF;
 RETURN a;
EXCEPTION WHEN data_exception THEN RETURN a||'{"status":"expired"}';
END $fn$;
REVOKE ALL ON FUNCTION soulmate_web.appointment_state(jsonb,boolean) FROM PUBLIC;

-- Install the same rules in both existing journey engines. Keep the original
-- workspace binding, transaction, receipts, payments and event sequence.
DO $guard$
DECLARE ns text; target regprocedure; body text; i int; j int;
BEGIN
 FOREACH ns IN ARRAY ARRAY['anjia','anjia_workbench'] LOOP
  EXECUTE format($acl$
   CREATE FUNCTION %1$I.case_access(c %1$I.journey, actor uuid, scope text)
   RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,%1$I AS $f$
    SELECT EXISTS (
     SELECT FROM listing l JOIN demand d ON d.id=c.demand_id AND d.owner_id=c.buyer_id
      JOIN broker b ON b.account_id=actor AND b.city=l.city AND b.status='approved'
     WHERE l.id=c.listing_id AND l.seller_id=c.seller_id AND l.status='published'
      AND l.revision=c.listing_revision AND d.revision=c.demand_revision
      AND c.status NOT IN ('closed','completed','withdrawal_review','dispute')
      AND ('%1$I' <> 'anjia_workbench' OR NOT c.test_mode OR
        (soulmate_web.review_party(soulmate_web.owner_for_actor('anjia_workbench',actor),c.buyer_id)
         AND soulmate_web.review_party(soulmate_web.owner_for_actor('anjia_workbench',actor),c.seller_id)))
      AND actor NOT IN (c.buyer_id,c.seller_id)
      AND (
       (scope='case' AND actor::text IN (c.data#>>'{handling_buyer,broker}',c.data#>>'{handling_seller,broker}'))
       OR EXISTS (SELECT FROM journey_grant g WHERE g.case_id=c.id AND g.broker_id=actor
        AND g.client_id=CASE g.side WHEN 'buyer' THEN c.buyer_id ELSE c.seller_id END
        AND g.ended_at IS NULL AND g.expires_at>now() AND g.fields->>'city'=l.city)
      )
    )
   $f$;
   CREATE FUNCTION %1$I.joint_active(c %1$I.journey)
   RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,%1$I AS $f$
    SELECT coalesce(c.data @> '{"conversation_open":true,"joint_buyer":true,"joint_seller":true}'
      AND c.data->>'joint_grants'=(SELECT string_agg(g.id::text||':'||g.accepted_at::text,',' ORDER BY g.id)
       FROM journey_grant g WHERE g.case_id=c.id AND g.ended_at IS NULL AND g.expires_at>now()
        AND case_access(c,g.broker_id,'grant')),false)
   $f$;
   REVOKE ALL ON FUNCTION %1$I.case_access(%1$I.journey,uuid,text),%1$I.joint_active(%1$I.journey) FROM PUBLIC;
   ALTER FUNCTION %1$I.journey_snapshot(%1$I.journey,uuid) RENAME TO journey_snapshot_before_guard;
   CREATE FUNCTION %1$I.journey_snapshot(c %1$I.journey,who uuid)
   RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,%1$I AS $f$
   DECLARE snap jsonb; shared boolean; a jsonb; city_name text; stale boolean;
   BEGIN
    snap=journey_snapshot_before_guard(c,who);
    SELECT l.city, l.revision<>c.listing_revision OR l.status<>'published' OR d.revision<>c.demand_revision
     INTO city_name,stale FROM listing l JOIN demand d ON d.id=c.demand_id WHERE l.id=c.listing_id;
    shared=joint_active(c);
    a=soulmate_web.appointment_state(c.data,shared);
    IF snap->>'side'='broker' THEN
     IF NOT case_access(c,who,'case') THEN RETURN NULL; END IF;
     shared=shared AND case_access(c,who,'grant');
     snap=jsonb_set(snap,'{data,conversation_open}',to_jsonb(shared));
     IF NOT shared THEN snap=snap||'{"messages":[]}'; a=NULL; END IF;
     -- A service assignment alone conveys neither past grants nor consultations.
     snap=snap||jsonb_build_object(
      'grants',(SELECT coalesce(jsonb_agg(x),'[]') FROM jsonb_array_elements(snap->'grants') x
       WHERE x->>'ended_at' IS NULL AND (x->>'expires_at')::timestamptz>now()),
      'broker_chats',(SELECT coalesce(jsonb_agg(x),'[]') FROM jsonb_array_elements(snap->'broker_chats') x WHERE x->>'status'<>'closed'),
      'agents',(SELECT coalesce(jsonb_agg(x),'[]') FROM jsonb_array_elements(snap->'agents') x JOIN journey_task t ON t.id=(x->>'id')::uuid
        JOIN journey_grant g ON g.case_id=c.id AND g.side=t.context->>'grant_side' AND g.broker_id=who
        WHERE t.owner_id=who AND g.accepted_at<=t.created_at AND g.ended_at IS NULL AND g.expires_at>now()));
    ELSE
     snap=jsonb_set(snap,'{data,own_grant}',to_jsonb(EXISTS(SELECT FROM journey_grant g
      WHERE g.case_id=c.id AND g.client_id=who AND g.ended_at IS NULL AND g.expires_at>now())));
     IF stale THEN snap=jsonb_set(snap,'{data,conditions_changed}','true'); END IF;
     snap=jsonb_set(snap,'{data,delegates}',(SELECT coalesce(jsonb_agg(jsonb_build_object('name',b.name,'side',g.side) ORDER BY g.side),'[]')
       FROM journey_grant g JOIN broker b ON b.account_id=g.broker_id WHERE g.case_id=c.id AND g.ended_at IS NULL
       AND g.expires_at>now() AND case_access(c,g.broker_id,'grant')));
    END IF;
    IF a IS NOT NULL THEN snap=jsonb_set(snap,'{data,appointment}',a-'grant_version'); END IF;
    snap=jsonb_set(snap,'{messages}',(SELECT coalesce(jsonb_agg(x||jsonb_build_object('sender_role',
      CASE x->>'actor_id' WHEN c.buyer_id::text THEN 'buyer' WHEN c.seller_id::text THEN 'seller' ELSE 'broker' END) ORDER BY ord),'[]')
     FROM jsonb_array_elements(snap->'messages') WITH ORDINALITY AS msg(x,ord)));
    RETURN snap||jsonb_build_object('listing_city',city_name);
   END $f$;
   REVOKE ALL ON FUNCTION %1$I.journey_snapshot_before_guard(%1$I.journey,uuid),%1$I.journey_snapshot(%1$I.journey,uuid) FROM PUBLIC;
  $acl$,ns);

  target=to_regprocedure(format('public.%I(text,text,text,jsonb,uuid)',ns||'_journey'));
  body=pg_get_functiondef(target);
  IF strpos(body,'RETURN old.result;')=0 THEN RAISE EXCEPTION 'Unexpected journey receipt in %',ns; END IF;
  body=replace(body,'RETURN old.result;',$replay$
    IF old.result->>'side'='broker' THEN
     SELECT * INTO c FROM journey WHERE id=(old.result->>'id')::uuid;
     IF NOT FOUND OR NOT case_access(c,who,'case') OR
       (op IN ('book','message') AND NOT (case_access(c,who,'grant') AND joint_active(c)))
      THEN RAISE EXCEPTION '事项授权已失效。'; END IF;
     RETURN journey_snapshot(c,who);
    END IF;
    RETURN old.result;
  $replay$);
  i=strpos(body,'WHERE who IN(j.buyer_id,j.seller_id) OR staff OR EXISTS');
  j=strpos(body,'''agent_preparation'',');
  IF i=0 OR j<=i THEN RAISE EXCEPTION 'Unexpected journey home in %',ns; END IF;
  body=left(body,i-1)||$home$WHERE who IN(j.buyer_id,j.seller_id) OR staff OR
      ((EXISTS(SELECT FROM journey_grant g WHERE g.case_id=j.id AND g.broker_id=who)
        OR who::text IN (j.data#>>'{handling_buyer,broker}',j.data#>>'{handling_seller,broker}'))
        AND case_access(j,who,'case'))),'[]'),
    $home$||substr(body,j);
  i=strpos(body,'INSERT INTO journey(listing_id,demand_id,');
  IF i=0 THEN RAISE EXCEPTION 'Unexpected journey open in %',ns; END IF;
  body=left(body,i-1)||$consult$
   IF body->'consult_consent' IS DISTINCT FROM 'true'::jsonb OR jsonb_typeof(body->'question') IS DISTINCT FROM 'string'
      OR length(btrim(body->>'question')) NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION '请确认咨询内容与发送范围。'; END IF;
   IF arg ? 'listing_revision' AND arg->'listing_revision' IS DISTINCT FROM to_jsonb(l.revision) THEN RAISE EXCEPTION '挂牌版本已更新，请重新查看。'; END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended(l.id::text||(arg->>'demand')::uuid::text,0));
   SELECT * INTO c FROM journey WHERE listing_id=l.id AND demand_id=(arg->>'demand')::uuid;
   IF FOUND THEN
    IF c.buyer_id<>who OR c.seller_id<>l.seller_id OR c.listing_revision<>l.revision OR c.demand_revision<>(arg->>'demand_revision')::int
       OR c.status IN ('closed','completed','dispute','withdrawal_review') OR c.data->>'question' IS DISTINCT FROM body->>'question'
    THEN RAISE EXCEPTION '已有对接记录，请查看原事项。'; END IF;
    result=journey_snapshot(c,who);
    INSERT INTO journey_operation VALUES(who,request_key,h,result); RETURN result;
   END IF;
   $consult$||substr(body,i);

  i=strpos(body,'IF c.revision<>(arg->>''revision'')::integer');
  j=strpos(body,'IF op NOT IN(''close'',''revoke''');
  IF i=0 OR j<=i THEN RAISE EXCEPTION 'Unexpected journey lock in %',ns; END IF;
  body=left(body,i-1)||$lock$
   IF arg->'revision' IS DISTINCT FROM to_jsonb(c.revision) THEN RAISE EXCEPTION '事项已更新，请重新打开。'; END IF;
   SELECT * INTO l FROM listing WHERE id=c.listing_id AND seller_id=c.seller_id FOR SHARE;
   IF NOT FOUND THEN RAISE EXCEPTION '原挂牌已失效。'; END IF;
   PERFORM 1 FROM demand WHERE id=c.demand_id AND owner_id=c.buyer_id FOR SHARE;
   IF NOT FOUND THEN RAISE EXCEPTION '原需求已失效。'; END IF;
   IF side IS NULL OR op IN ('book','bookingReply','bookingAccept','delegate','jointConsent','handling') THEN
    PERFORM 1 FROM journey_grant WHERE case_id=c.id FOR SHARE;
    PERFORM 1 FROM broker b WHERE b.account_id=who OR b.account_id IN (SELECT g.broker_id FROM journey_grant g WHERE g.case_id=c.id)
      OR (op IN ('delegate','handling') AND b.account_id::text=body->>'broker') ORDER BY b.account_id FOR SHARE;
   END IF;
   IF side IS NULL AND NOT staff THEN
    IF NOT case_access(c,who,'case') THEN RAISE EXCEPTION '事项授权已失效。'; END IF;
    IF op IN ('book','bookingReply','bookingAccept','message') AND NOT (case_access(c,who,'grant') AND joint_active(c))
    THEN RAISE EXCEPTION '未获共同会话授权。'; END IF;
   END IF;
   IF (op IN ('delegate','revoke') OR (op='jointConsent' AND body->'consent'='false'::jsonb))
      AND c.data#>>'{appointment,proposed_by}'='broker' AND c.data#>>'{appointment,status}'='proposed' THEN
    c.data=jsonb_set(c.data,'{appointment,status}','"expired"');
   END IF;
   IF op IN ('delegate','revoke') THEN
    c.data=c.data||'{"joint_buyer":false,"joint_seller":false,"joint_grants":null}';
   END IF;
   IF op IN ('delegate','handling') AND (body->>'broker')::uuid IN (c.buyer_id,c.seller_id)
   THEN RAISE EXCEPTION '请选择买卖双方以外的经纪人。'; END IF;
   IF op='jointConsent' AND (jsonb_typeof(body->'consent') IS DISTINCT FROM 'boolean' OR
     (body->'consent'='true'::jsonb AND NOT EXISTS(SELECT FROM journey_grant g WHERE g.case_id=c.id AND case_access(c,g.broker_id,'grant'))))
   THEN RAISE EXCEPTION '请核对有效委托及共同会话授权。'; END IF;
   IF op IN ('delegate','connectConfirm') AND body->'consent' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION '请本人确认授权。'; END IF;
   $lock$||substr(body,j);
  i=strpos(body,'WHEN ''book'' THEN');
  j=strpos(body,'WHEN ''terms'' THEN');
  IF i=0 OR j<=i THEN RAISE EXCEPTION 'Unexpected journey appointments in %',ns; END IF;
  body=left(body,i-1)||$appointments$
   WHEN 'book','bookingReply','bookingAccept','visit' THEN
    IF side IS NULL AND (staff OR NOT case_access(c,who,'grant') OR NOT joint_active(c)) THEN RAISE EXCEPTION '未获共同会话授权。'; END IF;
    IF c.data->>'conditions_changed'='true' THEN RAISE EXCEPTION '事项版本已失效。'; END IF;
    IF c.data ? 'appointment' THEN
     c.data=jsonb_set(c.data,'{appointment}',soulmate_web.appointment_state(c.data,joint_active(c)));
    END IF;
    fields=soulmate_web.next_appointment(c.data,coalesce(side,'broker'),op,body);
    IF op='visit' THEN
     c.data=jsonb_set(c.data,ARRAY['visit_'||side],body->'text');
     node=CASE side WHEN 'buyer' THEN '07-V09' ELSE '07-V10' END;
    ELSE
     UPDATE journey_task SET state='superseded' WHERE case_id=c.id AND kind='buyer_booking' AND state IN('queued','running','done','failed');
     c.data=jsonb_set(c.data,'{appointment}',fields);
     node=CASE WHEN op='book' THEN '07-V01' WHEN op='bookingAccept' THEN '07-V05'
      WHEN fields->>'status'='countered' THEN '07-V04' WHEN fields->>'status' IN ('canceled','declined') THEN '07-V06' ELSE '07-V07' END;
     IF op='book' AND side='buyer' THEN
      SELECT id INTO room_key FROM journey_room WHERE case_id=c.id AND owner_id=who AND agent_role='buyer';
      INSERT INTO journey_task(room_id,case_id,owner_id,agent_role,kind,case_revision,listing_revision,context)
       VALUES(room_key,c.id,who,'buyer','buyer_booking',c.revision,l.revision,jsonb_build_object('appointment_time',fields->>'time','time_zone','Asia/Shanghai',
        'source',jsonb_build_object('id',l.id,'revision',l.revision,'facts',l.facts),'scope','仅整理预约及待核事项；改期和确认必须交双方本人'));
     END IF;
    END IF;
   $appointments$||substr(body,j);
  -- A pending proposal cannot survive a change of listing/demand revision.
  body=replace(body,'IF c.data->>''reconfirm_buyer''=''true'' AND c.data->>''reconfirm_seller''=''true'' THEN c.listing_revision=l.revision;',
   $reconfirm$IF c.data->>'reconfirm_buyer'='true' AND c.data->>'reconfirm_seller'='true' THEN
     IF c.listing_revision<>l.revision OR NOT EXISTS(SELECT FROM demand WHERE id=c.demand_id AND revision=c.demand_revision) THEN
      c.data=c.data-'appointment'-'visit_buyer'-'visit_seller';
     END IF;
     c.listing_revision=l.revision;$reconfirm$);
  body=replace(body,'SET data=c.data,status=c.status,listing_revision=c.listing_revision,',
    'SET data=c.data,status=c.status,demand_revision=c.demand_revision,listing_revision=c.listing_revision,');
  EXECUTE body;
 END LOOP;
END $guard$;
-- Re-evaluate authorization on every job lease and read. Cached event parts
-- must not become an alternate way to read a withdrawn conversation.
DO $projection$
DECLARE body text;
BEGIN
 body=pg_get_functiondef('soulmate_web.journey_job_valid(soulmate_web.agent_job)'::regprocedure);
 IF strpos(body,'AND g.accepted_at<=t.created_at')=0 THEN RAISE EXCEPTION 'Unexpected journey job guard'; END IF;
 EXECUTE replace(body,'AND g.accepted_at<=t.created_at',
   'AND g.accepted_at<=t.created_at AND %1$I.case_access(c,t.owner_id,''grant'')');

 -- Case access does not imply access to other listings or withdrawn public
 -- handoffs. Filter the task snapshot again when the agent actually reads it.
 body=pg_get_functiondef('soulmate_web.agent_call_v8(text,text,jsonb,uuid)'::regprocedure);
 IF strpos(body,'hash=encode(sha256(convert_to((raw->''context'')::text')=0 THEN RAISE EXCEPTION 'Unexpected journey context'; END IF;
 body=replace(body,'hash=encode(sha256(convert_to((raw->''context'')::text',$candidates$
  IF raw->>'agent_role'='broker' AND raw->'context' ? 'candidates' THEN
   EXECUTE format($filter$
    SELECT coalesce(jsonb_agg(item ORDER BY ord),'[]') FROM jsonb_array_elements($1) WITH ORDINALITY AS cards(item,ord)
     WHERE ($2='buyer' AND soulmate_web.seller_broker_visible($3,(item->>'id')::uuid)
       AND EXISTS(SELECT FROM %1$I.listing l WHERE l.id=(item->>'id')::uuid AND l.status='published'
        AND l.updated_at<=$4 AND l.city=item->>'city'))
      OR ($2='seller' AND EXISTS(SELECT FROM %1$I.handoff h JOIN %1$I.demand d ON d.id=h.demand_id AND d.revision=h.revision
        WHERE h.id=(item->>'id')::uuid AND h.closed_at IS NULL AND h.audience='approved_city_brokers'
         AND NOT EXISTS(SELECT FROM %1$I.service_opportunity o WHERE o.handoff_id=h.id AND o.ended_at IS NULL AND o.broker_id<>$5)
         AND NOT EXISTS(SELECT FROM %1$I.journey j JOIN %1$I.journey_grant g ON g.case_id=j.id
          WHERE j.demand_id=h.demand_id AND g.side='buyer' AND g.ended_at IS NULL AND g.expires_at>now() AND g.broker_id<>$5)))
   $filter$,schema_key) INTO value USING raw#>'{context,candidates}',raw#>>'{context,grant_side}',owner_key,j.created_at,(raw->>'owner_id')::uuid;
   raw=jsonb_set(raw,'{context,candidates}',value);
  END IF;
  hash=encode(sha256(convert_to((raw->'context')::text$candidates$);
 EXECUTE replace(body,'ELSIF op=''jobListings'' THEN',$listing$
 ELSIF op='jobListings' THEN
  IF j.kind='broker_handoff' THEN RAISE EXCEPTION '请使用本事项已授权的候选资料。'; END IF;
 $listing$);

 body=pg_get_functiondef('soulmate_web.snapshot(text,uuid)'::regprocedure);
 IF strpos(body,'jsonb_agg(to_jsonb(m) ORDER BY m.created_at,m.id)')=0 THEN RAISE EXCEPTION 'Unexpected journey event projection'; END IF;
 EXECUTE replace(body,'jsonb_agg(to_jsonb(m) ORDER BY m.created_at,m.id)',
  $events$jsonb_agg(CASE WHEN a.role='broker' AND m.kind='event' AND m.parts#>>'{0,channel}'='journey'
    THEN to_jsonb(m)-'parts'||jsonb_build_object('parts','[]'::jsonb) ELSE to_jsonb(m) END ORDER BY m.created_at,m.id)$events$);

 body=pg_get_functiondef('public.soulmate_web_call_internal(text,text,jsonb,uuid)'::regprocedure);
 IF strpos(body,'RETURN old.result;')=0 THEN RAISE EXCEPTION 'Unexpected operation receipt'; END IF;
 EXECUTE replace(body,'RETURN old.result;', $retry$
  IF old.result#>>'{state,assistant,role}'='broker' OR old.result#>>'{assistant,role}'='broker' THEN
   answer=soulmate_web.snapshot(owner_key,coalesce(bot_key,(old.result#>>'{assistant,id}')::uuid));
   IF old.result ? 'assistant' THEN RETURN answer; END IF;
   IF op='business' AND arg->>'channel'='journey' AND arg->'input' ? 'case' THEN
    SELECT x INTO business FROM jsonb_array_elements(answer#>'{journeys,cases}') x
      WHERE x->>'id'=arg#>>'{input,case}';
    IF business IS NULL OR (arg->>'action' IN ('book','message') AND business#>>'{data,conversation_open}' IS DISTINCT FROM 'true')
    THEN RAISE EXCEPTION '事项授权已失效。'; END IF;
    RETURN jsonb_build_object('state',answer,'result',business);
   END IF;
   RETURN jsonb_set(old.result,'{state}',answer);
  END IF;
  RETURN old.result;
 $retry$);
END $projection$;

-- Wake the other participants on the existing content-free owner channel.
CREATE FUNCTION soulmate_web.notify_journey() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
DECLARE peer text;
BEGIN
 FOR peer IN EXECUTE format($query$
  SELECT DISTINCT soulmate_web.owner_for_actor(%1$L,u.id)
  FROM (SELECT buyer_id id FROM %2$I.journey WHERE id=$1
    UNION SELECT seller_id FROM %2$I.journey WHERE id=$1
    UNION SELECT broker_id FROM %2$I.journey_grant WHERE case_id=$1 AND (ended_at IS NULL OR ended_at=now())) u
  WHERE u.id<>$2
 $query$,TG_TABLE_SCHEMA,TG_TABLE_SCHEMA) USING NEW.case_id,NEW.actor_id LOOP
  IF peer IS NOT NULL THEN PERFORM soulmate_web.signal(peer); END IF;
 END LOOP;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION soulmate_web.notify_journey() FROM PUBLIC;
CREATE TRIGGER sm_notify_journey AFTER INSERT ON anjia.journey_event FOR EACH ROW EXECUTE FUNCTION soulmate_web.notify_journey();
CREATE TRIGGER sm_notify_journey AFTER INSERT ON anjia_workbench.journey_event FOR EACH ROW EXECUTE FUNCTION soulmate_web.notify_journey();
COMMIT;
