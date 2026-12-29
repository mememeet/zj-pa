-- 077_broker_manual_review_and_city_change.sql
-- Default broker qualification applications to manual Ops review and allow
-- approved brokers to submit a service city change into pending review.

BEGIN;

DO $m77$
DECLARE
 ns text;
 body text;
 patched text;
BEGIN
 FOREACH ns IN ARRAY ARRAY['anjia', 'anjia_workbench'] LOOP
  SELECT pg_get_functiondef(p.oid)
    INTO body
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = ns AND p.proname = 'apply_broker_v2'
   LIMIT 1;

  IF body IS NULL THEN
   CONTINUE;
  END IF;

  -- Allow approved brokers submitting a city change to enter pending review,
  -- and default autoApprove to false unless explicitly requested as true.
  patched := replace(
   body,
   'coalesce(arg->''autoApprove'', ''true''::jsonb) = ''true''::jsonb',
   'coalesce(arg->''autoApprove'', ''false''::jsonb) = ''true''::jsonb'
  );
  patched := replace(
   patched,
   'IF existing.status NOT IN (''pending'', ''returned'', ''rejected'') THEN',
   'IF existing.status NOT IN (''pending'', ''returned'', ''rejected'') AND NOT (existing.status = ''approved'' AND v_city_change) THEN'
  );

  IF patched <> body THEN
   EXECUTE patched;
  END IF;
 END LOOP;
END $m77$;

COMMIT;
