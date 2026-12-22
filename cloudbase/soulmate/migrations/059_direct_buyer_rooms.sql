-- Only the buyer's own two reads can use the complete room constraint.
-- Seller leads and accepted direct connections retain their consent snapshots.
DO $fix$
DECLARE
 original text := pg_get_functiondef('soulmate_web.direct_before_046(text,jsonb,uuid)'::regprocedure);
 projection text := 's.summary INTO d_id,d_rev,b_city,d_fields';
BEGIN
 IF position('mandate_preview(s) INTO d_id,d_rev,b_city,d_fields' IN original)>0 THEN RETURN; END IF;
 IF array_length(string_to_array(original,projection),1)<>3 THEN
  RAISE EXCEPTION 'Expected buyer overview and inspection projections';
 END IF;
 EXECUTE replace(original,projection,'mandate_preview(s) INTO d_id,d_rev,b_city,d_fields');
END $fix$;
