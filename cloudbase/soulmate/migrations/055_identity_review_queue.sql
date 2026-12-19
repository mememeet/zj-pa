BEGIN;
-- A request created by an older client is not permission to verify a person.
ALTER TABLE soulmate_web.identity_review
 ADD COLUMN IF NOT EXISTS authorized_at timestamptz,
 ADD COLUMN IF NOT EXISTS authorization_version text,
 ADD COLUMN IF NOT EXISTS authorization_group text,
 ADD COLUMN IF NOT EXISTS authorization_after bigint NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS reviewed_by uuid,
 ADD COLUMN IF NOT EXISTS review_reason text;

-- This is a test fixture boundary, not an evidence upload endpoint. Only an
-- offline fixture owner can provide a result for a specific workbench request.
CREATE TABLE IF NOT EXISTS soulmate_web.identity_sample_receipt (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 receipt_order bigint GENERATED ALWAYS AS IDENTITY,
 review_id uuid NOT NULL REFERENCES soulmate_web.identity_review(id),
 actor uuid NOT NULL REFERENCES anjia_workbench.account(id),
 group_key text NOT NULL,
 outcome text NOT NULL CHECK (outcome IN ('matched','mismatch')),
 checked_at timestamptz NOT NULL DEFAULT now(),
 valid_until timestamptz NOT NULL,
 CHECK (isfinite(checked_at) AND isfinite(valid_until) AND valid_until>checked_at
        AND valid_until<=checked_at+interval '24 hours')
);
-- PostgreSQL now() is constant within a transaction. A later receipt can
-- supersede an earlier one at exactly the same check time.
CREATE INDEX IF NOT EXISTS identity_receipt_latest ON soulmate_web.identity_sample_receipt
 (review_id,checked_at DESC,receipt_order DESC);
ALTER TABLE soulmate_web.identity_sample_receipt ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON soulmate_web.identity_sample_receipt FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION soulmate_web.identity_authorization(owner_key text, authorize boolean)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE facts jsonb; ctx jsonb; ns text; who uuid; room text; signed_at timestamptz;
BEGIN
 facts=identity_state(owner_key,authorize);
 ctx=credit_actor(owner_key); ns=ctx->>'schema'; who=(ctx->>'actor')::uuid;
 SELECT group_key INTO room FROM review_member WHERE owner_id=owner_key;
 IF facts->>'realName'='pending' THEN
  IF authorize THEN
   UPDATE identity_review r SET authorized_at=now(),authorization_version='identity-v1',authorization_group=room,
    authorization_after=coalesce((SELECT max(s.receipt_order) FROM identity_sample_receipt s WHERE s.review_id=r.id),0)
    WHERE namespace=ns AND actor=who AND capability='real_name' AND status='pending'
     AND (authorized_at IS NULL OR authorized_at<=now()-interval '24 hours'
      OR authorization_group IS DISTINCT FROM room OR authorization_version IS DISTINCT FROM 'identity-v1');
  END IF;
  SELECT authorized_at INTO signed_at FROM identity_review
   WHERE namespace=ns AND actor=who AND status='pending' AND capability='real_name'
    AND authorization_version='identity-v1' AND authorization_group IS NOT DISTINCT FROM room
    AND authorized_at>now()-interval '24 hours';
 END IF;
 RETURN facts||jsonb_build_object('authorized',signed_at IS NOT NULL,'isolated',ns='anjia_workbench');
END $fn$;

-- Both the list and the decision use this projection. The latest result takes
-- precedence even when it is expired or negative. No fallback to an older match.
CREATE OR REPLACE FUNCTION soulmate_web.identity_review_queue(owner_key text, ctx jsonb)
RETURNS TABLE(review_id uuid, applicant_seat text, requested_at timestamptz, authorized_at timestamptz,
 receipt_id uuid, outcome text, checked_at timestamptz, valid_until timestamptz)
LANGUAGE sql STABLE SET search_path=pg_catalog,soulmate_web AS $fn$
 SELECT r.id,applicant.seat,r.requested_at,
   CASE WHEN r.authorization_version='identity-v1' AND r.authorized_at>now()-interval '24 hours'
     AND r.authorization_group IS NOT DISTINCT FROM staff.group_key THEN r.authorized_at END,
   e.id,e.outcome,e.checked_at,e.valid_until
 FROM identity_review r
 LEFT JOIN review_member staff ON staff.owner_id=owner_key AND staff.seat='ops'
 LEFT JOIN review_member applicant ON applicant.group_key=staff.group_key
    AND applicant.owner_id=owner_for_actor(r.namespace,r.actor)
 LEFT JOIN LATERAL (
   SELECT s.* FROM identity_sample_receipt s WHERE r.namespace='anjia_workbench'
    AND s.review_id=r.id AND s.actor=r.actor AND s.group_key=staff.group_key
    AND r.authorization_group=staff.group_key AND r.authorization_version='identity-v1'
    AND r.authorized_at>now()-interval '24 hours' AND s.checked_at>=r.authorized_at AND s.checked_at<=now()
    AND s.receipt_order>r.authorization_after
   ORDER BY s.checked_at DESC,s.receipt_order DESC LIMIT 1
 ) e ON e.valid_until>now()
 WHERE ctx->>'allowed'='true' AND r.namespace=ctx->>'schema' AND r.actor<>(ctx->>'actor')::uuid
  AND r.status='pending' AND r.capability='real_name'
  AND (r.namespace='anjia' OR (staff.group_key IS NOT NULL AND review_party(owner_key,r.actor)))
$fn$;

CREATE OR REPLACE FUNCTION soulmate_web.identity_ops(owner_key text, op text, arg jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE ctx jsonb=ops_context(owner_key); isolated boolean=ctx->>'mode'='isolated';
 item record; review_key uuid; actor_id uuid; reason text; result text; rows_json jsonb;
BEGIN
 IF ctx->>'allowed' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '仅运营人员可查看实名核验申请。'; END IF;
 IF op='opsReviewIdentity' THEN
  IF isolated IS NOT TRUE THEN RAISE EXCEPTION '正式实名核验通道尚不可用，申请保留待核对。'; END IF;
  reason=btrim(arg->>'reason'); result=arg->>'decision';
  IF arg-ARRAY['reviewId','receiptId','confirmed','decision','reason']<>'{}' OR
    arg->'confirmed' IS DISTINCT FROM 'true'::jsonb OR jsonb_typeof(arg->'reason') IS DISTINCT FROM 'string'
    OR length(coalesce(reason,'')) NOT BETWEEN 6 AND 240 OR result IS NULL OR result NOT IN ('verified','failed')
    THEN RAISE EXCEPTION '请核对授权和回执，并填写复核依据。'; END IF;
  review_key=(arg->>'reviewId')::uuid;
  SELECT actor INTO actor_id FROM identity_review WHERE id=review_key AND namespace='anjia_workbench'
   AND status='pending' AND capability='real_name' AND review_party(owner_key,actor);
  IF actor_id IS NULL THEN RAISE EXCEPTION '此实名申请不可处理或状态已变化。'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('identity:'||actor_id,0));
  PERFORM 1 FROM identity_review WHERE id=review_key FOR UPDATE;
  SELECT * INTO item FROM identity_review_queue(owner_key,ctx) WHERE review_id=review_key;
  IF NOT FOUND OR item.authorized_at IS NULL OR item.receipt_id IS NULL
     OR item.receipt_id IS DISTINCT FROM (arg->>'receiptId')::uuid THEN
   RAISE EXCEPTION '授权或核验回执无效，请重新核对。';
  END IF;
  IF (item.outcome='matched')<>(result='verified') THEN RAISE EXCEPTION '复核结论与核验回执不一致。'; END IF;
  PERFORM resolve_identity_review('anjia_workbench',review_key,item.receipt_id,result,item.valid_until);
  UPDATE identity_review SET reviewed_by=(ctx->>'actor')::uuid,review_reason=reason WHERE id=review_key;
 ELSIF op<>'opsIdentityReviews' OR arg IS DISTINCT FROM '{}'::jsonb THEN
  RAISE EXCEPTION '请从实名复核队列操作。';
 END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('reviewId',review_id,'seat',applicant_seat,'requestedAt',requested_at,
   'authorizedAt',authorized_at,'receiptId',receipt_id,'outcome',outcome,
   'checkedAt',checked_at,'validUntil',valid_until) ORDER BY requested_at,review_id),'[]')
  INTO rows_json FROM identity_review_queue(owner_key,ctx);
 RETURN jsonb_build_object('isolated',isolated,'items',rows_json);
END $fn$;

REVOKE ALL ON FUNCTION soulmate_web.identity_authorization(text,boolean),
 soulmate_web.identity_review_queue(text,jsonb),soulmate_web.identity_ops(text,text,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;

DO $wrap$
BEGIN
 IF to_regprocedure('public.soulmate_web_call_before_review_055(text,text,jsonb,uuid)') IS NOT NULL THEN RETURN; END IF;
 ALTER FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) RENAME TO soulmate_web_call_before_review_055;
 REVOKE ALL ON FUNCTION public.soulmate_web_call_before_review_055(text,text,jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role;
 CREATE FUNCTION public.soulmate_web_call(owner_key text,op text,arg jsonb DEFAULT '{}',request_key uuid DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,soulmate_web AS $fn$
 DECLARE answer jsonb; clients jsonb;
 BEGIN
  IF op IN ('identityStatus','authorizeIdentityReview','opsIdentityReviews','opsReviewIdentity') THEN
   BEGIN
    IF owner_key IS NULL OR length(btrim(owner_key)) NOT BETWEEN 3 AND 200 THEN RAISE EXCEPTION '请先登录。'; END IF;
    IF op IN ('opsIdentityReviews','opsReviewIdentity') THEN RETURN identity_ops(owner_key,op,arg); END IF;
    IF (op='identityStatus' AND arg IS DISTINCT FROM '{}'::jsonb) OR (op='authorizeIdentityReview'
      AND arg IS DISTINCT FROM '{"authorized":true,"version":"identity-v1"}'::jsonb)
      THEN RAISE EXCEPTION '请使用本人账号明确授权本次实名核验。'; END IF;
    RETURN identity_authorization(owner_key,op='authorizeIdentityReview');
   EXCEPTION WHEN SQLSTATE 'P0001' THEN RETURN jsonb_build_object('_soulmate_error',SQLERRM);
   END;
  END IF;
  answer=public.soulmate_web_call_before_review_055(owner_key,op,arg,request_key);
  -- Enrich only the authorized broker detail returned by 038 and 049.
  -- Reuse the existing per-broker client number from 032 when available.
  IF op='opsBrokerDetail' AND answer ? 'affectedClients' THEN
   SELECT coalesce(jsonb_agg(item||jsonb_strip_nulls(jsonb_build_object('clientNo',n.client_no))
     ORDER BY ord),'[]') INTO clients
    FROM jsonb_array_elements(answer->'affectedClients') WITH ORDINALITY entries(item,ord)
    LEFT JOIN LATERAL (
     SELECT min(m.client_no) AS client_no FROM mandate m
     JOIN mandate_party p ON p.room=m.room AND p.bot=m.principal_bot
     WHERE m.broker_id=(arg->>'id')::uuid AND p.actor=(item->>'clientId')::uuid
       AND (m.room='live')=(answer->>'mode'='production')
    ) n ON true
    WHERE answer->>'mode'='production' OR review_party(owner_key,(item->>'clientId')::uuid);
   answer=jsonb_set(answer,'{affectedClients}',clients);
  END IF;
  RETURN answer;
 END $fn$;
 REVOKE ALL ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) FROM PUBLIC,anon,authenticated;
 GRANT EXECUTE ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) TO service_role;
END $wrap$;
COMMIT;
