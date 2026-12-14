BEGIN;
-- Keep historical message text and custom conversation titles intact.
UPDATE soulmate_web.assistant SET name=CASE role WHEN 'buyer' THEN '买房知己'
 WHEN 'seller' THEN '卖房知己' ELSE '经纪服务' END
 WHERE (role,name) IN (('buyer','买房助理'),('seller','卖房助理'),('broker','经纪助理'));

-- Both direct creation and overview routing use this entry. Existing broker
-- workspaces and their case bindings remain separate. Match the first broker
-- used by the workspace assignment code, even when legacy duplicates exist.
CREATE FUNCTION soulmate_web.broker_entry(owner_key text) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('broker-entry:'||owner_key,0));
 RETURN (SELECT id FROM assistant WHERE owner_id=owner_key AND role='broker' ORDER BY created_at,id LIMIT 1);
END $fn$;
REVOKE ALL ON FUNCTION soulmate_web.broker_entry(text) FROM PUBLIC;

DO $onboarding$
DECLARE body text; first_pos int; end_pos int;
BEGIN
 body=pg_get_functiondef('public.soulmate_web_call_internal(text,text,jsonb,uuid)'::regprocedure);
 first_pos=strpos(body,'INSERT INTO assistant(owner_id,role,name)');
 end_pos=strpos(body,'UPDATE account SET preferences=preferences||jsonb_build_object(''lastAssistant''');
 IF first_pos=0 OR end_pos<=first_pos THEN RAISE EXCEPTION 'Unexpected assistant creation'; END IF;
 EXECUTE left(body,first_pos-1)||$create$
  IF arg->>'role'='broker' THEN
   bot_key=soulmate_web.broker_entry(owner_key);
   SELECT * INTO a FROM assistant WHERE id=bot_key AND owner_id=owner_key;
  END IF;
  IF a.id IS NULL OR arg->>'role'<>'broker' THEN
   INSERT INTO assistant(owner_id,role,name) VALUES(owner_key,arg->>'role',
    CASE arg->>'role' WHEN 'buyer' THEN '买房知己' WHEN 'seller' THEN '卖房知己' ELSE '经纪服务' END) RETURNING * INTO a;
   IF a.role='broker' THEN
    business=soulmate_web.scoped_business(owner_key,a.id,'business','home','{}',NULL);
   END IF;
   INSERT INTO message(assistant_id,kind,body) VALUES(a.id,'assistant',CASE a.role
    WHEN 'buyer' THEN '你好，我是小安，会陪你一起找房。请把你的需求告诉我。'
    WHEN 'seller' THEN '你好，我是小安，会陪你一起卖房。请把房屋信息告诉我。'
    ELSE CASE business#>>'{broker,status}'
     WHEN 'pending' THEN '你的服务资料正在审核中，审核结果会显示在这里。'
     WHEN 'returned' THEN '服务资料需要补正，请查看退回原因。'
     WHEN 'approved' THEN '服务资料已通过审核，可以查看授权给你的客户需求。'
     WHEN 'suspended' THEN '经纪服务已暂停，请查看服务资料。'
     ELSE CASE WHEN business->'brokerDraft'<>'{}'::jsonb THEN '已保留你之前填写的服务资料，可以继续补充。'
      ELSE '你好，我是小安。请告诉我你的服务范围和从业信息，我会帮你准备审核资料。' END END END);
  END IF;
  $create$||substr(body,end_pos);

 -- The original post-create greeting rewrite would also run on a reused chat.
 body=pg_get_functiondef('public.soulmate_web_call(text,text,jsonb,uuid)'::regprocedure);
 first_pos=strpos(body,'IF op=''createAssistant'' AND arg->>''role''=''broker'' THEN');
 end_pos=strpos(body,'IF op=''jobContext'' AND answer#>>''{job,source}''=''chat''');
 IF first_pos=0 OR end_pos<=first_pos THEN RAISE EXCEPTION 'Unexpected broker greeting'; END IF;
 EXECUTE left(body,first_pos-1)||substr(body,end_pos);

 -- Resolve stale overview decisions inside the transaction, before recording
 -- the receipt. A reused conversation must keep its original city.
 body=pg_get_functiondef('soulmate_web.overview_call(text,text,jsonb,uuid)'::regprocedure);
 first_pos=strpos(body,'IF coalesce((d->>''create'')::boolean,false) THEN');
 IF first_pos=0 THEN RAISE EXCEPTION 'Unexpected overview creation'; END IF;
 EXECUTE left(body,first_pos-1)||$route$
    IF d->>'role'='broker' AND d->'create'='true'::jsonb THEN
     target=soulmate_web.broker_entry(owner_key);
     IF target IS NOT NULL THEN d=(d-'create')||jsonb_build_object('assistantId',target); END IF;
    END IF;
    $route$||substr(body,first_pos);
END $onboarding$;
COMMIT;
