BEGIN;
-- Return the owner's complete listing and stable inquiry relation for role workspaces.
CREATE OR REPLACE FUNCTION anjia.read_business(actor uuid, op text, arg jsonb)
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
      (SELECT id,title,status,city,area,rooms,facts,price_wan,revision,review_note,updated_at FROM listing WHERE seller_id=actor ORDER BY updated_at DESC LIMIT 50) x;
    SELECT jsonb_agg(to_jsonb(x)-'asked_at' ORDER BY x.asked_at DESC) INTO inquiries FROM
      (SELECT i.id,i.listing_id,l.title,i.question,i.answer,l.status,i.asked_at FROM inquiry i JOIN listing l ON l.id=i.listing_id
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
COMMIT;
