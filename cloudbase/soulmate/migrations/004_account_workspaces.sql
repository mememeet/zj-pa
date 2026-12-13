BEGIN;
-- One human account; private assistant workspaces are resource scopes, not parties.
CREATE TABLE soulmate_web.workspace_record(
 owner_id text NOT NULL REFERENCES soulmate_web.account,
 kind text NOT NULL CHECK(kind IN ('demand','listing','draft','case','handoff')),
 record_id uuid NOT NULL,
 assistant_id uuid NOT NULL REFERENCES soulmate_web.assistant,
 PRIMARY KEY(owner_id,kind,record_id)
);
CREATE INDEX workspace_record_bot ON soulmate_web.workspace_record(assistant_id,kind);
ALTER TABLE soulmate_web.workspace_record ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON soulmate_web.workspace_record FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION soulmate_web.principal(owner_key text) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
DECLARE result uuid;
BEGIN
 INSERT INTO anjia.account(app_id,open_id) VALUES('soulmate-web','user:'||owner_key) ON CONFLICT DO NOTHING;
 SELECT id INTO result FROM anjia.account WHERE app_id='soulmate-web' AND open_id='user:'||owner_key;
 RETURN result;
END $fn$;
CREATE FUNCTION soulmate_web.bound(bot_key uuid,resource_kind text,resource_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $fn$
 SELECT EXISTS(SELECT FROM soulmate_web.workspace_record WHERE assistant_id=bot_key AND kind=resource_kind AND record_id=resource_id)
$fn$;
-- The first review version only contains private demand drafts. Never rewrite shared consents.
DO $migrate$
DECLARE old record; actor uuid;
BEGIN
 FOR old IN SELECT a.id,a.owner_id,p.id AS old_actor FROM soulmate_web.assistant a JOIN anjia.account p ON p.app_id='soulmate-web' AND p.open_id=a.id::text LOOP
  IF EXISTS(SELECT FROM anjia.broker WHERE account_id=old.old_actor)
   OR EXISTS(SELECT FROM anjia.listing WHERE seller_id=old.old_actor)
   OR EXISTS(SELECT FROM anjia.journey WHERE old.old_actor IN(buyer_id,seller_id))
   OR EXISTS(SELECT FROM anjia.journey_draft WHERE old.old_actor IN(author_id,seller_id,broker_id))
   OR EXISTS(SELECT FROM anjia.handoff WHERE confirmed_by=old.old_actor) THEN
   RAISE EXCEPTION 'Shared review data requires an explicit account migration';
  END IF;
  actor=soulmate_web.principal(old.owner_id);
  INSERT INTO soulmate_web.workspace_record(owner_id,kind,record_id,assistant_id)
   SELECT old.owner_id,'demand',id,old.id FROM anjia.demand WHERE owner_id=old.old_actor;
  UPDATE anjia.activity SET actor_id=actor WHERE actor_id=old.old_actor;
  UPDATE anjia.demand SET owner_id=actor WHERE owner_id=old.old_actor;
 END LOOP;
END $migrate$;

CREATE FUNCTION soulmate_web.scoped_business(owner_key text,bot_key uuid,channel text,action text,input jsonb,request_key uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE a assistant; actor uuid; result jsonb; target uuid; selected uuid; info jsonb; filtered jsonb; first_broker uuid;
BEGIN
 SELECT * INTO a FROM assistant WHERE id=bot_key AND owner_id=owner_key;
 IF NOT FOUND THEN RAISE EXCEPTION '没有访问这位助理的权限。'; END IF;
 actor=soulmate_web.principal(owner_key);
 -- Private demand references must belong to this workspace, even for the same human.
 IF input ? 'demand' AND NOT soulmate_web.bound(a.id,'demand',(input->>'demand')::uuid) THEN RAISE EXCEPTION '这份需求不属于当前助理。'; END IF;
 IF channel='business' THEN
  IF (a.role='buyer' AND action NOT IN('home','create','append','privateNote','save','confirm','accept','withdraw','listings','ask'))
   OR (a.role='seller' AND action NOT IN('sellerHome','publish','unlist','answer'))
   OR (a.role='broker' AND action NOT IN('home','board','applyBroker','offer','brokerUpdate')) THEN RAISE EXCEPTION '当前助理身份不能执行此操作。'; END IF;
  IF action='home' THEN
   SELECT jsonb_agg(jsonb_build_object('id',d.id,'revision',d.revision,'updated_at',d.updated_at) ORDER BY d.updated_at DESC,d.id) INTO filtered
    FROM anjia.demand d JOIN workspace_record w ON w.kind='demand' AND w.record_id=d.id AND w.assistant_id=a.id WHERE d.owner_id=actor;
   selected=coalesce((input->>'demand')::uuid,(filtered->0->>'id')::uuid);
   result=public.anjia_business('soulmate-web','user:'||owner_key,'home',CASE WHEN selected IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('demand',selected) END,NULL);
   IF result ? '_business_error' THEN RAISE EXCEPTION '%',result->>'_business_error'; END IF;
   RETURN result||jsonb_build_object('demands',coalesce(filtered,'[]'),'demand',CASE WHEN selected IS NULL OR a.role<>'buyer' THEN NULL ELSE result->'demand' END);
  END IF;
  IF action='unlist' AND NOT soulmate_web.bound(a.id,'listing',(input->>'listing')::uuid) THEN RAISE EXCEPTION '这套房源不属于当前助理。'; END IF;
  IF action='answer' AND NOT EXISTS(SELECT FROM anjia.inquiry i WHERE i.id=(input->>'id')::uuid AND soulmate_web.bound(a.id,'listing',i.listing_id)) THEN RAISE EXCEPTION '这个问题不属于当前助理。'; END IF;
  IF action IN('offer','brokerUpdate') THEN
   target=(input->>'handoff')::uuid;
   IF EXISTS(SELECT FROM workspace_record WHERE owner_id=owner_key AND kind='handoff' AND record_id=target AND assistant_id<>a.id) THEN RAISE EXCEPTION '请在已接续这份需求的助理中操作。'; END IF;
  END IF;
  result=public.anjia_business('soulmate-web','user:'||owner_key,action,input,request_key);
  IF result ? '_business_error' THEN RAISE EXCEPTION '%',result->>'_business_error'; END IF;
  IF action='create' THEN INSERT INTO workspace_record VALUES(owner_key,'demand',(result->>'demand')::uuid,a.id);
  ELSIF action='publish' THEN INSERT INTO workspace_record VALUES(owner_key,'listing',(result->>'id')::uuid,a.id);
  ELSIF action IN('offer','brokerUpdate') THEN INSERT INTO workspace_record VALUES(owner_key,'handoff',target,a.id) ON CONFLICT DO NOTHING;
  ELSIF action='sellerHome' THEN
   SELECT coalesce(jsonb_agg(x.value),'[]') INTO filtered FROM jsonb_array_elements(result->'list') x WHERE soulmate_web.bound(a.id,'listing',(x.value->>'id')::uuid);
   result=jsonb_set(result,'{list}',filtered);
   SELECT coalesce(jsonb_agg(x.value),'[]') INTO filtered FROM jsonb_array_elements(result->'questions') x WHERE soulmate_web.bound(a.id,'listing',(x.value->>'listing_id')::uuid);
   result=jsonb_set(result,'{questions}',filtered);
  ELSIF action='listings' THEN
   SELECT coalesce(jsonb_agg(x.value),'[]') INTO filtered FROM jsonb_array_elements(result->'questions') x JOIN anjia.inquiry i ON i.id=(x.value->>'id')::uuid WHERE soulmate_web.bound(a.id,'demand',i.demand_id);
   result=jsonb_set(result,'{questions}',filtered);
  ELSIF action='board' THEN
   SELECT coalesce(jsonb_agg(x.value),'[]') INTO filtered FROM jsonb_array_elements(result) x WHERE NOT EXISTS(SELECT FROM workspace_record w WHERE w.owner_id=owner_key AND w.kind='handoff' AND w.record_id=(x.value->>'id')::uuid AND w.assistant_id<>a.id);
   result=filtered;
  END IF;
  RETURN result;
 ELSIF channel='catalog' THEN
  IF a.role<>'buyer' THEN RAISE EXCEPTION '只有买家助理可以查询找房资料。'; END IF;
  IF input ? 'demand' THEN
   info=public.anjia_journey('soulmate-web','user:'||owner_key,'searchPermission',input,NULL);
   IF info ? '_business_error' THEN RAISE EXCEPTION '%',info->>'_business_error'; END IF;
   IF info->>'paused'='true' THEN RAISE EXCEPTION '需求已委托，请在委托结束后确认恢复自主找房。'; END IF;
  END IF;
  RETURN public.anjia_catalog_read('soulmate-web','user:'||owner_key,CASE WHEN action='catalogDetail' THEN 'detail' ELSE 'search' END,input,NULL);
 ELSIF channel<>'journey' THEN RAISE EXCEPTION '未知的业务类型。'; END IF;
 IF action='home' THEN
  result=public.anjia_journey('soulmate-web','user:'||owner_key,'home','{}',NULL);
  IF result ? '_business_error' THEN RAISE EXCEPTION '%',result->>'_business_error'; END IF;
  -- Incoming broker work is routed once to the first broker workspace; other chats stay private.
  SELECT id INTO first_broker FROM assistant WHERE owner_id=owner_key AND role='broker' ORDER BY created_at,id LIMIT 1;
  IF first_broker IS NOT NULL THEN
   INSERT INTO workspace_record(owner_id,kind,record_id,assistant_id)
    SELECT owner_key,'case',(x.value->>'id')::uuid,first_broker FROM jsonb_array_elements(result->'cases') x WHERE x.value->>'side'='broker' ON CONFLICT DO NOTHING;
  END IF;
  SELECT coalesce(jsonb_agg(x.value),'[]') INTO filtered FROM jsonb_array_elements(result->'cases') x WHERE
   (a.role='buyer' AND x.value->>'side'='buyer' AND soulmate_web.bound(a.id,'demand',(x.value->>'demand_id')::uuid)) OR
   (a.role='seller' AND x.value->>'side'='seller' AND soulmate_web.bound(a.id,'listing',(x.value->>'listing_id')::uuid)) OR
   (a.role='broker' AND x.value->>'side'='broker' AND soulmate_web.bound(a.id,'case',(x.value->>'id')::uuid));
  result=jsonb_set(result,'{cases}',filtered);
  SELECT coalesce(jsonb_agg(x.value),'[]') INTO filtered FROM jsonb_array_elements(result->'drafts') x WHERE soulmate_web.bound(a.id,'draft',(x.value->>'id')::uuid);
  result=jsonb_set(result,'{drafts}',filtered);
  SELECT coalesce(jsonb_agg(x.value),'[]') INTO filtered FROM jsonb_array_elements(result->'agent_preparation') x WHERE soulmate_web.bound(a.id,'draft',(x.value->>'draft_id')::uuid) OR soulmate_web.bound(a.id,'demand',(x.value->>'demand_id')::uuid);
  RETURN jsonb_set(result,'{agent_preparation}',filtered);
 END IF;
 IF action IN('search','searchPermission','demandAssist','open') AND a.role<>'buyer' THEN RAISE EXCEPTION '请在买家助理中处理找房事项。'; END IF;
 IF action IN('draftCreate','draftClaim','draftSave','draftSubmit','draftAssist') THEN
  IF a.role NOT IN('seller','broker') OR (a.role='broker' AND (action<>'draftCreate' OR input->'data'->>'source' IS DISTINCT FROM 'broker')) THEN RAISE EXCEPTION '请在对应的助理中处理房源草稿。'; END IF;
  IF action='draftCreate' AND a.role='seller' AND input->'data'->>'source'='broker' THEN RAISE EXCEPTION '卖家草稿不能声明为经纪人预填。'; END IF;
  IF input ? 'draft' AND action<>'draftClaim' AND NOT soulmate_web.bound(a.id,'draft',(input->>'draft')::uuid) THEN RAISE EXCEPTION '这份草稿不属于当前助理。'; END IF;
 END IF;
 IF input ? 'case' THEN
  target=(input->>'case')::uuid;
  IF NOT EXISTS(SELECT FROM anjia.journey j WHERE j.id=target AND
    ((a.role='buyer' AND j.buyer_id=actor AND soulmate_web.bound(a.id,'demand',j.demand_id)) OR
     (a.role='seller' AND j.seller_id=actor AND soulmate_web.bound(a.id,'listing',j.listing_id)) OR
     (a.role='broker' AND soulmate_web.bound(a.id,'case',j.id)))) THEN RAISE EXCEPTION '这个事项不属于当前助理。'; END IF;
 END IF;
 result=public.anjia_journey('soulmate-web','user:'||owner_key,action,input,request_key);
 IF result ? '_business_error' THEN RAISE EXCEPTION '%',result->>'_business_error'; END IF;
 IF action IN('draftCreate','draftClaim') THEN
  INSERT INTO workspace_record VALUES(owner_key,'draft',(result->>'id')::uuid,a.id)
   ON CONFLICT(owner_id,kind,record_id) DO UPDATE SET assistant_id=excluded.assistant_id WHERE workspace_record.assistant_id=a.id;
 ELSIF action='draftSubmit' THEN INSERT INTO workspace_record VALUES(owner_key,'listing',(result->>'listing_id')::uuid,a.id) ON CONFLICT DO NOTHING;
 END IF;
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION soulmate_web.principal(text),soulmate_web.bound(uuid,text,uuid),soulmate_web.scoped_business(text,uuid,text,text,jsonb,uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION soulmate_web.snapshot(owner_key text,bot_key uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE a assistant; business jsonb; journeys jsonb;
BEGIN
 SELECT * INTO a FROM assistant WHERE id=bot_key AND owner_id=owner_key;
 IF NOT FOUND THEN RAISE EXCEPTION '没有访问这位助理的权限。'; END IF;
 business=soulmate_web.scoped_business(owner_key,a.id,'business',CASE WHEN a.role='seller' THEN 'sellerHome' ELSE 'home' END,'{}',NULL);
 journeys=soulmate_web.scoped_business(owner_key,a.id,'journey','home','{}',NULL);
 IF business ? '_business_error' THEN RAISE EXCEPTION '%',business->>'_business_error'; END IF;
 IF journeys ? '_business_error' THEN RAISE EXCEPTION '%',journeys->>'_business_error'; END IF;
 RETURN jsonb_build_object('assistant',to_jsonb(a)-'owner_id'||jsonb_build_object('name',soulmate_web.display_name(owner_key,a.id,a.name)),
  'messages',coalesce((SELECT jsonb_agg(to_jsonb(m) ORDER BY m.created_at,m.id) FROM
    (SELECT * FROM message WHERE assistant_id=a.id ORDER BY created_at DESC,id DESC LIMIT 250) m),'[]'),
  'runs',coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.created_at DESC) FROM
    (SELECT * FROM run WHERE assistant_id=a.id ORDER BY created_at DESC LIMIT 30) r),'[]'),
  'assets',coalesce((SELECT jsonb_agg(to_jsonb(f) ORDER BY f.created_at) FROM asset f WHERE f.assistant_id=a.id AND f.file_id IS NOT NULL),'[]'),
  'business',business,'journeys',journeys);
END $fn$;

CREATE OR REPLACE FUNCTION public.soulmate_web_call(owner_key text,op text,arg jsonb DEFAULT '{}',request_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE a assistant; r run; c connection; f asset; old operation; answer jsonb; business jsonb;
 bot_key uuid=(arg->>'assistantId')::uuid; fingerprint text=coalesce(arg->>'_fingerprint',md5(op||':'||arg::text)); write_op boolean;
BEGIN
 arg=arg-'_fingerprint';
 IF owner_key IS NULL OR length(owner_key)<3 OR length(owner_key)>200 THEN RAISE EXCEPTION '请先登录。'; END IF;
 INSERT INTO account(owner_id) VALUES(owner_key) ON CONFLICT DO NOTHING;
 write_op=op NOT IN ('bootstrap','state','runtimeContext','businessRead');
 IF write_op THEN
  IF request_key IS NULL THEN RAISE EXCEPTION '缺少操作编号。'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(owner_key||':'||request_key,0));
  SELECT * INTO old FROM operation WHERE owner_id=owner_key AND request_id=request_key;
  IF FOUND THEN
   IF old.fingerprint<>fingerprint THEN RAISE EXCEPTION '操作编号已用于其他内容。'; END IF;
   RETURN old.result;
  END IF;
 END IF;
 IF bot_key IS NOT NULL THEN
  SELECT * INTO a FROM assistant WHERE id=bot_key AND owner_id=owner_key FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '没有访问这位助理的权限。'; END IF;
 END IF;
 IF op='bootstrap' THEN answer=soulmate_web.bootstrap(owner_key);
 ELSIF op='createAssistant' THEN
  IF coalesce(arg->>'role','') NOT IN ('buyer','seller','broker') THEN RAISE EXCEPTION '请选择助理身份。'; END IF;
  INSERT INTO assistant(owner_id,role,name) VALUES(owner_key,arg->>'role',CASE arg->>'role' WHEN 'buyer' THEN '买房助理' WHEN 'seller' THEN '卖房助理' ELSE '经纪助理' END) RETURNING * INTO a;
  INSERT INTO message(assistant_id,kind,body) VALUES(a.id,'assistant',CASE a.role
   WHEN 'buyer' THEN '你好，我是小安，会陪你一起找房。你想在哪个城市买房？'
   WHEN 'seller' THEN '你好，我是小安。我们先把房子的情况聊清楚。这套房在哪个城市？'
   ELSE '你好，我是小安，会帮你整理客户事项和服务进展。你主要在哪个城市提供服务？' END);
  UPDATE account SET preferences=preferences||jsonb_build_object('lastAssistant',a.id) WHERE owner_id=owner_key;
  answer=soulmate_web.snapshot(owner_key,a.id);
 ELSIF op='preferences' THEN
  IF arg ? 'lastAssistant' AND NOT EXISTS(SELECT 1 FROM assistant WHERE id=(arg->>'lastAssistant')::uuid AND owner_id=owner_key) THEN RAISE EXCEPTION '没有访问这位助理的权限。'; END IF;
  UPDATE account SET preferences=preferences||arg WHERE owner_id=owner_key;
  answer=soulmate_web.bootstrap(owner_key);
 ELSIF op='state' AND a.id IS NOT NULL THEN answer=soulmate_web.snapshot(owner_key,a.id);
 ELSIF op='draft' AND a.id IS NOT NULL THEN
  UPDATE assistant SET draft=coalesce(arg->>'text','') WHERE id=a.id;
  answer=jsonb_build_object('saved',true);
 ELSIF op='send' AND a.id IS NOT NULL THEN
  PERFORM pg_advisory_xact_lock(hashtextextended('soulmate-turn:'||a.id,0));
  IF EXISTS(SELECT 1 FROM run WHERE assistant_id=a.id AND (status='pending' OR (status='running' AND lease_until>now()))) THEN RAISE EXCEPTION '这位助理还在回复，可以稍后继续。'; END IF;
  IF length(btrim(coalesce(arg->>'text','')))=0 AND jsonb_array_length(coalesce(arg->'assets','[]'))=0 THEN RAISE EXCEPTION '请先填写消息。'; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements_text(coalesce(arg->'assets','[]')) AS x(id)
    WHERE NOT EXISTS(SELECT 1 FROM asset WHERE id=x.id::uuid AND assistant_id=a.id AND file_id IS NOT NULL)) THEN RAISE EXCEPTION '素材不属于当前助理。'; END IF;
  INSERT INTO message(assistant_id,kind,body,parts) VALUES(a.id,'user',coalesce(arg->>'text',''),coalesce(arg->'assets','[]')) RETURNING id INTO bot_key;
  INSERT INTO run(assistant_id,message_id) VALUES(a.id,bot_key) RETURNING * INTO r;
  UPDATE assistant SET draft='',updated_at=now() WHERE id=a.id;
  answer=jsonb_build_object('runId',r.id,'state',soulmate_web.snapshot(owner_key,a.id));
 ELSIF op IN ('claimRun','finishRun','failRun','retryRun','cancelRun') AND a.id IS NOT NULL THEN
  SELECT * INTO r FROM run WHERE id=(arg->>'runId')::uuid AND assistant_id=a.id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '没有访问这次任务的权限。'; END IF;
  IF op='claimRun' THEN
   IF r.status<>'pending' AND NOT(r.status='running' AND r.lease_until<now()) THEN answer=jsonb_build_object('claimed',false);
   ELSE
    UPDATE run SET status='running',lease_until=now()+interval '90 seconds',attempt_id=(arg->>'attemptId')::uuid,updated_at=now(),error=NULL WHERE id=r.id;
    answer=jsonb_build_object('claimed',true,'state',soulmate_web.snapshot(owner_key,a.id));
   END IF;
  ELSIF op='finishRun' THEN
   IF r.status='running' AND r.attempt_id=(arg->>'attemptId')::uuid THEN
    INSERT INTO message(assistant_id,kind,body) VALUES(a.id,'assistant',arg->>'text');
    UPDATE run SET status='completed',lease_until=NULL,updated_at=now() WHERE id=r.id;
    UPDATE assistant SET name=CASE WHEN length(btrim(coalesce(arg->>'title',''))) BETWEEN 1 AND 24 THEN btrim(arg->>'title') ELSE name END,updated_at=now() WHERE id=a.id;
   END IF;
   answer=soulmate_web.snapshot(owner_key,a.id);
  ELSIF op='failRun' THEN
   UPDATE run SET status='failed',error=arg->>'error',lease_until=NULL,updated_at=now() WHERE id=r.id AND status='running' AND attempt_id=(arg->>'attemptId')::uuid;
   answer=soulmate_web.snapshot(owner_key,a.id);
  ELSIF op='cancelRun' THEN
   UPDATE run SET status='cancelled',lease_until=NULL,updated_at=now() WHERE id=r.id AND status IN ('pending','running');
   answer=soulmate_web.snapshot(owner_key,a.id);
  ELSE
   IF r.status NOT IN ('failed','cancelled') AND NOT(r.status='running' AND r.lease_until<now()) THEN RAISE EXCEPTION '这次任务暂不需要重试。'; END IF;
   IF EXISTS(SELECT 1 FROM run WHERE assistant_id=a.id AND id<>r.id AND (status='pending' OR (status='running' AND lease_until>now()))) THEN RAISE EXCEPTION '这位助理还在回复，可以稍后继续。'; END IF;
   UPDATE run SET status='pending',error=NULL,lease_until=NULL,updated_at=now() WHERE id=r.id;
   answer=jsonb_build_object('runId',r.id,'state',soulmate_web.snapshot(owner_key,a.id));
  END IF;
 ELSIF op='runtimeContext' AND a.id IS NOT NULL THEN
  SELECT * INTO c FROM connection WHERE owner_id=owner_key AND a.id=ANY(assistant_ids) ORDER BY updated_at DESC LIMIT 1;
  answer=jsonb_build_object('state',soulmate_web.snapshot(owner_key,a.id),'connection',CASE WHEN c.id IS NOT NULL THEN to_jsonb(c) ELSE NULL END,
   'memories',coalesce((SELECT jsonb_agg(to_jsonb(m)-'owner_id') FROM memory m WHERE m.owner_id=owner_key AND (m.assistant_id IS NULL OR m.assistant_id=a.id)),'[]'));
 ELSIF op='saveMemory' THEN
  IF length(btrim(arg->>'text')) NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION '请填写一条有效记忆。'; END IF;
  IF arg->>'id' IS NULL THEN INSERT INTO memory(owner_id,assistant_id,body) VALUES(owner_key,a.id,btrim(arg->>'text'));
  ELSE
   UPDATE memory SET body=btrim(arg->>'text'),assistant_id=a.id,updated_at=now() WHERE id=(arg->>'id')::uuid AND owner_id=owner_key;
   IF NOT FOUND THEN RAISE EXCEPTION '没有修改这条记忆的权限。'; END IF;
  END IF;
  answer=soulmate_web.bootstrap(owner_key);
 ELSIF op='deleteMemory' THEN
  DELETE FROM memory WHERE id=(arg->>'id')::uuid AND owner_id=owner_key;
  IF NOT FOUND THEN RAISE EXCEPTION '没有删除这条记忆的权限。'; END IF;
  answer=soulmate_web.bootstrap(owner_key);
 ELSIF op='saveConnection' THEN
  IF EXISTS(SELECT 1 FROM jsonb_array_elements_text(arg->'assistantIds') x(id) WHERE NOT EXISTS(SELECT 1 FROM assistant WHERE id=x.id::uuid AND owner_id=owner_key)) THEN RAISE EXCEPTION '连接范围包含其他人的助理。'; END IF;
  IF arg->>'id' IS NULL THEN
   INSERT INTO connection(owner_id,label,family,settings,secret,assistant_ids) VALUES(owner_key,arg->>'label','openai-compatible',arg->'settings',arg->>'secret',ARRAY(SELECT jsonb_array_elements_text(arg->'assistantIds')::uuid));
  ELSE
   UPDATE connection SET label=arg->>'label',settings=arg->'settings',secret=CASE WHEN coalesce(arg->>'secret','')<>'' THEN arg->>'secret' ELSE secret END,assistant_ids=ARRAY(SELECT jsonb_array_elements_text(arg->'assistantIds')::uuid),updated_at=now() WHERE id=(arg->>'id')::uuid AND owner_id=owner_key;
   IF NOT FOUND THEN RAISE EXCEPTION '没有修改这项连接的权限。'; END IF;
  END IF;
  answer=soulmate_web.bootstrap(owner_key);
 ELSIF op='deleteConnection' THEN
  DELETE FROM connection WHERE id=(arg->>'id')::uuid AND owner_id=owner_key;
  IF NOT FOUND THEN RAISE EXCEPTION '没有删除这项连接的权限。'; END IF;
  answer=soulmate_web.bootstrap(owner_key);
 ELSIF op='assetIntent' AND a.id IS NOT NULL THEN
  INSERT INTO asset(assistant_id,cloud_path,name,mime,size_bytes) VALUES(a.id,'soulmate-web-assets/'||md5(owner_key)||'/'||a.id||'/'||gen_random_uuid(),arg->>'name',arg->>'mime',(arg->>'size')::integer) RETURNING * INTO f;
  answer=to_jsonb(f);
 ELSIF op='assetCommit' AND a.id IS NOT NULL THEN
  SELECT * INTO f FROM asset WHERE id=(arg->>'id')::uuid AND assistant_id=a.id FOR UPDATE;
  IF NOT FOUND OR arg->>'fileId' IS DISTINCT FROM f.cloud_path THEN RAISE EXCEPTION '素材地址与本次上传不一致。'; END IF;
  IF NOT EXISTS(SELECT 1 FROM storage.objects o
      WHERE o.bucket_id=split_part(f.cloud_path,'/',1)
       AND o.name=substring(f.cloud_path FROM strpos(f.cloud_path,'/')+1)
       AND o.owner_id=owner_key AND (o.metadata->>'size')::bigint=f.size_bytes
       AND split_part(o.metadata->>'mimetype',';',1)=f.mime) THEN
    RAISE EXCEPTION '上传尚未完成，或素材信息不一致。';
  END IF;
  UPDATE asset SET file_id=arg->>'fileId' WHERE id=f.id RETURNING * INTO f;
  answer=to_jsonb(f);
 ELSIF op IN ('businessRead','business') AND a.id IS NOT NULL THEN
  business=soulmate_web.scoped_business(owner_key,a.id,arg->>'channel',arg->>'action',arg->'input',request_key);
  IF business ? '_business_error' THEN RAISE EXCEPTION '%',business->>'_business_error'; END IF;
  IF op='business' THEN
   INSERT INTO message(assistant_id,kind,body,parts) VALUES(a.id,'event',arg->>'label',jsonb_build_array(jsonb_build_object('channel',arg->>'channel','action',arg->>'action','data',business)));
   UPDATE assistant SET facts=facts||coalesce(arg->'facts','{}'),updated_at=now() WHERE id=a.id;
  END IF;
  answer=jsonb_build_object('result',business,'state',soulmate_web.snapshot(owner_key,a.id));
 ELSE RAISE EXCEPTION '此操作当前不可用。';
 END IF;
 IF write_op THEN INSERT INTO operation(owner_id,request_id,fingerprint,result) VALUES(owner_key,request_key,fingerprint,answer); END IF;
 RETURN answer;
END $fn$;

COMMIT;
