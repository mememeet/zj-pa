BEGIN;
-- 1. Allow sellers to explicitly opt in public videos alongside public photos
-- on a listing revision, and let buyers and authorized same-city brokers view them.
ALTER TABLE soulmate_web.seller_access
 ADD COLUMN IF NOT EXISTS videos uuid[] NOT NULL DEFAULT '{}';

ALTER FUNCTION soulmate_web.scoped_business(text,uuid,text,text,jsonb,uuid)
 RENAME TO scoped_business_before_match_pay;

CREATE FUNCTION soulmate_web.scoped_business(
 owner_key text,bot_key uuid,channel text,action text,input jsonb,request_key uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 result jsonb; sandbox boolean; selected_videos uuid[]; entries jsonb; source jsonb;
 forwarded jsonb=input; listing_key uuid;
BEGIN
 IF channel='journey' AND action='draftSubmit' AND input ? 'approvedVideos' THEN
  IF jsonb_typeof(input->'approvedVideos') IS DISTINCT FROM 'array'
   OR jsonb_array_length(input->'approvedVideos')>3 OR NOT input ? 'review'
   OR input->'data' IS DISTINCT FROM '{"identity_confirmed":true,"rights_confirmed":true,"share_confirmed":true}'::jsonb
   OR (input->'review') ?| ARRAY['photoAssetIds','videoAssetIds','documentAssetIds'] THEN
   RAISE EXCEPTION '请本人确认公开视频。';
  END IF;
  forwarded=input-'approvedVideos';
 END IF;
 result=scoped_business_before_match_pay(owner_key,bot_key,channel,action,forwarded,request_key);
 sandbox=EXISTS(SELECT FROM review_member WHERE owner_id=owner_key);
 IF channel='journey' AND action='draftSubmit' AND input ? 'approvedVideos' THEN
  source=result->'body';
  listing_key=(result->>'listing_id')::uuid;
  SELECT array_agg(a.id ORDER BY p.ord) INTO selected_videos
   FROM jsonb_array_elements_text(input->'approvedVideos') WITH ORDINALITY p(id,ord)
   JOIN asset a ON a.id::text=p.id AND a.assistant_id=bot_key AND a.file_id=a.cloud_path
   WHERE a.mime='video/mp4'
    AND source->'videoAssetIds' @> jsonb_build_array(p.id)
    AND NOT coalesce(source->'documentAssetIds' ? p.id,false);
  IF (SELECT count(DISTINCT id) FROM unnest(selected_videos) id)<>jsonb_array_length(input->'approvedVideos') THEN
   RAISE EXCEPTION '仅可选择这套房屋中已上传的视频。';
  END IF;
  IF cardinality(selected_videos)>0 THEN
   INSERT INTO seller_access(isolated,listing_id,revision,assistant_id,videos)
    VALUES(sandbox,listing_key,1,bot_key,selected_videos)
    ON CONFLICT(isolated,listing_id,revision) DO UPDATE SET videos=excluded.videos;
  END IF;
 ELSIF channel='business' AND action IN ('sellerHome','listings') THEN
  SELECT coalesce(jsonb_agg(e.item||jsonb_build_object(
     'videoCount',coalesce(cardinality(a.videos),0)) ORDER BY e.ord),'[]') INTO entries
   FROM jsonb_array_elements(result->'list') WITH ORDINALITY e(item,ord)
   LEFT JOIN seller_access a ON a.isolated=sandbox AND a.listing_id=(e.item->>'id')::uuid
    AND a.revision=(e.item->>'revision')::int;
  result=jsonb_set(result,'{list}',entries);
 END IF;
 RETURN result;
END $fn$;

ALTER FUNCTION soulmate_web.seller_market(text,jsonb,uuid) RENAME TO seller_market_before_match_pay;
CREATE FUNCTION soulmate_web.seller_market(owner_key text,arg jsonb,request_key uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 verb text=arg->>'action'; bot_key uuid=(arg->>'assistantId')::uuid;
 target uuid=(arg->>'listing')::uuid; ver integer=(arg->>'revision')::integer;
 position_idx integer; viewer text; seat_name text; sandbox boolean; actor uuid;
 house anjia.listing; result jsonb; broker_ok boolean=false;
BEGIN
 IF verb NOT IN ('photo','video') THEN
  RETURN seller_market_before_match_pay(owner_key,arg,request_key);
 END IF;
 IF ver IS NULL OR ver<1 OR target IS NULL OR arg-ARRAY['assistantId','action','revision','listing','index']<>'{}' THEN
  RAISE EXCEPTION '请核对房屋操作。';
 END IF;
 position_idx=(arg->>'index')::int;
 IF (verb='photo' AND position_idx NOT BETWEEN 0 AND 7) OR (verb='video' AND position_idx NOT BETWEEN 0 AND 2) THEN
  RAISE EXCEPTION '挂牌已变化或素材不可见。';
 END IF;
 SELECT role INTO viewer FROM assistant WHERE id=bot_key AND owner_id=owner_key FOR SHARE;
 SELECT seat INTO seat_name FROM review_member WHERE owner_id=owner_key;
 sandbox=FOUND;
 IF viewer NOT IN ('buyer','broker') OR (sandbox AND seat_name<>viewer) THEN
  RAISE EXCEPTION '请使用本人的对应知己。';
 END IF;
 actor=CASE WHEN sandbox THEN review_principal(owner_key) ELSE principal(owner_key) END;
 IF sandbox THEN
  SELECT * INTO house FROM anjia_workbench.listing l WHERE l.id=target AND review_party(owner_key,l.seller_id);
 ELSE
  SELECT * INTO house FROM anjia.listing l WHERE l.id=target;
 END IF;
 IF house.id IS NULL OR house.revision<>ver OR house.status<>'published' OR house.seller_id=actor THEN
  RAISE EXCEPTION '挂牌已变化或素材不可见。';
 END IF;
 IF viewer='broker' THEN
  SELECT EXISTS(SELECT FROM mandate_broker b WHERE b.bot=bot_key AND b.owner_id=owner_key
    AND b.city=house.city AND seller_broker_visible(owner_key,target)) INTO broker_ok;
  IF NOT broker_ok THEN RAISE EXCEPTION '挂牌已变化或素材不可见。'; END IF;
 END IF;
 IF verb='photo' THEN
  SELECT jsonb_build_object('bucket',o.bucket_id,'path',o.name) INTO result
   FROM seller_access a JOIN asset f ON f.id=a.photos[position_idx+1] AND a.assistant_id=f.assistant_id
   JOIN storage.objects o ON o.bucket_id='soulmate-web-assets' AND o.bucket_id||'/'||o.name=f.cloud_path
   WHERE a.isolated=sandbox AND a.listing_id=target AND a.revision=ver AND f.file_id=f.cloud_path
    AND f.mime IN ('image/jpeg','image/png','image/webp') AND split_part(o.metadata->>'mimetype',';',1)=f.mime
    AND (o.metadata->>'size')::bigint=f.size_bytes;
 ELSE
  SELECT jsonb_build_object('bucket',o.bucket_id,'path',o.name) INTO result
   FROM seller_access a JOIN asset f ON f.id=a.videos[position_idx+1] AND a.assistant_id=f.assistant_id
   JOIN storage.objects o ON o.bucket_id='soulmate-web-assets' AND o.bucket_id||'/'||o.name=f.cloud_path
   WHERE a.isolated=sandbox AND a.listing_id=target AND a.revision=ver AND f.file_id=f.cloud_path
    AND f.mime='video/mp4' AND split_part(o.metadata->>'mimetype',';',1)=f.mime
    AND (o.metadata->>'size')::bigint=f.size_bytes;
 END IF;
 IF result IS NULL THEN RAISE EXCEPTION '挂牌已变化或素材不可见。'; END IF;
 RETURN result;
END $fn$;

-- 2. Broker-initiated match invitations with dual WeChat Pay v3 entry gate.
CREATE TABLE soulmate_web.broker_match (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 room text NOT NULL,
 broker_bot uuid NOT NULL REFERENCES soulmate_web.assistant,
 broker_id uuid NOT NULL,
 broker_owner text NOT NULL REFERENCES soulmate_web.account,
 buyer_bot uuid NOT NULL REFERENCES soulmate_web.assistant,
 buyer_id uuid NOT NULL,
 buyer_owner text NOT NULL REFERENCES soulmate_web.account,
 seller_bot uuid NOT NULL REFERENCES soulmate_web.assistant,
 seller_id uuid NOT NULL,
 seller_owner text NOT NULL REFERENCES soulmate_web.account,
 listing_id uuid NOT NULL,
 listing_revision integer NOT NULL CHECK(listing_revision>0),
 consent_version integer NOT NULL CHECK(consent_version>0),
 demand_id uuid NOT NULL,
 demand_revision integer NOT NULL CHECK(demand_revision>0),
 handoff_id uuid,
 city text NOT NULL,
 score integer NOT NULL DEFAULT 0 CHECK(score BETWEEN 0 AND 100),
 reasons jsonb NOT NULL DEFAULT '[]',
 agent_note text NOT NULL DEFAULT '',
 broker_note text NOT NULL DEFAULT '',
 fee_cents integer NOT NULL DEFAULT 990 CHECK(fee_cents BETWEEN 1 AND 1000000),
 status text NOT NULL DEFAULT 'invited' CHECK(status IN ('invited','open','declined','closed')),
 buyer_decision text NOT NULL DEFAULT 'pending' CHECK(buyer_decision IN ('pending','agreed','declined')),
 seller_decision text NOT NULL DEFAULT 'pending' CHECK(seller_decision IN ('pending','agreed','declined')),
 case_id uuid,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 opened_at timestamptz,
 CHECK(broker_owner<>buyer_owner AND broker_owner<>seller_owner AND buyer_owner<>seller_owner)
);
CREATE UNIQUE INDEX broker_match_active_idx
 ON soulmate_web.broker_match(room,broker_bot,listing_id,demand_id)
 WHERE status IN ('invited','open');
CREATE INDEX broker_match_buyer_idx ON soulmate_web.broker_match(buyer_bot,created_at DESC);
CREATE INDEX broker_match_seller_idx ON soulmate_web.broker_match(seller_bot,created_at DESC);
CREATE INDEX broker_match_broker_idx ON soulmate_web.broker_match(broker_bot,created_at DESC);

CREATE TABLE soulmate_web.match_payment (
 id uuid PRIMARY KEY,
 match_id uuid NOT NULL REFERENCES soulmate_web.broker_match,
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
CREATE UNIQUE INDEX match_payment_active_idx
 ON soulmate_web.match_payment(match_id,side)
 WHERE status IN ('pending','paid');
CREATE INDEX match_payment_owner_idx ON soulmate_web.match_payment(owner_id,created_at DESC);

-- 3. Multi-combination meetups / viewings inside an open three-party group.
CREATE TABLE soulmate_web.group_meetup (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 match_id uuid NOT NULL REFERENCES soulmate_web.broker_match,
 case_id uuid NOT NULL,
 room text NOT NULL,
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 combination text NOT NULL CHECK(combination IN ('all_three','broker_buyer','broker_seller','buyer_seller')),
 title text NOT NULL,
 scheduled_at timestamptz NOT NULL,
 place text NOT NULL,
 address text NOT NULL DEFAULT '',
 latitude double precision,
 longitude double precision,
 note text NOT NULL DEFAULT '',
 proposed_by text NOT NULL CHECK(proposed_by IN ('broker','buyer','seller')),
 broker_confirmed boolean NOT NULL DEFAULT false,
 buyer_confirmed boolean NOT NULL DEFAULT false,
 seller_confirmed boolean NOT NULL DEFAULT false,
 status text NOT NULL DEFAULT 'proposed' CHECK(status IN ('proposed','countered','confirmed','declined','canceled')),
 ended_by text,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX group_meetup_match_idx ON soulmate_web.group_meetup(match_id,created_at DESC);

ALTER TABLE soulmate_web.broker_match ENABLE ROW LEVEL SECURITY;
ALTER TABLE soulmate_web.match_payment ENABLE ROW LEVEL SECURITY;
ALTER TABLE soulmate_web.group_meetup ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON soulmate_web.broker_match,soulmate_web.match_payment,soulmate_web.group_meetup
 FROM PUBLIC,anon,authenticated,service_role;

-- Helper: serialize a match record for a specific viewer role without leaking private fields.
CREATE FUNCTION soulmate_web.match_card(m soulmate_web.broker_match, viewer_role text)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 sandbox boolean=(m.room<>'live');
 l_row jsonb; d_fields jsonb; b_name text; b_org text;
 p_buyer match_payment; p_seller match_payment;
 photos int=0; videos int=0; meetups_count int=0;
BEGIN
 IF sandbox THEN
  SELECT jsonb_build_object('id',l.id,'revision',l.revision,'title',coalesce(mandate_label(l.title),'在售房源'),
    'city',l.city,'area',coalesce(mandate_label(l.area),''),'rooms',coalesce(mandate_label(l.rooms),''),
    'price',l.price_wan,'facts',coalesce(l.facts,''),'status',l.status) INTO l_row
   FROM anjia_workbench.listing l WHERE l.id=m.listing_id;
  SELECT mandate_summary(v.fields) INTO d_fields
   FROM anjia_workbench.demand d JOIN anjia_workbench.demand_version v ON v.demand_id=d.id AND v.revision=m.demand_revision
   WHERE d.id=m.demand_id;
  SELECT coalesce(mandate_label(b.name),'经纪人'),coalesce(mandate_label(b.organization),'') INTO b_name,b_org
   FROM anjia_workbench.broker b WHERE b.account_id=m.broker_id;
 ELSE
  SELECT jsonb_build_object('id',l.id,'revision',l.revision,'title',coalesce(mandate_label(l.title),'在售房源'),
    'city',l.city,'area',coalesce(mandate_label(l.area),''),'rooms',coalesce(mandate_label(l.rooms),''),
    'price',l.price_wan,'facts',coalesce(l.facts,''),'status',l.status) INTO l_row
   FROM anjia.listing l WHERE l.id=m.listing_id;
  SELECT mandate_summary(v.fields) INTO d_fields
   FROM anjia.demand d JOIN anjia.demand_version v ON v.demand_id=d.id AND v.revision=m.demand_revision
   WHERE d.id=m.demand_id;
  SELECT coalesce(mandate_label(b.name),'经纪人'),coalesce(mandate_label(b.organization),'') INTO b_name,b_org
   FROM anjia.broker b WHERE b.account_id=m.broker_id;
 END IF;
 SELECT coalesce(cardinality(a.photos),0),coalesce(cardinality(a.videos),0) INTO photos,videos
  FROM seller_access a WHERE a.isolated=sandbox AND a.listing_id=m.listing_id AND a.revision=m.listing_revision;
 SELECT * INTO p_buyer FROM match_payment WHERE match_id=m.id AND side='buyer' ORDER BY created_at DESC LIMIT 1;
 SELECT * INTO p_seller FROM match_payment WHERE match_id=m.id AND side='seller' ORDER BY created_at DESC LIMIT 1;
 SELECT count(*) INTO meetups_count FROM group_meetup WHERE match_id=m.id AND status NOT IN ('declined','canceled');
 RETURN jsonb_build_object(
  'id',m.id,'status',m.status,'city',m.city,'score',m.score,'reasons',m.reasons,
  'agentNote',m.agent_note,'brokerNote',m.broker_note,'feeCents',m.fee_cents,
  'caseId',m.case_id,'createdAt',m.created_at,'openedAt',m.opened_at,
  'broker',jsonb_build_object('name',coalesce(b_name,'经纪人'),'organization',coalesce(b_org,'')),
  'listing',coalesce(l_row,'{}'::jsonb)||jsonb_build_object('photoCount',coalesce(photos,0),'videoCount',coalesce(videos,0)),
  'demand',jsonb_build_object('id',m.demand_id,'revision',m.demand_revision,'summary',coalesce(d_fields,'{}'::jsonb)),
  'buyerDecision',m.buyer_decision,'sellerDecision',m.seller_decision,
  'buyerPayment',coalesce(p_buyer.status,'unpaid'),'sellerPayment',coalesce(p_seller.status,'unpaid'),
  'myRole',viewer_role,
  'myPayment',CASE viewer_role WHEN 'buyer' THEN coalesce(p_buyer.status,'unpaid') WHEN 'seller' THEN coalesce(p_seller.status,'unpaid') ELSE 'not_required' END,
  'myOrderId',CASE viewer_role WHEN 'buyer' THEN p_buyer.id WHEN 'seller' THEN p_seller.id ELSE NULL END,
  'myDecision',CASE viewer_role WHEN 'buyer' THEN m.buyer_decision WHEN 'seller' THEN m.seller_decision ELSE 'agreed' END,
  'peerDecision',CASE viewer_role WHEN 'buyer' THEN m.seller_decision WHEN 'seller' THEN m.buyer_decision ELSE NULL END,
  'peerPayment',CASE viewer_role WHEN 'buyer' THEN coalesce(p_seller.status,'unpaid') WHEN 'seller' THEN coalesce(p_buyer.status,'unpaid') ELSE NULL END,
  'meetupsCount',meetups_count
 );
END $fn$;

-- Helper: atomically open a three-party journey once both buyer and seller have paid.
CREATE FUNCTION soulmate_web.open_match_group(m soulmate_web.broker_match)
RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 ns text=CASE WHEN m.room='live' THEN 'anjia' ELSE 'anjia_workbench' END;
 c_id uuid; b_grant_id uuid; s_grant_id uuid; grants_sig text;
 p_buyer match_payment; p_seller match_payment;
 l_title text; d_fields jsonb; j_data jsonb;
BEGIN
 IF m.case_id IS NOT NULL THEN RETURN m.case_id; END IF;
 SELECT * INTO p_buyer FROM match_payment WHERE match_id=m.id AND side='buyer' AND status='paid' LIMIT 1;
 SELECT * INTO p_seller FROM match_payment WHERE match_id=m.id AND side='seller' AND status='paid' LIMIT 1;
 IF p_buyer.id IS NULL OR p_seller.id IS NULL THEN RETURN NULL; END IF;
 EXECUTE format('SELECT title FROM %I.listing WHERE id=$1',ns) INTO l_title USING m.listing_id;
 EXECUTE format('SELECT v.fields FROM %I.demand_version v WHERE v.demand_id=$1 AND v.revision=$2',ns)
  INTO d_fields USING m.demand_id,m.demand_revision;
 j_data=jsonb_build_object(
  'question','经由经纪人撮合，买卖双方已完成确认并开通三方沟通',
  'consult_consent',true,'buyer_confirmed',true,'seller_confirmed',true,
  'conversation_open',true,'opened_at',now(),
  'joint_buyer',true,'joint_seller',true,'match_id',m.id
 );
 EXECUTE format($sql$
  INSERT INTO %1$I.journey(listing_id,demand_id,buyer_id,seller_id,demand_revision,listing_revision,status,test_mode,expires_at,data)
  VALUES($1,$2,$3,$4,$5,$6,'connected',$7,now()+interval '30 days',$8)
  ON CONFLICT(listing_id,demand_id) DO UPDATE SET
   demand_revision=excluded.demand_revision,listing_revision=excluded.listing_revision,
   status='connected',expires_at=greatest(%1$I.journey.expires_at,now()+interval '30 days'),
   data=%1$I.journey.data||excluded.data,revision=%1$I.journey.revision+1,updated_at=now()
  RETURNING id
 $sql$,ns) INTO c_id USING m.listing_id,m.demand_id,m.buyer_id,m.seller_id,
   m.demand_revision,m.listing_revision,(m.room<>'live'),j_data;

 -- Upsert both principal grants for the matching broker.
 EXECUTE format($sql$
  INSERT INTO %1$I.journey_grant(case_id,side,client_id,broker_id,fields,accepted_at,expires_at,ended_at,end_reason)
  VALUES($1,'buyer',$2,$3,$4,now(),now()+interval '30 days',NULL,NULL)
  ON CONFLICT(case_id,side) DO UPDATE SET broker_id=excluded.broker_id,fields=excluded.fields,
   accepted_at=now(),expires_at=now()+interval '30 days',ended_at=NULL,end_reason=NULL
  RETURNING id
 $sql$,ns) INTO b_grant_id USING c_id,m.buyer_id,m.broker_id,jsonb_build_object('city',m.city,'summary',coalesce(d_fields,'{}'::jsonb));

 EXECUTE format($sql$
  INSERT INTO %1$I.journey_grant(case_id,side,client_id,broker_id,fields,accepted_at,expires_at,ended_at,end_reason)
  VALUES($1,'seller',$2,$3,$4,now(),now()+interval '30 days',NULL,NULL)
  ON CONFLICT(case_id,side) DO UPDATE SET broker_id=excluded.broker_id,fields=excluded.fields,
   accepted_at=now(),expires_at=now()+interval '30 days',ended_at=NULL,end_reason=NULL
  RETURNING id
 $sql$,ns) INTO s_grant_id USING c_id,m.seller_id,m.broker_id,jsonb_build_object('city',m.city,'title',coalesce(l_title,'在售房源'));

 EXECUTE format($sql$
  SELECT string_agg(g.id::text||':'||g.accepted_at::text,',' ORDER BY g.id)
  FROM %1$I.journey_grant g WHERE g.case_id=$1 AND g.ended_at IS NULL AND g.expires_at>now()
 $sql$,ns) INTO grants_sig USING c_id;

 EXECUTE format('UPDATE %1$I.journey SET data=data||jsonb_build_object(''joint_grants'',$2) WHERE id=$1',ns)
  USING c_id,grants_sig;

 -- Mirror verified payments into journey_payment for audit consistency.
 EXECUTE format($sql$
  INSERT INTO %1$I.journey_payment(case_id,party_id,side,amount_fen,policy,status,receipt_ref,updated_at)
  VALUES($1,$2,'buyer',$3,'WXPAY-V3','paid',$4,now()),
        ($1,$5,'seller',$6,'WXPAY-V3','paid',$7,now())
  ON CONFLICT(case_id,side) DO UPDATE SET amount_fen=excluded.amount_fen,policy=excluded.policy,
   status='paid',receipt_ref=excluded.receipt_ref,updated_at=now()
 $sql$,ns) USING c_id,m.buyer_id,p_buyer.amount_cents,p_buyer.receipt_ref,m.seller_id,p_seller.amount_cents,p_seller.receipt_ref;

 -- Bind workspace records so all three assistants see the case in snapshots.
 INSERT INTO workspace_record(owner_id,kind,record_id,assistant_id)
  VALUES(m.buyer_owner,'case',c_id,m.buyer_bot),
        (m.seller_owner,'case',c_id,m.seller_bot),
        (m.broker_owner,'case',c_id,m.broker_bot)
  ON CONFLICT DO NOTHING;

 -- Seed initial broker intro message if broker provided a note.
 IF btrim(m.broker_note)<>'' THEN
  EXECUTE format('INSERT INTO %I.journey_message(case_id,actor_id,kind,body) VALUES($1,$2,''broker'',$3)',ns)
   USING c_id,m.broker_id,m.broker_note;
 END IF;

 UPDATE broker_match SET status='open',case_id=c_id,opened_at=now(),updated_at=now() WHERE id=m.id;
 RETURN c_id;
END $fn$;

CREATE FUNCTION soulmate_web.broker_match_call(owner_key text,arg jsonb,request_key uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 act text=arg->>'action';
 person mandate_party;
 ns text; sandbox boolean;
 m broker_match; p match_payment; mt group_meetup;
 listings jsonb; demands jsonb; matches jsonb;
 l_id uuid; l_rev int; d_id uuid; d_rev int; h_id uuid;
 s_bot uuid; s_actor uuid; s_owner text; s_city text; s_consent int;
 b_bot uuid; b_actor uuid; b_owner text; b_city text;
 fee int; sc int; rs jsonb; anote text; bnote text;
 o_id uuid; pay_side text;
 msgs jsonb; meetups jsonb;
 combo text; when_ts timestamptz; plc text; addr text; lat double precision; lng double precision;
 mtitle text; mnote text; dec text;
 need_broker boolean; need_buyer boolean; need_seller boolean;
 ok_all boolean;
BEGIN
 IF jsonb_typeof(arg) IS DISTINCT FROM 'object' OR act IS NULL THEN
  RAISE EXCEPTION '撮合参数无效。';
 END IF;

 -- Internal webhook/verify settlement actions (no assistantId required, verified by WeChat Pay signature).
 IF act IN ('paySettle','payClose','payRefund') THEN
  o_id=(arg->>'orderId')::uuid;
  SELECT * INTO p FROM match_payment WHERE id=o_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '支付订单不存在。'; END IF;
  IF owner_key IS NOT NULL AND owner_key<>'__wxpay_webhook__' AND p.owner_id<>owner_key THEN
   RAISE EXCEPTION '支付订单归属不匹配。';
  END IF;
  SELECT * INTO m FROM broker_match WHERE id=p.match_id FOR UPDATE;
  IF act='payClose' THEN
   IF p.status='pending' THEN
    UPDATE match_payment SET status='closed',updated_at=now() WHERE id=p.id;
   END IF;
   RETURN jsonb_build_object('orderId',p.id,'status',(SELECT status FROM match_payment WHERE id=p.id),'match',match_card(m,p.side));
  ELSIF act='payRefund' THEN
   UPDATE match_payment SET status='refunded',refund_id=coalesce(arg->>'refundId',refund_id),
     refund_cents=coalesce((arg->>'refundCents')::int,amount_cents),updated_at=now()
    WHERE id=p.id AND status IN ('paid','refund_review');
   PERFORM signal(p.owner_id);
   RETURN jsonb_build_object('orderId',p.id,'status','refunded');
  ELSE
   -- paySettle
   IF coalesce((arg->>'cents')::int,0)<>p.amount_cents THEN RAISE EXCEPTION '支付金额不一致。'; END IF;
   IF arg->>'provider'='local_sandbox' AND p.provider<>'local_sandbox' THEN RAISE EXCEPTION '该订单需通过微信支付核销。'; END IF;
   IF p.status='paid' THEN
    IF m.status='invited' THEN PERFORM open_match_group(m); SELECT * INTO m FROM broker_match WHERE id=m.id; END IF;
    RETURN jsonb_build_object('orderId',p.id,'paid',true,'status','paid','match',match_card(m,p.side));
   END IF;
   IF m.status NOT IN ('invited','open') THEN
    UPDATE match_payment SET status='refund_review',receipt_ref=arg->>'receipt',paid_at=now(),updated_at=now() WHERE id=p.id;
    PERFORM signal(p.owner_id);
    RETURN jsonb_build_object('orderId',p.id,'paid',false,'status','refund_review','match',match_card(m,p.side));
   END IF;
   UPDATE match_payment SET status='paid',receipt_ref=arg->>'receipt',
     merchant_id=coalesce(nullif(arg->>'merchant',''),merchant_id),paid_at=now(),updated_at=now()
    WHERE id=p.id;
   IF p.side='buyer' THEN
    UPDATE broker_match SET buyer_decision='agreed',updated_at=now() WHERE id=m.id RETURNING * INTO m;
   ELSE
    UPDATE broker_match SET seller_decision='agreed',updated_at=now() WHERE id=m.id RETURNING * INTO m;
   END IF;
   PERFORM open_match_group(m);
   SELECT * INTO m FROM broker_match WHERE id=m.id;
   PERFORM signal(m.buyer_owner);
   PERFORM signal(m.seller_owner);
   PERFORM signal(m.broker_owner);
   RETURN jsonb_build_object('orderId',p.id,'paid',true,'status','paid','opened',m.status='open','caseId',m.case_id,'match',match_card(m,p.side));
  END IF;
 END IF;

 IF act='orderLookup' THEN
  o_id=(arg->>'orderId')::uuid;
  SELECT * INTO p FROM match_payment WHERE id=o_id;
  IF NOT FOUND OR (owner_key<>'__wxpay_webhook__' AND p.owner_id<>owner_key) THEN
   RAISE EXCEPTION '支付订单不存在。';
  END IF;
  RETURN jsonb_build_object('id',p.id,'matchId',p.match_id,'side',p.side,'ownerId',p.owner_id,
    'amountCents',p.amount_cents,'provider',p.provider,'merchantId',p.merchant_id,'appId',p.app_id,'status',p.status);
 END IF;

 IF owner_key IS NULL OR btrim(owner_key)='' THEN RAISE EXCEPTION '请先登录。'; END IF;
 SELECT * INTO person FROM mandate_party WHERE owner_id=owner_key AND bot=(arg->>'assistantId')::uuid;
 IF NOT FOUND THEN RAISE EXCEPTION '请从本人的知己入口操作。'; END IF;
 sandbox=(person.room<>'live');
 ns=CASE WHEN sandbox THEN 'anjia_workbench' ELSE 'anjia' END;

 IF act='overview' THEN
  IF person.role='broker' THEN
   IF NOT EXISTS(SELECT FROM mandate_broker WHERE bot=person.bot) THEN
    RETURN jsonb_build_object('approved',false,'listings','[]'::jsonb,'demands','[]'::jsonb,'matches','[]'::jsonb);
   END IF;
   SELECT coalesce(jsonb_agg(item ORDER BY changed_at DESC,listing_id),'[]') INTO listings FROM (
    SELECT s.source_id AS listing_id,a.changed_at,
     jsonb_build_object(
      'id',s.source_id,'revision',s.revision,'consentVersion',a.consent_version,
      'title',s.summary->>'title','city',s.city,'area',s.summary->>'area',
      'rooms',s.summary->>'rooms','price',(s.summary->>'price')::numeric,
      'facts',coalesce(l_extra.facts,''),
      'photoCount',coalesce(cardinality(a.photos),0),'videoCount',coalesce(cardinality(a.videos),0),
      'changedAt',a.changed_at
     ) AS item
    FROM mandate_broker b
    JOIN mandate_source s ON s.room=b.room AND s.kind='seller' AND s.city=b.city AND s.owner_id<>b.owner_id
    JOIN seller_access a ON a.assistant_id=s.bot AND a.listing_id=s.source_id AND a.revision=s.revision
     AND a.broker_visible AND a.isolated=sandbox
    JOIN LATERAL (
     SELECT facts FROM anjia.listing WHERE NOT sandbox AND id=s.source_id
     UNION ALL
     SELECT facts FROM anjia_workbench.listing WHERE sandbox AND id=s.source_id
    ) l_extra ON true
    WHERE b.bot=person.bot AND mandate_visibility(b.owner_id,s.source_id)>0
    LIMIT 30
   ) x;

   SELECT coalesce(jsonb_agg(item ORDER BY created_at DESC,demand_id),'[]') INTO demands FROM (
    SELECT h.demand_id,h.created_at,
     jsonb_build_object(
      'handoffId',h.id,'demandId',h.demand_id,'revision',h.revision,'city',h.city,
      'summary',mandate_summary(h.fields),'createdAt',h.created_at
     ) AS item
    FROM mandate_broker b
    JOIN LATERAL (
     SELECT h.id,h.demand_id,h.revision,h.city,v.fields,v.created_at,d.owner_id AS buyer_actor
     FROM anjia.handoff h JOIN anjia.demand d ON d.id=h.demand_id AND d.revision=h.revision
      JOIN anjia.demand_version v ON v.demand_id=d.id AND v.revision=d.revision
     WHERE NOT sandbox AND h.closed_at IS NULL AND h.audience='approved_city_brokers' AND h.city=b.city
     UNION ALL
     SELECT h.id,h.demand_id,h.revision,h.city,v.fields,v.created_at,d.owner_id AS buyer_actor
     FROM anjia_workbench.handoff h JOIN anjia_workbench.demand d ON d.id=h.demand_id AND d.revision=h.revision
      JOIN anjia_workbench.demand_version v ON v.demand_id=d.id AND v.revision=d.revision
     WHERE sandbox AND h.closed_at IS NULL AND h.audience='approved_city_brokers' AND h.city=b.city
      AND review_party(b.owner_id,d.owner_id)
    ) h ON true
    JOIN mandate_source s ON s.room=b.room AND s.kind='buyer' AND s.source_id=h.demand_id AND s.revision=h.revision
     AND s.owner_id<>b.owner_id
    WHERE b.bot=person.bot
    LIMIT 30
   ) y;

   SELECT coalesce(jsonb_agg(match_card(bm,'broker') ORDER BY bm.updated_at DESC,bm.id),'[]') INTO matches
    FROM broker_match bm WHERE bm.room=person.room AND bm.broker_bot=person.bot;
   RETURN jsonb_build_object('approved',true,'listings',listings,'demands',demands,'matches',matches);
  ELSE
   SELECT coalesce(jsonb_agg(match_card(bm,person.role) ORDER BY bm.updated_at DESC,bm.id),'[]') INTO matches
    FROM broker_match bm WHERE bm.room=person.room
     AND ((person.role='buyer' AND bm.buyer_bot=person.bot) OR (person.role='seller' AND bm.seller_bot=person.bot));
   RETURN jsonb_build_object('matches',matches);
  END IF;
 END IF;

 IF act='invite' THEN
  IF person.role<>'broker' OR NOT EXISTS(SELECT FROM mandate_broker WHERE bot=person.bot) THEN
   RAISE EXCEPTION '仅审核通过的同城经纪人可发起撮合。';
  END IF;
  l_id=(arg->>'listingId')::uuid; l_rev=(arg->>'listingRevision')::int;
  d_id=(arg->>'demandId')::uuid; d_rev=(arg->>'demandRevision')::int;
  fee=coalesce((arg->>'feeCents')::int,990);
  sc=least(100,greatest(0,coalesce((arg->>'score')::int,75)));
  rs=CASE WHEN jsonb_typeof(arg->'reasons')='array' THEN arg->'reasons' ELSE '[]'::jsonb END;
  anote=left(btrim(coalesce(arg->>'agentNote','')),240);
  bnote=left(btrim(coalesce(arg->>'brokerNote','')),300);
  IF fee NOT BETWEEN 1 AND 1000000 THEN RAISE EXCEPTION '入群服务费配置无效。'; END IF;
  IF seller_contact(bnote) OR seller_contact(anote) THEN RAISE EXCEPTION '撮合说明中请勿包含联系方式或链接。'; END IF;

  SELECT s.bot,p2.actor,s.owner_id,s.city,mandate_visibility(person.owner_id,s.source_id)
   INTO s_bot,s_actor,s_owner,s_city,s_consent
   FROM mandate_source s JOIN mandate_party p2 ON p2.bot=s.bot AND p2.room=s.room
   WHERE s.room=person.room AND s.kind='seller' AND s.source_id=l_id AND s.revision=l_rev AND s.owner_id<>person.owner_id;
  IF s_bot IS NULL OR coalesce(s_consent,0)<=0 THEN RAISE EXCEPTION '该房源未向同城经纪人开放或已变更。'; END IF;

  SELECT s.bot,p2.actor,s.owner_id,s.city INTO b_bot,b_actor,b_owner,b_city
   FROM mandate_source s JOIN mandate_party p2 ON p2.bot=s.bot AND p2.room=s.room
   WHERE s.room=person.room AND s.kind='buyer' AND s.source_id=d_id AND s.revision=d_rev AND s.owner_id<>person.owner_id;
  IF b_bot IS NULL THEN RAISE EXCEPTION '买家需求已变化或不可见。'; END IF;
  IF b_owner=s_owner THEN RAISE EXCEPTION '买家和卖家不能为同一账号。'; END IF;
  IF NOT EXISTS(SELECT FROM mandate_broker WHERE bot=person.bot AND city=s_city AND city=b_city) THEN
   RAISE EXCEPTION '仅可撮合同城买家与卖家。';
  END IF;

  IF sandbox THEN
   SELECT h.id INTO h_id FROM anjia_workbench.handoff h
    WHERE h.demand_id=d_id AND h.revision=d_rev AND h.closed_at IS NULL AND h.audience='approved_city_brokers' LIMIT 1;
  ELSE
   SELECT h.id INTO h_id FROM anjia.handoff h
    WHERE h.demand_id=d_id AND h.revision=d_rev AND h.closed_at IS NULL AND h.audience='approved_city_brokers' LIMIT 1;
  END IF;
  IF h_id IS NULL THEN RAISE EXCEPTION '买家尚未向同城经纪人共享当前版本需求。'; END IF;

  SELECT * INTO m FROM broker_match
   WHERE room=person.room AND broker_bot=person.bot AND listing_id=l_id AND demand_id=d_id AND status IN ('invited','open')
   FOR UPDATE;
  IF FOUND THEN
   RETURN jsonb_build_object('match',match_card(m,'broker'),'reused',true);
  END IF;

  INSERT INTO broker_match(
   room,broker_bot,broker_id,broker_owner,buyer_bot,buyer_id,buyer_owner,seller_bot,seller_id,seller_owner,
   listing_id,listing_revision,consent_version,demand_id,demand_revision,handoff_id,
   city,score,reasons,agent_note,broker_note,fee_cents
  ) VALUES (
   person.room,person.bot,person.actor,person.owner_id,b_bot,b_actor,b_owner,s_bot,s_actor,s_owner,
   l_id,l_rev,s_consent,d_id,d_rev,h_id,
   s_city,sc,rs,anote,bnote,fee
  ) RETURNING * INTO m;

  PERFORM signal(m.buyer_owner);
  PERFORM signal(m.seller_owner);
  PERFORM signal(m.broker_owner);
  RETURN jsonb_build_object('match',match_card(m,'broker'),'reused',false);
 END IF;

 IF act='decline' THEN
  SELECT * INTO m FROM broker_match WHERE id=(arg->>'matchId')::uuid AND room=person.room FOR UPDATE;
  IF NOT FOUND OR (person.role='buyer' AND m.buyer_bot<>person.bot) OR (person.role='seller' AND m.seller_bot<>person.bot)
     OR person.role NOT IN ('buyer','seller') THEN
   RAISE EXCEPTION '未找到对应的撮合邀请。';
  END IF;
  IF m.status NOT IN ('invited','declined') THEN RAISE EXCEPTION '当前状态无法婉拒。'; END IF;
  IF person.role='buyer' THEN
   IF m.buyer_decision='agreed' THEN RAISE EXCEPTION '你已同意并付款，无需婉拒。'; END IF;
   UPDATE broker_match SET buyer_decision='declined',status='declined',updated_at=now() WHERE id=m.id RETURNING * INTO m;
  ELSE
   IF m.seller_decision='agreed' THEN RAISE EXCEPTION '你已同意并付款，无需婉拒。'; END IF;
   UPDATE broker_match SET seller_decision='declined',status='declined',updated_at=now() WHERE id=m.id RETURNING * INTO m;
  END IF;
  -- If the other party already paid, queue them for refund review.
  UPDATE match_payment SET status='refund_review',updated_at=now() WHERE match_id=m.id AND status='paid';
  UPDATE match_payment SET status='closed',updated_at=now() WHERE match_id=m.id AND status='pending';
  PERFORM signal(m.buyer_owner);
  PERFORM signal(m.seller_owner);
  PERFORM signal(m.broker_owner);
  RETURN jsonb_build_object('match',match_card(m,person.role));
 END IF;

 IF act='payOrder' THEN
  SELECT * INTO m FROM broker_match WHERE id=(arg->>'matchId')::uuid AND room=person.room FOR UPDATE;
  IF NOT FOUND OR (person.role='buyer' AND m.buyer_bot<>person.bot) OR (person.role='seller' AND m.seller_bot<>person.bot)
     OR person.role NOT IN ('buyer','seller') THEN
   RAISE EXCEPTION '未找到对应的撮合邀请。';
  END IF;
  IF m.status NOT IN ('invited','open') THEN RAISE EXCEPTION '该撮合邀请已结束，无法付款。'; END IF;
  pay_side=person.role;
  SELECT * INTO p FROM match_payment WHERE match_id=m.id AND side=pay_side AND status IN ('pending','paid') FOR UPDATE;
  IF FOUND THEN
   RETURN jsonb_build_object('orderId',p.id,'amountCents',p.amount_cents,'status',p.status,
     'paid',p.status='paid','provider',p.provider,'merchantId',p.merchant_id,'appId',p.app_id,'match',match_card(m,pay_side));
  END IF;
  o_id=coalesce((arg->>'orderId')::uuid,gen_random_uuid());
  INSERT INTO match_payment(id,match_id,room,side,owner_id,assistant_id,amount_cents,provider,merchant_id,app_id,status)
   VALUES(o_id,m.id,m.room,pay_side,owner_key,person.bot,m.fee_cents,
     coalesce(nullif(arg->>'provider',''),'wechat_jsapi'),
     coalesce(arg->>'merchant',''),coalesce(arg->>'appId',''),'pending')
   RETURNING * INTO p;
  RETURN jsonb_build_object('orderId',p.id,'amountCents',p.amount_cents,'status',p.status,
    'paid',false,'provider',p.provider,'merchantId',p.merchant_id,'appId',p.app_id,'match',match_card(m,pay_side));
 END IF;

 IF act IN ('groupState','sendMessage','createMeetup','replyMeetup') THEN
  SELECT * INTO m FROM broker_match WHERE id=(arg->>'matchId')::uuid AND room=person.room FOR UPDATE;
  IF NOT FOUND OR m.status<>'open' OR m.case_id IS NULL THEN
   RAISE EXCEPTION '三方群聊尚未开通。';
  END IF;
  IF (person.role='buyer' AND m.buyer_bot<>person.bot)
     OR (person.role='seller' AND m.seller_bot<>person.bot)
     OR (person.role='broker' AND m.broker_bot<>person.bot) THEN
   RAISE EXCEPTION '无权访问该三方群聊。';
  END IF;

  IF act='sendMessage' THEN
   bnote=btrim(coalesce(arg->>'text',''));
   IF length(bnote) NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION '请输入 1 至 1000 字的消息内容。'; END IF;
   EXECUTE format('INSERT INTO %I.journey_message(case_id,actor_id,kind,body) VALUES($1,$2,$3,$4)',ns)
    USING m.case_id,person.actor,person.role,bnote;
   UPDATE broker_match SET updated_at=now() WHERE id=m.id;
   PERFORM signal(m.buyer_owner);
   PERFORM signal(m.seller_owner);
   PERFORM signal(m.broker_owner);
  ELSIF act='createMeetup' THEN
   combo=coalesce(arg->>'combination','all_three');
   IF combo NOT IN ('all_three','broker_buyer','broker_seller','buyer_seller') THEN
    RAISE EXCEPTION '请选择有效的见面组合。';
   END IF;
   IF (combo='broker_buyer' AND person.role='seller') OR (combo='broker_seller' AND person.role='buyer')
      OR (combo='buyer_seller' AND person.role='broker') THEN
    RAISE EXCEPTION '当前身份不在所选见面组合中。';
   END IF;
   when_ts=(arg->>'scheduledAt')::timestamptz;
   IF when_ts IS NULL OR when_ts<=clock_timestamp() THEN RAISE EXCEPTION '请选择未来的见面时间。'; END IF;
   plc=btrim(coalesce(arg->>'place',''));
   addr=btrim(coalesce(arg->>'address',''));
   mtitle=btrim(coalesce(arg->>'title',''));
   mnote=btrim(coalesce(arg->>'note',''));
   IF length(plc) NOT BETWEEN 1 AND 80 OR length(addr)>160 OR length(mtitle)>60 OR length(mnote)>240 THEN
    RAISE EXCEPTION '请核对见面地点和备注长度。';
   END IF;
   IF mtitle='' THEN
    mtitle=CASE combo WHEN 'all_three' THEN '三方实地看房' WHEN 'broker_buyer' THEN '经纪人与买家见面'
      WHEN 'broker_seller' THEN '经纪人与卖家见面' ELSE '买卖双方看房' END;
   END IF;
   lat=CASE WHEN arg ? 'latitude' AND arg->>'latitude'<>'' THEN (arg->>'latitude')::double precision END;
   lng=CASE WHEN arg ? 'longitude' AND arg->>'longitude'<>'' THEN (arg->>'longitude')::double precision END;
   IF (lat IS NOT NULL AND (lat<-90 OR lat>90)) OR (lng IS NOT NULL AND (lng<-180 OR lng>180)) THEN
    RAISE EXCEPTION '地图坐标无效。';
   END IF;
   INSERT INTO group_meetup(
    match_id,case_id,room,combination,title,scheduled_at,place,address,latitude,longitude,note,
    proposed_by,broker_confirmed,buyer_confirmed,seller_confirmed,status
   ) VALUES (
    m.id,m.case_id,m.room,combo,mtitle,when_ts,plc,addr,lat,lng,mnote,
    person.role,(person.role='broker'),(person.role='buyer'),(person.role='seller'),'proposed'
   ) RETURNING * INTO mt;
   EXECUTE format('INSERT INTO %I.journey_message(case_id,actor_id,kind,body) VALUES($1,$2,$3,$4)',ns)
    USING m.case_id,person.actor,'meetup_notice',
      format('发起了见面确认「%s」 · %s · %s',mt.title,to_char(mt.scheduled_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI'),mt.place);
   UPDATE broker_match SET updated_at=now() WHERE id=m.id;
   PERFORM signal(m.buyer_owner);
   PERFORM signal(m.seller_owner);
   PERFORM signal(m.broker_owner);
  ELSIF act='replyMeetup' THEN
   SELECT * INTO mt FROM group_meetup WHERE id=(arg->>'meetupId')::uuid AND match_id=m.id FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION '见面确认单不存在。'; END IF;
   IF arg ? 'revision' AND (arg->>'revision')::int<>mt.revision THEN RAISE EXCEPTION '见面单已更新，请重新查看。'; END IF;
   need_broker=mt.combination IN ('all_three','broker_buyer','broker_seller');
   need_buyer=mt.combination IN ('all_three','broker_buyer','buyer_seller');
   need_seller=mt.combination IN ('all_three','broker_seller','buyer_seller');
   IF (person.role='broker' AND NOT need_broker)
      OR (person.role='buyer' AND NOT need_buyer)
      OR (person.role='seller' AND NOT need_seller) THEN
    RAISE EXCEPTION '你不在本次见面组合内。';
   END IF;
   dec=arg->>'decision';
   IF dec NOT IN ('confirm','counter','decline','cancel') THEN RAISE EXCEPTION '请选择有效的回复操作。'; END IF;
   IF mt.status='canceled' THEN RAISE EXCEPTION '该见面单已取消。'; END IF;
   IF mt.status='declined' THEN
    -- Allow the other principal to also record a decline so "both declined" is represented cleanly.
    IF dec<>'decline' OR mt.ended_by=person.role OR mt.ended_by='both' THEN
     RAISE EXCEPTION '该见面单已婉拒结束。';
    END IF;
    mt.ended_by='both';
    UPDATE group_meetup SET ended_by=mt.ended_by,revision=mt.revision+1,updated_at=now() WHERE id=mt.id;
    EXECUTE format('INSERT INTO %I.journey_message(case_id,actor_id,kind,body) VALUES($1,$2,$3,$4)',ns)
     USING m.case_id,person.actor,'meetup_notice',format('也婉拒了见面「%s」，双方均不同意',mt.title);
    UPDATE broker_match SET updated_at=now() WHERE id=m.id;
    PERFORM signal(m.buyer_owner);
    PERFORM signal(m.seller_owner);
    PERFORM signal(m.broker_owner);
   ELSE
   -- Brokers cannot confirm on behalf of buyer or seller; broker only toggles broker_confirmed.
   IF dec='confirm' THEN
    IF mt.scheduled_at<=clock_timestamp() THEN RAISE EXCEPTION '约定时间已过，请改期或重新发起。'; END IF;
    IF person.role='broker' THEN mt.broker_confirmed=true;
    ELSIF person.role='buyer' THEN mt.buyer_confirmed=true;
    ELSE mt.seller_confirmed=true; END IF;
    ok_all=(NOT need_buyer OR mt.buyer_confirmed)
       AND (NOT need_seller OR mt.seller_confirmed)
       AND (NOT need_broker OR mt.broker_confirmed OR mt.combination='all_three');
    mt.status=CASE WHEN ok_all THEN 'confirmed' ELSE mt.status END;
   ELSIF dec='counter' THEN
    when_ts=(arg->>'scheduledAt')::timestamptz;
    IF when_ts IS NULL OR when_ts<=clock_timestamp() THEN RAISE EXCEPTION '请选择未来的改期时间。'; END IF;
    mt.scheduled_at=when_ts;
    IF btrim(coalesce(arg->>'place',''))<>'' THEN mt.place=left(btrim(arg->>'place'),80); END IF;
    IF arg ? 'address' THEN mt.address=left(btrim(coalesce(arg->>'address','')),160); END IF;
    IF arg ? 'latitude' AND arg->>'latitude'<>'' THEN mt.latitude=(arg->>'latitude')::double precision; END IF;
    IF arg ? 'longitude' AND arg->>'longitude'<>'' THEN mt.longitude=(arg->>'longitude')::double precision; END IF;
    mt.proposed_by=person.role;
    mt.broker_confirmed=(person.role='broker');
    mt.buyer_confirmed=(person.role='buyer');
    mt.seller_confirmed=(person.role='seller');
    mt.status='countered';
   ELSE
    mt.status=CASE WHEN dec='decline' THEN 'declined' ELSE 'canceled' END;
    mt.ended_by=person.role;
   END IF;
   UPDATE group_meetup SET scheduled_at=mt.scheduled_at,place=mt.place,address=mt.address,
     latitude=mt.latitude,longitude=mt.longitude,proposed_by=mt.proposed_by,
     broker_confirmed=mt.broker_confirmed,buyer_confirmed=mt.buyer_confirmed,seller_confirmed=mt.seller_confirmed,
     status=mt.status,ended_by=mt.ended_by,revision=mt.revision+1,updated_at=now()
    WHERE id=mt.id;
   EXECUTE format('INSERT INTO %I.journey_message(case_id,actor_id,kind,body) VALUES($1,$2,$3,$4)',ns)
    USING m.case_id,person.actor,'meetup_notice',
      CASE dec WHEN 'confirm' THEN format('已确认见面「%s」',mt.title)
        WHEN 'counter' THEN format('调整了见面「%s」时间至 %s',mt.title,to_char(mt.scheduled_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI'))
        WHEN 'decline' THEN format('婉拒了见面「%s」',mt.title)
        ELSE format('取消了见面「%s」',mt.title) END;
   UPDATE broker_match SET updated_at=now() WHERE id=m.id;
   PERFORM signal(m.buyer_owner);
   PERFORM signal(m.seller_owner);
   PERFORM signal(m.broker_owner);
   END IF;
  END IF;

  EXECUTE format($sql$
   SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id',jm.id,'body',jm.body,'kind',jm.kind,'createdAt',jm.created_at,
    'senderRole',CASE jm.actor_id WHEN $2 THEN 'buyer' WHEN $3 THEN 'seller' ELSE 'broker' END
   ) ORDER BY jm.created_at,jm.id),'[]')
   FROM %1$I.journey_message jm WHERE jm.case_id=$1
  $sql$,ns) INTO msgs USING m.case_id,m.buyer_id,m.seller_id;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
   'id',g.id,'revision',g.revision,'combination',g.combination,'title',g.title,
   'scheduledAt',g.scheduled_at,'place',g.place,'address',g.address,
   'latitude',g.latitude,'longitude',g.longitude,'note',g.note,
   'proposedBy',g.proposed_by,'brokerConfirmed',g.broker_confirmed,
   'buyerConfirmed',g.buyer_confirmed,'sellerConfirmed',g.seller_confirmed,
   'status',g.status,'endedBy',g.ended_by,'createdAt',g.created_at
  ) ORDER BY g.created_at DESC,g.id),'[]') INTO meetups
   FROM group_meetup g WHERE g.match_id=m.id;

  RETURN jsonb_build_object('match',match_card(m,person.role),'messages',msgs,'meetups',meetups);
 END IF;

 RAISE EXCEPTION '未知撮合操作。';
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
 RAISE EXCEPTION '撮合参数格式无效。';
END $fn$;

ALTER FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) RENAME TO soulmate_web_call_before_broker_match;
CREATE FUNCTION public.soulmate_web_call(owner_key text,op text,arg jsonb DEFAULT '{}',request_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,soulmate_web AS $fn$
BEGIN
 IF op='brokerMatch' THEN RETURN broker_match_call(owner_key,arg,request_key); END IF;
 RETURN public.soulmate_web_call_before_broker_match(owner_key,op,arg,request_key);
EXCEPTION WHEN SQLSTATE 'P0001' THEN RETURN jsonb_build_object('_soulmate_error',SQLERRM);
END $fn$;

REVOKE ALL ON FUNCTION
 soulmate_web.scoped_business_before_match_pay(text,uuid,text,text,jsonb,uuid),
 soulmate_web.scoped_business(text,uuid,text,text,jsonb,uuid),
 soulmate_web.seller_market_before_match_pay(text,jsonb,uuid),
 soulmate_web.seller_market(text,jsonb,uuid),
 soulmate_web.match_card(soulmate_web.broker_match,text),
 soulmate_web.open_match_group(soulmate_web.broker_match),
 soulmate_web.broker_match_call(text,jsonb,uuid),
 public.soulmate_web_call_before_broker_match(text,text,jsonb,uuid),
 public.soulmate_web_call(text,text,jsonb,uuid)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) TO service_role;
COMMIT;
