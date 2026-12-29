-- 079_true_self_space_and_open_domains.sql
-- Add True Self Space (真我空间) personal offer/need shelf and L2 cross-user
-- matching + real-name direct rooms for open domains (play, work, friends, food).

BEGIN;

CREATE TABLE IF NOT EXISTS soulmate_web.space_item (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 room text NOT NULL DEFAULT 'live' CHECK (room IN ('live', 'workbench')),
 owner_id text NOT NULL REFERENCES soulmate_web.account,
 domain text NOT NULL CHECK (domain IN ('play', 'work', 'friends', 'food', 'anjia')),
 kind text NOT NULL CHECK (kind IN ('offer', 'need')),
 title text NOT NULL,
 summary text NOT NULL DEFAULT '',
 city text NOT NULL DEFAULT '',
 tags jsonb NOT NULL DEFAULT '[]'::jsonb,
 visibility text NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'published')),
 status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'archived')),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS space_item_owner_idx
  ON soulmate_web.space_item (owner_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS space_item_match_idx
  ON soulmate_web.space_item (room, domain, kind, visibility, status);

CREATE TABLE IF NOT EXISTS soulmate_web.space_chat_message (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 owner_id text NOT NULL REFERENCES soulmate_web.account,
 domain text NOT NULL CHECK (domain IN ('play', 'work', 'friends', 'food')),
 kind text NOT NULL CHECK (kind IN ('user', 'assistant')),
 body text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS space_chat_owner_domain_idx
  ON soulmate_web.space_chat_message (owner_id, domain, created_at ASC);

CREATE TABLE IF NOT EXISTS soulmate_web.space_room (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 room text NOT NULL DEFAULT 'live' CHECK (room IN ('live', 'workbench')),
 domain text NOT NULL CHECK (domain IN ('play', 'work', 'friends', 'food')),
 item_a uuid NOT NULL REFERENCES soulmate_web.space_item(id),
 item_b uuid NOT NULL REFERENCES soulmate_web.space_item(id),
 owner_a text NOT NULL REFERENCES soulmate_web.account,
 owner_b text NOT NULL REFERENCES soulmate_web.account,
 status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (item_a, item_b)
);

CREATE INDEX IF NOT EXISTS space_room_owners_idx
  ON soulmate_web.space_room (owner_a, owner_b, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS soulmate_web.space_room_message (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 room_id uuid NOT NULL REFERENCES soulmate_web.space_room(id),
 sender_owner text NOT NULL REFERENCES soulmate_web.account,
 body text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS space_room_message_idx
  ON soulmate_web.space_room_message (room_id, created_at ASC);

REVOKE ALL ON soulmate_web.space_item, soulmate_web.space_chat_message,
  soulmate_web.space_room, soulmate_web.space_room_message
  FROM PUBLIC, anon, authenticated, service_role;

-- Allow overviewApply to return kind='space' for routing into the 4 open domains.
DO $patch_overview$
DECLARE
 body text;
 patched text;
BEGIN
 IF to_regprocedure('soulmate_web.overview_call(text,text,jsonb,uuid)') IS NOT NULL THEN
  body := pg_get_functiondef('soulmate_web.overview_call(text,text,jsonb,uuid)'::regprocedure);
  patched := replace(
   body,
   'ELSIF d->>''kind'' IN (''permission'',''summary'',''choice'',''notice'',''chat'') THEN',
   'ELSIF d->>''kind'' IN (''permission'',''summary'',''choice'',''notice'',''chat'',''space'') THEN'
  );
  IF patched <> body THEN
   EXECUTE patched;
  END IF;
 END IF;
END $patch_overview$;

-- Extend identity_requirement for space operations:
--   - publishing a space_item requires charter
--   - connecting / messaging across users in space_room requires real_name (eID)
CREATE OR REPLACE FUNCTION soulmate_web.identity_requirement(owner_key text, op text, arg jsonb)
RETURNS text LANGUAGE plpgsql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE payload jsonb=CASE WHEN op='commitProposal' THEN arg->'business' ELSE arg END;
 act text=payload->>'action';
BEGIN
 IF op='space' THEN
  IF act IN ('connect','sendMessage') THEN RETURN 'real_name'; END IF;
  IF act IN ('upsertItem','setVisibility') AND coalesce(arg->>'visibility','')='published' THEN
   RETURN 'charter';
  END IF;
  RETURN NULL;
 ELSIF op IN ('business','businessRead','commitProposal') THEN
  IF act IN ('confirm','accept','delegate','connectConfirm','brokerConnect',
     'brokerConfirm','payRequest','brokerPayRequest','open') OR
     (act='handling' AND payload#>>'{input,data,mode}'='broker') THEN RETURN 'real_name'; END IF;
  IF act IN ('publish','draftSubmit','applyBroker','ask','answer',
      'offer','brokerUpdate','humanAnswer','message','brokerMessage','book','serviceReply','serviceProgress',
      'bookingReply','bookingAccept','visit','terms','termsConfirm','handling','serviceAck','evidence',
      'resultConfirm','sold','jointConsent','resume','listingChange','reconfirm','intent','draftClaim')
     OR (act='draftCreate' AND payload#>>'{input,data,source}'='broker') THEN RETURN 'charter'; END IF;
 ELSIF op='mandates' AND act IN ('grant','confirm','respond') OR
    op='directConnect' AND (act IN ('requestFromBuyer','pitchFromSeller','payOrder','consentWithPlan')
      OR (act='toggleSellerShare' AND arg->'sellerVisible'='true')) OR
    op='brokerMatch' AND act IN ('payOrder','consentWithPlan') OR
    op='billing' AND act IN ('consentWithPlan','acceptIntent') OR
    op='newHome' AND act IN ('inquire','consent','transfer') OR
    op='mandates' AND (act IN ('renewExclusive','confirmExclusive') OR
     (act='recommendations' AND arg->'enabled'='true')) OR
    op='sellerMarket' AND act='visibility' AND arg->'brokerVisible'='true' THEN
  RETURN 'real_name';
 ELSIF op IN ('submitPropertyInquiry','creditFeedback','communityVote','juryVote','cancelCommitment')
    OR op='brokerIntake' AND act='submit'
    OR op='sellerMarket' AND act='deed'
    OR op='mandates' AND act IN ('prepare','post','accept')
    OR op IN ('brokerMatch','directConnect') AND act IN
       ('invite','sendMessage','createMeetup','replyMeetup','viewingFeedback','decline')
    OR op='billing' AND (act IN ('subscribeOrder','reportDeal','commissionOrder') OR
       (act='confirmDeal' AND coalesce(arg->>'decision','') NOT IN ('dispute','payment_dispute')))
    OR op='newHome' AND act IN ('receive','verify','submit','ack','schedule','arrive','show','finish') THEN
  RETURN 'charter';
 END IF;
 RETURN NULL;
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.space_room_name(owner_key text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,soulmate_web AS $$
 SELECT CASE WHEN EXISTS(SELECT FROM soulmate_web.review_member WHERE owner_id = owner_key)
   THEN 'workbench' ELSE 'live' END
$$;

CREATE OR REPLACE FUNCTION soulmate_web.space_call(owner_key text, arg jsonb, request_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 act text := coalesce(arg->>'action', '');
 space_env text;
 dom text;
 item_row soulmate_web.space_item;
 my_item soulmate_web.space_item;
 peer_item soulmate_web.space_item;
 rm soulmate_web.space_room;
 a_id uuid;
 b_id uuid;
 a_owner text;
 b_owner text;
 items_json jsonb;
 matches_json jsonb;
 rooms_json jsonb;
 chat_json jsonb;
 msgs_json jsonb;
 v_title text;
 v_summary text;
 v_city text;
 v_kind text;
 v_vis text;
 v_status text;
 v_tags jsonb;
 v_body text;
BEGIN
 IF owner_key IS NULL OR btrim(owner_key) = '' THEN
  RAISE EXCEPTION '请先登录。';
 END IF;
 INSERT INTO soulmate_web.account(owner_id) VALUES(owner_key) ON CONFLICT DO NOTHING;
 space_env := soulmate_web.space_room_name(owner_key);

 IF act = 'list' THEN
  dom := nullif(btrim(coalesce(arg->>'domain', '')), '');
  IF dom IS NOT NULL AND dom NOT IN ('play', 'work', 'friends', 'food', 'anjia') THEN
   RAISE EXCEPTION '领域参数无效。';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', i.id,
    'domain', i.domain,
    'kind', i.kind,
    'title', i.title,
    'summary', i.summary,
    'city', i.city,
    'tags', i.tags,
    'visibility', i.visibility,
    'status', i.status,
    'updatedAt', i.updated_at
  ) ORDER BY i.updated_at DESC), '[]'::jsonb)
  INTO items_json
  FROM soulmate_web.space_item i
  WHERE i.owner_id = owner_key AND i.room = space_env AND i.status <> 'archived'
    AND (dom IS NULL OR i.domain = dom);

  SELECT coalesce(jsonb_agg(m ORDER BY (m->>'score')::int DESC, m->>'updatedAt' DESC), '[]'::jsonb)
  INTO matches_json
  FROM (
    SELECT jsonb_build_object(
      'myItemId', mine.id,
      'myTitle', mine.title,
      'myKind', mine.kind,
      'peerItemId', peer.id,
      'peerTitle', peer.title,
      'peerSummary', peer.summary,
      'peerCity', peer.city,
      'peerTags', peer.tags,
      'peerKind', peer.kind,
      'domain', peer.domain,
      'updatedAt', peer.updated_at,
      'roomId', existing_rm.id,
      'roomStatus', existing_rm.status,
      'score',
        60
        + CASE WHEN mine.city <> '' AND peer.city <> '' AND (mine.city = peer.city OR strpos(peer.city, mine.city) > 0 OR strpos(mine.city, peer.city) > 0) THEN 25 ELSE 0 END
        + CASE WHEN EXISTS(
            SELECT 1 FROM jsonb_array_elements_text(mine.tags) mt
            JOIN jsonb_array_elements_text(peer.tags) pt ON lower(mt) = lower(pt)
          ) THEN 15 ELSE 0 END,
      'reason',
        concat_ws(' · ',
          CASE WHEN mine.kind = 'need' THEN '对方可提供互补服务/资源' ELSE '对方有对应需求' END,
          CASE WHEN mine.city <> '' AND peer.city <> '' AND (mine.city = peer.city OR strpos(peer.city, mine.city) > 0 OR strpos(mine.city, peer.city) > 0) THEN '同城（' || peer.city || '）' ELSE nullif(peer.city, '') END
        )
    ) AS m
    FROM soulmate_web.space_item mine
    JOIN soulmate_web.space_item peer
      ON peer.room = mine.room
     AND peer.domain = mine.domain
     AND peer.owner_id <> mine.owner_id
     AND peer.kind <> mine.kind
     AND peer.visibility = 'published'
     AND peer.status = 'active'
    LEFT JOIN soulmate_web.space_room existing_rm
      ON existing_rm.room = mine.room
     AND ((existing_rm.item_a = mine.id AND existing_rm.item_b = peer.id)
       OR (existing_rm.item_a = peer.id AND existing_rm.item_b = mine.id))
    WHERE mine.owner_id = owner_key
      AND mine.room = space_env
      AND mine.visibility = 'published'
      AND mine.status = 'active'
      AND (dom IS NULL OR mine.domain = dom)
    LIMIT 30
  ) sub;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', r.id,
    'domain', r.domain,
    'status', r.status,
    'myTitle', CASE WHEN r.owner_a = owner_key THEN ia.title ELSE ib.title END,
    'peerTitle', CASE WHEN r.owner_a = owner_key THEN ib.title ELSE ia.title END,
    'peerSummary', CASE WHEN r.owner_a = owner_key THEN ib.summary ELSE ia.summary END,
    'peerCity', CASE WHEN r.owner_a = owner_key THEN ib.city ELSE ia.city END,
    'lastMessage', (SELECT msg.body FROM soulmate_web.space_room_message msg WHERE msg.room_id = r.id ORDER BY msg.created_at DESC LIMIT 1),
    'messageCount', (SELECT count(*) FROM soulmate_web.space_room_message msg WHERE msg.room_id = r.id),
    'updatedAt', r.updated_at
  ) ORDER BY r.updated_at DESC), '[]'::jsonb)
  INTO rooms_json
  FROM soulmate_web.space_room r
  JOIN soulmate_web.space_item ia ON ia.id = r.item_a
  JOIN soulmate_web.space_item ib ON ib.id = r.item_b
  WHERE r.room = space_env
    AND (r.owner_a = owner_key OR r.owner_b = owner_key)
    AND (dom IS NULL OR r.domain = dom);

  IF dom IS NOT NULL AND dom IN ('play', 'work', 'friends', 'food') THEN
   SELECT coalesce(jsonb_agg(jsonb_build_object(
     'id', c.id, 'kind', c.kind, 'body', c.body, 'createdAt', c.created_at
   ) ORDER BY c.created_at ASC), '[]'::jsonb)
   INTO chat_json
   FROM (
     SELECT * FROM soulmate_web.space_chat_message
     WHERE owner_id = owner_key AND domain = dom
     ORDER BY created_at DESC LIMIT 40
   ) c;
  ELSE
   chat_json := '[]'::jsonb;
  END IF;

  RETURN jsonb_build_object(
   'items', items_json,
   'matches', matches_json,
   'rooms', rooms_json,
   'messages', chat_json
  );
 END IF;

 IF act = 'upsertItem' THEN
  dom := btrim(coalesce(arg->>'domain', ''));
  v_kind := btrim(coalesce(arg->>'kind', ''));
  v_title := btrim(coalesce(arg->>'title', ''));
  v_summary := btrim(coalesce(arg->>'summary', ''));
  v_city := btrim(coalesce(arg->>'city', ''));
  v_vis := coalesce(nullif(btrim(coalesce(arg->>'visibility', '')), ''), 'private');
  v_tags := CASE WHEN jsonb_typeof(arg->'tags') = 'array' THEN arg->'tags' ELSE '[]'::jsonb END;
  IF dom NOT IN ('play', 'work', 'friends', 'food', 'anjia') THEN RAISE EXCEPTION '请选择有效领域。'; END IF;
  IF v_kind NOT IN ('offer', 'need') THEN RAISE EXCEPTION '请选择供给或需求类型。'; END IF;
  IF length(v_title) < 1 OR length(v_title) > 80 THEN RAISE EXCEPTION '请填写 1 至 80 字的标题。'; END IF;
  IF length(v_summary) > 600 THEN RAISE EXCEPTION '补充说明不能超过 600 字。'; END IF;
  IF length(v_city) > 30 THEN RAISE EXCEPTION '城市名称过长。'; END IF;
  IF v_vis NOT IN ('private', 'published') THEN RAISE EXCEPTION '可见范围无效。'; END IF;

  IF nullif(btrim(coalesce(arg->>'id', '')), '') IS NOT NULL THEN
   UPDATE soulmate_web.space_item
      SET domain = dom, kind = v_kind, title = v_title, summary = v_summary,
          city = v_city, tags = v_tags, visibility = v_vis, status = 'active', updated_at = now()
    WHERE id = (arg->>'id')::uuid AND owner_id = owner_key AND room = space_env
    RETURNING * INTO item_row;
   IF NOT FOUND THEN RAISE EXCEPTION '未找到该条真我空间记录。'; END IF;
  ELSE
   INSERT INTO soulmate_web.space_item(room, owner_id, domain, kind, title, summary, city, tags, visibility)
   VALUES(space_env, owner_key, dom, v_kind, v_title, v_summary, v_city, v_tags, v_vis)
   RETURNING * INTO item_row;
  END IF;
  PERFORM soulmate_web.signal(owner_key);
  RETURN jsonb_build_object('item', jsonb_build_object(
    'id', item_row.id, 'domain', item_row.domain, 'kind', item_row.kind,
    'title', item_row.title, 'summary', item_row.summary, 'city', item_row.city,
    'tags', item_row.tags, 'visibility', item_row.visibility, 'status', item_row.status,
    'updatedAt', item_row.updated_at
  ));
 END IF;

 IF act = 'setVisibility' THEN
  v_vis := btrim(coalesce(arg->>'visibility', ''));
  v_status := coalesce(nullif(btrim(coalesce(arg->>'status', '')), ''), 'active');
  IF v_vis NOT IN ('private', 'published') OR v_status NOT IN ('active', 'paused', 'archived') THEN
   RAISE EXCEPTION '状态参数无效。';
  END IF;
  UPDATE soulmate_web.space_item
     SET visibility = v_vis, status = v_status, updated_at = now()
   WHERE id = (arg->>'id')::uuid AND owner_id = owner_key AND room = space_env
   RETURNING * INTO item_row;
  IF NOT FOUND THEN RAISE EXCEPTION '未找到该条真我空间记录。'; END IF;
  PERFORM soulmate_web.signal(owner_key);
  RETURN jsonb_build_object('id', item_row.id, 'visibility', item_row.visibility, 'status', item_row.status);
 END IF;

 IF act = 'deleteItem' THEN
  UPDATE soulmate_web.space_item
     SET status = 'archived', visibility = 'private', updated_at = now()
   WHERE id = (arg->>'id')::uuid AND owner_id = owner_key AND room = space_env
   RETURNING * INTO item_row;
  IF NOT FOUND THEN RAISE EXCEPTION '未找到该条真我空间记录。'; END IF;
  PERFORM soulmate_web.signal(owner_key);
  RETURN jsonb_build_object('id', item_row.id, 'status', item_row.status);
 END IF;

 IF act = 'appendDomainChat' THEN
  dom := btrim(coalesce(arg->>'domain', ''));
  IF dom NOT IN ('play', 'work', 'friends', 'food') THEN RAISE EXCEPTION '领域参数无效。'; END IF;
  IF btrim(coalesce(arg->>'userText', '')) <> '' THEN
   INSERT INTO soulmate_web.space_chat_message(owner_id, domain, kind, body)
   VALUES(owner_key, dom, 'user', left(btrim(arg->>'userText'), 2000));
  END IF;
  IF btrim(coalesce(arg->>'assistantReply', '')) <> '' THEN
   INSERT INTO soulmate_web.space_chat_message(owner_id, domain, kind, body)
   VALUES(owner_key, dom, 'assistant', left(btrim(arg->>'assistantReply'), 3000));
  END IF;
  IF jsonb_typeof(arg->'extractedItem') = 'object' AND btrim(coalesce(arg->'extractedItem'->>'title', '')) <> '' THEN
   v_kind := CASE WHEN arg->'extractedItem'->>'kind' = 'offer' THEN 'offer' ELSE 'need' END;
   v_title := left(btrim(arg->'extractedItem'->>'title'), 80);
   v_summary := left(btrim(coalesce(arg->'extractedItem'->>'summary', '')), 600);
   v_city := left(btrim(coalesce(arg->'extractedItem'->>'city', '')), 30);
   v_tags := CASE WHEN jsonb_typeof(arg->'extractedItem'->'tags') = 'array' THEN arg->'extractedItem'->'tags' ELSE '[]'::jsonb END;
   SELECT * INTO item_row FROM soulmate_web.space_item
    WHERE owner_id = owner_key AND room = space_env AND domain = dom AND kind = v_kind AND status = 'active'
    ORDER BY updated_at DESC LIMIT 1;
   IF FOUND THEN
    UPDATE soulmate_web.space_item
       SET title = v_title,
           summary = CASE WHEN v_summary <> '' THEN v_summary ELSE summary END,
           city = CASE WHEN v_city <> '' THEN v_city ELSE city END,
           tags = CASE WHEN jsonb_array_length(v_tags) > 0 THEN v_tags ELSE tags END,
           updated_at = now()
     WHERE id = item_row.id RETURNING * INTO item_row;
   ELSE
    INSERT INTO soulmate_web.space_item(room, owner_id, domain, kind, title, summary, city, tags, visibility)
    VALUES(space_env, owner_key, dom, v_kind, v_title, v_summary, v_city, v_tags, 'private')
    RETURNING * INTO item_row;
   END IF;
  END IF;
  PERFORM soulmate_web.signal(owner_key);
  RETURN jsonb_build_object(
   'ok', true,
   'item', CASE WHEN item_row.id IS NOT NULL THEN jsonb_build_object(
     'id', item_row.id, 'domain', item_row.domain, 'kind', item_row.kind,
     'title', item_row.title, 'summary', item_row.summary, 'city', item_row.city,
     'tags', item_row.tags, 'visibility', item_row.visibility, 'status', item_row.status
   ) ELSE NULL END
  );
 END IF;

 IF act = 'connect' THEN
  SELECT * INTO my_item FROM soulmate_web.space_item
   WHERE id = (arg->>'myItemId')::uuid AND owner_id = owner_key AND room = space_env
     AND visibility = 'published' AND status = 'active';
  IF NOT FOUND THEN RAISE EXCEPTION '请先发布你的这条真我空间信息，再发起对接。'; END IF;
  SELECT * INTO peer_item FROM soulmate_web.space_item
   WHERE id = (arg->>'peerItemId')::uuid AND room = space_env AND owner_id <> owner_key
     AND domain = my_item.domain AND kind <> my_item.kind
     AND visibility = 'published' AND status = 'active';
  IF NOT FOUND THEN RAISE EXCEPTION '对方供需已下架或暂不可对接。'; END IF;
  IF my_item.domain NOT IN ('play', 'work', 'friends', 'food') THEN
   RAISE EXCEPTION '安家房源请通过安家知己对接。';
  END IF;

  IF my_item.id < peer_item.id THEN
   a_id := my_item.id; b_id := peer_item.id; a_owner := my_item.owner_id; b_owner := peer_item.owner_id;
  ELSE
   a_id := peer_item.id; b_id := my_item.id; a_owner := peer_item.owner_id; b_owner := my_item.owner_id;
  END IF;

  INSERT INTO soulmate_web.space_room(room, domain, item_a, item_b, owner_a, owner_b)
  VALUES(space_env, my_item.domain, a_id, b_id, a_owner, b_owner)
  ON CONFLICT (item_a, item_b) DO UPDATE SET status = 'open', updated_at = now()
  RETURNING * INTO rm;

  v_body := btrim(coalesce(arg->>'greeting', ''));
  IF v_body <> '' THEN
   INSERT INTO soulmate_web.space_room_message(room_id, sender_owner, body)
   VALUES(rm.id, owner_key, left(v_body, 1000));
  END IF;

  PERFORM soulmate_web.signal(a_owner);
  PERFORM soulmate_web.signal(b_owner);
  RETURN jsonb_build_object('roomId', rm.id, 'domain', rm.domain, 'status', rm.status);
 END IF;

 IF act = 'roomMessages' THEN
  SELECT * INTO rm FROM soulmate_web.space_room
   WHERE id = (arg->>'roomId')::uuid AND room = space_env
     AND (owner_a = owner_key OR owner_b = owner_key);
  IF NOT FOUND THEN RAISE EXCEPTION '未找到该对接会话。'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', m.id,
    'mine', m.sender_owner = owner_key,
    'body', m.body,
    'createdAt', m.created_at
  ) ORDER BY m.created_at ASC), '[]'::jsonb)
  INTO msgs_json
  FROM soulmate_web.space_room_message m WHERE m.room_id = rm.id;
  RETURN jsonb_build_object(
   'room', jsonb_build_object('id', rm.id, 'domain', rm.domain, 'status', rm.status),
   'messages', msgs_json
  );
 END IF;

 IF act = 'sendMessage' THEN
  v_body := btrim(coalesce(arg->>'body', ''));
  IF length(v_body) < 1 OR length(v_body) > 1000 THEN RAISE EXCEPTION '请填写 1 至 1000 字的消息内容。'; END IF;
  SELECT * INTO rm FROM soulmate_web.space_room
   WHERE id = (arg->>'roomId')::uuid AND room = space_env AND status = 'open'
     AND (owner_a = owner_key OR owner_b = owner_key) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '该对接会话已结束或不存在。'; END IF;
  INSERT INTO soulmate_web.space_room_message(room_id, sender_owner, body)
  VALUES(rm.id, owner_key, v_body);
  UPDATE soulmate_web.space_room SET updated_at = now() WHERE id = rm.id;
  PERFORM soulmate_web.signal(rm.owner_a);
  PERFORM soulmate_web.signal(rm.owner_b);
  RETURN jsonb_build_object('ok', true, 'roomId', rm.id);
 END IF;

 IF act = 'closeRoom' THEN
  UPDATE soulmate_web.space_room SET status = 'closed', updated_at = now()
   WHERE id = (arg->>'roomId')::uuid AND room = space_env
     AND (owner_a = owner_key OR owner_b = owner_key)
   RETURNING * INTO rm;
  IF NOT FOUND THEN RAISE EXCEPTION '未找到该对接会话。'; END IF;
  PERFORM soulmate_web.signal(rm.owner_a);
  PERFORM soulmate_web.signal(rm.owner_b);
  RETURN jsonb_build_object('roomId', rm.id, 'status', rm.status);
 END IF;

 RAISE EXCEPTION '未知真我空间操作。';
END $fn$;

REVOKE ALL ON FUNCTION soulmate_web.space_room_name(text),
  soulmate_web.space_call(text, jsonb, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

DO $wrap_web_call$
BEGIN
 IF to_regprocedure('public.soulmate_web_call_before_079(text,text,jsonb,uuid)') IS NULL THEN
  ALTER FUNCTION public.soulmate_web_call(text,text,jsonb,uuid)
    RENAME TO soulmate_web_call_before_079;
  REVOKE ALL ON FUNCTION public.soulmate_web_call_before_079(text,text,jsonb,uuid)
    FROM PUBLIC, anon, authenticated, service_role;
 END IF;
END $wrap_web_call$;

CREATE OR REPLACE FUNCTION public.soulmate_web_call(
 owner_key text, op text, arg jsonb DEFAULT '{}', request_key uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 req text;
BEGIN
 IF op = 'space' THEN
  req := soulmate_web.identity_requirement(owner_key, op, coalesce(arg, '{}'::jsonb));
  IF req IS NOT NULL THEN
   PERFORM soulmate_web.require_identity(owner_key, req);
  END IF;
  RETURN soulmate_web.space_call(owner_key, coalesce(arg, '{}'::jsonb), request_key);
 END IF;
 RETURN public.soulmate_web_call_before_079(owner_key, op, arg, request_key);
EXCEPTION WHEN SQLSTATE 'P0001' THEN
 RETURN jsonb_build_object('_soulmate_error', SQLERRM);
END $fn$;

REVOKE ALL ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) TO service_role;

COMMIT;
