BEGIN;
CREATE TABLE anjia.journey_broker_chat(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),case_id uuid NOT NULL REFERENCES anjia.journey,client_id uuid NOT NULL REFERENCES anjia.account,broker_id uuid NOT NULL REFERENCES anjia.broker,side text NOT NULL,grant_id uuid NOT NULL REFERENCES anjia.journey_grant,grant_accepted_at timestamptz NOT NULL,client_confirmed boolean NOT NULL DEFAULT false,broker_confirmed boolean NOT NULL DEFAULT false,client_payment text NOT NULL DEFAULT 'unpaid',broker_payment text NOT NULL DEFAULT 'unpaid',status text NOT NULL DEFAULT 'waiting',receipts jsonb NOT NULL DEFAULT '{}',opened_at timestamptz);
CREATE UNIQUE INDEX journey_broker_chat_active ON anjia.journey_broker_chat(case_id,side) WHERE status<>'closed';
CREATE TABLE anjia.journey_broker_message(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),chat_id uuid NOT NULL REFERENCES anjia.journey_broker_chat,actor_id uuid NOT NULL REFERENCES anjia.account,body text NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE OR REPLACE FUNCTION anjia.journey_snapshot(c anjia.journey,who uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $f$
SELECT to_jsonb(c)||jsonb_build_object('data',CASE WHEN who NOT IN(c.buyer_id,c.seller_id) AND NOT EXISTS(SELECT FROM anjia.operator WHERE account_id=who) THEN jsonb_build_object('buyer_search',c.data->'buyer_search','joint_buyer',c.data->'joint_buyer','joint_seller',c.data->'joint_seller','handling_buyer',CASE WHEN c.data->'handling_buyer'->>'broker'=who::text THEN c.data->'handling_buyer' END,'handling_seller',CASE WHEN c.data->'handling_seller'->>'broker'=who::text THEN c.data->'handling_seller' END) ELSE c.data END,'title',l.title,'price_wan',l.price_wan,'listing_status',l.status,
 'side',CASE WHEN who=c.buyer_id THEN 'buyer' WHEN who=c.seller_id THEN 'seller' WHEN EXISTS(SELECT FROM anjia.operator WHERE account_id=who) THEN 'ops' ELSE 'broker' END,
 'events',coalesce((SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM anjia.journey_event e WHERE e.case_id=c.id),'[]'),
 'messages',coalesce((SELECT jsonb_agg(to_jsonb(m) ORDER BY m.created_at) FROM anjia.journey_message m WHERE m.case_id=c.id AND (who IN(c.buyer_id,c.seller_id) OR EXISTS(SELECT FROM anjia.operator WHERE account_id=who) OR c.data->>'joint_buyer'='true' AND c.data->>'joint_seller'='true')),'[]'),
 'broker_chats',coalesce((SELECT jsonb_agg(to_jsonb(bc)||jsonb_build_object('messages',coalesce((SELECT jsonb_agg(to_jsonb(bm) ORDER BY bm.created_at) FROM anjia.journey_broker_message bm WHERE bm.chat_id=bc.id),'[]'))) FROM anjia.journey_broker_chat bc WHERE bc.case_id=c.id AND (who IN(bc.client_id,bc.broker_id) OR EXISTS(SELECT FROM anjia.operator WHERE account_id=who))),'[]'),
 'payments',coalesce((SELECT jsonb_agg(to_jsonb(p)) FROM anjia.journey_payment p WHERE p.case_id=c.id AND (p.party_id=who OR EXISTS(SELECT FROM anjia.operator WHERE account_id=who))),'[]'),
 'grants',coalesce((SELECT jsonb_agg(to_jsonb(g)) FROM anjia.journey_grant g WHERE g.case_id=c.id AND (g.client_id=who OR g.broker_id=who OR EXISTS(SELECT FROM anjia.operator WHERE account_id=who))),'[]'),
 'agents',coalesce((SELECT jsonb_agg(jsonb_build_object('id',t.id,'room',t.room_id,'role',t.agent_role,'kind',t.kind,'state',t.state,'result',t.result,'completed_at',t.completed_at)) FROM anjia.journey_task t WHERE t.case_id=c.id AND (t.owner_id=who OR t.state='done' AND t.kind='broker_handoff' AND EXISTS(SELECT FROM anjia.journey_grant g WHERE g.case_id=c.id AND g.broker_id=t.owner_id AND g.client_id=who AND g.side=t.context->>'grant_side' AND g.ended_at IS NULL AND g.expires_at>now()) OR t.state='done' AND t.kind IN('buyer_consult','seller_consult') AND (who IN(c.buyer_id,c.seller_id) OR EXISTS(SELECT FROM anjia.operator WHERE account_id=who) OR c.data->>'joint_buyer'='true' AND c.data->>'joint_seller'='true'))),'[]'),
 'evidence',coalesce((SELECT jsonb_agg(to_jsonb(e)) FROM anjia.journey_evidence e WHERE e.case_id=c.id AND (who IN(c.buyer_id,c.seller_id) OR EXISTS(SELECT FROM anjia.operator WHERE account_id=who))),'[]')) FROM anjia.listing l WHERE l.id=c.listing_id;
$f$;

CREATE OR REPLACE FUNCTION public.anjia_journey(app_key text,user_key text,op text,arg jsonb,request_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,anjia AS $fn$
#variable_conflict use_variable
DECLARE who uuid; staff boolean; c journey; l listing; d journey_draft; grant_row journey_grant; task_row journey_task; chat_row journey_broker_chat;
 body jsonb=coalesce(arg->'data','{}'); result jsonb; old journey_operation; side text; node text; target integer; room_key uuid; fields jsonb; mode text; broker_key uuid; changed boolean=false; h text;
BEGIN
 INSERT INTO account(app_id,open_id) VALUES(app_key,user_key) ON CONFLICT DO NOTHING;
 SELECT id INTO who FROM account WHERE app_id=app_key AND open_id=user_key;
 staff=EXISTS(SELECT FROM operator WHERE account_id=who);
 IF op NOT IN ('home','search','searchPermission','workerNext') THEN
   IF request_key IS NULL THEN RAISE EXCEPTION '操作编号缺失。'; END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended(who::text||request_key::text,0));
   h=encode(sha256(convert_to(op||arg::text,'UTF8')),'hex');
   SELECT * INTO old FROM journey_operation WHERE actor_id=who AND request_id=request_key;
   IF FOUND THEN IF old.fingerprint<>h THEN RAISE EXCEPTION '重试参数不同。'; END IF; RETURN old.result; END IF;
 END IF;
 UPDATE journey_broker_chat bc SET status='closed' WHERE status<>'closed' AND NOT EXISTS(SELECT FROM journey_grant g JOIN broker b ON b.account_id=g.broker_id WHERE g.id=bc.grant_id AND g.accepted_at=bc.grant_accepted_at AND g.ended_at IS NULL AND g.expires_at>now() AND b.status='approved');
 -- Common conversation permission is scoped to the current delegates. Any
 -- ended grant requires new permission from both clients; independent search
 -- grants remain separate.
 UPDATE journey j SET data=j.data||'{"joint_buyer":false,"joint_seller":false,"joint_grants":null}'
 WHERE j.data->>'joint_grants' IS NOT NULL AND j.data->>'joint_grants' IS DISTINCT FROM
   (SELECT coalesce(string_agg(g.id::text||':'||g.accepted_at::text,',' ORDER BY g.id),'') FROM journey_grant g JOIN broker b ON b.account_id=g.broker_id WHERE g.case_id=j.id AND g.ended_at IS NULL AND g.expires_at>now() AND b.status='approved');
 -- Expiry changes permissions even when no browser is open. Reads also reconcile due work.
 UPDATE journey_grant SET ended_at=now(),end_reason='expired_D04_pending' WHERE ended_at IS NULL AND expires_at<=now();
 UPDATE journey_task t SET state='canceled' WHERE t.state IN('queued','running') AND t.agent_role='broker' AND NOT EXISTS(SELECT FROM journey_grant g JOIN broker b ON b.account_id=g.broker_id WHERE g.case_id=t.case_id AND g.broker_id=t.owner_id AND g.side=t.context->>'grant_side' AND g.ended_at IS NULL AND g.expires_at>now() AND b.status='approved');
 UPDATE journey_task t SET state='canceled' FROM journey j,listing p,demand a WHERE t.case_id=j.id AND p.id=j.listing_id AND a.id=j.demand_id AND t.state IN('queued','running') AND (p.status<>'published' OR p.revision<>t.listing_revision OR a.revision<>j.demand_revision);
 UPDATE journey j SET data=j.data||'{"conditions_changed":true,"reconfirm_buyer":false,"reconfirm_seller":false}' FROM demand a WHERE j.demand_id=a.id AND a.revision<>j.demand_revision AND j.data->>'conditions_changed' IS DISTINCT FROM 'true';
 WITH expired AS (UPDATE journey SET status='closed',data=data||'{"close_reason":"invitation_timeout","conversation_open":false}'::jsonb,revision=revision+1 WHERE status='waiting' AND expires_at<=now() RETURNING id)
 UPDATE journey_payment p SET status='refund_review' FROM expired e WHERE p.case_id=e.id AND p.status='paid';
 IF op='home' THEN
   RETURN jsonb_build_object('operator',staff,'broker',EXISTS(SELECT FROM broker WHERE account_id=who AND status='approved'),
    'drafts',coalesce((SELECT jsonb_agg(to_jsonb(v)||jsonb_build_object('listing_status',(SELECT x.status FROM listing x WHERE x.id=v.listing_id)) ORDER BY v.created_at DESC) FROM journey_draft v WHERE v.author_id=who OR v.seller_id=who),'[]'),
    'cases',coalesce((SELECT jsonb_agg(anjia.journey_snapshot(j,who) ORDER BY j.updated_at DESC) FROM journey j WHERE who IN(j.buyer_id,j.seller_id) OR staff OR EXISTS(SELECT FROM journey_grant g JOIN broker b ON b.account_id=g.broker_id WHERE g.case_id=j.id AND g.broker_id=who AND g.ended_at IS NULL AND g.expires_at>now() AND b.status='approved') OR EXISTS(SELECT FROM broker b WHERE b.account_id=who AND b.status='approved' AND (j.data->'handling_buyer'->>'broker'=who::text OR j.data->'handling_seller'->>'broker'=who::text))),'[]'),
    'agent_preparation',coalesce((SELECT jsonb_agg(to_jsonb(q)-'context'-'lease') FROM (SELECT * FROM journey_task WHERE owner_id=who AND case_id IS NULL ORDER BY created_at DESC LIMIT 10) q),'[]'),
    'brokers',coalesce((SELECT jsonb_agg(jsonb_build_object('id',account_id,'name',name,'city',city)) FROM broker WHERE status='approved'),'[]'));
 ELSIF op='searchPermission' THEN
   IF NOT EXISTS(SELECT FROM demand WHERE id=(arg->>'demand')::uuid AND owner_id=who) THEN RAISE EXCEPTION '仅可检索本人需求。';END IF;
   RETURN jsonb_build_object('paused',EXISTS(SELECT FROM journey WHERE demand_id=(arg->>'demand')::uuid AND buyer_id=who AND status NOT IN('closed','completed') AND data->>'buyer_search'='paused'));
 ELSIF op='search' THEN
   IF EXISTS(SELECT FROM journey WHERE demand_id=(arg->>'demand')::uuid AND buyer_id=who AND status NOT IN('closed','completed') AND data->>'buyer_search'='paused') THEN RAISE EXCEPTION '已委托该需求，恢复自主找房须由本人明确选择。';END IF;
   SELECT v.fields INTO fields FROM demand a JOIN demand_version v ON v.demand_id=a.id AND v.revision=a.revision WHERE a.id=(arg->>'demand')::uuid AND a.owner_id=who;
   IF fields IS NULL THEN RAISE EXCEPTION '请先确认本人的找房需求。'; END IF;
   RETURN jsonb_build_object('list',coalesce((SELECT jsonb_agg(to_jsonb(q)) FROM (SELECT pub.id,pub.title,pub.city,pub.area,pub.rooms,pub.price_wan,pub.facts,pub.revision FROM listing pub WHERE pub.status='published' AND pub.seller_id<>who AND pub.city=coalesce(nullif(arg->>'city',''),'上海') AND (coalesce(fields->>'rooms','')='' OR pub.rooms=fields->>'rooms') AND (substring(fields->>'budget' FROM '([0-9]+(?:\.[0-9]+)?)万(?:以内|以下)') IS NULL OR pub.price_wan<=(substring(fields->>'budget' FROM '([0-9]+(?:\.[0-9]+)?)万(?:以内|以下)'))::numeric) ORDER BY pub.updated_at DESC LIMIT 50) q),'[]'),'fields',fields);
 ELSIF op IN ('draftAssist','demandAssist') THEN
   IF op='draftAssist' THEN
     SELECT * INTO d FROM journey_draft WHERE id=(arg->>'draft')::uuid AND seller_id=who AND listing_id IS NULL;
     IF NOT FOUND THEN RAISE EXCEPTION '仅本人可请 Agent 核对自己的未发布草稿。';END IF;
     INSERT INTO journey_room(draft_id,owner_id,agent_role) VALUES(d.id,who,'seller') RETURNING id INTO room_key;
     INSERT INTO journey_task(room_id,draft_id,owner_id,agent_role,kind,case_revision,listing_revision,context) VALUES(room_key,d.id,who,'seller','seller_draft',d.revision,d.revision,jsonb_build_object('draft_fields',d.body-'evidence_ref','scope','只整理本人的草稿，不能发布或改变发布权')) RETURNING * INTO task_row;
   ELSE
     SELECT v.fields,a.revision INTO fields,target FROM demand a JOIN demand_version v ON v.demand_id=a.id AND v.revision=a.revision WHERE a.id=(arg->>'demand')::uuid AND a.owner_id=who;
     IF fields IS NULL THEN RAISE EXCEPTION '仅本人可整理自己的需求。';END IF;
     INSERT INTO journey_room(demand_id,owner_id,agent_role) VALUES((arg->>'demand')::uuid,who,'buyer') RETURNING id INTO room_key;
     INSERT INTO journey_task(room_id,demand_id,owner_id,agent_role,kind,case_revision,listing_revision,context) VALUES(room_key,(arg->>'demand')::uuid,who,'buyer','buyer_demand',target,target,jsonb_build_object('fields',fields,'scope','只梳理已知条件及待确认项，不自行修改用户条件')) RETURNING * INTO task_row;
   END IF;
   result=to_jsonb(task_row)-'context'-'lease';
 ELSIF op IN ('draftCreate','draftClaim','draftSave','draftSubmit') THEN
   IF op='draftCreate' THEN
     IF body->>'source'='broker' AND NOT EXISTS(SELECT FROM broker WHERE account_id=who AND status='approved') THEN RAISE EXCEPTION '仅获审核经纪人可预填。'; END IF;
     IF coalesce(body->>'title','')='' OR coalesce(body->>'city','')='' OR (body->>'price')::numeric<=0 THEN RAISE EXCEPTION '请填写房源名称、城市和总价。'; END IF;
     INSERT INTO journey_draft(author_id,seller_id,broker_id,body) VALUES(who,CASE WHEN body->>'source'='broker' THEN NULL ELSE who END,CASE WHEN body->>'source'='broker' THEN who END,body) RETURNING * INTO d;
   ELSE
     SELECT * INTO d FROM journey_draft WHERE id=(arg->>'draft')::uuid FOR UPDATE;
     IF NOT FOUND THEN RAISE EXCEPTION '草稿不存在。'; END IF;
     IF op='draftClaim' THEN
       IF d.seller_id IS NOT NULL AND d.seller_id<>who OR d.author_id=who THEN RAISE EXCEPTION '不能领取此草稿。'; END IF;
       UPDATE journey_draft SET seller_id=who WHERE id=d.id RETURNING * INTO d;
     ELSE
       IF d.seller_id IS DISTINCT FROM who OR d.listing_id IS NOT NULL THEN RAISE EXCEPTION '仅卖家本人可编辑或提交未发布的草稿。'; END IF;
       IF d.revision<>(arg->>'revision')::integer THEN RAISE EXCEPTION '草稿已更新。'; END IF;
       IF op='draftSave' THEN UPDATE journey_draft SET body=journey_draft.body||body,revision=revision+1 WHERE id=d.id RETURNING * INTO d;
       ELSE
         IF body->>'identity_confirmed' IS DISTINCT FROM 'true' OR body->>'rights_confirmed' IS DISTINCT FROM 'true' OR body->>'share_confirmed' IS DISTINCT FROM 'true' OR coalesce(d.body->>'evidence_ref','')='' THEN RAISE EXCEPTION '请本人确认身份、发布权、展示范围及资料凭据。'; END IF;
         INSERT INTO listing(seller_id,city,area,title,rooms,price_wan,facts,publication_consent_at) VALUES(who,d.body->>'city',d.body->>'area',d.body->>'title',d.body->>'rooms',(d.body->>'price')::numeric,coalesce(d.body->>'facts',''),now()) RETURNING * INTO l;
         UPDATE journey_draft SET listing_id=l.id,body=journey_draft.body||body WHERE id=d.id RETURNING * INTO d;
       END IF;
     END IF;
   END IF;
   result=to_jsonb(d);
 ELSIF op='open' THEN
   SELECT * INTO l FROM listing WHERE id=(arg->>'listing')::uuid AND status='published' FOR SHARE;
   IF NOT FOUND OR l.seller_id=who THEN RAISE EXCEPTION '此房源当前不可对接。'; END IF;
   SELECT v.fields INTO fields FROM demand a JOIN demand_version v ON v.demand_id=a.id AND v.revision=a.revision WHERE a.id=(arg->>'demand')::uuid AND a.owner_id=who AND a.revision=(arg->>'demand_revision')::integer FOR SHARE OF a;
   IF fields IS NULL OR body->>'consult_consent' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '请确认当前需求版本及本次咨询共享范围。'; END IF;
   IF EXISTS(SELECT FROM service_opportunity o JOIN handoff h ON h.id=o.handoff_id WHERE h.demand_id=(arg->>'demand')::uuid AND o.ended_at IS NULL) THEN RAISE EXCEPTION '该需求已受托，请从经纪人授权路径接续。'; END IF;
   INSERT INTO journey(listing_id,demand_id,buyer_id,seller_id,demand_revision,listing_revision,test_mode,data) VALUES(l.id,(arg->>'demand')::uuid,who,l.seller_id,(arg->>'demand_revision')::integer,l.revision,app_key='pc-workbench',jsonb_build_object('buyer_fields',fields,'question',body->>'question','buyer_search','active','conversation_open',false,'policy','TEST-V3.1 / D06-D12 pending')) RETURNING * INTO c;
   INSERT INTO journey_room(case_id,owner_id,agent_role) VALUES(c.id,who,'buyer') RETURNING id INTO room_key;
   INSERT INTO journey_room(case_id,owner_id,agent_role) VALUES(c.id,l.seller_id,'seller');
   INSERT INTO journey_task(room_id,case_id,owner_id,agent_role,kind,case_revision,listing_revision,context) VALUES(room_key,c.id,who,'buyer','buyer_consult',c.revision,l.revision,jsonb_build_object('fields',fields,'question',body->>'question','source',jsonb_build_object('id',l.id,'revision',l.revision,'title',l.title,'facts',l.facts,'price_wan',l.price_wan)));
   node='04-Q05';changed=true;
 ELSIF op='workerNext' THEN
   SELECT t.* INTO task_row FROM journey_task t WHERE t.owner_id=who AND t.case_id IS NULL AND (t.state='queued' OR t.state='running' AND t.lease_until<now()) ORDER BY t.created_at FOR UPDATE SKIP LOCKED LIMIT 1;
   IF NOT FOUND THEN SELECT t.* INTO task_row FROM journey_task t JOIN journey j ON j.id=t.case_id JOIN listing source_listing ON source_listing.id=j.listing_id WHERE t.owner_id=who AND (t.state='queued' OR t.state='running' AND t.lease_until<now()) AND j.status NOT IN('closed','completed','dispute') AND source_listing.status='published' AND t.listing_revision=source_listing.revision AND NOT(t.agent_role='buyer' AND j.data->>'buyer_search'='paused') ORDER BY t.created_at FOR UPDATE OF t SKIP LOCKED LIMIT 1;END IF;
   IF NOT FOUND THEN RETURN jsonb_build_object('state','idle'); END IF;
   UPDATE journey_task SET state='running',lease=gen_random_uuid(),lease_until=now()+interval '3 minutes' WHERE id=task_row.id RETURNING * INTO task_row;
   RETURN to_jsonb(task_row);
 ELSIF op='workerFinish' THEN
   SELECT * INTO task_row FROM journey_task WHERE id=(arg->>'task')::uuid AND owner_id=who FOR UPDATE;
   IF NOT FOUND OR task_row.state<>'running' OR task_row.lease IS DISTINCT FROM (arg->>'lease')::uuid OR task_row.lease_until<now() THEN RAISE EXCEPTION '任务租约无效。'; END IF;
   IF task_row.case_id IS NULL THEN
     IF task_row.kind='seller_draft' AND NOT EXISTS(SELECT FROM journey_draft WHERE id=task_row.draft_id AND seller_id=who AND revision=task_row.case_revision AND listing_id IS NULL) OR task_row.kind='buyer_demand' AND NOT EXISTS(SELECT FROM demand WHERE id=task_row.demand_id AND owner_id=who AND revision=task_row.case_revision) THEN UPDATE journey_task SET state='canceled' WHERE id=task_row.id;RETURN jsonb_build_object('state','canceled');END IF;
     IF coalesce(body->>'model','')='' OR coalesce(body->>'invocation','')='' OR length(coalesce(body->>'text','')) NOT BETWEEN 1 AND 3000 THEN RAISE EXCEPTION '模型执行回执不完整。'; END IF;
     UPDATE journey_task SET state=CASE WHEN body->>'error'='true' THEN 'failed' ELSE 'done' END,result=body,completed_at=now() WHERE id=task_row.id;RETURN jsonb_build_object('state','done','task',task_row.id);
   END IF;
   SELECT * INTO c FROM journey WHERE id=task_row.case_id FOR UPDATE;
   SELECT * INTO l FROM listing WHERE id=c.listing_id;
   IF l.status<>'published' OR task_row.listing_revision<>l.revision OR NOT EXISTS(SELECT FROM demand WHERE id=c.demand_id AND revision=c.demand_revision) OR c.status IN('closed','completed','dispute') OR task_row.agent_role='buyer' AND c.data->>'buyer_search'='paused' OR task_row.agent_role='broker' AND NOT EXISTS(SELECT FROM journey_grant g JOIN broker b ON b.account_id=g.broker_id WHERE g.case_id=c.id AND g.broker_id=who AND g.ended_at IS NULL AND g.expires_at>now() AND b.status='approved') THEN
     UPDATE journey_task SET state='canceled' WHERE id=task_row.id;
     RETURN jsonb_build_object('state','canceled','reason','authorization_or_version_changed');
   END IF;
   IF coalesce(body->>'model','')='' OR coalesce(body->>'invocation','')='' OR length(coalesce(body->>'text','')) NOT BETWEEN 1 AND 3000 THEN RAISE EXCEPTION '模型执行回执不完整。'; END IF;
   IF body->>'error'='true' THEN UPDATE journey_task SET state='failed',result=body,completed_at=now() WHERE id=task_row.id;RETURN jsonb_build_object('state','failed');END IF;
   UPDATE journey_task SET state='done',result=body,completed_at=now() WHERE id=task_row.id;
   IF task_row.kind='buyer_consult' THEN
     INSERT INTO journey_message(case_id,actor_id,kind,body) VALUES(c.id,who,'buyer_agent',body->>'text');
     SELECT * INTO d FROM journey_draft WHERE listing_id=c.listing_id;
     IF d.body->>'auto_reply'='true' THEN
       SELECT id INTO room_key FROM journey_room WHERE case_id=c.id AND owner_id=c.seller_id AND agent_role='seller';
       INSERT INTO journey_task(room_id,case_id,owner_id,agent_role,kind,case_revision,listing_revision,context) VALUES(room_key,c.id,c.seller_id,'seller','seller_consult',c.revision,l.revision,jsonb_build_object('question',body->>'text','source',jsonb_build_object('id',l.id,'revision',l.revision,'facts',l.facts,'price_wan',l.price_wan),'reply_scope','published_facts_only; unknown_to_human'));
     ELSE UPDATE journey SET data=data||'{"needs_human":true}' WHERE id=c.id; END IF;
   ELSIF task_row.kind='seller_consult' THEN
     INSERT INTO journey_message(case_id,actor_id,kind,body) VALUES(c.id,who,'seller_agent','已授权资料：'||l.facts||'。AI 提示：'||(body->>'text')||'；未提供的信息需卖家本人核实。');
     UPDATE journey SET data=data||'{"needs_human":true}' WHERE id=c.id;
   END IF;
   node=CASE task_row.agent_role WHEN 'buyer' THEN '12-G09' WHEN 'seller' THEN '04-Q07' ELSE '12-G11' END;changed=true;
 ELSE
   SELECT * INTO c FROM journey WHERE id=(arg->>'case')::uuid FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION '对接事项不存在。'; END IF;
   side=CASE WHEN who=c.buyer_id THEN 'buyer' WHEN who=c.seller_id THEN 'seller' ELSE NULL END;
   SELECT g.* INTO grant_row FROM journey_grant g JOIN broker b ON b.account_id=g.broker_id WHERE g.case_id=c.id AND g.broker_id=who AND g.ended_at IS NULL AND g.expires_at>now() AND b.status='approved' LIMIT 1;
   IF side IS NULL AND NOT staff AND grant_row.id IS NULL AND NOT EXISTS(SELECT FROM broker b WHERE b.account_id=who AND b.status='approved' AND (c.data->'handling_buyer'->>'broker'=who::text OR c.data->'handling_seller'->>'broker'=who::text)) THEN RAISE EXCEPTION '没有此事项的有效授权。'; END IF;
   IF c.revision<>(arg->>'revision')::integer THEN RAISE EXCEPTION '事项已更新，请刷新后操作。'; END IF;
   SELECT * INTO l FROM listing WHERE id=c.listing_id;
   IF op NOT IN('close','revoke','refund','expire','redCard','listingChange','reconfirm') AND (c.status IN('closed','completed','dispute','withdrawal_review') OR l.status<>'published' OR c.listing_revision<>l.revision OR NOT EXISTS(SELECT FROM demand WHERE id=c.demand_id AND revision=c.demand_revision)) THEN RAISE EXCEPTION '事项、需求或房源版本已失效，请先重新确认。'; END IF;
   CASE op
   WHEN 'humanAnswer' THEN
     IF side IS DISTINCT FROM 'seller' OR length(coalesce(body->>'text','')) NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION '仅卖家本人可核实答复。'; END IF;
     INSERT INTO journey_message(case_id,actor_id,kind,body) VALUES(c.id,who,'seller_verified',body->>'text');
     c.data=c.data||'{"needs_human":false}';node='04-Q08';
   WHEN 'connectConfirm' THEN
     IF side IS NULL OR body->>'consent' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '请当事人本人确认对接对象及方案。'; END IF;
     c.data=jsonb_set(c.data,ARRAY[side||'_confirmed'],'true');c.status='waiting';node=CASE side WHEN 'buyer' THEN '04-Q11b' ELSE '04-Q11s' END;
   WHEN 'payRequest' THEN
     IF side IS NULL OR c.data->>(side||'_confirmed') IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '请先本人确认对接。'; END IF;
     IF NOT c.test_mode THEN RAISE EXCEPTION '实际支付渠道及适用方案尚未配置，不能开通会话。'; END IF;
     INSERT INTO journey_payment(case_id,party_id,side) VALUES(c.id,who,side) ON CONFLICT ON CONSTRAINT journey_payment_case_id_side_key DO UPDATE SET status='processing' WHERE journey_payment.status IN('failed','processing');node='08-M07';
   WHEN 'testReceipt' THEN
     IF NOT staff OR NOT c.test_mode OR body->>'side' NOT IN('buyer','seller') OR body->>'status' NOT IN('paid','failed') OR coalesce(body->>'reference','')='' THEN RAISE EXCEPTION '仅测试通道运营可登记有效的测试回执。'; END IF;
     UPDATE journey_payment SET status=body->>'status',receipt_ref=body->>'reference',updated_at=now() WHERE case_id=c.id AND journey_payment.side=body->>'side' AND status IN('processing','failed');
     IF NOT FOUND THEN RAISE EXCEPTION '没有可核验的待付款订单。'; END IF;node='04-Q12';
   WHEN 'brokerConnect' THEN
     IF side IS NULL OR body->>'consent' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '客户须本人确认本次经纪人会话。';END IF;
     SELECT g.* INTO grant_row FROM journey_grant g JOIN broker b ON b.account_id=g.broker_id WHERE g.case_id=c.id AND g.client_id=who AND g.side=side AND g.ended_at IS NULL AND g.expires_at>now() AND b.status='approved';
     IF NOT FOUND THEN RAISE EXCEPTION '请先明确接受并授权具体经纪人。';END IF;
     INSERT INTO journey_broker_chat(case_id,client_id,broker_id,side,grant_id,grant_accepted_at,client_confirmed) VALUES(c.id,who,grant_row.broker_id,side,grant_row.id,grant_row.accepted_at,true) ON CONFLICT DO NOTHING;
     UPDATE journey_broker_chat bc SET client_confirmed=true WHERE bc.case_id=c.id AND bc.side=side AND bc.status<>'closed';node='02A-A08';
   WHEN 'brokerConfirm' THEN
     SELECT bc.* INTO chat_row FROM journey_broker_chat bc WHERE bc.case_id=c.id AND bc.side=body->>'client_side' AND bc.broker_id=who AND bc.status='waiting' FOR UPDATE;
     IF NOT FOUND OR body->>'consent' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '仅对应经纪人可确认自己的直接会话。';END IF;
     UPDATE journey_broker_chat SET broker_confirmed=true WHERE id=chat_row.id;node='02A-A09';
   WHEN 'brokerPayRequest' THEN
     SELECT bc.* INTO chat_row FROM journey_broker_chat bc WHERE bc.case_id=c.id AND bc.side=body->>'client_side' AND who IN(bc.client_id,bc.broker_id) AND bc.status='waiting' FOR UPDATE;
     IF NOT FOUND OR NOT c.test_mode THEN RAISE EXCEPTION '没有可提交的测试经纪人会话订单。';END IF;
     IF who=chat_row.client_id THEN
       IF NOT chat_row.client_confirmed THEN RAISE EXCEPTION '客户须先本人确认。';END IF;
       UPDATE journey_broker_chat SET client_payment='processing' WHERE id=chat_row.id AND client_payment IN('unpaid','failed','processing');
     ELSE
       IF NOT chat_row.broker_confirmed THEN RAISE EXCEPTION '经纪人须先本人确认。';END IF;
       UPDATE journey_broker_chat SET broker_payment='processing' WHERE id=chat_row.id AND broker_payment IN('unpaid','failed','processing');
     END IF;node='02A-A10';
   WHEN 'brokerTestReceipt' THEN
     IF NOT staff OR NOT c.test_mode OR body->>'party' NOT IN('client','broker') OR body->>'status' NOT IN('paid','failed') OR coalesce(body->>'reference','')='' THEN RAISE EXCEPTION '测试通道回执不完整。';END IF;
     SELECT bc.* INTO chat_row FROM journey_broker_chat bc WHERE bc.case_id=c.id AND bc.side=body->>'client_side' AND bc.status='waiting' FOR UPDATE;
     IF NOT FOUND THEN RAISE EXCEPTION '经纪人会话邀请无效。';END IF;
     IF body->>'party'='client' THEN
       IF chat_row.client_payment NOT IN('processing','failed') THEN RAISE EXCEPTION '客户尚未发起付款。';END IF;
       UPDATE journey_broker_chat SET client_payment=body->>'status',receipts=receipts||jsonb_build_object('client',body->>'reference') WHERE id=chat_row.id;
     ELSE
       IF chat_row.broker_payment NOT IN('processing','failed') THEN RAISE EXCEPTION '经纪人尚未发起付款。';END IF;
       UPDATE journey_broker_chat SET broker_payment=body->>'status',receipts=receipts||jsonb_build_object('broker',body->>'reference') WHERE id=chat_row.id;
     END IF;
     UPDATE journey_broker_chat SET status='opened',opened_at=coalesce(opened_at,now()) WHERE id=chat_row.id AND client_confirmed AND broker_confirmed AND client_payment='paid' AND broker_payment='paid';node='02A-A11';
   WHEN 'brokerMessage' THEN
     SELECT bc.* INTO chat_row FROM journey_broker_chat bc WHERE bc.case_id=c.id AND bc.side=body->>'client_side' AND who IN(bc.client_id,bc.broker_id) AND bc.status='opened' FOR UPDATE;
     IF NOT FOUND OR length(coalesce(body->>'text','')) NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION '用户与经纪人的独立会话尚未开通。';END IF;
     INSERT INTO journey_broker_message(chat_id,actor_id,body) VALUES(chat_row.id,who,body->>'text');node='02A-A11';
   WHEN 'message' THEN
     IF c.data->>'conversation_open' IS DISTINCT FROM 'true' OR side IS NULL AND NOT(c.data->>'joint_buyer'='true' AND c.data->>'joint_seller'='true' AND grant_row.id IS NOT NULL) OR length(coalesce(body->>'text','')) NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION '直接会话尚未开通或未获共同会话授权。'; END IF;
     INSERT INTO journey_message(case_id,actor_id,kind,body) VALUES(c.id,who,'human_direct',body->>'text');node='06-U05';
   WHEN 'book' THEN
     IF side IS DISTINCT FROM 'buyer' OR c.data->>'conversation_open' IS DISTINCT FROM 'true' OR (body->>'time')::timestamptz<=now() THEN RAISE EXCEPTION '仅买家可在已开通会话中预约未来时间。'; END IF;
     c.data=c.data||jsonb_build_object('appointment',jsonb_build_object('time',body->>'time','status','proposed'));node='07-V01';
   WHEN 'bookingReply' THEN
     IF side IS DISTINCT FROM 'seller' OR c.data->'appointment'->>'status'<>'proposed' THEN RAISE EXCEPTION '仅卖家可回复待确认预约。'; END IF;
     IF body->>'decision'='counter' THEN c.data=jsonb_set(c.data,'{appointment}',jsonb_build_object('time',body->>'time','status','countered'));node='07-V04';
     ELSIF body->>'decision'='confirm' THEN c.data=jsonb_set(c.data,'{appointment,status}','"confirmed"');node='07-V07';
     ELSE c.data=jsonb_set(c.data,'{appointment,status}','"canceled"');node='07-V06'; END IF;
   WHEN 'bookingAccept' THEN
     IF side IS DISTINCT FROM 'buyer' OR c.data->'appointment'->>'status'<>'countered' THEN RAISE EXCEPTION '仅买家可确认改期。'; END IF;
     c.data=jsonb_set(c.data,'{appointment,status}',CASE WHEN body->>'accept'='true' THEN '"confirmed"'::jsonb ELSE '"canceled"'::jsonb END);node='07-V05';
   WHEN 'visit' THEN
     IF side IS NULL OR c.data->'appointment'->>'status'<>'confirmed' THEN RAISE EXCEPTION '请先确认预约。'; END IF;
     c.data=jsonb_set(c.data,ARRAY['visit_'||side],to_jsonb(body->>'text'));node=CASE side WHEN 'buyer' THEN '07-V09' ELSE '07-V10' END;
   WHEN 'terms' THEN
     IF side IS NULL OR coalesce(c.data->>'visit_buyer','')='' OR coalesce(c.data->>'visit_seller','')='' OR (body->>'price')::numeric<=0 OR coalesce(body->>'conditions','')='' THEN RAISE EXCEPTION '需双方反馈后，由当事人提出具体交易条件。'; END IF;
     IF c.status='consensus' THEN RAISE EXCEPTION '已有共识的变更须进入核查，不能覆盖原共识。';END IF;
     c.data=c.data||jsonb_build_object('terms',jsonb_build_object('version',coalesce((c.data->'terms'->>'version')::integer,0)+1,'price',body->'price','conditions',body->>'conditions'),'terms_buyer',false,'terms_seller',false);node='07-V13';
   WHEN 'termsConfirm' THEN
     IF side IS NULL OR (body->>'version')::integer IS DISTINCT FROM (c.data->'terms'->>'version')::integer OR c.data->'terms' IS NULL THEN RAISE EXCEPTION '请本人确认同一版交易条件。'; END IF;
     c.data=jsonb_set(c.data,ARRAY['terms_'||side],'true');node=CASE side WHEN 'buyer' THEN '07-V14b' ELSE '07-V14s' END;
     IF c.data->>'terms_buyer'='true' AND c.data->>'terms_seller'='true' THEN c.status='consensus';c.data=c.data||jsonb_build_object('consensus_at',now());node='07-V16'; END IF;
   WHEN 'handling' THEN
     IF side IS NULL OR c.status<>'consensus' OR body->>'mode' NOT IN('self','broker') THEN RAISE EXCEPTION '交易共识后由当事人选择办理方式。'; END IF;
     IF body->>'mode'='self' THEN c.data=jsonb_set(c.data,ARRAY['handling_'||side],jsonb_build_object('mode','self','additional_fee',0,'status','confirmed'));node='08-F05';
     ELSE
       broker_key=(body->>'broker')::uuid;
       IF NOT EXISTS(SELECT FROM broker WHERE account_id=broker_key AND status='approved' AND city=l.city) OR coalesce(body->>'scope','')='' OR (body->>'fee')::numeric<0 THEN RAISE EXCEPTION '请选择合格经纪人并确认服务范围与约定费用。'; END IF;
       c.data=jsonb_set(c.data,ARRAY['handling_'||side],jsonb_build_object('mode','broker','broker',broker_key,'scope',body->>'scope','fee',body->'fee','payer',who,'status','offered'));node='08-F11';
     END IF;
   WHEN 'serviceReply' THEN
     mode=body->>'side';
     IF c.data->('handling_'||mode)->>'broker' IS DISTINCT FROM who::text OR NOT EXISTS(SELECT FROM broker WHERE account_id=who AND status='approved') THEN RAISE EXCEPTION '仅指定的合格经纪人可接单。'; END IF;
     c.data=jsonb_set(c.data,ARRAY['handling_'||mode,'status'],to_jsonb(CASE WHEN body->>'accept'='true' THEN 'accepted' ELSE 'declined' END));node='08-F09';
     IF body->>'accept'='false' THEN c.data=c.data||jsonb_build_object('service_declined',true);END IF;
   WHEN 'serviceProgress' THEN
     mode=body->>'side';
     IF c.data->('handling_'||mode)->>'broker' IS DISTINCT FROM who::text OR c.data->('handling_'||mode)->>'status'<>'accepted' THEN RAISE EXCEPTION '请先取得有效办理委托。'; END IF;
     c.data=jsonb_set(c.data,ARRAY['handling_'||mode,'progress'],to_jsonb(body->>'text'));node='08-F13';
   WHEN 'serviceAck' THEN
     IF side IS NULL OR c.data->('handling_'||side)->>'status'<>'accepted' THEN RAISE EXCEPTION '仅指定方确认办理结果。'; END IF;
     c.data=jsonb_set(c.data,ARRAY['handling_'||side,'status'],'"completed"');node='08-F15';
   WHEN 'evidence' THEN
     IF NOT staff OR c.status<>'consensus' OR body->>'kind' NOT IN('contract','registration','funds','handover') OR coalesce(body->>'reference','')='' THEN RAISE EXCEPTION '运营须按实际凭据核实办理记录。'; END IF;
     INSERT INTO journey_evidence(case_id,kind,reference,verified_by,test_mode) VALUES(c.id,body->>'kind',body->>'reference',who,c.test_mode);node=CASE body->>'kind' WHEN 'contract' THEN '09-T05' WHEN 'registration' THEN '09-T07' WHEN 'funds' THEN '09-T09' ELSE '09-T11' END;
   WHEN 'resultConfirm' THEN
     IF c.data->'handling_buyer' IS NULL OR c.data->'handling_seller' IS NULL OR c.data->'handling_buyer'->>'status' NOT IN('confirmed','completed') OR c.data->'handling_seller'->>'status' NOT IN('confirmed','completed') THEN RAISE EXCEPTION '双方办理方式及受托服务须完成确认。'; END IF;
     IF side IS NULL OR c.status<>'consensus' OR (SELECT count(DISTINCT kind) FROM journey_evidence WHERE case_id=c.id)<4 THEN RAISE EXCEPTION '办理凭据未齐备或尚未达成共识。'; END IF;
     c.data=jsonb_set(c.data,ARRAY['result_'||side],'true');node=CASE side WHEN 'buyer' THEN '09-T10b' ELSE '09-T10s' END;
   WHEN 'sold' THEN
     IF side IS DISTINCT FROM 'seller' OR c.data->>'result_buyer' IS DISTINCT FROM 'true' OR c.data->>'result_seller' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '双方结果及凭据一致后，才可由卖家确认结束销售。'; END IF;
     c.status='completed';c.data=c.data||'{"conversation_open":false}';UPDATE listing SET status='withdrawn',revision=revision+1,updated_at=now() WHERE id=c.listing_id;
     UPDATE journey_grant SET ended_at=now(),end_reason='completed' WHERE case_id=c.id AND ended_at IS NULL;node='09-T13';
   WHEN 'delegate' THEN
     IF side IS NULL OR body->>'consent' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '仅客户本人可确认经纪人与共享范围。'; END IF;
     broker_key=(body->>'broker')::uuid;
     IF NOT EXISTS(SELECT FROM broker WHERE account_id=broker_key AND status='approved' AND city=l.city) THEN RAISE EXCEPTION '经纪人不符合本城服务资格。'; END IF;
     INSERT INTO journey_grant(case_id,side,client_id,broker_id,fields) VALUES(c.id,side,who,broker_key,jsonb_build_object('city',l.city,'listing_id',l.id,'demand_summary',CASE WHEN side='buyer' THEN c.data->'buyer_fields' ELSE '{}' END)) ON CONFLICT ON CONSTRAINT journey_grant_case_id_side_key DO UPDATE SET broker_id=excluded.broker_id,accepted_at=now(),expires_at=now()+interval '72 hours',ended_at=NULL,end_reason=NULL,fields=excluded.fields;
     IF side='buyer' THEN c.data=c.data||'{"buyer_search":"paused"}';UPDATE journey_task SET state='canceled' WHERE case_id=c.id AND agent_role='buyer' AND state IN('queued','running'); END IF;
     INSERT INTO journey_room(case_id,owner_id,agent_role) VALUES(c.id,broker_key,'broker') ON CONFLICT DO NOTHING;
     SELECT id INTO room_key FROM journey_room WHERE case_id=c.id AND owner_id=broker_key AND agent_role='broker';
     INSERT INTO journey_task(room_id,case_id,owner_id,agent_role,kind,case_revision,listing_revision,context) VALUES(room_key,c.id,broker_key,'broker','broker_handoff',c.revision,l.revision,jsonb_build_object('candidates',(SELECT coalesce(jsonb_agg(to_jsonb(q)),'[]') FROM (SELECT x.id,x.title,x.city,x.rooms,x.price_wan,x.facts FROM listing x WHERE x.status='published' AND x.city=l.city ORDER BY x.updated_at DESC LIMIT 5) q),'grant_side',side,'scope','本事项受托搜索与交接，不代替真人决定','source',jsonb_build_object('id',l.id,'revision',l.revision,'facts',l.facts),'client_fields',CASE WHEN side='buyer' THEN c.data->'buyer_fields' ELSE '{}' END));node=CASE side WHEN 'buyer' THEN '03-B11' ELSE '05-S11' END;
   WHEN 'jointConsent' THEN
     IF side IS NULL THEN RAISE EXCEPTION '经纪人参加共同会话须双方各自同意。'; END IF;
     IF NOT EXISTS(SELECT FROM journey_grant g JOIN broker b ON b.account_id=g.broker_id WHERE g.case_id=c.id AND g.ended_at IS NULL AND g.expires_at>now() AND b.status='approved') THEN RAISE EXCEPTION '没有可加入共同会话的有效经纪人委托。';END IF;
     c.data=jsonb_set(c.data,ARRAY['joint_'||side],coalesce(body->'consent','false'));
     c.data=c.data||jsonb_build_object('joint_grants',(SELECT coalesce(string_agg(g.id::text||':'||g.accepted_at::text,',' ORDER BY g.id),'') FROM journey_grant g JOIN broker b ON b.account_id=g.broker_id WHERE g.case_id=c.id AND g.ended_at IS NULL AND g.expires_at>now() AND b.status='approved'));node='04-Q18';
   WHEN 'revoke' THEN
     IF side IS NULL THEN RAISE EXCEPTION '仅客户本人可结束自己的委托。'; END IF;
     UPDATE journey_grant SET ended_at=now(),end_reason='client_revoked' WHERE case_id=c.id AND journey_grant.side=side AND client_id=who;
     UPDATE journey_task SET state='canceled' WHERE case_id=c.id AND agent_role='broker' AND context->>'grant_side'=side AND state IN('queued','running');node='03-B16';
   WHEN 'resume' THEN
     IF side IS DISTINCT FROM 'buyer' OR EXISTS(SELECT FROM journey_grant WHERE case_id=c.id AND journey_grant.side='buyer' AND ended_at IS NULL AND expires_at>now()) THEN RAISE EXCEPTION '委托结束后，买家本人可选择恢复自主找房。'; END IF;
     c.data=c.data||'{"buyer_search":"active"}';node='03-B17';
   WHEN 'expire' THEN
     IF NOT staff OR NOT c.test_mode THEN RAISE EXCEPTION '仅隔离验收允许推进测试期限。'; END IF;
     UPDATE journey_grant SET ended_at=now(),expires_at=now()-interval '1 second',end_reason='expired_D04_pending' WHERE case_id=c.id AND ended_at IS NULL;
     UPDATE journey_task SET state='canceled' WHERE case_id=c.id AND agent_role='broker' AND state IN('queued','running');node='02A-A14';
   WHEN 'redCard' THEN
     IF NOT staff THEN RAISE EXCEPTION '仅运营可作出停权决定。'; END IF;
     broker_key=(body->>'broker')::uuid;UPDATE broker SET status='suspended' WHERE account_id=broker_key;
     UPDATE journey_grant SET ended_at=now(),end_reason='red_card' WHERE broker_id=broker_key AND ended_at IS NULL;
     UPDATE journey_task SET state='canceled' WHERE owner_id=broker_key AND state IN('queued','running');c.data=c.data||'{"ops_takeover":true}';node='11-Y10';
   WHEN 'listingChange' THEN
     IF side IS DISTINCT FROM 'seller' THEN RAISE EXCEPTION '仅卖家本人可修改房源。'; END IF;
     IF body->>'status' NOT IN('published','withdrawn') OR (body->>'price')::numeric<=0 THEN RAISE EXCEPTION '请核对房源状态与价格。'; END IF;
     UPDATE listing SET price_wan=(body->>'price')::numeric,status=body->>'status',revision=revision+1,updated_at=now() WHERE id=l.id;
     UPDATE journey_task SET state='canceled' WHERE case_id=c.id AND state IN('queued','running');
     IF c.status='consensus' THEN c.status='withdrawal_review';ELSE c.data=c.data||'{"reconfirm_buyer":false,"reconfirm_seller":false}'; END IF;node='06-U11';
   WHEN 'reconfirm' THEN
     IF side IS NULL OR l.status<>'published' THEN RAISE EXCEPTION '房源有效时由双方本人确认新版本。'; END IF;
     c.data=jsonb_set(c.data,ARRAY['reconfirm_'||side],'true');
     IF c.data->>'reconfirm_buyer'='true' AND c.data->>'reconfirm_seller'='true' THEN c.listing_revision=l.revision;SELECT a.revision,v.fields INTO c.demand_revision,fields FROM demand a JOIN demand_version v ON v.demand_id=a.id AND v.revision=a.revision WHERE a.id=c.demand_id;c.data=c.data||jsonb_build_object('conditions_changed',false,'buyer_fields',fields);END IF;node='06-U13';
   WHEN 'close' THEN
     IF side IS NULL THEN RAISE EXCEPTION '仅当事人可关闭当前事项。'; END IF;
     c.status=CASE WHEN EXISTS(SELECT FROM journey_evidence WHERE case_id=c.id AND kind='contract') THEN 'dispute' WHEN c.data->>'consensus_at' IS NOT NULL THEN 'withdrawal_review' ELSE 'closed' END;
     c.data=c.data||jsonb_build_object('close_reason',body->>'reason','conversation_open',false,'credit_status',CASE WHEN c.status='withdrawal_review' THEN 'D17_pending_review' ELSE 'unchanged' END);
     UPDATE journey_payment SET status='refund_review' WHERE case_id=c.id AND status='paid';UPDATE journey_grant SET ended_at=now(),end_reason='case_closed' WHERE case_id=c.id AND ended_at IS NULL;UPDATE journey_task SET state='canceled' WHERE case_id=c.id AND state IN('queued','running');node='06-U08';
   WHEN 'refund' THEN
     IF NOT staff OR NOT c.test_mode OR body->>'status' NOT IN('refunding','refunded','refund_failed') OR coalesce(body->>'reference','')='' THEN RAISE EXCEPTION '退款须核实原单及实际执行回执。'; END IF;
     UPDATE journey_payment SET status=body->>'status',receipt_ref=body->>'reference' WHERE case_id=c.id AND status IN('refund_review','refunding','refund_failed') AND journey_payment.side=body->>'side';IF NOT FOUND THEN RAISE EXCEPTION '没有对应的退款核查单。'; END IF;node='08-M15';
   ELSE RAISE EXCEPTION '未知流程操作。';
   END CASE;
   IF c.status='waiting' AND c.expires_at>now() AND c.data->>'buyer_confirmed'='true' AND c.data->>'seller_confirmed'='true' AND (SELECT count(*) FROM journey_payment WHERE case_id=c.id AND status='paid')=2 THEN c.status='connected';c.data=c.data||jsonb_build_object('conversation_open',true,'opened_at',now());node='04-Q13'; END IF;
   UPDATE journey SET data=c.data,status=c.status,listing_revision=c.listing_revision,revision=revision+1,updated_at=now() WHERE id=c.id RETURNING * INTO c;changed=true;
 END IF;
 IF changed THEN INSERT INTO journey_event(case_id,actor_id,node,kind,detail) VALUES(c.id,who,node,op,jsonb_build_object('case_revision',c.revision,'listing_revision',c.listing_revision,'test_mode',c.test_mode));SELECT * INTO c FROM journey WHERE id=c.id;result=anjia.journey_snapshot(c,who); END IF;
 INSERT INTO journey_operation VALUES(who,request_key,h,result);RETURN result;
EXCEPTION WHEN raise_exception THEN RETURN jsonb_build_object('_business_error',SQLERRM);
END $fn$;
NOTIFY pgrst,'reload schema';
COMMIT;
