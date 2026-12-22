BEGIN;
-- The message and the private draft share one transaction. Do not commit a
-- receipt when a downstream draft rule normalized or ignored the proposed time.
ALTER FUNCTION soulmate_web.save_seller_home(text,uuid,jsonb)
  RENAME TO save_seller_home_before_time_check;
CREATE FUNCTION soulmate_web.save_seller_home(owner_key text,bot_key uuid,change_set jsonb)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE expected text=change_set#>>'{data,viewingTime}';
BEGIN
  PERFORM save_seller_home_before_time_check(owner_key,bot_key,change_set);
  IF expected IS NOT NULL AND NOT EXISTS (
    SELECT FROM jsonb_array_elements(
      scoped_business(owner_key,bot_key,'journey','home','{}',NULL)->'drafts'
    ) d
    WHERE d->>'listing_id' IS NULL
      AND (NOT (change_set ? 'draft') OR d->>'id'=change_set->>'draft')
      AND d#>>'{body,viewingTime}'=expected
  ) THEN
    RAISE EXCEPTION '可看时间未能保存，请重新打开房屋核对。';
  END IF;
END $fn$;
REVOKE ALL ON FUNCTION soulmate_web.save_seller_home(text,uuid,jsonb) FROM PUBLIC;
COMMIT;
