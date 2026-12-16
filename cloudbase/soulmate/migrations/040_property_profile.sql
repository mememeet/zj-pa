BEGIN;
-- Backwards-compatible canonical property profile storage on listings and
-- default verified-answer sync from seller consultations (opt-out per answer).

CREATE OR REPLACE FUNCTION soulmate_web.deep_merge_jsonb(base jsonb, patch jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $fn$
DECLARE
  result jsonb;
  k text;
  v jsonb;
BEGIN
  IF patch IS NULL OR jsonb_typeof(patch)<>'object' THEN
    RETURN coalesce(base,'{}'::jsonb);
  END IF;
  IF base IS NULL OR jsonb_typeof(base)<>'object' THEN
    RETURN patch;
  END IF;
  result=base;
  FOR k,v IN SELECT key,value FROM jsonb_each(patch) LOOP
    IF jsonb_typeof(result->k)='object' AND jsonb_typeof(v)='object' THEN
      result=jsonb_set(result,ARRAY[k],soulmate_web.deep_merge_jsonb(result->k,v),true);
    ELSE
      result=jsonb_set(result,ARRAY[k],v,true);
    END IF;
  END LOOP;
  RETURN result;
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.strip_private_property_profile(profile jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $fn$
DECLARE out_val jsonb;
BEGIN
  IF profile IS NULL OR jsonb_typeof(profile)<>'object' THEN RETURN '{}'::jsonb; END IF;
  out_val=profile;
  out_val=out_val #- '{unit,exactDoorNumber}';
  out_val=out_val #- '{transaction,pricing,sellerNetTargetWan}';
  out_val=out_val #- '{transaction,pricing,unclassifiedPriceWan}';
  out_val=out_val #- '{transaction,pricing,negotiabilityNote}';
  out_val=out_val #- '{transaction,ownershipAndLegal,evidenceRef}';
  out_val=out_val #- '{transaction,transactionTermsAndShowing,sellingReason}';
  out_val=out_val #- '{transaction,transactionTermsAndShowing,autoReplyEnabled}';
  RETURN out_val;
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.strip_private_field_meta(meta jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $fn$
  SELECT CASE
    WHEN meta IS NULL OR jsonb_typeof(meta)<>'object' THEN '{}'::jsonb
    ELSE coalesce((
      SELECT jsonb_object_agg(k,v)
      FROM jsonb_each(meta) AS e(k,v)
      WHERE k NOT IN (
        'unit.exactDoorNumber',
        'transaction.pricing.sellerNetTargetWan',
        'transaction.pricing.unclassifiedPriceWan',
        'transaction.pricing.negotiabilityNote',
        'transaction.ownershipAndLegal.evidenceRef',
        'transaction.transactionTermsAndShowing.sellingReason',
        'transaction.transactionTermsAndShowing.autoReplyEnabled'
      )
      AND coalesce(v->>'visibility','')<>'private'
    ),'{}'::jsonb)
  END
$fn$;

CREATE OR REPLACE FUNCTION soulmate_web.sync_verified_answer_to_listing(
  ns text,
  target_listing uuid,
  question_text text,
  answer_text text,
  payload jsonb
) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
  safe_profile_patch jsonb=soulmate_web.strip_private_property_profile(payload->'profile_patch');
  safe_meta_patch jsonb=soulmate_web.strip_private_field_meta(payload->'field_meta_patch');
  field_path text=nullif(btrim(coalesce(payload->>'field_path','')),'');
  qa_entry jsonb;
  current_profile jsonb;
  current_meta jsonb;
  qa_list jsonb;
  merged_profile jsonb;
BEGIN
  IF ns NOT IN ('anjia','anjia_workbench') THEN
    RAISE EXCEPTION 'Invalid listing schema.';
  END IF;
  IF field_path IN (
    'unit.exactDoorNumber',
    'transaction.pricing.sellerNetTargetWan',
    'transaction.pricing.unclassifiedPriceWan',
    'transaction.pricing.negotiabilityNote',
    'transaction.ownershipAndLegal.evidenceRef',
    'transaction.transactionTermsAndShowing.sellingReason',
    'transaction.transactionTermsAndShowing.autoReplyEnabled'
  ) THEN
    field_path=NULL;
  END IF;
  qa_entry=jsonb_strip_nulls(jsonb_build_object(
    'fieldPath',field_path,
    'question',coalesce(question_text,''),
    'answer',answer_text,
    'answeredBy','seller_human',
    'visibility','public',
    'answeredAt',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')
  ));
  EXECUTE format('SELECT profile,field_meta FROM %I.listing WHERE id=$1 FOR UPDATE',ns)
    INTO current_profile,current_meta USING target_listing;
  IF current_profile IS NULL THEN RETURN; END IF;
  merged_profile=soulmate_web.strip_private_property_profile(
    soulmate_web.deep_merge_jsonb(current_profile,safe_profile_patch)
  );
  qa_list=CASE
    WHEN jsonb_typeof(merged_profile#>'{transaction,verifiedQaHistory}')='array'
      THEN merged_profile#>'{transaction,verifiedQaHistory}'
    ELSE '[]'::jsonb
  END || jsonb_build_array(qa_entry);
  IF NOT (merged_profile ? 'transaction') OR jsonb_typeof(merged_profile->'transaction')<>'object' THEN
    merged_profile=jsonb_set(merged_profile,'{transaction}','{}'::jsonb,true);
  END IF;
  merged_profile=jsonb_set(merged_profile,'{transaction,verifiedQaHistory}',qa_list,true);
  -- Enriching verified facts/QA does not bump listing.revision so active cases stay valid.
  EXECUTE format('UPDATE %I.listing SET profile=$1,field_meta=$2,updated_at=now() WHERE id=$3',ns)
    USING merged_profile,coalesce(current_meta,'{}'::jsonb)||safe_meta_patch,target_listing;
END $fn$;

REVOKE ALL ON FUNCTION
  soulmate_web.deep_merge_jsonb(jsonb,jsonb),
  soulmate_web.strip_private_property_profile(jsonb),
  soulmate_web.strip_private_field_meta(jsonb),
  soulmate_web.sync_verified_answer_to_listing(text,uuid,text,text,jsonb)
FROM PUBLIC;

DO $migrate$
DECLARE
  ns text;
  fn_name text;
  body text;
  patched text;
BEGIN
  FOREACH ns IN ARRAY ARRAY['anjia','anjia_workbench'] LOOP
    IF to_regclass(ns||'.listing') IS NULL THEN CONTINUE; END IF;
    EXECUTE format('ALTER TABLE %I.listing ADD COLUMN IF NOT EXISTS profile jsonb NOT NULL DEFAULT ''{}''::jsonb',ns);
    EXECUTE format('ALTER TABLE %I.listing ADD COLUMN IF NOT EXISTS field_meta jsonb NOT NULL DEFAULT ''{}''::jsonb',ns);
    IF NOT EXISTS(
      SELECT 1 FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
      WHERE n.nspname=ns AND t.relname='listing' AND c.conname='listing_profile_object'
    ) THEN
      EXECUTE format('ALTER TABLE %I.listing ADD CONSTRAINT listing_profile_object CHECK (jsonb_typeof(profile)=''object'')',ns);
    END IF;
    IF NOT EXISTS(
      SELECT 1 FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
      WHERE n.nspname=ns AND t.relname='listing' AND c.conname='listing_field_meta_object'
    ) THEN
      EXECUTE format('ALTER TABLE %I.listing ADD CONSTRAINT listing_field_meta_object CHECK (jsonb_typeof(field_meta)=''object'')',ns);
    END IF;

    -- Patch read_business to return sanitized profile & field_meta on listings/sellerHome/opsHome
    IF to_regprocedure(ns||'.read_business(uuid,text,jsonb)') IS NOT NULL THEN
      body=pg_get_functiondef((ns||'.read_business(uuid,text,jsonb)')::regprocedure);
      patched=replace(
        body,
        'SELECT id,revision,title,city,area,rooms,price_wan,facts FROM listing',
        'SELECT id,revision,title,city,area,rooms,price_wan,facts,soulmate_web.strip_private_property_profile(profile) AS profile,soulmate_web.strip_private_field_meta(field_meta) AS field_meta FROM listing'
      );
      patched=replace(
        patched,
        'SELECT id,revision,title,city,area,rooms,price_wan,facts,',
        'SELECT id,revision,title,city,area,rooms,price_wan,facts,soulmate_web.strip_private_property_profile(profile) AS profile,soulmate_web.strip_private_field_meta(field_meta) AS field_meta,'
      );
      patched=replace(
        patched,
        'SELECT id,title,status,city,area,rooms,facts,price_wan,revision,review_note,updated_at FROM listing',
        'SELECT id,title,status,city,area,rooms,facts,soulmate_web.strip_private_property_profile(profile) AS profile,soulmate_web.strip_private_field_meta(field_meta) AS field_meta,price_wan,revision,review_note,updated_at FROM listing'
      );
      patched=replace(
        patched,
        'SELECT id,revision,title,city,area,rooms,price_wan,facts,updated_at FROM listing',
        'SELECT id,revision,title,city,area,rooms,price_wan,facts,soulmate_web.strip_private_property_profile(profile) AS profile,soulmate_web.strip_private_field_meta(field_meta) AS field_meta,updated_at FROM listing'
      );
      IF strpos(patched,'strip_private_property_profile(profile)')=0 THEN
        RAISE EXCEPTION 'Failed to patch %.read_business for listing profile',ns;
      END IF;
      EXECUTE patched;
    END IF;

    -- Patch public.anjia_journey / public.anjia_workbench_journey
    fn_name=CASE WHEN ns='anjia' THEN 'public.anjia_journey(text,text,text,jsonb,uuid)' ELSE 'public.anjia_workbench_journey(text,text,text,jsonb,uuid)' END;
    IF to_regprocedure(fn_name) IS NOT NULL THEN
      body=pg_get_functiondef(fn_name::regprocedure);
      patched=replace(
        body,
        'INSERT INTO listing(seller_id,city,area,title,rooms,price_wan,facts,publication_consent_at) VALUES(who,d.body->>''city'',d.body->>''area'',d.body->>''title'',d.body->>''rooms'',(d.body->>''price'')::numeric,coalesce(d.body->>''facts'',''''),now()) RETURNING * INTO l;',
        'INSERT INTO listing(seller_id,city,area,title,rooms,price_wan,facts,profile,field_meta,publication_consent_at) VALUES(who,d.body->>''city'',d.body->>''area'',d.body->>''title'',d.body->>''rooms'',(d.body->>''price'')::numeric,coalesce(d.body->>''facts'',''''),soulmate_web.strip_private_property_profile(coalesce(d.body->''profile'',''{}''::jsonb)),soulmate_web.strip_private_field_meta(coalesce(d.body->''fieldMeta'',d.body->''field_meta'',''{}''::jsonb)),now()) RETURNING * INTO l;'
      );
      patched=replace(
        patched,
        '''source'',jsonb_build_object(''id'',l.id,''revision'',l.revision,''title'',l.title,''facts'',l.facts,''price_wan'',l.price_wan)',
        '''source'',jsonb_build_object(''id'',l.id,''revision'',l.revision,''title'',l.title,''facts'',l.facts,''profile'',l.profile,''field_meta'',l.field_meta,''price_wan'',l.price_wan)'
      );
      patched=replace(
        patched,
        '''source'',jsonb_build_object(''id'',l.id,''revision'',l.revision,''facts'',l.facts,''price_wan'',l.price_wan)',
        '''source'',jsonb_build_object(''id'',l.id,''revision'',l.revision,''facts'',l.facts,''profile'',l.profile,''field_meta'',l.field_meta,''price_wan'',l.price_wan)'
      );
      patched=replace(
        patched,
        'INSERT INTO journey_message(case_id,actor_id,kind,body) VALUES(c.id,who,''seller_verified'',body->>''text'');',
        format(
          'INSERT INTO journey_message(case_id,actor_id,kind,body) VALUES(c.id,who,''seller_verified'',body->>''text''); IF coalesce(body->>''sync_to_profile'',''true'')<>''false'' THEN PERFORM soulmate_web.sync_verified_answer_to_listing(%L,l.id,coalesce(nullif(body->>''question'',''''),c.data->>''question'',''''),body->>''text'',body); END IF;',
          ns
        )
      );
      IF strpos(patched,'sync_verified_answer_to_listing')=0 OR strpos(patched,'strip_private_property_profile(coalesce(d.body')=0 THEN
        RAISE EXCEPTION 'Failed to patch % for property profile',fn_name;
      END IF;
      EXECUTE patched;
    END IF;
  END LOOP;

  -- Also expose sanitized canonical property profile in direct_connect_call(inspectListingData)
  -- so Buyer Agent due diligence inspects full R0/R1/R2 public fields without leaking private notes.
  IF to_regprocedure('soulmate_web.direct_connect_call(text,jsonb,uuid)') IS NOT NULL THEN
    body=pg_get_functiondef('soulmate_web.direct_connect_call(text,jsonb,uuid)'::regprocedure);
    IF strpos(body,'strip_private_property_profile(l.profile)')=0 THEN
      patched=replace(
        body,
        '''price'',l.price_wan,''facts'',coalesce(l.facts,''''),',
        '''price'',l.price_wan,''facts'',coalesce(l.facts,''''),''profile'',soulmate_web.strip_private_property_profile(l.profile),''fieldMeta'',soulmate_web.strip_private_field_meta(l.field_meta),'
      );
      patched=replace(
        patched,
        'SELECT id,revision,seller_id,title,city,area,rooms,price_wan,facts,updated_at FROM anjia.listing',
        'SELECT id,revision,seller_id,title,city,area,rooms,price_wan,facts,profile,field_meta,updated_at FROM anjia.listing'
      );
      patched=replace(
        patched,
        'SELECT id,revision,seller_id,title,city,area,rooms,price_wan,facts,updated_at FROM anjia_workbench.listing',
        'SELECT id,revision,seller_id,title,city,area,rooms,price_wan,facts,profile,field_meta,updated_at FROM anjia_workbench.listing'
      );
      patched=replace(
        patched,
        'SELECT id,revision,seller_id,title,city,area,rooms,price_wan,facts FROM anjia.listing WHERE NOT sandbox AND id=l_id AND status=''published'' AND seller_id<>person.actor',
        'SELECT id,revision,seller_id,title,city,area,rooms,price_wan,facts,profile,field_meta FROM anjia.listing WHERE NOT sandbox AND id=l_id AND status=''published'' AND seller_id<>person.actor'
      );
      patched=replace(
        patched,
        'SELECT id,revision,seller_id,title,city,area,rooms,price_wan,facts FROM anjia_workbench.listing WHERE sandbox AND id=l_id AND status=''published'' AND seller_id<>person.actor AND review_party(person.owner_id,seller_id)',
        'SELECT id,revision,seller_id,title,city,area,rooms,price_wan,facts,profile,field_meta FROM anjia_workbench.listing WHERE sandbox AND id=l_id AND status=''published'' AND seller_id<>person.actor AND review_party(person.owner_id,seller_id)'
      );
      IF strpos(patched,'strip_private_property_profile(l.profile)')=0 THEN
        RAISE EXCEPTION 'Failed to patch direct_connect_call for property profile';
      END IF;
      EXECUTE patched;
    END IF;
  END IF;
END $migrate$;
COMMIT;
