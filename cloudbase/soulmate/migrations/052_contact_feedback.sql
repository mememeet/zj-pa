BEGIN;

-- An unsent message never becomes a chat, case event, or operation receipt.
-- Only the sender can promote the short-lived masked hit to a review.
CREATE TABLE IF NOT EXISTS soulmate_web.contact_feedback (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 room text NOT NULL, assistant_id uuid NOT NULL REFERENCES soulmate_web.assistant(id) ON DELETE CASCADE,
 actor_id uuid NOT NULL, case_id uuid NOT NULL, request_id uuid NOT NULL,
 channel text NOT NULL CHECK(channel IN ('directConnect','brokerMatch','message','brokerMessage','humanAnswer')),
 excerpt text NOT NULL CHECK(length(excerpt) BETWEEN 1 AND 32),
 blocked_at timestamptz NOT NULL DEFAULT now(), submitted_at timestamptz,
 decision text CHECK(decision IN ('false_positive','keep_blocked')),
 reviewed_at timestamptz, reviewer uuid,
 UNIQUE(assistant_id,request_id)
);
CREATE INDEX IF NOT EXISTS contact_feedback_queue ON soulmate_web.contact_feedback(room,submitted_at)
 WHERE submitted_at IS NOT NULL AND decision IS NULL;
ALTER TABLE soulmate_web.contact_feedback ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON soulmate_web.contact_feedback FROM PUBLIC,anon,authenticated,service_role;

-- The journey procedures perform membership, version, and delegation checks
-- before INSERT. Reject at this boundary so older senders cannot skip the guard.
CREATE OR REPLACE FUNCTION soulmate_web.guard_chat_contact()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE content text; matched text; pos int; excerpt text; target uuid;
BEGIN
 IF TG_TABLE_NAME='journey_message' THEN
  IF NEW.kind NOT IN ('buyer','seller','broker','human_direct','seller_verified') THEN RETURN NEW; END IF;
  target=NEW.case_id;
 END IF;
 content=translate(NEW.body,'０１２３４５６７８９＠＋－（）','0123456789@+-()');
 content=translate(content,U&'\200B\200C\200D\FEFF','');
 IF NOT seller_contact(content) THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='journey_broker_message' THEN
  EXECUTE format('SELECT case_id FROM %I.journey_broker_chat WHERE id=$1',TG_TABLE_SCHEMA)
    INTO target USING NEW.chat_id;
 END IF;
 matched=substring(content FROM '(?i)(@|https?://[^[:space:]，。]*|微信号?[[:space:]:：]*[a-z0-9_-]+|身份证号|(?:[0-9][[:space:]()-]*){7,})');
 pos=strpos(content,matched);
 -- Keep at most eight surrounding characters on each side. Do not store an
 -- address, handle, digits, or the original message even for unsubmitted hits.
 excerpt=regexp_replace(right(left(content,pos-1),8),'[^一-龥]+','…','g')
   ||'〔已隐藏〕'||regexp_replace(substr(content,pos+length(matched),8),'[^一-龥]+','…','g');
 RAISE EXCEPTION USING ERRCODE='ZC052',MESSAGE='疑似包含联系方式，消息未发送。',
   DETAIL=jsonb_build_object('actor',NEW.actor_id,'target',target,'excerpt',coalesce(excerpt,'〔已隐藏〕'))::text;
END $fn$;

DO $triggers$
DECLARE ns text; tab text;
BEGIN
 FOREACH ns IN ARRAY ARRAY['anjia','anjia_workbench'] LOOP
  FOREACH tab IN ARRAY ARRAY['journey_message','journey_broker_message'] LOOP
   IF NOT EXISTS(SELECT FROM pg_trigger WHERE tgname='guard_chat_contact_052'
      AND tgrelid=to_regclass(format('%I.%I',ns,tab))) THEN
    EXECUTE format('CREATE TRIGGER guard_chat_contact_052 BEFORE INSERT ON %I.%I
      FOR EACH ROW EXECUTE FUNCTION soulmate_web.guard_chat_contact()',ns,tab);
   END IF;
  END LOOP;
 END LOOP;
END $triggers$;

CREATE OR REPLACE FUNCTION soulmate_web.contact_feedback_call(owner_key text,arg jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE act text=arg->>'action'; hit contact_feedback; ctx jsonb; scope text; items jsonb; verdict text;
BEGIN
 IF act='submit' THEN
  IF arg-ARRAY['action','assistantId','blockId']<>'{}' THEN RAISE EXCEPTION '仅可反馈本次拦截。'; END IF;
  SELECT f.* INTO hit FROM contact_feedback f JOIN mandate_party p
    ON p.bot=f.assistant_id AND p.actor=f.actor_id AND p.room=f.room
   WHERE f.id=(arg->>'blockId')::uuid AND p.bot=(arg->>'assistantId')::uuid AND p.owner_id=owner_key
   AND (f.submitted_at IS NOT NULL OR f.blocked_at>=now()-interval '1 day') FOR UPDATE OF f;
  IF NOT FOUND THEN RAISE EXCEPTION '本次拦截已失效，请重新核对。'; END IF;
  IF hit.submitted_at IS NULL THEN
   UPDATE contact_feedback SET submitted_at=now() WHERE id=hit.id;
  END IF;
  RETURN jsonb_build_object('submitted',true);
 END IF;
 ctx=ops_context(owner_key);
 IF ctx->>'allowed' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '仅运营可核对误判反馈。'; END IF;
 scope=coalesce((SELECT 'review:'||group_key FROM review_member WHERE owner_id=owner_key),'live');
 IF act='pending' AND arg-ARRAY['action']='{}' THEN
  SELECT coalesce(jsonb_agg(jsonb_build_object('blockId',f.id,'channel',f.channel,
    'excerpt',f.excerpt,'submittedAt',f.submitted_at) ORDER BY f.submitted_at,f.id),'[]') INTO items
   FROM (SELECT * FROM contact_feedback WHERE room=scope AND submitted_at IS NOT NULL AND decision IS NULL
    ORDER BY submitted_at,id LIMIT 60) f;
  RETURN jsonb_build_object('items',items);
 END IF;
 verdict=arg->>'decision';
 IF act IS DISTINCT FROM 'review' OR arg-ARRAY['action','blockId','decision']<>'{}'
    OR verdict IS NULL OR verdict NOT IN ('false_positive','keep_blocked') THEN
  RAISE EXCEPTION '请核对处理结果。';
 END IF;
 SELECT * INTO hit FROM contact_feedback WHERE id=(arg->>'blockId')::uuid AND room=scope
   AND submitted_at IS NOT NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION '没有可核对的反馈。'; END IF;
 IF hit.decision IS NULL THEN
  UPDATE contact_feedback SET decision=verdict,reviewer=(ctx->>'actor')::uuid,reviewed_at=now() WHERE id=hit.id;
  EXECUTE format('INSERT INTO %I.system_message(account_id,category,title,body,event_code,case_id)
   VALUES($1,''review'',''联系方式拦截反馈已核对'',$2,''contact_feedback_reviewed'',$3)',ctx->>'schema')
   USING hit.actor_id,CASE WHEN verdict='false_positive' THEN '已记录为误判。原消息未发送，请修改后重新发送。'
     ELSE '本次仍需拦截。原消息未发送，请移除联系方式后重试。' END,hit.case_id;
  PERFORM signal(a.owner_id) FROM assistant a WHERE a.id=hit.assistant_id;
 ELSIF hit.decision<>verdict THEN
  RAISE EXCEPTION '该反馈已核对，请刷新列表。';
 END IF;
 RETURN jsonb_build_object('reviewed',true);
EXCEPTION WHEN invalid_text_representation THEN RAISE EXCEPTION '请核对本次反馈。';
END $fn$;
REVOKE ALL ON FUNCTION soulmate_web.guard_chat_contact(),soulmate_web.contact_feedback_call(text,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;

-- Capture only this trigger's exception after the entire attempted send rolls
-- back. Preserve all previous RPC guards, including identity and room scoping.
DO $wrap$
BEGIN
 IF to_regprocedure('public.soulmate_web_call_before_contact_052(text,text,jsonb,uuid)') IS NOT NULL THEN RETURN; END IF;
 ALTER FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) RENAME TO soulmate_web_call_before_contact_052;
 REVOKE ALL ON FUNCTION public.soulmate_web_call_before_contact_052(text,text,jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role;
 CREATE FUNCTION public.soulmate_web_call(owner_key text,op text,arg jsonb DEFAULT '{}',request_key uuid DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,soulmate_web AS $fn$
 DECLARE detail text; data jsonb; p mandate_party; channel_name text; receipt uuid;
 BEGIN
  IF op='contactFeedback' THEN
   IF owner_key IS NULL OR length(btrim(owner_key)) NOT BETWEEN 3 AND 200 THEN RAISE EXCEPTION '请先登录。'; END IF;
   RETURN contact_feedback_call(owner_key,arg);
  END IF;
  RETURN public.soulmate_web_call_before_contact_052(owner_key,op,arg,request_key);
 EXCEPTION WHEN SQLSTATE 'ZC052' THEN
  GET STACKED DIAGNOSTICS detail=PG_EXCEPTION_DETAIL;
  data=detail::jsonb;
  channel_name=CASE WHEN op IN ('directConnect','brokerMatch') AND arg->>'action'='sendMessage' THEN op
    WHEN op='business' AND arg->>'channel'='journey' AND arg->>'action' IN ('message','brokerMessage','humanAnswer')
    THEN arg->>'action' END;
  SELECT * INTO p FROM mandate_party WHERE owner_id=owner_key AND bot=(arg->>'assistantId')::uuid
    AND actor=(data->>'actor')::uuid;
  IF NOT FOUND OR channel_name IS NULL OR request_key IS NULL THEN
   RETURN jsonb_build_object('_soulmate_error','疑似包含联系方式，请修改后再发送。');
  END IF;
  DELETE FROM contact_feedback WHERE assistant_id=p.bot AND submitted_at IS NULL AND blocked_at<now()-interval '1 day';
  INSERT INTO contact_feedback(room,assistant_id,actor_id,case_id,request_id,channel,excerpt)
   VALUES(p.room,p.bot,p.actor,(data->>'target')::uuid,request_key,channel_name,data->>'excerpt')
   ON CONFLICT(assistant_id,request_id) DO UPDATE SET request_id=excluded.request_id
    WHERE contact_feedback.case_id=excluded.case_id AND contact_feedback.channel=excluded.channel
      AND contact_feedback.excerpt=excluded.excerpt AND contact_feedback.room=excluded.room
   RETURNING id INTO receipt;
  IF receipt IS NULL THEN RETURN jsonb_build_object('_soulmate_error','请求已变化，请重新发送。'); END IF;
  RETURN jsonb_build_object('contactBlockId',receipt);
 WHEN SQLSTATE 'P0001' THEN RETURN jsonb_build_object('_soulmate_error',SQLERRM);
 END $fn$;
 REVOKE ALL ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) FROM PUBLIC,anon,authenticated;
 GRANT EXECUTE ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) TO service_role;
END $wrap$;
COMMIT;
