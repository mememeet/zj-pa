BEGIN;
-- Rebuild recent visual replies from successful reads. Never persist signed links.
CREATE FUNCTION soulmate_web.property_history(bot uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,soulmate_web AS $history$
 WITH turns AS (
   SELECT j.id,r.message_id,j.created_at,step.result FROM agent_job j JOIN run r ON r.id=j.id
   CROSS JOIN LATERAL (
    SELECT t.result FROM tool_step t WHERE t.job_id=j.id
      AND t.status='completed' AND t.tool_name='read_property'
    ORDER BY t.created_at DESC,t.execution_id DESC LIMIT 1
   ) step WHERE j.assistant_id=bot AND j.status='completed' AND j.source='chat'
   ORDER BY j.created_at DESC LIMIT 8
 ), selected AS (
   SELECT message_id,created_at,coalesce(result->>'view','overview') AS focus_kind,
    result->>'key' AS item_key
   FROM turns
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('key',i.key,'title',i.title,'focus_id',s.message_id,'focus_kind',s.focus_kind,
  'media',photos.images) ORDER BY s.created_at DESC),'[]')
 FROM selected s JOIN anjia_catalog.item i ON i.key=s.item_key AND i.status<>'withdrawn'
 JOIN anjia_catalog.batch b ON b.key=i.batch_key AND b.active
 CROSS JOIN LATERAL (
   SELECT jsonb_agg(x) images FROM (
    SELECT m.file_id,l.kind,l.caption,l.note FROM soulmate_web.card_media l JOIN anjia_catalog.media m ON m.sha256=l.sha256
    WHERE l.project_key=i.project_key AND (l.item_key=i.key OR l.item_key IS NULL)
    ORDER BY l.item_key IS NULL,l.position,l.key LIMIT 32
   ) x
 ) photos WHERE photos.images IS NOT NULL
$history$;
REVOKE ALL ON FUNCTION soulmate_web.property_history(uuid) FROM PUBLIC;
DO $patch$
DECLARE body text=pg_get_functiondef('soulmate_web.snapshot(text,uuid)'::regprocedure);
BEGIN
 body=replace(body,'''propertyCards'',CASE','''propertyHistory'',CASE WHEN a.role=''buyer'' THEN soulmate_web.property_history(a.id) END,''propertyCards'',CASE');
 IF strpos(body,'soulmate_web.property_history')=0 THEN RAISE EXCEPTION 'Unexpected card snapshot'; END IF;
 EXECUTE body;
END $patch$;
COMMIT;
