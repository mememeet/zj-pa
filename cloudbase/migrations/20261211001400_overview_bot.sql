BEGIN;
SELECT pg_advisory_xact_lock(hashtextextended('soulmate-web-migrations',0));
CREATE SCHEMA IF NOT EXISTS soulmate_web;
CREATE TABLE IF NOT EXISTS soulmate_web.migration(name text PRIMARY KEY,sha256 text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE soulmate_web.migration ENABLE ROW LEVEL SECURITY;
DO $soulmate_deploy$ BEGIN
 IF EXISTS(SELECT 1 FROM soulmate_web.migration WHERE name='014_overview_bot.sql') THEN
  IF NOT EXISTS(SELECT 1 FROM soulmate_web.migration WHERE name='014_overview_bot.sql' AND sha256='2fa97b59049a0829d6e6257775f3b3e126e18068cf8ef71f3c269fc13a5fdabb') THEN RAISE EXCEPTION 'Applied migration differs from source'; END IF;
  RETURN;
 END IF;

ALTER TABLE soulmate_web.assistant ADD COLUMN overview_city text NOT NULL DEFAULT '';
ALTER TABLE soulmate_web.assistant ADD COLUMN overview_topic text;
ALTER TABLE soulmate_web.assistant ADD COLUMN overview_topic_at timestamptz;
ALTER TABLE soulmate_web.assistant ADD CONSTRAINT sm_overview_topic CHECK(overview_topic IS NULL OR overview_topic IN ('requirements','budget','location','commute','properties','appointment','transaction','materials','service','general'));
CREATE TABLE soulmate_web.overview_profile (
 owner_id text PRIMARY KEY REFERENCES soulmate_web.account,
 name text NOT NULL CHECK(char_length(btrim(name)) BETWEEN 1 AND 12),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE soulmate_web.overview_message (
 sequence bigint GENERATED ALWAYS AS IDENTITY,
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 owner_id text NOT NULL REFERENCES soulmate_web.account,
 turn_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('user','assistant')),
 body text NOT NULL,
 payload jsonb NOT NULL DEFAULT '{}',
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(owner_id,turn_id,kind)
);
CREATE TABLE soulmate_web.overview_operation (
 owner_id text NOT NULL REFERENCES soulmate_web.account,
 request_id uuid NOT NULL,
 fingerprint text NOT NULL,
 result jsonb NOT NULL,
 PRIMARY KEY(owner_id,request_id)
);
CREATE TABLE soulmate_web.overview_grant (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 owner_id text NOT NULL REFERENCES soulmate_web.account,
 assistant_id uuid NOT NULL REFERENCES soulmate_web.assistant ON DELETE CASCADE,
 scopes text[] NOT NULL CHECK(cardinality(scopes)>0 AND scopes <@ ARRAY['messages','memory']::text[]),
 duration text NOT NULL CHECK(duration IN ('once','session')),
 session_key uuid NOT NULL,
 expires_at timestamptz NOT NULL,
 used_at timestamptz,
 revoked_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sm_overview_message_owner ON soulmate_web.overview_message(owner_id,sequence DESC);
ALTER TABLE soulmate_web.overview_profile ENABLE ROW LEVEL SECURITY;
ALTER TABLE soulmate_web.overview_message ENABLE ROW LEVEL SECURITY;
ALTER TABLE soulmate_web.overview_operation ENABLE ROW LEVEL SECURITY;
ALTER TABLE soulmate_web.overview_grant ENABLE ROW LEVEL SECURITY;

-- Only metadata and explicitly confirmed facts enter the overview context.
-- Message bodies and private memories are queried only by overviewRead below.
CREATE FUNCTION soulmate_web.overview_sources(owner_key text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
 SELECT coalesce(jsonb_agg(jsonb_build_object(
  'id',a.id,'domain','anjia','role',a.role,'name',a.name,
  'city',coalesce(nullif(a.facts->>'city',''),a.overview_city),'facts',a.facts,'updatedAt',a.updated_at,
  'topic',a.overview_topic,'messageCount',(SELECT count(*) FROM message m WHERE m.assistant_id=a.id AND m.kind<>'event'),
  'lastMessageAt',(SELECT max(created_at) FROM message m WHERE m.assistant_id=a.id),
  'pending',(SELECT count(*) FROM run r WHERE r.assistant_id=a.id AND r.status IN ('pending','running')),
  'failed',(SELECT count(*) FROM run r WHERE r.assistant_id=a.id AND r.status='failed')
 ) ORDER BY a.updated_at DESC,a.id),'[]') FROM assistant a WHERE a.owner_id=owner_key
$fn$;
CREATE FUNCTION soulmate_web.overview_snapshot(owner_key text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
 SELECT jsonb_build_object(
  'name',coalesce((SELECT name FROM overview_profile WHERE owner_id=owner_key),''),
  'sources',soulmate_web.overview_sources(owner_key),
  'messages',coalesce((SELECT jsonb_agg(to_jsonb(m)-'owner_id' ORDER BY m.sequence) FROM
    (SELECT * FROM overview_message WHERE owner_id=owner_key ORDER BY sequence DESC LIMIT 80) m),'[]'),
  'grants',coalesce((SELECT jsonb_agg(jsonb_build_object('id',g.id,'assistantId',g.assistant_id,
   'scopes',g.scopes,'duration',g.duration,'expiresAt',g.expires_at,
   'active',g.revoked_at IS NULL AND g.used_at IS NULL AND g.expires_at>now(),
   'revoked',g.revoked_at IS NOT NULL) ORDER BY g.created_at DESC) FROM overview_grant g WHERE g.owner_id=owner_key),'[]'))
$fn$;
CREATE FUNCTION soulmate_web.overview_call(owner_key text,op text,arg jsonb,request_key uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE answer jsonb; cached overview_operation; choice overview_message; g overview_grant;
 d jsonb=coalesce(arg->'decision','{}'); target uuid; source jsonb; fingerprint text;
 grantscope text[]; original_text text; created jsonb;
BEGIN
 INSERT INTO account(owner_id) VALUES(owner_key) ON CONFLICT DO NOTHING;
 IF op='overviewState' THEN RETURN soulmate_web.overview_snapshot(owner_key); END IF;
 IF op='overviewContext' THEN RETURN jsonb_build_object(
  'name',coalesce((SELECT name FROM overview_profile WHERE owner_id=owner_key),''),
  'assistants',soulmate_web.overview_sources(owner_key),
  'history',coalesce((SELECT jsonb_agg(jsonb_build_object('kind',h.kind,'body',h.body) ORDER BY h.sequence)
   FROM (SELECT id,kind,body,sequence FROM overview_message WHERE owner_id=owner_key ORDER BY sequence DESC LIMIT 12) h),'[]'));
 END IF;
 IF op='overviewReceipt' THEN
  SELECT * INTO cached FROM overview_operation WHERE owner_id=owner_key AND request_id=request_key;
  IF FOUND AND cached.fingerprint<>arg->>'fingerprint' THEN RAISE EXCEPTION E'\u64cd\u4f5c\u7f16\u53f7\u5df2\u7528\u4e8e\u5176\u4ed6\u5185\u5bb9\u3002'; END IF;
  RETURN coalesce(cached.result,'null'::jsonb);
 END IF;
 IF op='overviewRead' THEN
  SELECT * INTO g FROM overview_grant WHERE owner_id=owner_key AND id=(arg->>'grantId')::uuid FOR UPDATE;
  IF NOT FOUND OR g.revoked_at IS NOT NULL OR g.used_at IS NOT NULL OR g.expires_at<=now()
   OR g.session_key<>(arg->>'sessionId')::uuid THEN RAISE EXCEPTION E'\u6388\u6743\u5df2\u5931\u6548\uff0c\u8bf7\u91cd\u65b0\u786e\u8ba4\u3002'; END IF;
  SELECT value INTO source FROM jsonb_array_elements(soulmate_web.overview_sources(owner_key)) WHERE value->>'id'=g.assistant_id::text;
  IF source IS NULL THEN RAISE EXCEPTION E'\u6ca1\u6709\u8bbf\u95ee\u8fd9\u4f4d\u77e5\u5df1\u7684\u6743\u9650\u3002'; END IF;
  answer=jsonb_build_object('source',source,'scopes',to_jsonb(g.scopes));
  IF 'messages'=ANY(g.scopes) THEN answer=answer||jsonb_build_object('messages',coalesce((SELECT jsonb_agg(to_jsonb(m) ORDER BY m.created_at,m.id) FROM
   (SELECT id,kind,body,created_at FROM message WHERE assistant_id=g.assistant_id AND kind<>'event' ORDER BY created_at DESC,id DESC LIMIT 40) m),'[]')); END IF;
  IF 'memory'=ANY(g.scopes) THEN answer=answer||jsonb_build_object('memories',coalesce((SELECT jsonb_agg(jsonb_build_object('id',m.id,'body',m.body)) FROM memory m WHERE m.owner_id=owner_key AND m.assistant_id=g.assistant_id),'[]')); END IF;
  IF g.duration='once' THEN UPDATE overview_grant SET used_at=now() WHERE id=g.id; END IF;
  RETURN answer;
 END IF;
 IF request_key IS NULL THEN RAISE EXCEPTION E'\u7f3a\u5c11\u64cd\u4f5c\u7f16\u53f7\u3002'; END IF;
 fingerprint=coalesce(arg->>'_fingerprint',md5(op||':'||(arg-'decision')::text));
 PERFORM pg_advisory_xact_lock(hashtextextended('overview:'||owner_key||':'||request_key,0));
 SELECT * INTO cached FROM overview_operation WHERE owner_id=owner_key AND request_id=request_key;
 IF FOUND THEN
  IF cached.fingerprint<>fingerprint THEN RAISE EXCEPTION E'\u64cd\u4f5c\u7f16\u53f7\u5df2\u7528\u4e8e\u5176\u4ed6\u5185\u5bb9\u3002'; END IF;
  RETURN cached.result;
 END IF;
 IF op='overviewName' THEN
  IF char_length(btrim(coalesce(arg->>'name',''))) NOT BETWEEN 1 AND 12 THEN RAISE EXCEPTION E'\u540d\u5b57\u9700\u89811\u523012\u4e2a\u5b57\u3002'; END IF;
  INSERT INTO overview_profile(owner_id,name) VALUES(owner_key,btrim(arg->>'name'))
   ON CONFLICT(owner_id) DO UPDATE SET name=EXCLUDED.name,updated_at=now();
  answer=soulmate_web.overview_snapshot(owner_key);
 ELSE
  IF NOT EXISTS(SELECT FROM overview_profile WHERE owner_id=owner_key) THEN RAISE EXCEPTION E'\u8bf7\u5148\u4e3a\u603b\u89c8\u77e5\u5df1\u547d\u540d\u3002'; END IF;
  IF op='overviewGrant' THEN
   IF arg->'agreed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION E'\u8bf7\u6838\u5bf9\u8bfb\u53d6\u8303\u56f4\u540e\u786e\u8ba4\u3002'; END IF;
   target=(arg->>'assistantId')::uuid;
   IF NOT EXISTS(SELECT FROM assistant WHERE id=target AND owner_id=owner_key) THEN RAISE EXCEPTION E'\u6ca1\u6709\u8bbf\u95ee\u8fd9\u4f4d\u77e5\u5df1\u7684\u6743\u9650\u3002'; END IF;
   grantscope=ARRAY(SELECT DISTINCT value FROM jsonb_array_elements_text(arg->'scopes'));
   INSERT INTO overview_grant(owner_id,assistant_id,scopes,duration,session_key,expires_at)
    VALUES(owner_key,target,grantscope,arg->>'duration',(arg->>'sessionId')::uuid,
     now()+CASE WHEN arg->>'duration'='session' THEN interval '12 hours' ELSE interval '15 minutes' END) RETURNING * INTO g;
   answer=jsonb_build_object('grantId',g.id);
  ELSIF op='overviewRevoke' THEN
   UPDATE overview_grant SET revoked_at=now() WHERE owner_id=owner_key AND id=(arg->>'grantId')::uuid;
   IF NOT FOUND THEN RAISE EXCEPTION E'\u6ca1\u6709\u7ba1\u7406\u8fd9\u6761\u6388\u6743\u7684\u6743\u9650\u3002'; END IF;
   answer=soulmate_web.overview_snapshot(owner_key);
  ELSIF op IN ('overviewApply','overviewChoose') THEN
   IF op='overviewChoose' THEN
    SELECT * INTO choice FROM overview_message WHERE owner_id=owner_key AND turn_id=(arg->>'turnId')::uuid AND kind='assistant' FOR UPDATE;
    IF choice.payload ? 'resolved' THEN
     IF choice.payload->'resolved'->>'assistantId'<>arg->>'assistantId' THEN RAISE EXCEPTION E'\u672c\u6b21\u9009\u62e9\u5df2\u5b8c\u6210\uff0c\u8bf7\u91cd\u65b0\u8bf4\u51fa\u60f3\u6cd5\u3002'; END IF;
     RETURN choice.payload->'resolved';
    END IF;
    target=(arg->>'assistantId')::uuid;
    IF NOT FOUND OR NOT EXISTS(SELECT FROM jsonb_array_elements(choice.payload->'choices') v WHERE v->>'id'=target::text) THEN RAISE EXCEPTION E'\u8bf7\u9009\u62e9\u672c\u6b21\u5339\u914d\u5230\u7684\u77e5\u5df1\u3002'; END IF;
    SELECT body INTO original_text FROM overview_message WHERE owner_id=owner_key AND turn_id=choice.turn_id AND kind='user';
    d=jsonb_build_object('kind',CASE WHEN choice.payload->>'purpose'='permission' THEN 'permission' ELSE 'route' END,
     'assistantId',target,'historyOnly',coalesce((choice.payload->>'historyOnly')::boolean,false),'scopes',choice.payload->'scopes');
   ELSE original_text=arg->>'text'; END IF;
   IF d->>'kind'='route' THEN
    IF coalesce((d->>'create')::boolean,false) THEN
     created=public.soulmate_web_call_before_overview(owner_key,'createAssistant',jsonb_build_object('role',d->>'role'),gen_random_uuid());
     IF created ? '_soulmate_error' THEN RAISE EXCEPTION '%',created->>'_soulmate_error'; END IF;
     target=(created->'assistant'->>'id')::uuid;
     UPDATE assistant SET overview_city=coalesce(d->>'city','') WHERE id=target;
    ELSE target=(d->>'assistantId')::uuid; END IF;
    IF NOT EXISTS(SELECT FROM assistant WHERE id=target AND owner_id=owner_key) THEN RAISE EXCEPTION E'\u6ca1\u6709\u8bbf\u95ee\u8fd9\u4f4d\u77e5\u5df1\u7684\u6743\u9650\u3002'; END IF;
    answer=jsonb_build_object('kind','route','assistantId',target,'created',coalesce((d->>'create')::boolean,false),
     'text',CASE WHEN coalesce((d->>'historyOnly')::boolean,false) THEN '' ELSE original_text END,'forwardId',gen_random_uuid());
   ELSIF d->>'kind' IN ('permission','summary','choice','notice','chat') THEN
    IF d ? 'assistantId' AND NOT EXISTS(SELECT FROM assistant WHERE id=(d->>'assistantId')::uuid AND owner_id=owner_key) THEN RAISE EXCEPTION E'\u6ca1\u6709\u8bbf\u95ee\u8fd9\u4f4d\u77e5\u5df1\u7684\u6743\u9650\u3002'; END IF;
    answer=d;
   ELSE RAISE EXCEPTION E'\u6682\u65f6\u6ca1\u80fd\u7406\u89e3\uff0c\u8bf7\u518d\u8bf4\u5177\u4f53\u4e00\u70b9\u3002'; END IF;
   answer=answer||jsonb_build_object('turnId',request_key);
   IF op='overviewChoose' THEN UPDATE overview_message SET payload=payload||jsonb_build_object('resolved',answer) WHERE id=choice.id; END IF;
   IF op='overviewApply' THEN
    INSERT INTO overview_message(owner_id,turn_id,kind,body) VALUES(owner_key,request_key,'user',original_text);
    INSERT INTO overview_message(owner_id,turn_id,kind,body,payload) VALUES(owner_key,request_key,'assistant',coalesce(answer->>'reply',''),answer-'text');
   END IF;
  ELSE RAISE EXCEPTION E'\u6b64\u603b\u89c8\u64cd\u4f5c\u5f53\u524d\u4e0d\u53ef\u7528\u3002'; END IF;
 END IF;
 INSERT INTO overview_operation(owner_id,request_id,fingerprint,result) VALUES(owner_key,request_key,fingerprint,answer);
 PERFORM soulmate_web.signal(owner_key);
 RETURN answer;
END $fn$;
ALTER FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) RENAME TO soulmate_web_call_before_overview;
CREATE FUNCTION public.soulmate_web_call(owner_key text,op text,arg jsonb DEFAULT '{}',request_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE answer jsonb; completed_at timestamptz;
BEGIN
 IF owner_key IS NULL OR length(owner_key)<3 OR length(owner_key)>200 THEN RAISE EXCEPTION E'\u8bf7\u5148\u767b\u5f55\u3002'; END IF;
 IF op IN ('overviewState','overviewContext','overviewReceipt','overviewName','overviewApply','overviewChoose','overviewGrant','overviewRevoke','overviewRead') THEN
  RETURN soulmate_web.overview_call(owner_key,op,arg,request_key);
 END IF;
 answer=public.soulmate_web_call_before_overview(owner_key,op,arg,request_key);
 IF op IN ('finishRun','jobFinish') AND NOT(answer ? '_soulmate_error') AND arg->>'summaryTopic' IN ('requirements','budget','location','commute','properties','appointment','transaction','materials','service','general') THEN
  SELECT created_at INTO completed_at FROM soulmate_web.run WHERE assistant_id=(arg->>'assistantId')::uuid AND id=coalesce(arg->>'runId',arg->>'jobId')::uuid AND status='completed';
  IF completed_at IS NOT NULL THEN UPDATE soulmate_web.assistant SET overview_topic=arg->>'summaryTopic',overview_topic_at=completed_at WHERE id=(arg->>'assistantId')::uuid AND owner_id=owner_key AND (overview_topic_at IS NULL OR overview_topic_at<completed_at); END IF;
 END IF;
 IF op='bootstrap' AND NOT(answer ? '_soulmate_error') THEN
  answer=answer||jsonb_build_object('overview',jsonb_build_object('name',coalesce((SELECT name FROM soulmate_web.overview_profile WHERE owner_id=owner_key),'')));
 END IF;
 RETURN answer;
EXCEPTION WHEN SQLSTATE 'P0001' THEN RETURN jsonb_build_object('_soulmate_error',SQLERRM);
END $fn$;
REVOKE ALL ON FUNCTION public.soulmate_web_call_before_overview(text,text,jsonb,uuid),soulmate_web.overview_sources(text),soulmate_web.overview_snapshot(text),soulmate_web.overview_call(text,text,jsonb,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) TO service_role;

 INSERT INTO soulmate_web.migration(name,sha256) VALUES('014_overview_bot.sql','2fa97b59049a0829d6e6257775f3b3e126e18068cf8ef71f3c269fc13a5fdabb');
END $soulmate_deploy$;
COMMIT;
