BEGIN;
-- Signed PUT only. Even a permissive policy on another bucket must not grant
-- a client role access to these originals.
DO $storage$
BEGIN
 IF EXISTS (SELECT FROM pg_class WHERE oid IN ('storage.objects'::regclass,'storage.buckets'::regclass)
            AND NOT relrowsecurity) THEN RAISE EXCEPTION 'Storage RLS required'; END IF;
END $storage$;
INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
 VALUES('soulmate-broker-private','soulmate-broker-private',false,10485760,ARRAY['image/jpeg','image/png']);
CREATE POLICY broker_private_only ON storage.objects AS RESTRICTIVE FOR ALL TO authenticated,anon
 USING(bucket_id<>'soulmate-broker-private') WITH CHECK(bucket_id<>'soulmate-broker-private');

-- A new immutable submission ID per correction fences stale reviewer actions.
-- NULL group_key is the primary workspace. Neither the application IDs nor
-- storage keys belong in the broker profile, chat, or generic asset table.
CREATE TABLE soulmate_web.broker_application(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 owner_id text NOT NULL REFERENCES soulmate_web.account,
 actor_id uuid NOT NULL,
 group_key text,
 kind text NOT NULL CHECK(kind IN ('personal','organization')),
 name text NOT NULL, city text NOT NULL, area text NOT NULL, organization text NOT NULL,
 submitted_at timestamptz NOT NULL DEFAULT now(),
 decision text CHECK(decision IN ('approved','returned')),
 reviewer uuid, reviewed_at timestamptz, reason text,
 CHECK(reviewer<>actor_id)
);
CREATE UNIQUE INDEX broker_pending_app ON soulmate_web.broker_application(actor_id) WHERE decision IS NULL;
CREATE INDEX broker_review_list ON soulmate_web.broker_application(group_key,submitted_at) WHERE decision IS NULL;
CREATE TABLE soulmate_web.broker_document(
 id uuid PRIMARY KEY, owner_id text NOT NULL REFERENCES soulmate_web.account,
 assistant_id uuid NOT NULL REFERENCES soulmate_web.assistant, group_key text,
 slot text NOT NULL CHECK(slot IN ('idFront','idBack','qualification','license')),
 path text NOT NULL UNIQUE, mime text NOT NULL CHECK(mime IN ('image/jpeg','image/png')),
 size_bytes int NOT NULL CHECK(size_bytes BETWEEN 1 AND 10485760),
 expires_at timestamptz NOT NULL DEFAULT now()+interval '30 minutes',
 application_id uuid REFERENCES soulmate_web.broker_application,
 object_id uuid UNIQUE, CHECK((object_id IS NULL)=(application_id IS NULL)),
 UNIQUE(application_id,slot)
);
ALTER TABLE soulmate_web.broker_application ENABLE ROW LEVEL SECURITY;
ALTER TABLE soulmate_web.broker_document ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON soulmate_web.broker_application,soulmate_web.broker_document FROM PUBLIC,anon,authenticated,service_role;

-- Bind to the actual object at submission. A later replacement at the same
-- path must not be previewed or approved as the original.
CREATE VIEW soulmate_web.broker_upload AS
 SELECT d.id,d.application_id,d.slot,d.path,o.id AS storage_id
 FROM soulmate_web.broker_document d JOIN storage.objects o
 ON o.bucket_id='soulmate-broker-private' AND o.name=d.path AND (d.object_id IS NULL OR d.object_id=o.id)
   AND (o.owner_id IS NULL OR o.owner_id=d.owner_id) AND o.metadata->>'size'=d.size_bytes::text
   AND split_part(o.metadata->>'mimetype',';',1)=d.mime;
REVOKE ALL ON soulmate_web.broker_upload FROM PUBLIC,anon,authenticated,service_role;

-- An application stops being reviewable immediately when a seat changes
-- workspace or a profile is suspended outside of the intake flow.
CREATE VIEW soulmate_web.broker_pending AS
 SELECT a.* FROM soulmate_web.broker_application a
 WHERE a.decision IS NULL AND CASE WHEN a.group_key IS NULL THEN
   NOT EXISTS(SELECT FROM soulmate_web.review_member m WHERE m.owner_id=a.owner_id)
   AND EXISTS(SELECT FROM anjia.broker b WHERE b.account_id=a.actor_id AND b.status='pending' AND b.verification_ref IS NULL)
 ELSE
   EXISTS(SELECT FROM soulmate_web.review_member m WHERE m.owner_id=a.owner_id AND m.group_key=a.group_key AND m.seat='broker')
   AND EXISTS(SELECT FROM anjia_workbench.broker b WHERE b.account_id=a.actor_id AND b.status='pending' AND b.verification_ref IS NULL)
 END;
REVOKE ALL ON soulmate_web.broker_pending FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION soulmate_web.broker_reviewer(owner_key text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
 SELECT coalesce((SELECT seat='ops' FROM review_member WHERE owner_id=owner_key),
   EXISTS(SELECT FROM anjia.account a JOIN anjia.operator o ON o.account_id=a.id
     WHERE a.app_id='soulmate-web' AND a.open_id='user:'||owner_key))
$fn$;

CREATE FUNCTION soulmate_web.broker_intake(owner_key text,arg jsonb,request_key uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 action text=arg->>'action'; member review_member; actor uuid; bot uuid;
 scope_name text; fingerprint_key text; receipt operation; answer jsonb;
 app broker_application; doc broker_document; status_now text; count_docs int;
 needed text[]=ARRAY['idFront','idBack','qualification']; docs jsonb=arg->'documents';
 schema_name text; affected int; note text; verdict text; allowed text[];
BEGIN
 IF owner_key IS NULL OR length(btrim(owner_key)) NOT BETWEEN 3 AND 200 OR
    jsonb_typeof(arg) IS DISTINCT FROM 'object' OR request_key IS NULL THEN
   RAISE EXCEPTION '请重新登录后再试。';
 END IF;
 CASE action
 WHEN 'intent' THEN allowed=ARRAY['assistantId','slot','mime','size'];
 WHEN 'submit' THEN allowed=ARRAY['assistantId','kind','name','city','area','organization','documents','agreed'];
 WHEN 'queue' THEN allowed=ARRAY[]::text[];
 WHEN 'preview' THEN allowed=ARRAY['applicationId','slot'];
 WHEN 'decide' THEN allowed=ARRAY['applicationId','approve','reason'];
 ELSE RAISE EXCEPTION '入驻操作无效。';
 END CASE;
 IF (arg-'action')-allowed<>'{}'::jsonb THEN RAISE EXCEPTION '入驻参数无效。'; END IF;
 SELECT * INTO member FROM review_member WHERE owner_id=owner_key FOR SHARE;
 scope_name=member.group_key;
 schema_name=CASE WHEN scope_name IS NULL THEN 'anjia' ELSE 'anjia_workbench' END;
 IF action IN ('intent','submit') THEN
   bot=(arg->>'assistantId')::uuid;
   IF bot IS NULL OR (scope_name IS NOT NULL AND member.seat<>'broker') OR
      bot IS DISTINCT FROM broker_entry(owner_key) THEN RAISE EXCEPTION '请从本人的经纪服务入口操作。'; END IF;
 ELSE
   IF NOT broker_reviewer(owner_key) THEN RAISE EXCEPTION '仅审核人员可访问。'; END IF;
 END IF;
 actor=CASE WHEN scope_name IS NULL THEN principal(owner_key) ELSE review_principal(owner_key) END;
 IF action IN ('intent','submit','decide') THEN
   PERFORM pg_advisory_xact_lock(hashtextextended(owner_key||':'||request_key,0));
   fingerprint_key=md5('brokerIntake:'||actor||':'||jsonb_build_array(scope_name,arg)::text);
   SELECT * INTO receipt FROM operation WHERE owner_id=owner_key AND request_id=request_key;
   IF FOUND THEN
     IF receipt.fingerprint<>fingerprint_key THEN RAISE EXCEPTION '操作编号已用于其他内容。'; END IF;
     IF action<>'intent' THEN RETURN receipt.result; END IF;
     SELECT * INTO doc FROM broker_document WHERE id=(receipt.result->>'id')::uuid
       AND owner_id=owner_key AND assistant_id=bot AND application_id IS NULL AND expires_at>now();
     IF NOT FOUND THEN RAISE EXCEPTION '请重新选择证件照片。'; END IF;
   END IF;
 END IF;

 IF action IN ('intent','submit') THEN
   PERFORM 1 FROM account WHERE owner_id=owner_key FOR UPDATE;
   EXECUTE format('SELECT status FROM %I.broker WHERE account_id=$1 FOR UPDATE',schema_name)
     INTO status_now USING actor;
   IF status_now IS NOT NULL AND status_now<>'returned' THEN RAISE EXCEPTION '当前无法重复申请，请查看审核状态。'; END IF;
 END IF;
 IF action='intent' THEN
   IF receipt.request_id IS NULL THEN
     IF coalesce(arg->>'slot','') NOT IN ('idFront','idBack','qualification','license') OR
        coalesce(arg->>'mime','') NOT IN ('image/jpeg','image/png') OR
        jsonb_typeof(arg->'size') IS DISTINCT FROM 'number' OR (arg->>'size') !~ '^[0-9]{1,8}$' OR
        (arg->>'size')::integer NOT BETWEEN 1 AND 10485760 THEN
       RAISE EXCEPTION '请选择 10 MB 以内的 JPG 或 PNG 照片。';
     END IF;
     doc.id=gen_random_uuid();
     INSERT INTO broker_document(id,owner_id,assistant_id,group_key,slot,path,mime,size_bytes)
       VALUES(doc.id,owner_key,bot,scope_name,arg->>'slot',gen_random_uuid()::text||'/'||doc.id||
         CASE WHEN arg->>'mime'='image/png' THEN '.png' ELSE '.jpg' END,arg->>'mime',(arg->>'size')::int)
       RETURNING * INTO doc;
     INSERT INTO operation(owner_id,request_id,fingerprint,result)
       VALUES(owner_key,request_key,fingerprint_key,jsonb_build_object('id',doc.id));
   END IF;
   RETURN jsonb_build_object('id',doc.id,'path',doc.path);
 ELSIF action='submit' THEN
   IF arg->'agreed' IS DISTINCT FROM 'true'::jsonb OR coalesce(arg->>'kind','') NOT IN ('personal','organization') OR
      jsonb_typeof(docs) IS DISTINCT FROM 'object' OR
      EXISTS(SELECT FROM jsonb_each(arg - ARRAY['agreed','documents']) kv
        WHERE jsonb_typeof(kv.value)<>'string') THEN RAISE EXCEPTION '请核对入驻资料并确认服务约定。'; END IF;
   app.kind=arg->>'kind'; app.name=btrim(arg->>'name'); app.city=regexp_replace(btrim(arg->>'city'),'市$','');
   app.area=btrim(arg->>'area'); app.organization=btrim(coalesce(arg->>'organization',''));
   IF app.kind='organization' THEN needed=array_append(needed,'license'); END IF;
   IF length(coalesce(app.name,'')) NOT BETWEEN 1 AND 30 OR length(coalesce(app.city,'')) NOT BETWEEN 1 AND 30
      OR length(coalesce(app.area,'')) NOT BETWEEN 1 AND 120 OR length(app.organization)>80
      OR (app.kind='organization' AND app.organization='') OR
      concat_ws('|',app.name,app.city,app.area,app.organization) ~ '[[:cntrl:]]|([0-9０-９][[:space:]-]*){9}' OR
      NOT (docs ?& needed) OR docs-needed<>'{}'::jsonb THEN RAISE EXCEPTION '请核对服务范围和材料，勿填写证件号码。'; END IF;
   INSERT INTO broker_application(owner_id,actor_id,group_key,kind,name,city,area,organization)
     VALUES(owner_key,actor,scope_name,app.kind,app.name,app.city,app.area,app.organization) RETURNING * INTO app;
   UPDATE broker_document d SET application_id=app.id,object_id=u.storage_id FROM broker_upload u
     WHERE u.id=d.id AND d.owner_id=owner_key AND d.assistant_id=bot AND d.group_key IS NOT DISTINCT FROM scope_name
       AND d.application_id IS NULL AND d.expires_at>now() AND d.id::text=docs->>d.slot;
   GET DIAGNOSTICS count_docs=ROW_COUNT;
   IF count_docs<>cardinality(needed) THEN RAISE EXCEPTION '证件照片未上传完成或已失效，请重新选择。'; END IF;
   EXECUTE format($profile$
     INSERT INTO %I.broker AS b(account_id,name,city,organization,covenant_version,agreed_at)
     VALUES($1,$2,$3,$4,'pilot-1',now())
     ON CONFLICT(account_id) DO UPDATE SET status='pending',name=excluded.name,city=excluded.city,
       organization=excluded.organization,verification_ref=NULL,covenant_version=excluded.covenant_version,
       applied_at=now(),agreed_at=now(),review_note='' WHERE b.status='returned'
   $profile$,schema_name) USING actor,app.name,app.city,app.organization;
   GET DIAGNOSTICS affected=ROW_COUNT;
   IF affected<>1 THEN RAISE EXCEPTION '审核状态已变化，请重新打开。'; END IF;
   UPDATE account SET broker_intake=jsonb_build_object('area',app.area,'kind',app.kind) WHERE owner_id=owner_key;
   answer=jsonb_build_object('status','pending');
   PERFORM signal(owner_key);
 ELSE
   IF action='queue' THEN
     RETURN (SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY q."submittedAt"),'[]') FROM (
       SELECT id AS "applicationId",kind,name,city,area,organization,submitted_at AS "submittedAt"
       FROM broker_pending a WHERE a.actor_id<>actor AND a.owner_id<>owner_key
         AND a.group_key IS NOT DISTINCT FROM scope_name
       ORDER BY submitted_at,id LIMIT 50
     ) q);
   END IF;
   SELECT * INTO app FROM broker_pending a WHERE a.id=(arg->>'applicationId')::uuid
     AND a.group_key IS NOT DISTINCT FROM scope_name AND a.actor_id<>actor AND a.owner_id<>owner_key
     FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION '该申请不在当前审核队列。'; END IF;
   IF action='preview' THEN
     SELECT path INTO doc.path FROM broker_upload WHERE application_id=app.id AND slot=arg->>'slot';
     IF NOT FOUND THEN RAISE EXCEPTION '该申请没有这份材料。'; END IF;
     RETURN jsonb_build_object('path',doc.path);
   END IF;
   note=btrim(arg->>'reason');
   IF jsonb_typeof(arg->'approve') IS DISTINCT FROM 'boolean' OR jsonb_typeof(arg->'reason') IS DISTINCT FROM 'string'
      OR length(note)>200 OR note ~ '[[:cntrl:]]|([0-9０-９][[:space:]-]*){9}'
      OR (arg->'approve'='false'::jsonb AND note='') THEN RAISE EXCEPTION '请核对审核结论和补正原因，勿填写证件号码。'; END IF;
   verdict=CASE WHEN arg->'approve'='true'::jsonb THEN 'approved' ELSE 'returned' END;
   IF verdict='approved' AND (SELECT count(*) FROM broker_upload WHERE application_id=app.id)
      <> (CASE WHEN app.kind='organization' THEN 4 ELSE 3 END) THEN
     RAISE EXCEPTION '申请材料已失效，请退回补正。';
   END IF;
   IF scope_name IS NOT NULL THEN INSERT INTO anjia_workbench.operator(account_id) VALUES(actor) ON CONFLICT DO NOTHING; END IF;
   EXECUTE format('UPDATE %I.broker SET status=$1,review_note=$2 WHERE account_id=$3 AND status=''pending'' AND verification_ref IS NULL',schema_name)
     USING verdict,note,app.actor_id;
   GET DIAGNOSTICS affected=ROW_COUNT;
   IF affected<>1 THEN RAISE EXCEPTION '审核状态已变化，请重新打开。'; END IF;
   EXECUTE format('INSERT INTO %I.review_event(operator_id,object_type,object_id,decision,reason) VALUES($1,''broker'',$2,$3,$4)',schema_name)
     USING actor,app.actor_id,verdict,note;
   UPDATE broker_application SET decision=verdict,reviewer=actor,reason=note,reviewed_at=now() WHERE id=app.id;
   answer=jsonb_build_object('status',verdict);
   PERFORM signal(app.owner_id);
 END IF;
 INSERT INTO operation(owner_id,request_id,fingerprint,result) VALUES(owner_key,request_key,fingerprint_key,answer);
 RETURN answer;
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
 RAISE EXCEPTION '入驻参数无效。';
END $fn$;
REVOKE ALL ON FUNCTION soulmate_web.broker_reviewer(text),soulmate_web.broker_intake(text,jsonb,uuid)
 FROM PUBLIC,anon,authenticated,service_role;

ALTER FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) RENAME TO soulmate_web_call_before_broker_intake;
CREATE FUNCTION public.soulmate_web_call(owner_key text,op text,arg jsonb DEFAULT '{}',request_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE answer jsonb;
BEGIN
 IF op='brokerIntake' THEN RETURN broker_intake(owner_key,arg,request_key); END IF;
 IF op IN ('draft','send') AND arg->>'text' ~ '([0-9０-９][[:space:]-]*){15}' AND
    EXISTS(SELECT FROM assistant WHERE owner_id=owner_key AND id=(arg->>'assistantId')::uuid AND role='broker')
    THEN RAISE EXCEPTION '请勿在聊天中填写证件号码，请在经纪服务中上传材料。'; END IF;
 -- Preserve legacy rehearsal scenarios, but never let their old single-field
 -- submission or unversioned decision mutate a document-backed application.
 IF (op='commitProposal' AND arg#>>'{business,action}'='applyBroker') OR
   (op IN ('business','businessRead') AND arg->>'action'='applyBroker' AND
    (NOT EXISTS(SELECT FROM review_member WHERE owner_id=owner_key AND seat='broker')
      OR EXISTS(SELECT FROM broker_application WHERE owner_id=owner_key))) THEN
   RAISE EXCEPTION '请从经纪服务上传入驻材料。';
 END IF;
 IF op='reviewOperation' AND arg->>'action'='reviewBroker' AND
    EXISTS(SELECT FROM broker_application a JOIN review_member m ON m.group_key=a.group_key
      WHERE m.owner_id=owner_key AND m.seat='ops' AND a.actor_id=(arg#>>'{input,id}')::uuid AND a.decision IS NULL) THEN
   RAISE EXCEPTION '请在经纪人入驻审核中核对本次申请。';
 END IF;
 answer=public.soulmate_web_call_before_broker_intake(owner_key,op,arg,request_key);
 IF op='bootstrap' AND broker_reviewer(owner_key) THEN answer=answer||'{"brokerReviewer":true}'::jsonb; END IF;
 RETURN answer;
EXCEPTION WHEN SQLSTATE 'P0001' THEN RETURN jsonb_build_object('_soulmate_error',SQLERRM);
END $fn$;
REVOKE ALL ON FUNCTION public.soulmate_web_call_before_broker_intake(text,text,jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) TO service_role;
COMMIT;
