BEGIN;

-- 030's seller_contact and 032's mandate_label rejected strings with 7+ total
-- digits, which falsely flagged built-in real-estate budget/area ranges like
-- "800-1000万" or "1000-1500万" and silently dropped buyer budget from
-- mandate_summary, directConnect and brokerMatch.
CREATE OR REPLACE FUNCTION soulmate_web.seller_contact(value text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $fn$
 SELECT regexp_replace(
   regexp_replace(coalesce(value, ''), '\m[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}\M', ' ', 'g'),
   '[0-9]+(\.[0-9]+)?[[:space:]]*[-–—~至到][[:space:]]*[0-9]+(\.[0-9]+)?[[:space:]]*(万元?|平(方米|米)?|㎡|元|米|分钟)',
   ' ',
   'g'
 ) ~* '(@|＠|https?://|微信(号)?[[:space:]:：]*[a-z0-9_-]+|身份证号|([0-9０-９][[:space:]()-]*){7})'
$fn$;

CREATE OR REPLACE FUNCTION soulmate_web.mandate_label(value text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $fn$
 SELECT CASE WHEN length(value)<=60 AND value !~* '(@|微信|电话|手机|证件|身份证|https?://|[[:cntrl:]])'
   AND length(regexp_replace(
     regexp_replace(
       value,
       '[0-9]+(\.[0-9]+)?[[:space:]]*[-–—~至到][[:space:]]*[0-9]+(\.[0-9]+)?[[:space:]]*(万元?|平(方米|米)?|㎡|元|米|分钟)',
       ' ',
       'g'
     ),
     '[^0-9０-９]', '', 'g'
   ))<7 THEN value END
$fn$;

-- 045 removed free-text facts from brokerMatch.overview listings without
-- exposing safe numeric grossAreaSqm, causing every buyer with an area range
-- to get zero auto-match suggestions. Expose only the numeric grossAreaSqm.
DO $patch_area$
DECLARE
  fn_name text;
  orig text;
  body text;
BEGIN
  fn_name := CASE
    WHEN to_regprocedure('soulmate_web.match_before_046(text,jsonb,uuid)') IS NOT NULL
      THEN 'soulmate_web.match_before_046(text,jsonb,uuid)'
    WHEN to_regprocedure('soulmate_web.match_before_054(text,jsonb,uuid)') IS NOT NULL
      THEN 'soulmate_web.match_before_054(text,jsonb,uuid)'
    ELSE 'soulmate_web.broker_match_call(text,jsonb,uuid)'
  END;
  orig := pg_get_functiondef(fn_name::regprocedure);
  IF strpos(orig, '''profile'',CASE WHEN l_extra.area_sqm') = 0 THEN
    body := replace(
      orig,
      $a$SELECT facts FROM anjia.listing WHERE NOT sandbox AND id=s.source_id
     UNION ALL
     SELECT facts FROM anjia_workbench.listing WHERE sandbox AND id=s.source_id$a$,
      $b$SELECT facts, coalesce(
       (profile#>>'{unit,grossAreaSqm}')::numeric,
       (substring(coalesce(facts,'') FROM '([0-9]+(?:\.[0-9]+)?)[[:space:]]*(?:平|㎡|m2|平米|平方米)'))::numeric,
       (SELECT (substring(coalesce(d.body->>'size','') FROM '([0-9]+(?:\.[0-9]+)?)'))::numeric
        FROM anjia.journey_draft d WHERE d.listing_id=listing.id ORDER BY d.revision DESC LIMIT 1)
     ) AS area_sqm FROM anjia.listing WHERE NOT sandbox AND id=s.source_id
     UNION ALL
     SELECT facts, coalesce(
       (profile#>>'{unit,grossAreaSqm}')::numeric,
       (substring(coalesce(facts,'') FROM '([0-9]+(?:\.[0-9]+)?)[[:space:]]*(?:平|㎡|m2|平米|平方米)'))::numeric,
       (SELECT (substring(coalesce(d.body->>'size','') FROM '([0-9]+(?:\.[0-9]+)?)'))::numeric
        FROM anjia_workbench.journey_draft d WHERE d.listing_id=listing.id ORDER BY d.revision DESC LIMIT 1)
     ) AS area_sqm FROM anjia_workbench.listing WHERE sandbox AND id=s.source_id$b$
    );
    body := replace(
      body,
      $c$'photoCount',coalesce(cardinality(a.photos),0)$c$,
      $d$'profile',CASE WHEN l_extra.area_sqm IS NOT NULL THEN jsonb_build_object('unit',jsonb_build_object('grossAreaSqm',l_extra.area_sqm)) ELSE '{}'::jsonb END,'photoCount',coalesce(cardinality(a.photos),0)$d$
    );
    IF body <> orig THEN
      EXECUTE body;
    END IF;
  END IF;
END $patch_area$;

COMMIT;
