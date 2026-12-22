-- A revised time invalidates earlier confirmations, including the broker's.
DO $upgrade$
DECLARE
 src text := pg_get_functiondef('soulmate_web.match_before_046(text,jsonb,uuid)'::regprocedure);
 old_guard text := $old$(NOT need_broker OR mt.broker_confirmed OR mt.combination='all_three')$old$;
 new_guard text := '(NOT need_broker OR mt.broker_confirmed)';
BEGIN
 IF strpos(src,old_guard)=0 AND strpos(src,new_guard)>0 THEN RETURN; END IF;
 IF array_length(string_to_array(src,old_guard),1)<>2 THEN
  RAISE EXCEPTION 'Expected the broker attendance check on meetup confirmation';
 END IF;
 EXECUTE replace(src,old_guard,new_guard);
END $upgrade$;

-- Reopen only upcoming meetings that lack a participant's consent. Keep all
-- prior answers and past visits. Clients holding an old revision must re-read.
DO $repair$
DECLARE recipient text;
BEGIN
 FOR recipient IN
  WITH corrected AS (
   UPDATE soulmate_web.group_meetup
      SET status='proposed',revision=revision+1,updated_at=now()
    WHERE combination='all_three' AND status='confirmed' AND scheduled_at>now()
      AND NOT (broker_confirmed AND buyer_confirmed AND seller_confirmed)
    RETURNING match_id
  )
  SELECT DISTINCT unnest(ARRAY[m.buyer_owner,m.seller_owner,m.broker_owner])
    FROM soulmate_web.broker_match m JOIN corrected c ON c.match_id=m.id ORDER BY 1
 LOOP
  PERFORM soulmate_web.signal(recipient);
 END LOOP;
END $repair$;
