BEGIN;

-- 1. Upgrade buyer_fit so published listings with canonical grossAreaSqm never get a false "面积待核实" check.
CREATE OR REPLACE FUNCTION soulmate_web.buyer_fit(q jsonb, product text, beds int, sqm numeric, largest numeric,
 cost numeric, highest numeric, layouts jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $fit$
DECLARE
 wanted jsonb=coalesce(q->'room_options',jsonb_build_array((q->>'bedrooms')::integer));
 low_price numeric=(q->>'min_price_wan')::numeric; high_price numeric=(q->>'max_price_wan')::numeric;
 price_goal numeric=(q->>'target_price_wan')::numeric;
 low_size numeric=(q->>'min_area_sqm')::numeric; high_size numeric=(q->>'max_area_sqm')::numeric;
 size_goal numeric=(q->>'target_area_sqm')::numeric;
 changes integer=0; missing text[]='{}'; why text=''; penalty numeric=0;
 delta numeric; ratio numeric; best jsonb; strict_all boolean=coalesce((q->>'strict')::boolean,false);
BEGIN
 IF jsonb_array_length(layouts)>0 AND q ?| ARRAY['bedrooms','min_area_sqm','max_area_sqm','target_area_sqm'] THEN
  SELECT f INTO best FROM (
   SELECT soulmate_web.buyer_fit(q,product,(u->>'rooms')::int,(u->>'min')::numeric,
     (u->>'max')::numeric,cost,highest) f FROM jsonb_array_elements(layouts) u
  ) choices WHERE f IS NOT NULL ORDER BY f->>'tier',(f->>'score')::numeric,f->>'rooms' LIMIT 1;
  RETURN best;
 END IF;
 IF q ? 'bedrooms' THEN
  IF beds IS NULL THEN missing=array_append(missing,'户型');
  ELSIF NOT (wanted @> to_jsonb(beds)) THEN
   SELECT min(abs(v::int-beds)) INTO delta FROM jsonb_array_elements_text(wanted) v;
   IF delta>1 OR q ? 'fixed_rooms' THEN RETURN NULL; END IF;
   changes=changes+1; penalty=penalty+0.2; why=beds||'房，与需求相差1间';
  END IF;
 END IF;
 IF product<>'new_home_product' THEN highest=coalesce(highest,cost); largest=coalesce(largest,sqm); END IF;
 IF cost IS NULL AND coalesce(low_price,high_price,price_goal) IS NOT NULL THEN
  missing=array_append(missing,'价格');
 ELSIF cost>high_price OR highest<low_price THEN
  delta=CASE WHEN cost>high_price THEN cost-high_price ELSE low_price-highest END;
  ratio=delta/greatest(1,CASE WHEN cost>high_price THEN high_price ELSE low_price END);
  IF ratio>0.10 OR q ? 'fixed_price' THEN RETURN NULL; END IF;
  changes=changes+1; penalty=penalty+ratio;
  why=(CASE WHEN cost>high_price THEN CASE WHEN product='new_home_product' THEN '起价超预算' ELSE '超预算' END ELSE '低于预算下限' END)||trim_scale(delta)||'万';
 ELSIF cost<low_price AND highest IS NULL THEN missing=array_append(missing,'目标户型总价');
 ELSIF price_goal IS NOT NULL THEN
  delta=greatest(0,cost-price_goal,price_goal-coalesce(highest,cost));
  ratio=delta/greatest(1,price_goal); penalty=penalty+ratio;
  IF ratio>0.10 THEN
   IF highest IS NULL AND cost<price_goal THEN missing=array_append(missing,'目标户型总价');
   ELSIF ratio>0.20 OR q ? 'fixed_price' THEN RETURN NULL;
   ELSE changes=changes+1; why='与目标总价相差'||trim_scale(delta)||'万'; END IF;
  END IF;
 END IF;
 IF product='published' AND sqm IS NULL AND low_size IS NULL AND high_size IS NULL THEN NULL;
 ELSIF coalesce(low_size,high_size,size_goal) IS NOT NULL THEN
  IF sqm IS NULL OR (largest IS NULL AND (sqm<low_size OR sqm<size_goal)) THEN
   missing=array_append(missing,'面积');
  ELSIF sqm>high_size OR largest<low_size THEN
   delta=CASE WHEN sqm>high_size THEN sqm-high_size ELSE low_size-largest END;
   ratio=delta/greatest(1,CASE WHEN sqm>high_size THEN high_size ELSE low_size END);
   IF ratio>0.10 OR q ? 'fixed_area' THEN RETURN NULL; END IF;
   changes=changes+1; penalty=penalty+ratio;
   why=(CASE WHEN sqm>high_size THEN '比面积上限多' ELSE '比面积下限少' END)||trim_scale(delta)||'㎡';
  ELSIF size_goal IS NOT NULL THEN
   delta=greatest(0,sqm-size_goal,size_goal-coalesce(largest,sqm));
   ratio=delta/greatest(1,size_goal); penalty=penalty+ratio;
   IF ratio>0.10 AND q ? 'approx_area' THEN
    IF ratio>0.25 OR q ? 'fixed_area' THEN RETURN NULL; END IF;
    changes=changes+1;
    why=(CASE WHEN sqm>size_goal THEN '比目标大' ELSE '比目标小' END)||trim_scale(delta)||'㎡';
   END IF;
  END IF;
 END IF;
 IF changes>1 OR (strict_all AND changes>0) THEN RETURN NULL; END IF;
 RETURN jsonb_strip_nulls(jsonb_build_object(
  'tier',CASE WHEN changes>0 THEN 'similar' WHEN cardinality(missing)>0 THEN 'pending' ELSE 'match' END,
  'score',penalty+cardinality(missing),'reason',nullif(why,''),'missing',to_jsonb(missing),
  'rooms',beds,'area',sqm,'largest',largest,'checks',coalesce(q->'checks','[]')||CASE WHEN product='published' AND sqm IS NULL AND size_goal IS NOT NULL THEN jsonb_build_array('面积') ELSE '[]'::jsonb END));
END $fit$;

-- Helper to enrich published listing fit using canonical profile (grossAreaSqm + transitMetro).
CREATE OR REPLACE FUNCTION soulmate_web.buyer_fit_published(q jsonb, rooms_text text, price_wan numeric, prof jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 sqm_raw text := nullif(btrim(coalesce(prof->'unit'->>'grossAreaSqm', '')), '');
 sqm_val numeric := CASE WHEN sqm_raw ~ '^[0-9]+(\.[0-9]+)?$' THEN sqm_raw::numeric ELSE NULL END;
 beds int := substring(translate(coalesce(rooms_text,''),'一二两三四五六七八九','1223456789') FROM '^([0-9]+)')::int;
 has_transit boolean := jsonb_typeof(prof->'community'->'surroundingsAndLocation'->'transitMetro') = 'array'
  AND jsonb_array_length(prof->'community'->'surroundingsAndLocation'->'transitMetro') > 0;
 clean_q jsonb := q;
 fit jsonb;
BEGIN
 IF has_transit AND jsonb_typeof(q->'checks') = 'array' THEN
  clean_q := jsonb_set(
   q,
   '{checks}',
   coalesce((SELECT jsonb_agg(v) FROM jsonb_array_elements_text(q->'checks') v WHERE v NOT IN ('通勤','地铁距离')), '[]'::jsonb)
  );
 END IF;
 fit := soulmate_web.buyer_fit(clean_q, 'published', beds, sqm_val, sqm_val, price_wan, price_wan);
 RETURN fit;
END $fn$;

-- Patch read_business in anjia & anjia_workbench to call soulmate_web.buyer_fit_published(..., profile).
DO $m43_fit_patch$
DECLARE ns text; body text;
BEGIN
 FOREACH ns IN ARRAY ARRAY['anjia','anjia_workbench'] LOOP
  IF to_regprocedure(ns||'.read_business(uuid,text,jsonb)') IS NULL THEN CONTINUE; END IF;
  body := pg_get_functiondef((ns||'.read_business(uuid,text,jsonb)')::regprocedure);
  body := regexp_replace(
   body,
   'soulmate_web\.buyer_fit\(arg->''_match'',\s*''published'',[\s\S]*?NULL,\s*NULL,\s*price_wan,\s*price_wan\)',
   'soulmate_web.buyer_fit_published(arg->''_match'', rooms, price_wan, profile)',
   'g'
  );
  EXECUTE body;
 END LOOP;
END $m43_fit_patch$;

-- 2. Notify active broker matches & system_message inbox when a seller changes price, unlists, or revokes broker_visible.
CREATE OR REPLACE FUNCTION soulmate_web.notify_match_listing_event(ns text, target_listing_id uuid, actor_owner text, change_msg text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 m record;
 broker_acct uuid;
 buyer_acct uuid;
BEGIN
 FOR m IN
  SELECT id, broker_owner, buyer_owner, status
  FROM soulmate_web.broker_match
  WHERE listing_id = target_listing_id AND status IN ('invited', 'open')
 LOOP
  IF m.status = 'open' THEN
   INSERT INTO soulmate_web.broker_match_message(id, match_id, sender_owner, sender_role, kind, body)
   VALUES(gen_random_uuid(), m.id, actor_owner, 'seller', 'meetup_notice', change_msg);
  END IF;

  IF to_regclass(ns || '.system_message') IS NOT NULL THEN
   BEGIN
    IF ns = 'anjia_workbench' THEN
     broker_acct := soulmate_web.review_principal(m.broker_owner);
     buyer_acct := soulmate_web.review_principal(m.buyer_owner);
    ELSE
     broker_acct := soulmate_web.principal(m.broker_owner);
     buyer_acct := soulmate_web.principal(m.buyer_owner);
    END IF;
    EXECUTE format(
     'INSERT INTO %1$I.system_message(account_id, category, severity, title, body, event_code, meta) VALUES($1, ''trade'', ''warning'', ''【撮合房源变更提醒】'', $2, ''listing_changed'', $3)',
     ns
    ) USING broker_acct, change_msg, jsonb_build_object('match_id', m.id, 'listing_id', target_listing_id);
    EXECUTE format(
     'INSERT INTO %1$I.system_message(account_id, category, severity, title, body, event_code, meta) VALUES($1, ''trade'', ''warning'', ''【撮合房源变更提醒】'', $2, ''listing_changed'', $3)',
     ns
    ) USING buyer_acct, change_msg, jsonb_build_object('match_id', m.id, 'listing_id', target_listing_id);
   EXCEPTION WHEN OTHERS THEN
    NULL;
   END;
  END IF;
 END LOOP;
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.notify_listing_change_on_matches() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 change_msg text := '';
BEGIN
 IF OLD.price_wan IS DISTINCT FROM NEW.price_wan THEN
  change_msg := '房源「' || NEW.title || '」挂牌价已由 ' || OLD.price_wan || ' 万调整为 ' || NEW.price_wan || ' 万，请核对最新报价。';
 ELSIF OLD.status = 'published' AND NEW.status <> 'published' THEN
  change_msg := '房源「' || NEW.title || '」已下架或暂停公开，当前撮合需重新确认状态。';
 ELSE
  RETURN NEW;
 END IF;
 PERFORM soulmate_web.notify_match_listing_event(TG_TABLE_SCHEMA, NEW.id, NEW.seller_id::text, change_msg);
 RETURN NEW;
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.notify_visibility_revoke_on_matches() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 ns text := CASE WHEN NEW.isolated THEN 'anjia_workbench' ELSE 'anjia' END;
 l_title text := '目标房源';
 actor_owner text := '';
BEGIN
 IF coalesce(OLD.broker_visible, false) = true AND coalesce(NEW.broker_visible, false) = false THEN
  EXECUTE format('SELECT coalesce(title, ''目标房源'') FROM %1$I.listing WHERE id = $1', ns) INTO l_title USING NEW.listing_id;
  SELECT coalesce(owner_id, '') INTO actor_owner FROM soulmate_web.assistant WHERE id = NEW.assistant_id;
  PERFORM soulmate_web.notify_match_listing_event(
   ns,
   NEW.listing_id,
   actor_owner,
   '房源「' || coalesce(l_title, '目标房源') || '」卖家已撤回经纪人可见授权，请核对当前撮合权限。'
  );
 END IF;
 RETURN NEW;
END $fn$;

DO $m43_listing_trg$
DECLARE ns text;
BEGIN
 FOREACH ns IN ARRAY ARRAY['anjia','anjia_workbench'] LOOP
  IF to_regclass(ns||'.listing') IS NULL THEN CONTINUE; END IF;
  EXECUTE format('DROP TRIGGER IF EXISTS trg_listing_change_notify_match ON %1$I.listing', ns);
  EXECUTE format(
   'CREATE TRIGGER trg_listing_change_notify_match AFTER UPDATE OF price_wan, status ON %1$I.listing FOR EACH ROW EXECUTE FUNCTION soulmate_web.notify_listing_change_on_matches()',
   ns
  );
 END LOOP;
 IF to_regclass('soulmate_web.seller_access') IS NOT NULL THEN
  DROP TRIGGER IF EXISTS trg_seller_access_revoke_notify_match ON soulmate_web.seller_access;
  CREATE TRIGGER trg_seller_access_revoke_notify_match
   AFTER UPDATE OF broker_visible ON soulmate_web.seller_access
   FOR EACH ROW EXECUTE FUNCTION soulmate_web.notify_visibility_revoke_on_matches();
 END IF;
END $m43_listing_trg$;

-- 3. Extend Web Ops ops_home & ops_operate with 1‰ Deal Review & Dispute Resolution ("resolveDeal").
ALTER FUNCTION soulmate_web.ops_home(text, jsonb) RENAME TO ops_home_before_deals;
CREATE FUNCTION soulmate_web.ops_home(owner_key text, arg jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 base jsonb := soulmate_web.ops_home_before_deals(owner_key, arg);
 deals_json jsonb := '[]'::jsonb;
 pending_deals integer := 0;
BEGIN
 SELECT coalesce(jsonb_agg(jsonb_build_object(
  'id', d.id,
  'target_kind', d.target_kind,
  'target_id', d.target_id,
  'listing_title', coalesce(
   (SELECT title FROM anjia.listing l WHERE l.id = coalesce(
    (SELECT listing_id FROM soulmate_web.broker_match bm WHERE d.target_kind='broker_match' AND bm.id=d.target_id),
    (SELECT listing_id FROM soulmate_web.direct_connect dc WHERE d.target_kind='direct_connect' AND dc.id=d.target_id)
   )),
   (SELECT title FROM anjia_workbench.listing l WHERE l.id = coalesce(
    (SELECT listing_id FROM soulmate_web.broker_match bm WHERE d.target_kind='broker_match' AND bm.id=d.target_id),
    (SELECT listing_id FROM soulmate_web.direct_connect dc WHERE d.target_kind='direct_connect' AND dc.id=d.target_id)
   )),
   '成交登记'
  ),
  'deal_price_wan', d.deal_price_wan::double precision,
  'commission_cents', d.commission_cents,
  'proposed_by', d.proposed_by,
  'buyer_confirmed', d.buyer_confirmed,
  'seller_confirmed', d.seller_confirmed,
  'buyer_applies', d.buyer_applies,
  'seller_applies', d.seller_applies,
  'buyer_payment_status', d.buyer_payment_status,
  'seller_payment_status', d.seller_payment_status,
  'status', d.status,
  'created_at', d.created_at,
  'updated_at', d.updated_at
 ) ORDER BY d.updated_at DESC), '[]'::jsonb)
 INTO deals_json
 FROM (SELECT * FROM soulmate_web.deal_commission ORDER BY updated_at DESC LIMIT 60) d;

 SELECT count(*) INTO pending_deals
 FROM soulmate_web.deal_commission
 WHERE status IN ('proposed', 'confirmed_unpaid');

 base := jsonb_set(base, '{stats,pendingDeals}', to_jsonb(coalesce(pending_deals, 0)));
 base := base || jsonb_build_object('deals', deals_json);
 RETURN base;
END $fn$;

ALTER FUNCTION soulmate_web.ops_operate(text, text, jsonb, uuid) RENAME TO ops_operate_before_deals;
CREATE FUNCTION soulmate_web.ops_operate(owner_key text, action text, input jsonb, request_key uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 ctx jsonb := soulmate_web.ops_context(owner_key);
 ns text := ctx->>'schema';
 did uuid;
 dec text;
 price_wan numeric(12,2);
 comm_cents bigint;
 reason_text text;
 d soulmate_web.deal_commission%ROWTYPE;
 buyer_acct uuid;
 seller_acct uuid;
 msg_body text;
BEGIN
 IF action = 'resolveDeal' THEN
  IF (ctx->>'allowed') IS DISTINCT FROM 'true' THEN
   RAISE EXCEPTION '仅运营人员可以执行成交复核操作。';
  END IF;
  did := (input->>'dealId')::uuid;
  dec := btrim(coalesce(input->>'decision', ''));
  reason_text := btrim(coalesce(input->>'reason', ''));
  IF reason_text = '' THEN RAISE EXCEPTION '请填写成交复核或仲裁说明。'; END IF;
  SELECT * INTO d FROM soulmate_web.deal_commission WHERE id = did FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '未找到对应的成交登记记录。'; END IF;

  IF dec = 'mark_no_deal' THEN
   UPDATE soulmate_web.deal_commission
    SET status = 'no_deal', updated_at = now()
    WHERE id = did RETURNING * INTO d;
   msg_body := '运营已复核本次成交登记，裁定为未成交（¥0 手续费）。说明：' || reason_text;
  ELSIF dec = 'confirm_price' THEN
   price_wan := coalesce(nullif(input->>'dealPriceWan', '')::numeric(12,2), d.deal_price_wan);
   IF price_wan <= 0 OR price_wan > 1000000 THEN RAISE EXCEPTION '成交价范围无效。'; END IF;
   comm_cents := round(price_wan * 1000);
   UPDATE soulmate_web.deal_commission
    SET deal_price_wan = price_wan,
        commission_cents = comm_cents,
        buyer_confirmed = true,
        seller_confirmed = true,
        status = CASE WHEN (NOT buyer_applies OR buyer_payment_status = 'paid') AND (NOT seller_applies OR seller_payment_status = 'paid') THEN 'paid' ELSE 'confirmed_unpaid' END,
        updated_at = now()
    WHERE id = did RETURNING * INTO d;
   msg_body := '运营已复核裁定真实成交价为 ' || price_wan || ' 万元（1‰ 手续费 ¥' || to_char(comm_cents / 100.0, 'FM9999990.00') || '）。说明：' || reason_text;
  ELSE
   RAISE EXCEPTION '不支持的成交复核裁定类型。';
  END IF;

  IF to_regclass(ns || '.system_message') IS NOT NULL THEN
   BEGIN
    IF ns = 'anjia_workbench' THEN
     buyer_acct := soulmate_web.review_principal(d.buyer_owner);
     seller_acct := soulmate_web.review_principal(d.seller_owner);
    ELSE
     buyer_acct := soulmate_web.principal(d.buyer_owner);
     seller_acct := soulmate_web.principal(d.seller_owner);
    END IF;
    EXECUTE format(
     'INSERT INTO %1$I.system_message(account_id, category, severity, title, body, event_code, meta) VALUES($1, ''trade'', ''info'', ''【成交复核结果通知】'', $2, ''ops_deal_resolved'', $3)',
     ns
    ) USING buyer_acct, msg_body, jsonb_build_object('deal_id', d.id, 'decision', dec);
    EXECUTE format(
     'INSERT INTO %1$I.system_message(account_id, category, severity, title, body, event_code, meta) VALUES($1, ''trade'', ''info'', ''【成交复核结果通知】'', $2, ''ops_deal_resolved'', $3)',
     ns
    ) USING seller_acct, msg_body, jsonb_build_object('deal_id', d.id, 'decision', dec);
   EXCEPTION WHEN OTHERS THEN
    NULL;
   END;
  END IF;

  RETURN jsonb_build_object('id', d.id, 'status', d.status, 'deal_price_wan', d.deal_price_wan::double precision, 'commission_cents', d.commission_cents);
 END IF;

 RETURN soulmate_web.ops_operate_before_deals(owner_key, action, input, request_key);
END $fn$;

REVOKE ALL ON FUNCTION
 soulmate_web.buyer_fit(jsonb,text,int,numeric,numeric,numeric,numeric,jsonb),
 soulmate_web.buyer_fit_published(jsonb,text,numeric,jsonb),
 soulmate_web.notify_match_listing_event(text,uuid,text,text),
 soulmate_web.notify_listing_change_on_matches(),
 soulmate_web.notify_visibility_revoke_on_matches(),
 soulmate_web.ops_home_before_deals(text,jsonb),
 soulmate_web.ops_home(text,jsonb),
 soulmate_web.ops_operate_before_deals(text,text,jsonb,uuid),
 soulmate_web.ops_operate(text,text,jsonb,uuid)
FROM PUBLIC;

COMMIT;
