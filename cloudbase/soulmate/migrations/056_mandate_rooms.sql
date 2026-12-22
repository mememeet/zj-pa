BEGIN;

-- 032's summary is also used for direct seller visibility. Extend only the
-- broker preview, and only for a complete room expression, never a substring.
CREATE FUNCTION soulmate_web.mandate_preview(s soulmate_web.mandate_source) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE layout text;
BEGIN
 IF s.kind<>'buyer' OR s.summary ? 'rooms' THEN RETURN s.summary; END IF;
 IF s.room='live' THEN
  SELECT fields->>'rooms' INTO layout FROM anjia.demand_version
   WHERE demand_id=s.source_id AND revision=s.revision;
 ELSE
  SELECT fields->>'rooms' INTO layout FROM anjia_workbench.demand_version
   WHERE demand_id=s.source_id AND revision=s.revision;
 END IF;
 layout=replace(layout,' ','');
 IF layout ~ '^(至少|最少|不少于|不低于|只要|只看|仅限|必须是?)?[一二两三四五六七八九1-9][房室居]([一二两三123]厅)?([一二两三123]卫)?(及?以上|起步?)?$' THEN
  RETURN s.summary||jsonb_build_object('rooms',layout);
 END IF;
 RETURN s.summary;
END $fn$;

-- A grant and a recommendation opt-in are independent. Existing rows keep
-- their original projection. A new consent captures the exact saved revision.
ALTER TABLE soulmate_web.mandate ADD COLUMN approved_summary jsonb;
ALTER TABLE soulmate_web.mandate_recommendation ADD COLUMN approved_summary jsonb;

CREATE FUNCTION soulmate_web.capture_mandate_preview() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
BEGIN
 SELECT mandate_preview(s) INTO NEW.approved_summary FROM mandate_source s
  WHERE s.bot=NEW.principal_bot AND s.room=NEW.room AND s.kind=NEW.kind
   AND s.source_id=NEW.source_id AND s.revision=NEW.revision;
 RETURN NEW;
END $fn$;
CREATE TRIGGER capture_mandate_preview BEFORE INSERT ON soulmate_web.mandate
 FOR EACH ROW WHEN (NEW.kind='buyer') EXECUTE FUNCTION soulmate_web.capture_mandate_preview();
CREATE TRIGGER capture_recommendation_preview BEFORE INSERT OR UPDATE OF enabled ON soulmate_web.mandate_recommendation
 FOR EACH ROW WHEN (NEW.kind='buyer' AND NEW.enabled) EXECUTE FUNCTION soulmate_web.capture_mandate_preview();

CREATE OR REPLACE VIEW soulmate_web.mandate_active AS
 SELECT g.id,g.room,g.principal_bot,g.broker_bot,g.broker_id,g.client_no,g.kind,g.source_id,
  g.revision,g.consent_version,g.scope,g.created_at,g.prepared_at,g.focus,g.posted_at,g.revoked_at,
  g.city,coalesce(m.approved_summary,g.summary) summary,g.owner_id,g.name,g.status
 FROM soulmate_web.mandate_before_exclusivity g JOIN soulmate_web.mandate m ON m.id=g.id
 WHERE m.invalid_reason IS NULL AND soulmate_web.mandate_source_open(m.room,m.kind,m.source_id);

CREATE FUNCTION soulmate_web.recommendation_summary(space text,target uuid,rev int,fields jsonb)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
 SELECT coalesce((SELECT coalesce(r.approved_summary,mandate_summary(fields)) FROM mandate_recommendation r
  WHERE r.room=space AND r.kind='buyer' AND r.source_id=target AND r.revision=rev AND r.enabled),'{}')
$fn$;

-- Keep the existing visibility, withdrawal and invitation checks in place.
-- Change just the projections, including the grant written on group opening.
DO $projections$
DECLARE patch record; original text; updated text; ns text;
BEGIN
 FOR patch IN SELECT * FROM (VALUES
  ('mandate_panel_032(soulmate_web.mandate_party)',
   $old$'summary',s.summary,'consentVersion'$old$,
   $new$'summary',coalesce(a.summary,mandate_preview(s)),
    'recommendationSummary',CASE WHEN a.kind='buyer' THEN mandate_preview(s) END,'consentVersion'$new$),
  ('mandate_panel(soulmate_web.mandate_party)',
   $old$||jsonb_build_object('recommendations',$old$,
   $new$||CASE WHEN r.kind='buyer' AND r.enabled THEN
    jsonb_build_object('recommendationSummary',coalesce(r.approved_summary,mandate_summary(item->'summary')))
    ELSE '{}'::jsonb END
    ||jsonb_build_object('recommendations',$new$),
  ('scoped_business(text,uuid,text,text,jsonb,uuid)',
   'soulmate_web.mandate_summary(h.summary)',
   'soulmate_web.recommendation_summary($2,h.demand_id,h.revision,h.summary)'),
  ('agent_call_v8(text,text,jsonb,uuid)',
   $old$soulmate_web.mandate_summary(item->'summary')$old$,
   $new$(SELECT soulmate_web.recommendation_summary(
     coalesce((SELECT 'review:'||group_key FROM soulmate_web.review_member WHERE owner_id=$3),'live'),
     h.demand_id,h.revision,h.summary) FROM %1$I.handoff h WHERE h.id=(item->>'id')::uuid)$new$),
  ('match_before_046(text,jsonb,uuid)',
   'mandate_summary(h.fields)',
   'recommendation_summary(b.room,h.demand_id,h.revision,h.fields)'),
  ('match_card_before_mandate_guard(soulmate_web.broker_match,text)',
   'mandate_summary(v.fields)',
   $new$CASE WHEN viewer_role='broker' THEN recommendation_summary(m.room,m.demand_id,m.demand_revision,v.fields)
    ELSE mandate_summary(v.fields) END$new$),
  ('open_group_before_046(soulmate_web.broker_match)',
   $old$coalesce(d_fields,'{}'::jsonb)$old$,
   $new$recommendation_summary(m.room,m.demand_id,m.demand_revision,d_fields)$new$)
 ) AS edits(signature,previous,replacement) LOOP
  original=pg_get_functiondef(('soulmate_web.'||patch.signature)::regprocedure);
  updated=replace(original,patch.previous,patch.replacement);
  IF updated=original THEN RAISE EXCEPTION 'Missing summary projection in %',patch.signature; END IF;
  EXECUTE updated;
 END LOOP;

 -- Group history can outlive recommendation access. Revalidate copies on
 -- broker case reads, including old grants that stored unfiltered fields.
 FOREACH ns IN ARRAY ARRAY['anjia','anjia_workbench'] LOOP
  original=pg_get_functiondef(format('%I.journey_snapshot(%I.journey,uuid)',ns,ns)::regprocedure);
  updated=replace(original,$old$'grants',(SELECT coalesce(jsonb_agg(x),$old$,
   $new$'grants',(SELECT coalesce(jsonb_agg(CASE WHEN x#>'{fields,summary}' IS NULL THEN x
    ELSE jsonb_set(x,'{fields,summary}',coalesce((
     SELECT soulmate_web.recommendation_summary(m.room,m.demand_id,m.demand_revision,x#>'{fields,summary}')
     FROM soulmate_web.broker_match m WHERE m.id::text=c.data->>'match_id' AND m.case_id=c.id
      AND m.broker_id=who AND soulmate_web.mandate_match_allowed(m)
    ),'{}')) END),$new$);
  IF updated=original THEN RAISE EXCEPTION 'Missing grant projection in %',ns; END IF;
  EXECUTE updated;
 END LOOP;
END $projections$;

REVOKE ALL ON FUNCTION soulmate_web.mandate_preview(soulmate_web.mandate_source),
 soulmate_web.capture_mandate_preview(),soulmate_web.recommendation_summary(text,uuid,int,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
