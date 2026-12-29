BEGIN;

-- A seller's new publication can include the buyer's assigned agent. It is
-- separate from city-wide visibility. Older listings do not acquire consent.
CREATE TABLE IF NOT EXISTS soulmate_web.resale_scope (
 listing uuid PRIMARY KEY, revision integer NOT NULL, enabled boolean NOT NULL
);
CREATE TABLE IF NOT EXISTS soulmate_web.resale_lead (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), room text NOT NULL,
 demand uuid NOT NULL, dr integer NOT NULL, listing uuid NOT NULL, lr integer NOT NULL,
 buyer uuid NOT NULL, seller uuid NOT NULL, agent uuid, route text NOT NULL,
 buyer_grant uuid, seller_grant uuid,
 stage text NOT NULL DEFAULT 'found', version integer NOT NULL DEFAULT 1,
 updated_at timestamptz NOT NULL DEFAULT now(), retired_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS resale_current ON soulmate_web.resale_lead(room,demand,dr,listing,lr,route)
 WHERE retired_at IS NULL;
CREATE INDEX IF NOT EXISTS resale_listing ON soulmate_web.resale_lead(listing) WHERE retired_at IS NULL;
CREATE INDEX IF NOT EXISTS resale_demand ON soulmate_web.resale_lead(demand) WHERE retired_at IS NULL;
ALTER TABLE soulmate_web.resale_scope ENABLE ROW LEVEL SECURITY;
ALTER TABLE soulmate_web.resale_lead ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON soulmate_web.resale_scope,soulmate_web.resale_lead FROM PUBLIC,anon,authenticated,service_role;

-- Only notify for an unambiguous match. Relaxed matches stay in the explicit search.
CREATE OR REPLACE FUNCTION soulmate_web.resale_fits(d jsonb,l jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $fn$
DECLARE
 budget text := regexp_replace(d->>'budget','^(总价|房款)','');
 price numeric := (l->>'price')::numeric;
 amount numeric;
 rooms text := substring(translate(d->>'rooms','一二两三四五六七八九','1223456789') FROM '^([0-9]+)');
BEGIN
 IF d->>'kind'='新房' OR d ? 'size' OR budget IS NULL OR price IS NULL OR
   budget !~ '^(不超过|最多|约)?[0-9]+([.][0-9]+)?万(元)?(以内|左右|以下|以上)?$'
   OR rooms IS NULL OR rooms IS DISTINCT FROM substring(translate(l->>'rooms','一二两三四五六七八九','1223456789') FROM '^([0-9]+)')
   OR (d ? 'area' AND NOT starts_with(coalesce(l->>'area',''),regexp_replace(d->>'area','附近$',''))) THEN RETURN false; END IF;
 amount := substring(budget FROM '[0-9]+[.]?[0-9]*')::numeric;
 IF budget ~ '左右|约' THEN RETURN price=amount; END IF;
 IF budget ~ '以上' THEN RETURN price>=amount; END IF;
 RETURN price<=amount;
END $fn$;

CREATE OR REPLACE VIEW soulmate_web.resale_agent AS
 SELECT a.* FROM soulmate_web.mandate_active a
 WHERE EXISTS(SELECT FROM soulmate_web.mandate_exclusive e WHERE e.mandate_id=a.id AND e.accepted_at IS NOT NULL
  AND (e.ended_at IS NULL OR e.end_reason IN ('expired','released')));

-- Source ownership, publication, revision, city and isolation all come from the
-- existing capability views. Do not hand an agent the city-wide direct listings.
CREATE OR REPLACE VIEW soulmate_web.resale_routes AS
 SELECT d.room,d.source_id demand,d.revision dr,l.source_id listing,l.revision lr,
  d.bot buyer,l.bot seller,coalesce(b.broker_bot,s.broker_bot) agent,
  b.id buyer_grant,s.id seller_grant,r.route,d.summary needs,l.summary house
 FROM soulmate_web.mandate_source d
 JOIN soulmate_web.mandate_source l ON d.room=l.room AND d.city=l.city AND d.owner_id<>l.owner_id AND l.kind='seller'
 LEFT JOIN soulmate_web.resale_agent b ON b.kind='buyer' AND b.room=d.room AND b.source_id=d.source_id AND b.principal_bot=d.bot
 LEFT JOIN soulmate_web.resale_agent s ON s.kind='seller' AND s.room=l.room AND s.source_id=l.source_id AND s.principal_bot=l.bot
 LEFT JOIN soulmate_web.mandate_broker a ON a.bot=coalesce(b.broker_bot,s.broker_bot) AND a.room=d.room
 CROSS JOIN LATERAL (
   SELECT 'buyer'::text route WHERE b.id IS NULL AND s.id IS NULL
   UNION ALL SELECT 'seller' WHERE b.id IS NULL AND s.id IS NULL AND EXISTS (
     SELECT FROM soulmate_web.buyer_seller_share sh WHERE sh.room=d.room AND sh.demand_id=d.source_id
      AND sh.revision=d.revision AND sh.assistant_id=d.bot AND sh.seller_visible)
   UNION ALL SELECT 'agent' WHERE a.bot IS NOT NULL AND a.owner_id NOT IN (d.owner_id,l.owner_id)
    AND (b.id IS NULL OR s.id IS NULL OR b.broker_bot=s.broker_bot)
    AND (b.id IS NOT NULL OR (
      soulmate_web.mandate_recommendable(d.room,'buyer',d.source_id,d.revision,a.actor)
      AND EXISTS(SELECT FROM (
       SELECT demand_id,revision FROM anjia.handoff WHERE d.room='live' AND closed_at IS NULL AND audience='approved_city_brokers'
       UNION ALL SELECT demand_id,revision FROM anjia_workbench.handoff WHERE d.room<>'live' AND closed_at IS NULL AND audience='approved_city_brokers'
      ) h WHERE h.demand_id=d.source_id AND h.revision=d.revision)))
    AND (s.id IS NOT NULL OR EXISTS(
      SELECT FROM soulmate_web.resale_scope v WHERE v.listing=l.source_id AND v.revision=l.revision AND v.enabled
       AND NOT EXISTS(SELECT FROM soulmate_web.seller_access x WHERE x.listing_id=l.source_id AND x.revision=l.revision AND x.consent_version>0 AND NOT x.broker_visible))
      OR (soulmate_web.mandate_visibility(a.owner_id,l.source_id)>0 AND
          soulmate_web.mandate_recommendable(l.room,'seller',l.source_id,l.revision,a.actor)))
 ) r
 WHERE d.kind='buyer' AND soulmate_web.resale_fits(d.summary,l.summary)
 AND soulmate_web.mandate_source_open(d.room,'buyer',d.source_id)
 AND soulmate_web.mandate_source_open(l.room,'seller',l.source_id)
 AND NOT soulmate_web.exclusive_hidden('buyer',d.source_id,a.actor)
 AND NOT soulmate_web.exclusive_hidden('seller',l.source_id,a.actor)
 AND NOT EXISTS(SELECT FROM soulmate_web.recommendation_feedback f WHERE f.bot=d.bot AND f.demand_id=d.source_id
  AND f.demand_revision=d.revision AND l.source_id=ANY(f.skipped))
 AND NOT EXISTS(SELECT FROM soulmate_web.viewing_result v WHERE v.demand_id=d.source_id AND v.demand_revision=d.revision
  AND (v.listing_id=l.source_id AND v.choice='skip' OR v.choice IN ('pause','finish') AND v.resumed_at IS NULL))
 AND NOT EXISTS(SELECT FROM soulmate_web.direct_connect dc WHERE dc.room=d.room AND dc.listing_id=l.source_id
  AND dc.demand_id=d.source_id AND dc.listing_revision=l.revision AND dc.demand_revision=d.revision);

CREATE OR REPLACE FUNCTION soulmate_web.resale_refresh(source uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
BEGIN
 IF source IS NULL THEN RETURN; END IF;
 -- Retain a declined decision for the same authorization and versions.
 WITH eligible AS MATERIALIZED (
   SELECT * FROM resale_routes r WHERE r.demand=source OR r.listing=source
 )
 UPDATE resale_lead m SET retired_at=now()
   WHERE retired_at IS NULL AND (m.demand=source OR m.listing=source)
    AND NOT EXISTS(SELECT FROM eligible r WHERE
      (r.room,r.demand,r.dr,r.listing,r.lr,r.route)=(m.room,m.demand,m.dr,m.listing,m.lr,m.route)
      AND r.buyer_grant IS NOT DISTINCT FROM m.buyer_grant AND r.seller_grant IS NOT DISTINCT FROM m.seller_grant)
 ;
 INSERT INTO resale_lead(room,demand,dr,listing,lr,buyer,seller,agent,buyer_grant,seller_grant,route)
  SELECT room,demand,dr,listing,lr,buyer,seller,agent,buyer_grant,seller_grant,route
  FROM resale_routes r WHERE r.demand=source OR r.listing=source
 ON CONFLICT DO NOTHING;
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.resale_change() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE src uuid; item jsonb:=to_jsonb(NEW);
BEGIN
 IF TG_TABLE_NAME='workspace_record' AND item->>'kind' NOT IN ('listing','demand') THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='mandate_exclusive' THEN
  SELECT source_id INTO src FROM mandate WHERE id=NEW.mandate_id;
 ELSE
  src:=coalesce(item->>'source_id',item->>'record_id',item->>'demand_id',item->>'listing_id',item->>'listing',item->>'id')::uuid;
 END IF;
 PERFORM resale_refresh(src);
 RETURN NEW;
END $fn$;

DO $triggers$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['soulmate_web.workspace_record','soulmate_web.resale_scope','soulmate_web.mandate_exclusive',
 'soulmate_web.mandate','soulmate_web.mandate_recommendation','soulmate_web.buyer_seller_share','soulmate_web.seller_access',
 'soulmate_web.direct_connect','soulmate_web.viewing_result','soulmate_web.recommendation_feedback','anjia.listing','anjia_workbench.listing','anjia.handoff','anjia_workbench.handoff',
 'anjia.demand_version','anjia_workbench.demand_version','anjia.demand','anjia_workbench.demand'] LOOP
  EXECUTE format('CREATE OR REPLACE TRIGGER resale_change AFTER INSERT OR UPDATE ON %s FOR EACH ROW EXECUTE FUNCTION soulmate_web.resale_change()',t);
 END LOOP;
END $triggers$;

CREATE OR REPLACE FUNCTION soulmate_web.resale_signal() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
BEGIN
 PERFORM signal(a.owner_id) FROM assistant a WHERE
   (NEW.route='buyer' AND a.id=NEW.buyer) OR (NEW.route='seller' AND a.id=NEW.seller)
   OR (NEW.route='agent' AND (a.id=NEW.agent OR (TG_OP='UPDATE' AND a.id IN (NEW.buyer,NEW.seller))))
 ORDER BY a.owner_id;
 RETURN NEW;
END $fn$;
CREATE OR REPLACE TRIGGER resale_signal AFTER INSERT OR UPDATE ON soulmate_web.resale_lead
 FOR EACH ROW EXECUTE FUNCTION soulmate_web.resale_signal();
-- Recheck the live route on reads and on each decision. Only the requested
-- participant sees the other side's public card. No identifiers for contacts.
CREATE OR REPLACE VIEW soulmate_web.resale_cards AS
 SELECT m.id,m.room,m.updated_at,m.version,p.bot,p.actor,p.owner_id,p.role,m.route,m.stage,
   m.buyer_grant IS NOT NULL buys,m.seller_grant IS NOT NULL sells,
   m.demand,m.listing,r.needs,r.house,
   CASE WHEN m.stage='found' THEN CASE WHEN m.route='agent' THEN 'recommend' ELSE 'view' END
        WHEN m.stage='buyer' AND p.role='buyer' OR m.stage='seller' AND p.role='seller' THEN 'answer'
        WHEN m.stage='consented' AND p.role='broker' THEN 'introduce'
        ELSE 'progress' END task
 FROM soulmate_web.resale_lead m JOIN soulmate_web.resale_routes r
   ON (m.room,m.demand,m.dr,m.listing,m.lr,m.route)=(r.room,r.demand,r.dr,r.listing,r.lr,r.route)
   AND m.buyer_grant IS NOT DISTINCT FROM r.buyer_grant AND m.seller_grant IS NOT DISTINCT FROM r.seller_grant
 JOIN soulmate_web.mandate_party p ON p.room=m.room AND (
   (p.bot=m.agent AND m.agent=r.agent) OR
   (p.bot=r.buyer AND (m.route='buyer' OR (m.route='agent' AND (m.stage IN ('buyer','ready') OR (m.stage='consented' AND m.buyer_grant IS NOT NULL))))) OR
   (p.bot=r.seller AND (m.route='seller' OR (m.route='agent' AND (m.stage IN ('seller','ready') OR (m.stage='consented' AND m.buyer_grant IS NULL))))))
 WHERE m.retired_at IS NULL AND m.stage<>'dismissed' AND (m.stage<>'declined' OR p.role='broker');

CREATE OR REPLACE FUNCTION soulmate_web.resale_decide(viewer text,arg jsonb,req uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE card record; next_stage text; choice text:=arg->>'choice'; result_doc jsonb; fp text:=md5(arg::text);
BEGIN
 IF req IS NULL THEN RAISE EXCEPTION '请重新确认操作。'; END IF;
 PERFORM 1 FROM resale_lead WHERE id=(arg->>'leadId')::uuid FOR UPDATE;
 SELECT result INTO result_doc FROM operation WHERE owner_id=viewer AND request_id=req AND fingerprint=fp;
 IF FOUND THEN RETURN result_doc; END IF;
 SELECT * INTO card FROM resale_cards WHERE owner_id=viewer AND bot=(arg->>'assistantId')::uuid
   AND id=(arg->>'leadId')::uuid AND version=(arg->>'version')::int;
 IF NOT FOUND THEN RAISE EXCEPTION '匹配状态已变化，请重新查看。'; END IF;
 next_stage:=CASE
  WHEN card.task IN ('view','recommend') AND choice='dismiss' THEN 'dismissed'
  WHEN card.task='recommend' AND choice='recommend' THEN CASE WHEN card.buys THEN 'buyer' ELSE 'seller' END
  WHEN card.task='answer' AND choice='decline' THEN 'declined'
  WHEN card.task='answer' AND choice='allow' THEN CASE WHEN card.stage='buyer' AND card.buys
      OR card.stage='seller' AND NOT card.buys THEN 'consented' ELSE 'ready' END
  WHEN card.task='introduce' AND choice='introduce' THEN CASE WHEN card.buys THEN 'seller' ELSE 'buyer' END
 END;
 IF next_stage IS NULL THEN RAISE EXCEPTION '当前不能执行该操作。'; END IF;
 UPDATE resale_lead SET stage=next_stage,version=version+1,updated_at=now() WHERE id=card.id;
 result_doc:=jsonb_build_object('stage',next_stage);
 INSERT INTO operation(owner_id,request_id,fingerprint,result) VALUES(viewer,req,fp,result_doc);
 RETURN result_doc;
END $fn$;

DO $wrap$
BEGIN
 IF to_regprocedure('soulmate_web.match_before_082(text,jsonb,uuid)') IS NULL THEN
  ALTER FUNCTION soulmate_web.identity_requirement(text,text,jsonb) RENAME TO identity_before_082;
  ALTER FUNCTION soulmate_web.broker_match_call(text,jsonb,uuid) RENAME TO match_before_082;
  ALTER FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) RENAME TO soulmate_web_before_082;
  ALTER FUNCTION soulmate_web.notice_tasks(text,text,uuid) RENAME TO tasks_before_082;
 END IF;
END $wrap$;

CREATE OR REPLACE FUNCTION soulmate_web.identity_requirement(owner_key text,op text,arg jsonb)
RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
 SELECT CASE WHEN op='brokerMatch' AND arg->>'action'='leadDecision'
   THEN CASE WHEN arg->>'choice'='allow' THEN 'real_name' ELSE 'charter' END
   ELSE identity_before_082(owner_key,op,arg) END
$fn$;
REVOKE ALL ON FUNCTION soulmate_web.identity_requirement(text,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION soulmate_web.broker_match_call(owner_key text,arg jsonb,request_key uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE answer jsonb; cards jsonb;
BEGIN
 IF arg->>'action'='leadDecision' THEN RETURN resale_decide(owner_key,arg,request_key); END IF;
 answer:=match_before_082(owner_key,arg,request_key);
 IF arg->>'action'='overview' THEN
  SELECT coalesce(jsonb_agg(item ORDER BY updated_at DESC),'[]') INTO cards FROM (
   SELECT c.updated_at,jsonb_build_object('id',c.id,'version',c.version,'stage',c.stage,'task',c.task,
     'role',c.role,'route',c.route,'buys',c.buys,'sells',c.sells,'house',c.house,
     'needs',CASE WHEN c.role='seller' AND c.route='agent' AND c.buys THEN c.needs-'budget' ELSE c.needs END,
     'listingId',c.listing,'demandId',c.demand) item
   FROM resale_cards c WHERE c.owner_id=owner_key AND c.bot=(arg->>'assistantId')::uuid
   ORDER BY c.updated_at DESC,c.id LIMIT 30
  ) items;
  answer:=answer||jsonb_build_object('leads',cards,'assigned',EXISTS(
    SELECT FROM resale_agent a WHERE a.owner_id=owner_key AND a.principal_bot=(arg->>'assistantId')::uuid AND a.kind='buyer'));
 END IF;
 RETURN answer;
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.notice_tasks(viewer text,space text,person uuid)
RETURNS SETOF jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
 SELECT * FROM tasks_before_082(viewer,space,person)
 UNION ALL
 SELECT notice_item(person,id,version::text,'resale_match',CASE WHEN task='view' THEN 'normal' ELSE 'action' END,
   CASE WHEN task='answer' THEN '请确认经纪人推荐' WHEN task='recommend' THEN '受托事项有新匹配'
    WHEN task='introduce' THEN '委托人已同意引荐' WHEN role='buyer' THEN '找到符合条件的房源' ELSE '有匹配的买房需求' END,
   '回到知己对话查看公开资料。',updated_at,jsonb_build_object('kind','chat','id',id,'assistantId',bot))
 FROM resale_cards WHERE room=space AND owner_id=viewer AND actor=person AND task<>'progress'
$fn$;

-- Contact does not grant permission to disclose the buyer's saved budget.
CREATE OR REPLACE FUNCTION soulmate_web.direct_card(dc soulmate_web.direct_connect,viewer_role text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
 SELECT billing_card(CASE WHEN viewer_role='seller' AND NOT EXISTS (
   SELECT FROM buyer_seller_share sh JOIN mandate_source src ON src.room=sh.room AND src.source_id=sh.demand_id
    AND src.revision=sh.revision AND src.bot=sh.assistant_id AND src.kind='buyer'
   WHERE sh.room=dc.room AND sh.demand_id=dc.demand_id AND sh.revision=dc.demand_revision
    AND sh.assistant_id=dc.buyer_bot AND sh.seller_visible)
   THEN jsonb_set(direct_card_before_046(dc,viewer_role),'{demand,summary}','{}'::jsonb)
   ELSE direct_card_before_046(dc,viewer_role) END,'direct_connect',dc.id,viewer_role)
$fn$;

CREATE OR REPLACE FUNCTION public.soulmate_web_call(owner_key text,op text,arg jsonb DEFAULT '{}',request_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE answer jsonb;
BEGIN
 answer:=public.soulmate_web_before_082(owner_key,op,arg,request_key);
 IF op='business' AND arg->>'action'='draftSubmit' AND arg#>'{input,data,buyer_agent_confirmed}'='true'::jsonb
  AND arg#>>'{input,data,share_confirmed}'='true' AND answer#>>'{result,listing_id}' IS NOT NULL THEN
   INSERT INTO resale_scope(listing,revision,enabled)
    SELECT source_id,revision,true FROM mandate_source WHERE owner_id=owner_key AND bot=(arg->>'assistantId')::uuid
      AND kind='seller' AND source_id=(answer#>>'{result,listing_id}')::uuid AND revision=1
    ON CONFLICT DO NOTHING;
 END IF;
 RETURN answer;
END $fn$;

REVOKE ALL ON soulmate_web.resale_agent,soulmate_web.resale_routes,soulmate_web.resale_cards FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.soulmate_web_before_082(text,text,jsonb,uuid),soulmate_web.resale_refresh(uuid),
 soulmate_web.resale_change(),soulmate_web.resale_signal(),soulmate_web.resale_decide(text,jsonb,uuid),
 soulmate_web.resale_fits(jsonb,jsonb),soulmate_web.broker_match_call(text,jsonb,uuid),
 soulmate_web.notice_tasks(text,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) TO service_role;
COMMIT;
