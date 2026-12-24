BEGIN;
-- Cover newer RPC branches that return before the original identity wrapper.
ALTER FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) RENAME TO soulmate_web_call_before_community;
REVOKE ALL ON FUNCTION public.soulmate_web_call_before_community(text,text,jsonb,uuid)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.soulmate_web_call(owner_key text,op text,arg jsonb DEFAULT '{}',request_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE ctx jsonb; ns text; actor uuid; stopped boolean; room_key text; requirement text;
BEGIN
 IF owner_key IS NULL OR length(btrim(owner_key)) NOT BETWEEN 3 AND 200 THEN RAISE EXCEPTION '请先登录。'; END IF;
 requirement:=identity_requirement(owner_key,op,arg);
 -- The existing signed recovery timer already calls cloudReadyOwners when no user is online.
 IF op='cloudReadyOwners' AND owner_key='internal-worker' THEN
  FOR room_key IN SELECT DISTINCT room FROM contact_deadline
    WHERE NOT resolved AND answered_at IS NULL AND due_at<now() ORDER BY room
  LOOP
   PERFORM close_unanswered(room_key);
  END LOOP;
 ELSIF op IN ('bootstrap','jobListings','overviewContext','sellerMarket','submitPropertyInquiry','directConnect','brokerMatch','business','businessRead','mandates','billing','discoverySearch','newHome') THEN
  SELECT 'review:'||group_key INTO room_key FROM review_member WHERE owner_id=owner_key;
  PERFORM close_unanswered(coalesce(room_key,'live'));
 END IF;
 IF (requirement IS NOT NULL OR op IN ('send','overviewSend','overviewContext','overviewReceipt','overviewChoose','overviewApply','createAssistant',
     'retryRun','retryJob','discoverySearch','jobListings','businessRead','stepStart'))
   AND NOT (op='billing' AND arg->>'action'='commissionOrder') THEN
  ctx:=credit_actor(owner_key); ns:=ctx->>'schema'; actor:=(ctx->>'actor')::uuid;
  EXECUTE format('SELECT status=''expelled'' OR score<60 FROM %I.account_credit WHERE account_id=$1',ns)
   INTO stopped USING actor;
  IF stopped THEN RAISE EXCEPTION '账号已停用，仍可查账、退款或申诉。'; END IF;
 END IF;
 IF requirement IS NOT NULL THEN
  PERFORM require_identity(owner_key,requirement);
 END IF;
 IF op IN ('communityVote','cancelCommitment','requestJury','juryVote') THEN
  IF request_key IS NULL THEN RAISE EXCEPTION '缺少操作编号。'; END IF;
  ctx:=credit_actor(owner_key); ns:=ctx->>'schema'; actor:=(ctx->>'actor')::uuid;
  IF op IN ('requestJury','juryVote') THEN
   EXECUTE format('SELECT %I.jury_action($1,$2,$3)',ns) USING actor,op,arg;
  ELSE
   EXECUTE format('SELECT %I.community_action($1,$2,$3)',ns) USING actor,op,arg;
  END IF;
  PERFORM signal(owner_key);
  RETURN credit_profile(owner_key);
 END IF;
 RETURN public.soulmate_web_call_before_community(owner_key,op,arg,request_key);
EXCEPTION WHEN SQLSTATE 'P0001' THEN
 RETURN jsonb_build_object('_soulmate_error', SQLERRM);
END $fn$;
REVOKE ALL ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.soulmate_web_call(text,text,jsonb,uuid) TO service_role;
COMMIT;
