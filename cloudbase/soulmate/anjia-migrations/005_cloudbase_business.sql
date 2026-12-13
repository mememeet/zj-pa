BEGIN;

CREATE FUNCTION anjia.read_business(actor uuid, op text, arg jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,anjia AS $fn$
DECLARE
  demand_row record; broker_info jsonb; snapshot jsonb; offers jsonb='[]'; msgs jsonb; events jsonb;
  agent_settings jsonb; ids jsonb; target uuid; is_op boolean; city_name text=btrim(arg->>'city');
  items jsonb; inquiries jsonb; f jsonb; assigned boolean=false;
BEGIN
  IF op = 'home' THEN
    SELECT EXISTS(SELECT 1 FROM operator WHERE account_id=actor) INTO is_op;
    SELECT jsonb_agg(to_jsonb(x) ORDER BY x.updated_at DESC,x.id) INTO ids FROM
      (SELECT id,revision,updated_at FROM demand WHERE owner_id=actor ORDER BY updated_at DESC,id LIMIT 30) x;
    SELECT jsonb_build_object('name',name,'city',city,'status',status,'organization',organization,
      'verification_ref',verification_ref,'review_note',review_note) INTO broker_info FROM broker WHERE account_id=actor;
    target=coalesce((arg->>'demand')::uuid,(ids->0->>'id')::uuid);
    IF target IS NULL THEN
      RETURN jsonb_build_object('demands','[]'::jsonb,'broker',broker_info,'isOperator',is_op,'demand',null);
    END IF;
    SELECT x.id,x.revision,v.fields INTO demand_row FROM demand x JOIN demand_version v ON (v.demand_id,v.revision)=(x.id,x.revision)
      WHERE x.id=target AND x.owner_id=actor;
    IF NOT FOUND THEN RAISE EXCEPTION '没有访问这份需求的权限。'; END IF;
    SELECT to_jsonb(x) INTO snapshot FROM (SELECT h.id,h.city,h.summary,h.questions,o.broker_id,b.name AS broker_name
      FROM handoff h LEFT JOIN service_opportunity o ON o.handoff_id=h.id AND o.ended_at IS NULL
      LEFT JOIN broker b ON b.account_id=o.broker_id WHERE h.demand_id=target AND h.closed_at IS NULL) x;
    SELECT jsonb_agg(to_jsonb(x)-'offered_at' ORDER BY x.offered_at) INTO offers FROM
      (SELECT b.account_id AS id,b.name,o.offered_at FROM broker_offer o JOIN broker b ON b.account_id=o.broker_id
       WHERE o.handoff_id=(snapshot->>'id')::uuid AND b.status='approved' AND b.city=snapshot->>'city' ORDER BY o.offered_at LIMIT 30) x;
    SELECT jsonb_agg(jsonb_build_object('body',x.body) ORDER BY x.id) INTO msgs FROM
      (SELECT id,body FROM private_message WHERE demand_id=target ORDER BY id DESC LIMIT 10) x;
    SELECT jsonb_agg(to_jsonb(x)-'id' ORDER BY x.id DESC) INTO events FROM
      (SELECT id,kind,detail,created_at FROM activity WHERE demand_id=target ORDER BY id DESC LIMIT 30) x;
    IF snapshot IS NULL THEN
      SELECT jsonb_build_object('credential_ref',r.credential_ref,'state',coalesce(t.state,''),'report',coalesce(t.report,''))
        INTO agent_settings FROM agent_room r LEFT JOIN agent_task t ON (t.room_id,t.demand_id,t.revision)=(r.room_id,r.demand_id,demand_row.revision)
        WHERE r.demand_id=target;
    END IF;
    RETURN jsonb_build_object('demands',coalesce(ids,'[]'),'broker',broker_info,'isOperator',is_op,'demand',
      to_jsonb(demand_row)||jsonb_build_object('handoff',snapshot,'offers',coalesce(offers,'[]'),'messages',coalesce(msgs,'[]'),
      'events',coalesce(events,'[]'),'agent',agent_settings));
  ELSIF op='board' THEN
    SELECT city INTO city_name FROM broker WHERE account_id=actor AND status='approved';
    IF NOT FOUND THEN RAISE EXCEPTION '经纪人审核通过后可查看获授权的本城需求。'; END IF;
    SELECT jsonb_agg(to_jsonb(x)-'confirmed_at' ORDER BY x.confirmed_at DESC,x.id) INTO items FROM
      (SELECT h.id,h.city,h.summary,h.questions,h.confirmed_at,f.broker_id IS NOT NULL AS offered,
        (o.broker_id=actor) IS TRUE AS assigned FROM handoff h
       LEFT JOIN broker_offer f ON f.handoff_id=h.id AND f.broker_id=actor
       LEFT JOIN service_opportunity o ON o.handoff_id=h.id AND o.ended_at IS NULL
       WHERE h.closed_at IS NULL AND h.city=city_name AND h.confirmed_by<>actor AND (o.id IS NULL OR o.broker_id=actor)
       ORDER BY h.confirmed_at DESC,h.id LIMIT 50) x;
    RETURN coalesce(items,'[]');
  ELSIF op='listings' THEN
    target=(arg->>'demand')::uuid;
    IF target IS NOT NULL THEN
      SELECT v.fields INTO f FROM demand d JOIN demand_version v ON (v.demand_id,v.revision)=(d.id,d.revision)
        WHERE d.id=target AND d.owner_id=actor;
      IF NOT FOUND THEN RAISE EXCEPTION '仅可使用本人的需求筛选。'; END IF;
      SELECT EXISTS(SELECT 1 FROM handoff h JOIN service_opportunity o ON o.handoff_id=h.id
        WHERE h.demand_id=target AND h.closed_at IS NULL AND o.ended_at IS NULL) INTO assigned;
    END IF;
    SELECT jsonb_agg(to_jsonb(x) ORDER BY x.price_wan,x.id) INTO items FROM
      (SELECT id,revision,title,city,area,rooms,price_wan,facts FROM listing WHERE city=city_name AND status='published'
       AND seller_id<>actor AND NOT assigned
       AND price_wan<=coalesce(substring(f->>'budget' FROM '([0-9]+(?:[.][0-9]+)?)万(?:以内|以下|之内)')::numeric,'Infinity'::numeric)
       AND (coalesce(f->>'area','') IN ('','不限','待确认') OR area=f->>'area')
       AND (coalesce(f->>'rooms','') IN ('','不限','待确认') OR rooms=f->>'rooms'
         OR (f->>'rooms'='四居以上' AND (rooms ~ '^[四五六七八九十](室|房|居)' OR substring(rooms FROM '^([0-9]{1,2})(?:室|房|居)')::int>=4)))
       ORDER BY price_wan,id LIMIT 50) x;
    SELECT jsonb_agg(to_jsonb(x)-'asked_at' ORDER BY x.asked_at DESC) INTO inquiries FROM
      (SELECT i.id,l.title,i.question,i.answer,i.asked_at FROM inquiry i JOIN listing l ON l.id=i.listing_id
       WHERE i.asker=actor AND l.city=city_name ORDER BY i.asked_at DESC LIMIT 30) x;
    RETURN jsonb_build_object('list',coalesce(items,'[]'),'questions',coalesce(inquiries,'[]'),'assigned',assigned);
  ELSIF op='sellerHome' THEN
    SELECT jsonb_agg(to_jsonb(x)-'updated_at' ORDER BY x.updated_at DESC) INTO items FROM
      (SELECT id,title,status,price_wan,revision,review_note,updated_at FROM listing WHERE seller_id=actor ORDER BY updated_at DESC LIMIT 50) x;
    SELECT jsonb_agg(to_jsonb(x)-'asked_at' ORDER BY x.asked_at DESC) INTO inquiries FROM
      (SELECT i.id,l.title,i.question,i.answer,l.status,i.asked_at FROM inquiry i JOIN listing l ON l.id=i.listing_id
       WHERE l.seller_id=actor ORDER BY i.asked_at DESC LIMIT 50) x;
    RETURN jsonb_build_object('list',coalesce(items,'[]'),'questions',coalesce(inquiries,'[]'));
  ELSIF op='opsHome' THEN
    IF NOT EXISTS(SELECT 1 FROM operator WHERE account_id=actor) THEN RAISE EXCEPTION '仅运营人员可以审核。'; END IF;
    SELECT jsonb_agg(to_jsonb(x)-'updated_at' ORDER BY x.updated_at) INTO items FROM
      (SELECT id,revision,title,city,area,rooms,price_wan,facts,updated_at FROM listing WHERE status='pending' ORDER BY updated_at LIMIT 50) x;
    SELECT jsonb_agg(to_jsonb(x)-'applied_at' ORDER BY x.applied_at) INTO broker_info FROM
      (SELECT account_id AS id,name,city,organization,verification_ref,covenant_version,applied_at FROM broker
       WHERE status='pending' ORDER BY applied_at LIMIT 50) x;
    RETURN jsonb_build_object('listings',coalesce(items,'[]'),'brokers',coalesce(broker_info,'[]'));
  END IF;
  RAISE EXCEPTION '未知操作。';
END $fn$;


CREATE FUNCTION anjia.write_business(actor uuid, op text, arg jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,anjia AS $fn$
DECLARE
  target uuid=(arg->>'demand')::uuid; ver integer; hand handoff%ROWTYPE;
  desired uuid=(arg->>'handoff')::uuid; obj uuid; result_id uuid; card jsonb;
  city_name text=arg->>'city'; body_text text=arg->>'text'; recipient uuid; decision text;
BEGIN
  IF op='applyBroker' THEN
    INSERT INTO broker(account_id,name,city,organization,verification_ref,covenant_version,agreed_at)
      VALUES(actor,arg->>'name',city_name,arg->>'organization',arg->>'verificationRef','pilot-1',now())
      ON CONFLICT(account_id) DO UPDATE SET name=excluded.name,city=excluded.city,organization=excluded.organization,
        verification_ref=excluded.verification_ref,covenant_version=excluded.covenant_version,agreed_at=now(),
        status='pending',review_note='' WHERE broker.status IN ('pending','returned');
    IF NOT FOUND THEN RAISE EXCEPTION '当前资格变更需运营核验。'; END IF;
  ELSIF op='offer' THEN
    SELECT * INTO hand FROM handoff WHERE id=desired AND closed_at IS NULL FOR UPDATE;
    IF NOT FOUND OR hand.confirmed_by=actor THEN RAISE EXCEPTION '该需求目前不可接手。'; END IF;
    PERFORM 1 FROM broker WHERE account_id=actor AND status='approved' AND city=hand.city FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION '仅获准的本城经纪人可响应。'; END IF;
    IF EXISTS(SELECT 1 FROM service_opportunity WHERE handoff_id=desired) THEN RAISE EXCEPTION '买家已选择经纪人。'; END IF;
    INSERT INTO broker_offer(handoff_id,broker_id) VALUES(desired,actor) ON CONFLICT DO NOTHING;
    IF FOUND THEN INSERT INTO activity(demand_id,actor_id,kind) VALUES(hand.demand_id,actor,'offered'); END IF;
  ELSIF op='create' THEN
    INSERT INTO demand(owner_id) VALUES(actor) RETURNING id INTO target;
    INSERT INTO demand_version(demand_id,revision,fields) VALUES(target,1,arg->'fields');
    INSERT INTO private_message(demand_id,body) VALUES(target,body_text);
    INSERT INTO activity(demand_id,actor_id,kind) VALUES(target,actor,'created');
    RETURN jsonb_build_object('demand',target);
  ELSIF op IN ('privateNote','save','append','confirm','accept','withdraw') THEN
    SELECT revision INTO ver FROM demand WHERE id=target AND owner_id=actor FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION '没有访问这份需求的权限。'; END IF;
    IF ver IS DISTINCT FROM (arg->>'revision')::integer THEN RAISE EXCEPTION '需求已更新，请刷新后再操作。'; END IF;
    SELECT * INTO hand FROM handoff WHERE demand_id=target AND closed_at IS NULL FOR UPDATE;
    SELECT fields INTO card FROM demand_version WHERE demand_id=target AND revision=ver;
    IF op='privateNote' THEN
      INSERT INTO private_message(demand_id,body) VALUES(target,body_text);
    ELSIF op IN ('append','save') THEN
      IF hand.id IS NOT NULL THEN RAISE EXCEPTION '请先结束当前共享，再修改需求。'; END IF;
      IF op='append' THEN
        INSERT INTO private_message(demand_id,body) VALUES(target,body_text);
        IF arg->'clearBaoshan'='true' AND card->>'area'='宝山' THEN card=card||'{"area":""}'::jsonb; END IF;
        card=card||(arg->'patch');
      ELSE card=arg->'fields';
      END IF;
      INSERT INTO demand_version(demand_id,revision,fields) VALUES(target,ver+1,card);
      UPDATE demand SET revision=ver+1,updated_at=now() WHERE id=target;
      INSERT INTO activity(demand_id,actor_id,kind) VALUES(target,actor,'edited');
    ELSIF op='confirm' THEN
      IF hand.id IS NOT NULL THEN RAISE EXCEPTION '这份需求已有生效的共享摘要。'; END IF;
      IF NOT EXISTS(SELECT 1 FROM jsonb_each_text(card) x WHERE x.value<>'') THEN RAISE EXCEPTION '请至少填写一项找房条件。'; END IF;
      INSERT INTO handoff(demand_id,revision,city,audience,summary,questions,confirmed_by)
        VALUES(target,ver,city_name,'approved_city_brokers',card,'["房屋实际状况","交易费用与手续"]',actor);
      INSERT INTO activity(demand_id,actor_id,kind) VALUES(target,actor,'confirmed');
    ELSIF op='accept' THEN
      IF hand.id IS NULL OR hand.id<>desired THEN RAISE EXCEPTION '请刷新当前候选。'; END IF;
      SELECT b.account_id INTO recipient FROM broker_offer f JOIN broker b ON b.account_id=f.broker_id
        WHERE f.handoff_id=desired AND f.broker_id=(arg->>'broker')::uuid AND b.status='approved' AND b.city=hand.city FOR SHARE OF b;
      IF NOT FOUND THEN RAISE EXCEPTION '该经纪人当前不可选。'; END IF;
      INSERT INTO service_opportunity(handoff_id,broker_id,accepted_by) VALUES(desired,recipient,actor) ON CONFLICT DO NOTHING;
      IF NOT FOUND THEN RAISE EXCEPTION '这份摘要已由经纪人接手。'; END IF;
      INSERT INTO activity(demand_id,actor_id,kind) VALUES(target,actor,'accepted');
    ELSE
      IF hand.id IS NULL OR hand.id<>desired THEN RAISE EXCEPTION '请刷新当前共享状态。'; END IF;
      UPDATE handoff SET closed_at=now() WHERE id=hand.id;
      UPDATE service_opportunity SET ended_at=now() WHERE handoff_id=hand.id AND ended_at IS NULL;
      INSERT INTO activity(demand_id,actor_id,kind) VALUES(target,actor,'withdrawn');
    END IF;
    RETURN jsonb_build_object('demand',target);
  ELSIF op='brokerUpdate' THEN
    SELECT h.demand_id INTO target FROM handoff h JOIN service_opportunity o ON o.handoff_id=h.id
      JOIN broker b ON b.account_id=o.broker_id WHERE h.id=desired AND h.closed_at IS NULL AND o.ended_at IS NULL
      AND b.account_id=actor AND b.status='approved' FOR SHARE OF h,o,b;
    IF NOT FOUND THEN RAISE EXCEPTION '这份需求当前没有委托给你。'; END IF;
    INSERT INTO activity(demand_id,actor_id,kind,detail) VALUES(target,actor,'broker_update',arg->>'note');
  ELSIF op='publish' THEN
    INSERT INTO listing(seller_id,title,city,area,rooms,price_wan,facts,publication_consent_at)
      VALUES(actor,arg->>'title',city_name,arg->>'area',arg->>'rooms',(arg->>'price')::numeric,arg->>'facts',now()) RETURNING id INTO result_id;
    RETURN jsonb_build_object('id',result_id);
  ELSIF op='unlist' THEN
    UPDATE listing SET status='withdrawn',revision=revision+1,updated_at=now()
      WHERE id=(arg->>'listing')::uuid AND seller_id=actor AND revision=(arg->>'revision')::int AND status<>'withdrawn' RETURNING id INTO result_id;
    IF NOT FOUND THEN RAISE EXCEPTION '挂牌状态已变化，请刷新。'; END IF;
    RETURN jsonb_build_object('id',result_id);
  ELSIF op IN ('reviewBroker','reviewListing') THEN
    PERFORM 1 FROM operator WHERE account_id=actor FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION '仅运营人员可以审核。'; END IF;
    obj=(arg->>'id')::uuid;
    IF op='reviewBroker' THEN
      decision=CASE WHEN arg->'approve'='true' THEN 'approved' ELSE 'returned' END;
      UPDATE broker SET status=decision,review_note=arg->>'reason'
        WHERE account_id=obj AND account_id<>actor AND status='pending' AND (decision<>'approved' OR (agreed_at IS NOT NULL AND verification_ref IS NOT NULL));
    ELSE
      decision=CASE WHEN arg->'approve'='true' THEN 'published' ELSE 'rejected' END;
      UPDATE listing SET status=decision,review_note=arg->>'reason',reviewer=actor,reviewed_at=now(),updated_at=now()
        WHERE id=obj AND status='pending' AND revision=(arg->>'revision')::int AND seller_id<>actor;
    END IF;
    IF NOT FOUND THEN RAISE EXCEPTION '该项不在可审核队列内。'; END IF;
    INSERT INTO review_event(operator_id,object_type,object_id,decision,reason)
      VALUES(actor,CASE op WHEN 'reviewBroker' THEN 'broker' ELSE 'listing' END,obj,decision,arg->>'reason');
  ELSIF op='ask' THEN
    obj=(arg->>'listing')::uuid;
    PERFORM 1 FROM listing WHERE id=obj AND revision=(arg->>'revision')::int AND status='published' AND seller_id<>actor FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION '请选择在售房源。'; END IF;
    SELECT revision INTO ver FROM demand WHERE id=target AND owner_id=actor FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION '请先建立找房需求。'; END IF;
    IF EXISTS(SELECT 1 FROM handoff h JOIN service_opportunity o ON o.handoff_id=h.id WHERE h.demand_id=target AND h.closed_at IS NULL AND o.ended_at IS NULL)
      THEN RAISE EXCEPTION '这份需求已委托经纪人，请由经纪人接续核实。'; END IF;
    INSERT INTO inquiry(listing_id,listing_revision,demand_id,demand_revision,asker,question)
      VALUES(obj,(arg->>'revision')::int,target,ver,actor,arg->>'question') RETURNING id INTO result_id;
    RETURN jsonb_build_object('id',result_id);
  ELSIF op='answer' THEN
    UPDATE inquiry i SET answer=arg->>'answer',answered_at=now() FROM listing l WHERE i.id=(arg->>'id')::uuid
      AND l.id=i.listing_id AND l.seller_id=actor AND l.status='published' AND l.revision=i.listing_revision AND i.answer IS NULL RETURNING i.id INTO result_id;
    IF NOT FOUND THEN RAISE EXCEPTION '当前问题已处理或房源状态已变化。'; END IF;
    RETURN jsonb_build_object('id',result_id);
  ELSE RAISE EXCEPTION '未知操作。';
  END IF;
  RETURN '{}'::jsonb;
END $fn$;


CREATE FUNCTION anjia.agent_io(actor uuid,op text,arg jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,anjia AS $fn$
DECLARE binding record; task agent_task%ROWTYPE; d_id uuid=(arg->>'demand')::uuid; rev int=(arg->>'revision')::int;
BEGIN
  SELECT r.room_id,r.credential_ref,v.fields INTO binding FROM demand d JOIN demand_version v ON (v.demand_id,v.revision)=(d.id,d.revision)
    JOIN agent_room r ON r.demand_id=d.id WHERE d.owner_id=actor AND d.id=d_id AND d.revision=rev
    AND NOT EXISTS(SELECT 1 FROM handoff h WHERE h.demand_id=d.id AND h.closed_at IS NULL) FOR SHARE OF d,r;
  IF NOT FOUND THEN RAISE EXCEPTION '这份需求尚未连接个人 Agent，或需求状态已变化。'; END IF;
  IF op='_agent_start' THEN
    INSERT INTO agent_task(demand_id,revision,room_id,invocation_id) VALUES(d_id,rev,binding.room_id,
      'agent-invocation-sha256:'||encode(sha256(convert_to(d_id::text||':'||rev::text||':'||binding.room_id,'UTF8')),'hex'))
      ON CONFLICT DO NOTHING;
  ELSIF op='_agent_finish' THEN
    IF binding.room_id IS DISTINCT FROM arg->>'room' THEN RAISE EXCEPTION '需求或共享状态已变化，请刷新。'; END IF;
    UPDATE agent_task SET upstream_id=arg->>'remote',state=arg->>'state',report=arg->>'report',generation=generation+1
      WHERE demand_id=d_id AND revision=rev AND room_id=binding.room_id AND generation=(arg->>'generation')::bigint;
  END IF;
  SELECT * INTO task FROM agent_task WHERE demand_id=d_id AND revision=rev AND room_id=binding.room_id;
  IF NOT FOUND THEN RAISE EXCEPTION '请先让小安核对这份需求卡。'; END IF;
  RETURN jsonb_build_object('binding',to_jsonb(binding),'task',to_jsonb(task));
END $fn$;

CREATE FUNCTION public.anjia_business(app_key text,user_key text,op text,arg jsonb,request_key uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,anjia AS $fn$
DECLARE actor uuid; old operation%ROWTYPE; answer jsonb; digest_text text;
BEGIN
  IF nullif(app_key,'') IS NULL OR nullif(user_key,'') IS NULL THEN RAISE EXCEPTION '请从微信登录。'; END IF;
  SELECT id INTO actor FROM account WHERE app_id=app_key AND open_id=user_key;
  IF NOT FOUND THEN
    INSERT INTO account(app_id,open_id) VALUES(app_key,user_key) ON CONFLICT(app_id,open_id)
      DO UPDATE SET app_id=excluded.app_id RETURNING id INTO actor;
  END IF;
  IF op IN ('_agent_start','_agent_read','_agent_finish') THEN RETURN anjia.agent_io(actor,op,arg); END IF;
  IF op IN ('home','board','listings','opsHome','sellerHome') THEN RETURN anjia.read_business(actor,op,arg); END IF;
  IF request_key IS NULL THEN RAISE EXCEPTION '请提供有效的请求编号。'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(actor::text||request_key::text,0));
  digest_text=arg->>'_fingerprint';
  SELECT * INTO old FROM operation WHERE actor_id=actor AND request_id=request_key;
  IF FOUND THEN
    IF old.fingerprint<>digest_text THEN RAISE EXCEPTION '该请求编号已被其他操作使用。'; END IF;
    RETURN old.result;
  END IF;
  answer=anjia.write_business(actor,op,arg);
  INSERT INTO operation(actor_id,request_id,fingerprint,result) VALUES(actor,request_key,digest_text,answer);
  RETURN answer;
END $fn$;

CREATE OR REPLACE FUNCTION public.anjia_health() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
  SELECT jsonb_build_object('database',current_database(),'migrations',count(*)) FROM anjia.migration
$fn$;
REVOKE ALL ON SCHEMA anjia FROM PUBLIC;
REVOKE ALL ON FUNCTION anjia.agent_io(uuid,text,jsonb),anjia.read_business(uuid,text,jsonb),anjia.write_business(uuid,text,jsonb),
  public.anjia_business(text,text,text,jsonb,uuid),public.anjia_health() FROM PUBLIC;
DO $acl$
DECLARE client_role text;
BEGIN
  FOREACH client_role IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=client_role) THEN
      EXECUTE format('REVOKE ALL ON SCHEMA anjia FROM %I',client_role);
      EXECUTE format('REVOKE ALL ON FUNCTION public.anjia_business(text,text,text,jsonb,uuid), public.anjia_health() FROM %I',client_role);
    END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN
    GRANT EXECUTE ON FUNCTION public.anjia_business(text,text,text,jsonb,uuid),public.anjia_health() TO service_role;
  END IF;
END $acl$;
NOTIFY pgrst, 'reload schema';
COMMIT;
