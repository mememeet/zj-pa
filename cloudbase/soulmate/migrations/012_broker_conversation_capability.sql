BEGIN;
-- The broker's scoped snapshot omitted the capability used by the Web UI.
-- Expose only a permission boolean; retain the existing private-data projection.
DO $broker_capability$
DECLARE schema_key text; target regprocedure; body text; old_clause text; new_clause text;
BEGIN
 FOREACH schema_key IN ARRAY ARRAY['anjia','anjia_workbench'] LOOP
  target=to_regprocedure(format('%I.journey_snapshot(%I.journey,uuid)',schema_key,schema_key));
  body=pg_get_functiondef(target);
  old_clause='jsonb_build_object(''buyer_search'', c.data -> ''buyer_search''';
  -- pg_get_functiondef preserves the SQL body, including original whitespace.
  IF strpos(body,old_clause)=0 THEN old_clause='jsonb_build_object(''buyer_search'',c.data->''buyer_search'''; END IF;
  new_clause=format('jsonb_build_object(''conversation_open'',coalesce(c.data->>''conversation_open''=''true'' AND c.data->>''joint_buyer''=''true'' AND c.data->>''joint_seller''=''true'' AND EXISTS(SELECT FROM %1$I.journey_grant g JOIN %1$I.broker b ON b.account_id=g.broker_id WHERE g.case_id=c.id AND g.broker_id=who AND g.ended_at IS NULL AND g.expires_at>now() AND b.status=''approved''),false),''buyer_search'',c.data->''buyer_search''',schema_key);
  IF body IS NULL OR strpos(body,old_clause)=0 THEN RAISE EXCEPTION 'Broker snapshot patch target missing: %',target; END IF;
  EXECUTE replace(body,old_clause,new_clause);
 END LOOP;
END $broker_capability$;
COMMIT;
