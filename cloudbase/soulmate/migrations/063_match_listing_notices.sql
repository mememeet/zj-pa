-- Listing and visibility triggers use the seller's actor and owner IDs respectively.
-- Group chat is stored on the journey, in the same schema as the listing.
CREATE OR REPLACE FUNCTION soulmate_web.notify_match_listing_event(
 ns text, target_listing_id uuid, actor_owner text, change_msg text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE m record;
BEGIN
 IF ns IS NULL OR ns NOT IN ('anjia','anjia_workbench') THEN
  RAISE EXCEPTION 'Unknown listing namespace';
 END IF;
 FOR m IN
  SELECT id,case_id,status,seller_id,buyer_id,broker_id
  FROM soulmate_web.broker_match
  WHERE listing_id=target_listing_id AND status IN ('invited','open')
    AND (room='live')=(ns='anjia') AND broker_access_ended_at IS NULL
    AND actor_owner IN (seller_owner,seller_id::text)
  ORDER BY id
 LOOP
  IF m.status='open' AND m.case_id IS NOT NULL THEN
   EXECUTE format('INSERT INTO %I.journey_message(case_id,actor_id,kind,body)
     VALUES($1,$2,''meetup_notice'',$3)',ns)
    USING m.case_id,m.seller_id,change_msg;
  END IF;
  EXECUTE format($notice$
   INSERT INTO %I.system_message(account_id,category,severity,title,body,event_code,meta)
    SELECT recipient,'trade','warning','【撮合房源变更提醒】',$2,'listing_changed',$3
    FROM unnest($1::uuid[]) AS recipients(recipient) ORDER BY recipient
  $notice$,ns)
   USING ARRAY[m.buyer_id,m.broker_id],change_msg,
     jsonb_build_object('match_id',m.id,'listing_id',target_listing_id);
 END LOOP;
END $fn$;
REVOKE ALL ON FUNCTION soulmate_web.notify_match_listing_event(text,uuid,text,text) FROM PUBLIC;
