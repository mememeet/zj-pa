BEGIN;
-- A short, versioned list of voluntarily dismissed offers. This is deliberately
-- independent of eligibility, payment, and credit.
CREATE TABLE IF NOT EXISTS soulmate_web.recommendation_feedback(
 bot uuid NOT NULL, demand_id uuid NOT NULL, demand_revision integer NOT NULL,
 skipped uuid[] NOT NULL DEFAULT '{}', asked_at timestamptz,
 PRIMARY KEY(bot,demand_id,demand_revision)
);
REVOKE ALL ON soulmate_web.recommendation_feedback FROM PUBLIC,anon,authenticated;
DO $do$ BEGIN
 IF to_regprocedure('soulmate_web.direct_before_051(text,jsonb,uuid)') IS NULL THEN
   ALTER FUNCTION soulmate_web.direct_connect_call(text,jsonb,uuid) RENAME TO direct_before_051;
 END IF;
END $do$;

CREATE OR REPLACE FUNCTION soulmate_web.direct_connect_call(owner_key text,arg jsonb,request_key uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE act text=arg->>'action'; a uuid=(arg->>'assistantId')::uuid; d uuid; rev int;
 result jsonb; item uuid; saved recommendation_feedback; skipped_ids uuid[]; paused boolean; ask boolean=false;
BEGIN
 IF act NOT IN ('overview','skipCandidate','requestFromBuyer') THEN
   RETURN direct_before_051(owner_key,arg,request_key);
 END IF;
 IF act='skipCandidate' THEN
   result=direct_before_051(owner_key,jsonb_build_object('assistantId',a,'action','overview'),NULL);
 ELSE
   result=direct_before_051(owner_key,arg,request_key);
 END IF;
 IF act='requestFromBuyer' THEN
   DELETE FROM recommendation_feedback f USING mandate_source s WHERE s.bot=a AND s.owner_id=owner_key
    AND s.kind='buyer' AND f.bot=s.bot AND f.demand_id=s.source_id AND f.demand_revision=s.revision;
   RETURN result;
 END IF;
 d=(result->>'demandId')::uuid; rev=(result->>'demandRevision')::integer;
 IF d IS NULL OR result->>'role' IS DISTINCT FROM 'buyer' THEN
   IF act='skipCandidate' THEN RAISE EXCEPTION '请先核对本人的找房需求。'; END IF;
   RETURN result;
 END IF;
 SELECT coalesce(array_agg(v.listing_id) FILTER(WHERE v.choice='skip'),'{}'),
        coalesce(bool_or(v.choice IN ('pause','finish') AND v.resumed_at IS NULL),false)
 INTO skipped_ids,paused
 FROM viewing_result v JOIN mandate_party p ON p.actor=v.buyer_id AND p.bot=a AND p.owner_id=owner_key
  AND v.namespace=CASE p.room WHEN 'live' THEN 'anjia' ELSE 'anjia_workbench' END
 WHERE v.demand_id=d AND v.demand_revision=rev;
 IF act='skipCandidate' THEN
   item=(arg->>'listingId')::uuid;
   IF paused OR arg->>'demandId' IS DISTINCT FROM d::text OR arg->'demandRevision' IS DISTINCT FROM to_jsonb(rev)
     OR NOT EXISTS(SELECT FROM jsonb_array_elements(result->'directListings') x WHERE x->>'id'=item::text
       AND x->'revision'=arg->'listingRevision') THEN RAISE EXCEPTION '需求或房源已更新，请重新查看。'; END IF;
   INSERT INTO recommendation_feedback(bot,demand_id,demand_revision) VALUES(a,d,rev) ON CONFLICT DO NOTHING;
   SELECT * INTO saved FROM recommendation_feedback WHERE bot=a AND demand_id=d AND demand_revision=rev FOR UPDATE;
   IF NOT item=ANY(saved.skipped) THEN
     ask=saved.asked_at IS NULL AND cardinality(saved.skipped)=2;
     UPDATE recommendation_feedback SET skipped=array_append(skipped,item),asked_at=CASE WHEN ask THEN now() ELSE asked_at END
     WHERE bot=a AND demand_id=d AND demand_revision=rev;
   END IF;
   RETURN jsonb_build_object('askToAdjust',ask);
 END IF;
 SELECT * INTO saved FROM recommendation_feedback WHERE bot=a AND demand_id=d AND demand_revision=rev;
 RETURN result||jsonb_build_object('searchPaused',paused,'directListings',coalesce((
   SELECT jsonb_agg(x ORDER BY ord) FROM jsonb_array_elements(result->'directListings') WITH ORDINALITY t(x,ord)
   WHERE NOT paused AND NOT (x->>'id')::uuid=ANY(skipped_ids||coalesce(saved.skipped,'{}'))),'[]'));
END $fn$;
REVOKE ALL ON FUNCTION soulmate_web.direct_before_051(text,jsonb,uuid),soulmate_web.direct_connect_call(text,jsonb,uuid) FROM PUBLIC,anon,authenticated;
COMMIT;
