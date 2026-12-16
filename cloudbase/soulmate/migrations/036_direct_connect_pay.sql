BEGIN;
-- 1. Buyer opt-in to share public demand summary directly with same-city published sellers (no broker).
CREATE TABLE soulmate_web.buyer_seller_share (
 room text NOT NULL,
 demand_id uuid NOT NULL,
 revision integer NOT NULL CHECK(revision>0),
 assistant_id uuid NOT NULL REFERENCES soulmate_web.assistant,
 owner_id text NOT NULL REFERENCES soulmate_web.account,
 city text NOT NULL,
 seller_visible boolean NOT NULL DEFAULT false,
 changed_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(room,demand_id,revision)
);
CREATE INDEX buyer_seller_share_city_idx
 ON soulmate_web.buyer_seller_share(room,city,changed_at DESC)
 WHERE seller_visible;

-- 2. Direct buyer <-> seller connection without any broker, initiated by either side.
CREATE TABLE soulmate_web.direct_connect (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 room text NOT NULL,
 initiated_by text NOT NULL CHECK(initiated_by IN ('buyer','seller')),
 buyer_bot uuid NOT NULL REFERENCES soulmate_web.assistant,
 buyer_id uuid NOT NULL,
 buyer_owner text NOT NULL REFERENCES soulmate_web.account,
 seller_bot uuid NOT NULL REFERENCES soulmate_web.assistant,
 seller_id uuid NOT NULL,
 seller_owner text NOT NULL REFERENCES soulmate_web.account,
 listing_id uuid NOT NULL,
 listing_revision integer NOT NULL CHECK(listing_revision>0),
 demand_id uuid NOT NULL,
 demand_revision integer NOT NULL CHECK(demand_revision>0),
 city text NOT NULL,
 question text NOT NULL DEFAULT '',
 pitch text NOT NULL DEFAULT '',
 fee_cents integer NOT NULL DEFAULT 990 CHECK(fee_cents BETWEEN 1 AND 1000000),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','open','declined','closed')),
 buyer_decision text NOT NULL DEFAULT 'pending' CHECK(buyer_decision IN ('pending','requested','agreed','declined')),
 seller_decision text NOT NULL DEFAULT 'pending' CHECK(seller_decision IN ('pending','requested','agreed','declined')),
 case_id uuid,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 opened_at timestamptz,
 CHECK(buyer_owner<>seller_owner)
);
CREATE UNIQUE INDEX direct_connect_active_idx
 ON soulmate_web.direct_connect(room,listing_id,demand_id)
 WHERE status IN ('pending','open');
CREATE INDEX direct_connect_buyer_idx ON soulmate_web.direct_connect(buyer_bot,updated_at DESC);
CREATE INDEX direct_connect_seller_idx ON soulmate_web.direct_connect(seller_bot,updated_at DESC);

-- 3. Per-connection WeChat Pay v3 JSAPI orders for both buyer and seller (default 9.90 CNY each).
CREATE TABLE soulmate_web.direct_payment (
 id uuid PRIMARY KEY,
 connect_id uuid NOT NULL REFERENCES soulmate_web.direct_connect,
 room text NOT NULL,
 side text NOT NULL CHECK(side IN ('buyer','seller')),
 owner_id text NOT NULL REFERENCES soulmate_web.account,
 assistant_id uuid NOT NULL REFERENCES soulmate_web.assistant,
 amount_cents integer NOT NULL CHECK(amount_cents BETWEEN 1 AND 1000000),
 provider text NOT NULL DEFAULT 'wechat_jsapi' CHECK(provider IN ('wechat_jsapi','local_sandbox')),
 merchant_id text NOT NULL DEFAULT '',
 app_id text NOT NULL DEFAULT '',
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','closed','refund_review','refunded')),
 receipt_ref text,
 refund_id text,
 refund_cents integer NOT NULL DEFAULT 0,
 created_at timestamptz NOT NULL DEFAULT now(),
 paid_at timestamptz,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX direct_payment_active_idx
 ON soulmate_web.direct_payment(connect_id,side)
 WHERE status IN ('pending','paid');
CREATE INDEX direct_payment_owner_idx ON soulmate_web.direct_payment(owner_id,created_at DESC);

-- 4. Direct buyer <-> seller meetups / viewings inside an open direct chat.
CREATE TABLE soulmate_web.direct_meetup (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 connect_id uuid NOT NULL REFERENCES soulmate_web.direct_connect,
 case_id uuid NOT NULL,
 room text NOT NULL,
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 combination text NOT NULL DEFAULT 'buyer_seller' CHECK(combination='buyer_seller'),
 title text NOT NULL,
 scheduled_at timestamptz NOT NULL,
 place text NOT NULL,
 address text NOT NULL DEFAULT '',
 latitude double precision,
 longitude double precision,
 note text NOT NULL DEFAULT '',
 proposed_by text NOT NULL CHECK(proposed_by IN ('buyer','seller')),
 buyer_confirmed boolean NOT NULL DEFAULT false,
 seller_confirmed boolean NOT NULL DEFAULT false,
 status text NOT NULL DEFAULT 'proposed' CHECK(status IN ('proposed','countered','confirmed','declined','canceled')),
 ended_by text,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX direct_meetup_connect_idx ON soulmate_web.direct_meetup(connect_id,created_at DESC);

ALTER TABLE soulmate_web.buyer_seller_share ENABLE ROW LEVEL SECURITY;
ALTER TABLE soulmate_web.direct_connect ENABLE ROW LEVEL SECURITY;
ALTER TABLE soulmate_web.direct_payment ENABLE ROW LEVEL SECURITY;
ALTER TABLE soulmate_web.direct_meetup ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON soulmate_web.buyer_seller_share,soulmate_web.direct_connect,
 soulmate_web.direct_payment,soulmate_web.direct_meetup
 FROM PUBLIC,anon,authenticated,service_role;

-- Helper: serialize a direct_connect for buyer or seller without exposing private fields.
CREATE FUNCTION soulmate_web.direct_card(dc soulmate_web.direct_connect, viewer_role text)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 sandbox boolean=(dc.room<>'live');
 l_row jsonb; d_fields jsonb;
 p_buyer direct_payment; p_seller direct_payment;
 photos int=0; videos int=0; meetups_count int=0;
BEGIN
 IF sandbox THEN
  SELECT jsonb_build_object('id',l.id,'revision',l.revision,'title',coalesce(mandate_label(l.title),'在售房源'),
    'city',l.city,'area',coalesce(mandate_label(l.area),''),'rooms',coalesce(mandate_label(l.rooms),''),
    'price',l.price_wan,'facts',coalesce(l.facts,''),'status',l.status) INTO l_row
   FROM anjia_workbench.listing l WHERE l.id=dc.listing_id;
  SELECT mandate_summary(v.fields) INTO d_fields
   FROM anjia_workbench.demand d JOIN anjia_workbench.demand_version v ON v.demand_id=d.id AND v.revision=dc.demand_revision
   WHERE d.id=dc.demand_id;
 ELSE
  SELECT jsonb_build_object('id',l.id,'revision',l.revision,'title',coalesce(mandate_label(l.title),'在售房源'),
    'city',l.city,'area',coalesce(mandate_label(l.area),''),'rooms',coalesce(mandate_label(l.rooms),''),
    'price',l.price_wan,'facts',coalesce(l.facts,''),'status',l.status) INTO l_row
   FROM anjia.listing l WHERE l.id=dc.listing_id;
  SELECT mandate_summary(v.fields) INTO d_fields
   FROM anjia.demand d JOIN anjia.demand_version v ON v.demand_id=d.id AND v.revision=dc.demand_revision
   WHERE d.id=dc.demand_id;
 END IF;
 SELECT coalesce(cardinality(a.photos),0),coalesce(cardinality(a.videos),0) INTO photos,videos
  FROM seller_access a WHERE a.isolated=sandbox AND a.listing_id=dc.listing_id AND a.revision=dc.listing_revision;
 SELECT * INTO p_buyer FROM direct_payment WHERE connect_id=dc.id AND side='buyer' ORDER BY created_at DESC LIMIT 1;
 SELECT * INTO p_seller FROM direct_payment WHERE connect_id=dc.id AND side='seller' ORDER BY created_at DESC LIMIT 1;
 SELECT count(*) INTO meetups_count FROM direct_meetup WHERE connect_id=dc.id AND status NOT IN ('declined','canceled');
 RETURN jsonb_build_object(
  'id',dc.id,'mode','direct','initiatedBy',dc.initiated_by,'status',dc.status,'city',dc.city,
  'question',dc.question,'pitch',dc.pitch,'feeCents',dc.fee_cents,
  'caseId',dc.case_id,'createdAt',dc.created_at,'openedAt',dc.opened_at,
  'listing',coalesce(l_row,'{}'::jsonb)||jsonb_build_object('photoCount',coalesce(photos,0),'videoCount',coalesce(videos,0)),
  'demand',jsonb_build_object('id',dc.demand_id,'revision',dc.demand_revision,'summary',coalesce(d_fields,'{}'::jsonb)),
  'buyerDecision',dc.buyer_decision,'sellerDecision',dc.seller_decision,
  'buyerPayment',coalesce(p_buyer.status,'unpaid'),'sellerPayment',coalesce(p_seller.status,'unpaid'),
  'myRole',viewer_role,
  'myPayment',CASE viewer_role WHEN 'buyer' THEN coalesce(p_buyer.status,'unpaid') ELSE coalesce(p_seller.status,'unpaid') END,
  'myOrderId',CASE viewer_role WHEN 'buyer' THEN p_buyer.id ELSE p_seller.id END,
  'myDecision',CASE viewer_role WHEN 'buyer' THEN dc.buyer_decision ELSE dc.seller_decision END,
  'peerDecision',CASE viewer_role WHEN 'buyer' THEN dc.seller_decision ELSE dc.buyer_decision END,
  'peerPayment',CASE viewer_role WHEN 'buyer' THEN coalesce(p_seller.status,'unpaid') ELSE coalesce(p_buyer.status,'unpaid') END,
  'meetupsCount',meetups_count
 );
END $fn$;

-- Helper: atomically open a 2-party direct journey once both buyer and seller have paid.
CREATE FUNCTION soulmate_web.open_direct_chat(dc soulmate_web.direct_connect)
RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 ns text=CASE WHEN dc.room='live' THEN 'anjia' ELSE 'anjia_workbench' END;
 c_id uuid;
 p_buyer direct_payment; p_seller direct_payment;
 j_data jsonb;
BEGIN
 IF dc.case_id IS NOT NULL THEN RETURN dc.case_id; END IF;
 SELECT * INTO p_buyer FROM direct_payment WHERE connect_id=dc.id AND side='buyer' AND status='paid' LIMIT 1;
 SELECT * INTO p_seller FROM direct_payment WHERE connect_id=dc.id AND side='seller' AND status='paid' LIMIT 1;
 IF p_buyer.id IS NULL OR p_seller.id IS NULL THEN RETURN NULL; END IF;
 j_data=jsonb_build_object(
  'question',coalesce(nullif(dc.question,''),'买卖双方已完成确认并开通无经纪人直聊'),
  'consult_consent',true,'buyer_confirmed',true,'seller_confirmed',true,
  'conversation_open',true,'opened_at',now(),'direct_connect_id',dc.id
 );
 EXECUTE format($sql$
  INSERT INTO %1$I.journey(listing_id,demand_id,buyer_id,seller_id,demand_revision,listing_revision,status,test_mode,expires_at,data)
  VALUES($1,$2,$3,$4,$5,$6,'connected',$7,now()+interval '30 days',$8)
  ON CONFLICT(listing_id,demand_id) DO UPDATE SET
   demand_revision=excluded.demand_revision,listing_revision=excluded.listing_revision,
   status='connected',expires_at=greatest(%1$I.journey.expires_at,now()+interval '30 days'),
   data=%1$I.journey.data||excluded.data,revision=%1$I.journey.revision+1,updated_at=now()
  RETURNING id
 $sql$,ns) INTO c_id USING dc.listing_id,dc.demand_id,dc.buyer_id,dc.seller_id,
   dc.demand_revision,dc.listing_revision,(dc.room<>'live'),j_data;

 EXECUTE format($sql$
  INSERT INTO %1$I.journey_payment(case_id,party_id,side,amount_fen,policy,status,receipt_ref,updated_at)
  VALUES($1,$2,'buyer',$3,'WXPAY-V3-DIRECT','paid',$4,now()),
        ($1,$5,'seller',$6,'WXPAY-V3-DIRECT','paid',$7,now())
  ON CONFLICT(case_id,side) DO UPDATE SET amount_fen=excluded.amount_fen,policy=excluded.policy,
   status='paid',receipt_ref=excluded.receipt_ref,updated_at=now()
 $sql$,ns) USING c_id,dc.buyer_id,p_buyer.amount_cents,p_buyer.receipt_ref,dc.seller_id,p_seller.amount_cents,p_seller.receipt_ref;

 INSERT INTO workspace_record(owner_id,kind,record_id,assistant_id)
  VALUES(dc.buyer_owner,'case',c_id,dc.buyer_bot),
        (dc.seller_owner,'case',c_id,dc.seller_bot)
  ON CONFLICT DO NOTHING;

 IF btrim(dc.question)<>'' THEN
  EXECUTE format('INSERT INTO %I.journey_message(case_id,actor_id,kind,body) VALUES($1,$2,''buyer'',$3)',ns)
   USING c_id,dc.buyer_id,dc.question;
 END IF;
 IF btrim(dc.pitch)<>'' THEN
  EXECUTE format('INSERT INTO %I.journey_message(case_id,actor_id,kind,body) VALUES($1,$2,''seller'',$3)',ns)
   USING c_id,dc.seller_id,dc.pitch;
 END IF;

 UPDATE direct_connect SET status='open',case_id=c_id,opened_at=now(),updated_at=now() WHERE id=dc.id;
 RETURN c_id;
END $fn$;

CREATE FUNCTION soulmate_web.direct_connect_call(owner_key text,arg jsonb,request_key uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 act text=arg->>'action';
 person mandate_party;
 ns text; sandbox boolean;
 dc direct_connect; p direct_payment; mt direct_meetup;
 connects jsonb; buyer_leads jsonb; direct_listings jsonb; my_listings jsonb;
 l_id uuid; l_rev int; d_id uuid; d_rev int;
 s_bot uuid; s_actor uuid; s_owner text; s_city text;
 b_bot uuid; b_actor uuid; b_owner text; b_city text;
 fee int; qtext text; ptext text; o_id uuid; pay_side text;
 msgs jsonb; meetups jsonb; seller_vis boolean=false;
 when_ts timestamptz; plc text; addr text; lat double precision; lng double precision;
 mtitle text; mnote text; dec text;
 d_fields jsonb; b_priv jsonb; l_info jsonb; comps jsonb;
BEGIN
 IF jsonb_typeof(arg) IS DISTINCT FROM 'object' OR act IS NULL THEN
  RAISE EXCEPTION '直连参数无效。';
 END IF;

 -- Internal webhook/verify settlement actions.
 IF act IN ('paySettle','payClose','payRefund') THEN
  o_id=(arg->>'orderId')::uuid;
  SELECT * INTO p FROM direct_payment WHERE id=o_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '支付订单不存在。'; END IF;
  IF owner_key IS NOT NULL AND owner_key<>'__wxpay_webhook__' AND p.owner_id<>owner_key THEN
   RAISE EXCEPTION '支付订单归属不匹配。';
  END IF;
  SELECT * INTO dc FROM direct_connect WHERE id=p.connect_id FOR UPDATE;
  IF act='payClose' THEN
   IF p.status='pending' THEN
    UPDATE direct_payment SET status='closed',updated_at=now() WHERE id=p.id;
   END IF;
   RETURN jsonb_build_object('orderId',p.id,'status',(SELECT status FROM direct_payment WHERE id=p.id),'connect',direct_card(dc,p.side));
  ELSIF act='payRefund' THEN
   UPDATE direct_payment SET status='refunded',refund_id=coalesce(arg->>'refundId',refund_id),
     refund_cents=coalesce((arg->>'refundCents')::int,amount_cents),updated_at=now()
    WHERE id=p.id AND status IN ('paid','refund_review');
   PERFORM signal(p.owner_id);
   RETURN jsonb_build_object('orderId',p.id,'status','refunded');
  ELSE
   IF coalesce((arg->>'cents')::int,0)<>p.amount_cents THEN RAISE EXCEPTION '支付金额不一致。'; END IF;
   IF arg->>'provider'='local_sandbox' AND p.provider<>'local_sandbox' THEN RAISE EXCEPTION '该订单需通过微信支付核销。'; END IF;
   IF p.status='paid' THEN
    IF dc.status='pending' THEN PERFORM open_direct_chat(dc); SELECT * INTO dc FROM direct_connect WHERE id=dc.id; END IF;
    RETURN jsonb_build_object('orderId',p.id,'paid',true,'status','paid','opened',dc.status='open','caseId',dc.case_id,'connect',direct_card(dc,p.side));
   END IF;
   IF dc.status NOT IN ('pending','open') THEN
    UPDATE direct_payment SET status='refund_review',receipt_ref=arg->>'receipt',paid_at=now(),updated_at=now() WHERE id=p.id;
    PERFORM signal(p.owner_id);
    RETURN jsonb_build_object('orderId',p.id,'paid',false,'status','refund_review','connect',direct_card(dc,p.side));
   END IF;
   UPDATE direct_payment SET status='paid',receipt_ref=arg->>'receipt',
     merchant_id=coalesce(nullif(arg->>'merchant',''),merchant_id),paid_at=now(),updated_at=now()
    WHERE id=p.id;
   IF p.side='buyer' THEN
    UPDATE direct_connect SET buyer_decision='agreed',updated_at=now() WHERE id=dc.id RETURNING * INTO dc;
   ELSE
    UPDATE direct_connect SET seller_decision='agreed',updated_at=now() WHERE id=dc.id RETURNING * INTO dc;
   END IF;
   PERFORM open_direct_chat(dc);
   SELECT * INTO dc FROM direct_connect WHERE id=dc.id;
   PERFORM signal(dc.buyer_owner);
   PERFORM signal(dc.seller_owner);
   RETURN jsonb_build_object('orderId',p.id,'paid',true,'status','paid','opened',dc.status='open','caseId',dc.case_id,'connect',direct_card(dc,p.side));
  END IF;
 END IF;

 IF act='orderLookup' THEN
  o_id=(arg->>'orderId')::uuid;
  SELECT * INTO p FROM direct_payment WHERE id=o_id;
  IF NOT FOUND OR (owner_key<>'__wxpay_webhook__' AND p.owner_id<>owner_key) THEN
   RAISE EXCEPTION '支付订单不存在。';
  END IF;
  RETURN jsonb_build_object('id',p.id,'connectId',p.connect_id,'side',p.side,'ownerId',p.owner_id,
    'amountCents',p.amount_cents,'provider',p.provider,'merchantId',p.merchant_id,'appId',p.app_id,'status',p.status,'receiptRef',p.receipt_ref);
 END IF;

 IF owner_key IS NULL OR btrim(owner_key)='' THEN RAISE EXCEPTION '请先登录。'; END IF;
 SELECT * INTO person FROM mandate_party WHERE owner_id=owner_key AND bot=(arg->>'assistantId')::uuid;
 IF NOT FOUND OR person.role NOT IN ('buyer','seller') THEN RAISE EXCEPTION '请在买房或卖房知己中使用直连功能。'; END IF;
 sandbox=(person.room<>'live');
 ns=CASE WHEN sandbox THEN 'anjia_workbench' ELSE 'anjia' END;

 IF act='toggleSellerShare' THEN
  IF person.role<>'buyer' THEN RAISE EXCEPTION '仅买家可管理直连卖家可见状态。'; END IF;
  SELECT s.source_id,s.revision,s.city INTO d_id,d_rev,b_city
   FROM mandate_source s WHERE s.bot=person.bot AND s.room=person.room AND s.kind='buyer' ORDER BY s.revision DESC LIMIT 1;
  IF d_id IS NULL THEN RAISE EXCEPTION '请先保存包含城市的找房条件。'; END IF;
  seller_vis=(arg->'sellerVisible'='true'::jsonb);
  INSERT INTO buyer_seller_share(room,demand_id,revision,assistant_id,owner_id,city,seller_visible,changed_at)
   VALUES(person.room,d_id,d_rev,person.bot,person.owner_id,b_city,seller_vis,now())
   ON CONFLICT(room,demand_id,revision) DO UPDATE SET seller_visible=excluded.seller_visible,changed_at=now();
  PERFORM signal(person.owner_id);
  RETURN jsonb_build_object('demandId',d_id,'revision',d_rev,'city',b_city,'sellerVisible',seller_vis);
 END IF;

 IF act='overview' THEN
  IF person.role='buyer' THEN
   SELECT s.source_id,s.revision,s.city,s.summary INTO d_id,d_rev,b_city,d_fields
    FROM mandate_source s WHERE s.bot=person.bot AND s.room=person.room AND s.kind='buyer' ORDER BY s.revision DESC LIMIT 1;
   IF d_id IS NOT NULL THEN
    SELECT coalesce(bs.seller_visible,false) INTO seller_vis
     FROM buyer_seller_share bs WHERE bs.room=person.room AND bs.demand_id=d_id AND bs.revision=d_rev;
    SELECT coalesce(jsonb_agg(item ORDER BY updated_at DESC,listing_id),'[]') INTO direct_listings FROM (
     SELECT l.id AS listing_id,l.updated_at,
      jsonb_build_object(
       'id',l.id,'revision',l.revision,'title',coalesce(mandate_label(l.title),'在售房源'),
       'city',l.city,'area',coalesce(mandate_label(l.area),''),'rooms',coalesce(mandate_label(l.rooms),''),
       'price',l.price_wan,'facts',coalesce(l.facts,''),
       'photoCount',coalesce(cardinality(a.photos),0),'videoCount',coalesce(cardinality(a.videos),0)
      ) AS item
     FROM (
      SELECT id,revision,seller_id,title,city,area,rooms,price_wan,facts,updated_at FROM anjia.listing
       WHERE NOT sandbox AND status='published' AND seller_id<>person.actor AND city IN (b_city,b_city||'市')
      UNION ALL
      SELECT id,revision,seller_id,title,city,area,rooms,price_wan,facts,updated_at FROM anjia_workbench.listing
       WHERE sandbox AND status='published' AND seller_id<>person.actor AND city IN (b_city,b_city||'市')
        AND review_party(person.owner_id,seller_id)
     ) l
     LEFT JOIN seller_access a ON a.isolated=sandbox AND a.listing_id=l.id AND a.revision=l.revision
     LIMIT 30
    ) ls;
   END IF;
   SELECT buyer_private INTO b_priv FROM assistant WHERE id=person.bot;
   SELECT coalesce(jsonb_agg(direct_card(dc_row,'buyer') ORDER BY dc_row.updated_at DESC,dc_row.id),'[]') INTO connects
    FROM direct_connect dc_row WHERE dc_row.room=person.room AND dc_row.buyer_bot=person.bot;
   RETURN jsonb_build_object(
    'role','buyer','demandId',d_id,'demandRevision',d_rev,'city',coalesce(b_city,''),
    'demandSummary',coalesce(d_fields,'{}'::jsonb),'buyerPrivate',coalesce(b_priv,'{}'::jsonb),
    'sellerVisible',coalesce(seller_vis,false),'directListings',coalesce(direct_listings,'[]'::jsonb),
    'connects',connects
   );
  ELSE
   SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id',s.source_id,'revision',s.revision,'title',s.summary->>'title','city',s.city,
    'area',s.summary->>'area','rooms',s.summary->>'rooms','price',(s.summary->>'price')::numeric,
    'facts',coalesce(l_extra.facts,''),
    'brokerVisible',coalesce(a.broker_visible,false),
    'photoCount',coalesce(cardinality(a.photos),0),'videoCount',coalesce(cardinality(a.videos),0)
   ) ORDER BY s.source_id),'[]') INTO my_listings
   FROM mandate_source s
   LEFT JOIN seller_access a ON a.isolated=sandbox AND a.listing_id=s.source_id AND a.revision=s.revision
   JOIN LATERAL (
    SELECT facts FROM anjia.listing WHERE NOT sandbox AND id=s.source_id
    UNION ALL
    SELECT facts FROM anjia_workbench.listing WHERE sandbox AND id=s.source_id
   ) l_extra ON true
   WHERE s.bot=person.bot AND s.room=person.room AND s.kind='seller';

   -- Mode B: Same-city buyers who opted in to direct seller visibility (public summary ONLY).
   SELECT coalesce(jsonb_agg(item ORDER BY changed_at DESC,demand_id),'[]') INTO buyer_leads FROM (
    SELECT bs.demand_id,bs.changed_at,
     jsonb_build_object(
      'demandId',bs.demand_id,'revision',bs.revision,'city',bs.city,
      'summary',s.summary,'changedAt',bs.changed_at
     ) AS item
    FROM buyer_seller_share bs
    JOIN mandate_source s ON s.room=bs.room AND s.kind='buyer' AND s.source_id=bs.demand_id AND s.revision=bs.revision
    WHERE bs.room=person.room AND bs.seller_visible AND bs.owner_id<>person.owner_id
     AND EXISTS(SELECT FROM mandate_source my_l WHERE my_l.bot=person.bot AND my_l.room=person.room AND my_l.kind='seller' AND my_l.city=bs.city)
    LIMIT 30
   ) bl;

   SELECT coalesce(jsonb_agg(direct_card(dc_row,'seller') ORDER BY dc_row.updated_at DESC,dc_row.id),'[]') INTO connects
    FROM direct_connect dc_row WHERE dc_row.room=person.room AND dc_row.seller_bot=person.bot;
   RETURN jsonb_build_object(
    'role','seller','myListings',my_listings,'buyerLeads',coalesce(buyer_leads,'[]'::jsonb),'connects',connects
   );
  END IF;
 END IF;

 -- Read public context for Buyer Agent house inspection (buyer only).
 IF act='inspectListingData' THEN
  IF person.role<>'buyer' THEN RAISE EXCEPTION '仅买家可发起房源核查。'; END IF;
  l_id=(arg->>'listingId')::uuid;
  SELECT s.source_id,s.revision,s.city,s.summary INTO d_id,d_rev,b_city,d_fields
   FROM mandate_source s WHERE s.bot=person.bot AND s.room=person.room AND s.kind='buyer' ORDER BY s.revision DESC LIMIT 1;
  SELECT buyer_private INTO b_priv FROM assistant WHERE id=person.bot;
  SELECT jsonb_build_object(
    'id',l.id,'revision',l.revision,'title',coalesce(mandate_label(l.title),'在售房源'),
    'city',l.city,'area',coalesce(mandate_label(l.area),''),'rooms',coalesce(mandate_label(l.rooms),''),
    'price',l.price_wan,'facts',coalesce(l.facts,''),
    'photoCount',coalesce(cardinality(a.photos),0),'videoCount',coalesce(cardinality(a.videos),0)
  ) INTO l_info
  FROM (
   SELECT id,revision,seller_id,title,city,area,rooms,price_wan,facts FROM anjia.listing WHERE NOT sandbox AND id=l_id AND status='published' AND seller_id<>person.actor
   UNION ALL
   SELECT id,revision,seller_id,title,city,area,rooms,price_wan,facts FROM anjia_workbench.listing WHERE sandbox AND id=l_id AND status='published' AND seller_id<>person.actor AND review_party(person.owner_id,seller_id)
  ) l
  LEFT JOIN seller_access a ON a.isolated=sandbox AND a.listing_id=l.id AND a.revision=l.revision;
  IF l_info IS NULL THEN RAISE EXCEPTION '该房源暂不可查看。'; END IF;
  comps=seller_comparables(person.owner_id,sandbox,person.actor,jsonb_build_object(
    'city',l_info->>'city','area',l_info->>'area','rooms',l_info->>'rooms','price',l_info->>'price'));
  RETURN jsonb_build_object('listing',l_info,'demandSummary',coalesce(d_fields,'{}'::jsonb),
    'buyerPrivate',coalesce(b_priv,'{}'::jsonb),'comparables',coalesce(comps,'{}'::jsonb));
 END IF;

 IF act='requestFromBuyer' THEN
  IF person.role<>'buyer' THEN RAISE EXCEPTION '仅买家可发起联系卖家。'; END IF;
  l_id=(arg->>'listingId')::uuid; l_rev=(arg->>'listingRevision')::int;
  fee=coalesce((arg->>'feeCents')::int,990);
  qtext=left(btrim(coalesce(arg->>'question','')),500);
  IF qtext='' THEN RAISE EXCEPTION '请填写想向卖家核实的问题或直连说明。'; END IF;
  IF seller_contact(qtext) THEN RAISE EXCEPTION '直连请求中请勿包含联系方式或链接。'; END IF;

  SELECT s.source_id,s.revision,s.city INTO d_id,d_rev,b_city
   FROM mandate_source s WHERE s.bot=person.bot AND s.room=person.room AND s.kind='buyer' ORDER BY s.revision DESC LIMIT 1;
  IF d_id IS NULL THEN RAISE EXCEPTION '请先保存找房条件后再联系卖家。'; END IF;

  SELECT s.bot,p2.actor,s.owner_id,s.city INTO s_bot,s_actor,s_owner,s_city
   FROM mandate_source s JOIN mandate_party p2 ON p2.bot=s.bot AND p2.room=s.room
   WHERE s.room=person.room AND s.kind='seller' AND s.source_id=l_id AND s.revision=l_rev AND s.owner_id<>person.owner_id;
  IF s_bot IS NULL THEN RAISE EXCEPTION '该房源已更新或暂不可见。'; END IF;

  SELECT * INTO dc FROM direct_connect
   WHERE room=person.room AND listing_id=l_id AND demand_id=d_id AND status IN ('pending','open') FOR UPDATE;
  IF FOUND THEN RETURN jsonb_build_object('connect',direct_card(dc,'buyer'),'reused',true); END IF;

  INSERT INTO direct_connect(
   room,initiated_by,buyer_bot,buyer_id,buyer_owner,seller_bot,seller_id,seller_owner,
   listing_id,listing_revision,demand_id,demand_revision,city,question,fee_cents,status,buyer_decision,seller_decision
  ) VALUES (
   person.room,'buyer',person.bot,person.actor,person.owner_id,s_bot,s_actor,s_owner,
   l_id,l_rev,d_id,d_rev,s_city,qtext,fee,'pending','requested','pending'
  ) RETURNING * INTO dc;

  PERFORM signal(dc.buyer_owner);
  PERFORM signal(dc.seller_owner);
  RETURN jsonb_build_object('connect',direct_card(dc,'buyer'),'reused',false);
 END IF;

 IF act='pitchFromSeller' THEN
  IF person.role<>'seller' THEN RAISE EXCEPTION '仅卖家可投递房源给买家。'; END IF;
  l_id=(arg->>'listingId')::uuid; l_rev=(arg->>'listingRevision')::int;
  d_id=(arg->>'demandId')::uuid; d_rev=(arg->>'demandRevision')::int;
  fee=coalesce((arg->>'feeCents')::int,990);
  ptext=left(btrim(coalesce(arg->>'pitch','')),400);
  IF ptext='' THEN RAISE EXCEPTION '请填写给买家的简短房源介绍。'; END IF;
  IF seller_contact(ptext) THEN RAISE EXCEPTION '房源介绍中请勿包含联系方式或链接。'; END IF;

  SELECT s.city INTO s_city FROM mandate_source s
   WHERE s.bot=person.bot AND s.room=person.room AND s.kind='seller' AND s.source_id=l_id AND s.revision=l_rev;
  IF s_city IS NULL THEN RAISE EXCEPTION '请选择本人已审核在售的房源。'; END IF;

  SELECT s.bot,p2.actor,s.owner_id,s.city INTO b_bot,b_actor,b_owner,b_city
   FROM buyer_seller_share bs
   JOIN mandate_source s ON s.room=bs.room AND s.kind='buyer' AND s.source_id=bs.demand_id AND s.revision=bs.revision
   JOIN mandate_party p2 ON p2.bot=s.bot AND p2.room=s.room
   WHERE bs.room=person.room AND bs.demand_id=d_id AND bs.revision=d_rev AND bs.seller_visible AND bs.owner_id<>person.owner_id;
  IF b_bot IS NULL OR b_city<>s_city THEN RAISE EXCEPTION '该买家需求已关闭或非同城。'; END IF;

  SELECT * INTO dc FROM direct_connect
   WHERE room=person.room AND listing_id=l_id AND demand_id=d_id AND status IN ('pending','open') FOR UPDATE;
  IF FOUND THEN RETURN jsonb_build_object('connect',direct_card(dc,'seller'),'reused',true); END IF;

  INSERT INTO direct_connect(
   room,initiated_by,buyer_bot,buyer_id,buyer_owner,seller_bot,seller_id,seller_owner,
   listing_id,listing_revision,demand_id,demand_revision,city,pitch,fee_cents,status,buyer_decision,seller_decision
  ) VALUES (
   person.room,'seller',b_bot,b_actor,b_owner,person.bot,person.actor,person.owner_id,
   l_id,l_rev,d_id,d_rev,s_city,ptext,fee,'pending','pending','requested'
  ) RETURNING * INTO dc;

  PERFORM signal(dc.buyer_owner);
  PERFORM signal(dc.seller_owner);
  RETURN jsonb_build_object('connect',direct_card(dc,'seller'),'reused',false);
 END IF;

 IF act='decline' THEN
  SELECT * INTO dc FROM direct_connect WHERE id=(arg->>'connectId')::uuid AND room=person.room FOR UPDATE;
  IF NOT FOUND OR (person.role='buyer' AND dc.buyer_bot<>person.bot) OR (person.role='seller' AND dc.seller_bot<>person.bot) THEN
   RAISE EXCEPTION '未找到对应的直连请求。';
  END IF;
  IF dc.status NOT IN ('pending','declined') THEN RAISE EXCEPTION '当前状态无法婉拒。'; END IF;
  IF person.role='buyer' THEN
   IF dc.buyer_decision='agreed' THEN RAISE EXCEPTION '你已同意并付款，无需婉拒。'; END IF;
   UPDATE direct_connect SET buyer_decision='declined',status='declined',updated_at=now() WHERE id=dc.id RETURNING * INTO dc;
  ELSE
   IF dc.seller_decision='agreed' THEN RAISE EXCEPTION '你已同意并付款，无需婉拒。'; END IF;
   UPDATE direct_connect SET seller_decision='declined',status='declined',updated_at=now() WHERE id=dc.id RETURNING * INTO dc;
  END IF;
  UPDATE direct_payment SET status='refund_review',updated_at=now() WHERE connect_id=dc.id AND status='paid';
  UPDATE direct_payment SET status='closed',updated_at=now() WHERE connect_id=dc.id AND status='pending';
  PERFORM signal(dc.buyer_owner);
  PERFORM signal(dc.seller_owner);
  RETURN jsonb_build_object('connect',direct_card(dc,person.role));
 END IF;

 IF act='payOrder' THEN
  SELECT * INTO dc FROM direct_connect WHERE id=(arg->>'connectId')::uuid AND room=person.room FOR UPDATE;
  IF NOT FOUND OR (person.role='buyer' AND dc.buyer_bot<>person.bot) OR (person.role='seller' AND dc.seller_bot<>person.bot) THEN
   RAISE EXCEPTION '未找到对应的直连请求。';
  END IF;
  IF dc.status NOT IN ('pending','open') THEN RAISE EXCEPTION '该直连请求已结束，无法付款。'; END IF;
  pay_side=person.role;
  SELECT * INTO p FROM direct_payment WHERE connect_id=dc.id AND side=pay_side AND status IN ('pending','paid') FOR UPDATE;
  IF FOUND THEN
   RETURN jsonb_build_object('orderId',p.id,'amountCents',p.amount_cents,'status',p.status,
     'paid',p.status='paid','provider',p.provider,'merchantId',p.merchant_id,'appId',p.app_id,'connect',direct_card(dc,pay_side));
  END IF;
  o_id=coalesce((arg->>'orderId')::uuid,gen_random_uuid());
  INSERT INTO direct_payment(id,connect_id,room,side,owner_id,assistant_id,amount_cents,provider,merchant_id,app_id,status)
   VALUES(o_id,dc.id,dc.room,pay_side,owner_key,person.bot,dc.fee_cents,
     coalesce(nullif(arg->>'provider',''),'wechat_jsapi'),
     coalesce(arg->>'merchant',''),coalesce(arg->>'appId',''),'pending')
   RETURNING * INTO p;
  RETURN jsonb_build_object('orderId',p.id,'amountCents',p.amount_cents,'status',p.status,
    'paid',false,'provider',p.provider,'merchantId',p.merchant_id,'appId',p.app_id,'connect',direct_card(dc,pay_side));
 END IF;

 IF act IN ('chatState','sendMessage','createMeetup','replyMeetup') THEN
  SELECT * INTO dc FROM direct_connect WHERE id=(arg->>'connectId')::uuid AND room=person.room FOR UPDATE;
  IF NOT FOUND OR dc.status<>'open' OR dc.case_id IS NULL THEN
   RAISE EXCEPTION '买卖双方直聊尚未开通。';
  END IF;
  IF (person.role='buyer' AND dc.buyer_bot<>person.bot) OR (person.role='seller' AND dc.seller_bot<>person.bot) THEN
   RAISE EXCEPTION '无权访问该直聊窗口。';
  END IF;

  IF act='sendMessage' THEN
   qtext=btrim(coalesce(arg->>'text',''));
   IF length(qtext) NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION '请输入 1 至 1000 字的消息内容。'; END IF;
   EXECUTE format('INSERT INTO %I.journey_message(case_id,actor_id,kind,body) VALUES($1,$2,$3,$4)',ns)
    USING dc.case_id,person.actor,person.role,qtext;
   UPDATE direct_connect SET updated_at=now() WHERE id=dc.id;
   PERFORM signal(dc.buyer_owner);
   PERFORM signal(dc.seller_owner);
  ELSIF act='createMeetup' THEN
   when_ts=(arg->>'scheduledAt')::timestamptz;
   IF when_ts IS NULL OR when_ts<=clock_timestamp() THEN RAISE EXCEPTION '请选择未来的见面时间。'; END IF;
   plc=btrim(coalesce(arg->>'place',''));
   addr=btrim(coalesce(arg->>'address',''));
   mtitle=btrim(coalesce(arg->>'title',''));
   mnote=btrim(coalesce(arg->>'note',''));
   IF length(plc) NOT BETWEEN 1 AND 80 OR length(addr)>160 OR length(mtitle)>60 OR length(mnote)>240 THEN
    RAISE EXCEPTION '请核对见面地点和备注长度。';
   END IF;
   IF mtitle='' THEN mtitle='买卖双方实地看房'; END IF;
   lat=CASE WHEN arg ? 'latitude' AND arg->>'latitude'<>'' THEN (arg->>'latitude')::double precision END;
   lng=CASE WHEN arg ? 'longitude' AND arg->>'longitude'<>'' THEN (arg->>'longitude')::double precision END;
   IF (lat IS NOT NULL AND (lat<-90 OR lat>90)) OR (lng IS NOT NULL AND (lng<-180 OR lng>180)) THEN
    RAISE EXCEPTION '地图坐标无效。';
   END IF;
   INSERT INTO direct_meetup(
    connect_id,case_id,room,combination,title,scheduled_at,place,address,latitude,longitude,note,
    proposed_by,buyer_confirmed,seller_confirmed,status
   ) VALUES (
    dc.id,dc.case_id,dc.room,'buyer_seller',mtitle,when_ts,plc,addr,lat,lng,mnote,
    person.role,(person.role='buyer'),(person.role='seller'),'proposed'
   ) RETURNING * INTO mt;
   EXECUTE format('INSERT INTO %I.journey_message(case_id,actor_id,kind,body) VALUES($1,$2,$3,$4)',ns)
    USING dc.case_id,person.actor,'meetup_notice',
      format('发起了看房确认「%s」 · %s · %s',mt.title,to_char(mt.scheduled_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI'),mt.place);
   UPDATE direct_connect SET updated_at=now() WHERE id=dc.id;
   PERFORM signal(dc.buyer_owner);
   PERFORM signal(dc.seller_owner);
  ELSIF act='replyMeetup' THEN
   SELECT * INTO mt FROM direct_meetup WHERE id=(arg->>'meetupId')::uuid AND connect_id=dc.id FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION '见面确认单不存在。'; END IF;
   IF arg ? 'revision' AND (arg->>'revision')::int<>mt.revision THEN RAISE EXCEPTION '见面单已更新，请重新查看。'; END IF;
   dec=arg->>'decision';
   IF dec NOT IN ('confirm','counter','decline','cancel') THEN RAISE EXCEPTION '请选择有效的回复操作。'; END IF;
   IF mt.status='canceled' THEN RAISE EXCEPTION '该见面单已取消。'; END IF;
   IF mt.status='declined' THEN
    IF dec<>'decline' OR mt.ended_by=person.role OR mt.ended_by='both' THEN RAISE EXCEPTION '该见面单已婉拒结束。'; END IF;
    UPDATE direct_meetup SET ended_by='both',revision=mt.revision+1,updated_at=now() WHERE id=mt.id;
    EXECUTE format('INSERT INTO %I.journey_message(case_id,actor_id,kind,body) VALUES($1,$2,$3,$4)',ns)
     USING dc.case_id,person.actor,'meetup_notice',format('也婉拒了看房「%s」，双方均不同意',mt.title);
   ELSE
    IF dec='confirm' THEN
     IF mt.scheduled_at<=clock_timestamp() THEN RAISE EXCEPTION '约定时间已过，请改期或重新发起。'; END IF;
     IF person.role='buyer' THEN mt.buyer_confirmed=true; ELSE mt.seller_confirmed=true; END IF;
     IF mt.buyer_confirmed AND mt.seller_confirmed THEN mt.status='confirmed'; END IF;
    ELSIF dec='counter' THEN
     when_ts=(arg->>'scheduledAt')::timestamptz;
     IF when_ts IS NULL OR when_ts<=clock_timestamp() THEN RAISE EXCEPTION '请选择未来的改期时间。'; END IF;
     mt.scheduled_at=when_ts;
     IF btrim(coalesce(arg->>'place',''))<>'' THEN mt.place=left(btrim(arg->>'place'),80); END IF;
     IF arg ? 'address' THEN mt.address=left(btrim(coalesce(arg->>'address','')),160); END IF;
     IF arg ? 'latitude' AND arg->>'latitude'<>'' THEN mt.latitude=(arg->>'latitude')::double precision; END IF;
     IF arg ? 'longitude' AND arg->>'longitude'<>'' THEN mt.longitude=(arg->>'longitude')::double precision; END IF;
     mt.proposed_by=person.role;
     mt.buyer_confirmed=(person.role='buyer');
     mt.seller_confirmed=(person.role='seller');
     mt.status='countered';
    ELSE
     mt.status=CASE WHEN dec='decline' THEN 'declined' ELSE 'canceled' END;
     mt.ended_by=person.role;
    END IF;
    UPDATE direct_meetup SET scheduled_at=mt.scheduled_at,place=mt.place,address=mt.address,
      latitude=mt.latitude,longitude=mt.longitude,proposed_by=mt.proposed_by,
      buyer_confirmed=mt.buyer_confirmed,seller_confirmed=mt.seller_confirmed,
      status=mt.status,ended_by=mt.ended_by,revision=mt.revision+1,updated_at=now()
     WHERE id=mt.id;
    EXECUTE format('INSERT INTO %I.journey_message(case_id,actor_id,kind,body) VALUES($1,$2,$3,$4)',ns)
     USING dc.case_id,person.actor,'meetup_notice',
       CASE dec WHEN 'confirm' THEN format('已确认看房「%s」',mt.title)
         WHEN 'counter' THEN format('调整了看房「%s」时间至 %s',mt.title,to_char(mt.scheduled_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI'))
         WHEN 'decline' THEN format('婉拒了看房「%s」',mt.title)
         ELSE format('取消了看房「%s」',mt.title) END;
   END IF;
   UPDATE direct_connect SET updated_at=now() WHERE id=dc.id;
   PERFORM signal(dc.buyer_owner);
   PERFORM signal(dc.seller_owner);
  END IF;

  EXECUTE format($sql$
   SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id',jm.id,'body',jm.body,'kind',jm.kind,'createdAt',jm.created_at,
    'senderRole',CASE jm.actor_id WHEN $2 THEN 'buyer' ELSE 'seller' END
   ) ORDER BY jm.created_at,jm.id),'[]')
   FROM %1$I.journey_message jm WHERE jm.case_id=$1
  $sql$,ns) INTO msgs USING dc.case_id,dc.buyer_id;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
   'id',g.id,'revision',g.revision,'combination',g.combination,'title',g.title,
   'scheduledAt',g.scheduled_at,'place',g.place,'address',g.address,
   'latitude',g.latitude,'longitude',g.longitude,'note',g.note,
   'proposedBy',g.proposed_by,'brokerConfirmed',false,
   'buyerConfirmed',g.buyer_confirmed,'sellerConfirmed',g.seller_confirmed,
   'status',g.status,'endedBy',g.ended_by,'createdAt',g.created_at
  ) ORDER BY g.created_at DESC,g.id),'[]') INTO meetups
   FROM direct_meetup g WHERE g.connect_id=dc.id;

  RETURN jsonb_build_object('connect',direct_card(dc,person.role),'messages',msgs,'meetups',meetups);
 END IF;

 RAISE EXCEPTION '未知直连操作。';
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
 RAISE EXCEPTION '直连参数格式无效。';
END $fn$;

ALTER FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) RENAME TO soulmate_web_call_before_direct_connect;
CREATE FUNCTION public.soulmate_web_call(owner_key text,op text,arg jsonb DEFAULT '{}',request_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,soulmate_web AS $fn$
BEGIN
 IF op='directConnect' THEN RETURN direct_connect_call(owner_key,arg,request_key); END IF;
 RETURN public.soulmate_web_call_before_direct_connect(owner_key,op,arg,request_key);
EXCEPTION WHEN SQLSTATE 'P0001' THEN RETURN jsonb_build_object('_soulmate_error',SQLERRM);
END $fn$;

REVOKE ALL ON FUNCTION
 soulmate_web.direct_card(soulmate_web.direct_connect,text),
 soulmate_web.open_direct_chat(soulmate_web.direct_connect),
 soulmate_web.direct_connect_call(text,jsonb,uuid),
 public.soulmate_web_call_before_direct_connect(text,text,jsonb,uuid),
 public.soulmate_web_call(text,text,jsonb,uuid)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) TO service_role;
COMMIT;
