BEGIN;
-- Legacy cards have no verified seller mandate. Preserve the decision history.
UPDATE soulmate_web.proposal p SET status='expired',decided_at=now()
 FROM soulmate_web.assistant a
 WHERE a.id=p.assistant_id AND a.role='broker' AND p.action='draftCreate' AND p.status='pending';

-- The panel and the write must agree on the exact seller-authorized projection.
-- Lock the grant across both card creation and the confirmed draft transaction.
CREATE FUNCTION soulmate_web.check_draft_mandate(bot uuid, payload jsonb) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
BEGIN
 PERFORM 1 FROM mandate m JOIN mandate_active a ON a.id=m.id
  WHERE a.broker_bot=bot AND a.kind='seller' AND a.status='granted'
   AND a.scope IN ('prepare','post') AND a.id::text=payload->>'mandate'
   AND payload=jsonb_build_object('op','draftCreate',
     'mandate',a.id,'revision',a.revision,'data',a.summary||'{"source":"broker"}'::jsonb)
  FOR UPDATE OF m;
 IF NOT FOUND THEN RAISE EXCEPTION '请重新核对卖家委托、房屋版本和代拟范围。'; END IF;
END $fn$;

CREATE FUNCTION soulmate_web.guard_broker_draft() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
BEGIN
 IF NOT EXISTS(SELECT FROM assistant WHERE id=NEW.assistant_id AND role='broker') THEN RETURN NEW; END IF;
 IF NEW.channel<>'journey' THEN RAISE EXCEPTION '请核对代拟方式。'; END IF;
 PERFORM check_draft_mandate(NEW.assistant_id,NEW.input);
 IF EXISTS(SELECT FROM proposal p WHERE p.assistant_id=NEW.assistant_id AND p.action='draftCreate'
  AND p.status IN ('pending','confirmed') AND p.input->>'mandate'=NEW.input->>'mandate'
  AND (p.job_id,p.execution_id)<>(NEW.job_id,NEW.execution_id)) THEN
  RAISE EXCEPTION '这份委托已有房屋草稿或待确认建议。';
 END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER guard_broker_draft BEFORE INSERT ON soulmate_web.proposal
 FOR EACH ROW WHEN (NEW.action='draftCreate')
 EXECUTE FUNCTION soulmate_web.guard_broker_draft();

CREATE FUNCTION soulmate_web.expire_broker_draft() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
BEGIN
 UPDATE proposal SET status='expired',decided_at=now() WHERE assistant_id=NEW.broker_bot
  AND status='pending' AND action='draftCreate' AND input->>'mandate'=NEW.id::text;
 RETURN NEW;
END $fn$;
CREATE TRIGGER expire_broker_draft AFTER UPDATE OF revoked_at,invalid_reason,prepared_at ON soulmate_web.mandate
 FOR EACH ROW WHEN (NEW.kind='seller' AND
  (NEW.revoked_at IS NOT NULL OR NEW.invalid_reason IS NOT NULL OR NEW.prepared_at IS NOT NULL))
 EXECUTE FUNCTION soulmate_web.expire_broker_draft();

-- A direct business call must not bypass the owner's confirmation of the card.
ALTER FUNCTION soulmate_web.check_broker_access(text,text,jsonb) RENAME TO check_broker_access_before_057;
CREATE FUNCTION soulmate_web.check_broker_access(owner_key text,op text,arg jsonb)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE payload jsonb=CASE WHEN op='commitProposal' THEN arg->'business' ELSE arg END;
BEGIN
 PERFORM check_broker_access_before_057(owner_key,op,arg);
 IF payload->>'action'='draftCreate' AND EXISTS(SELECT FROM assistant WHERE owner_id=owner_key
   AND id=(payload->>'assistantId')::uuid AND role='broker') THEN
  IF op<>'commitProposal' OR NOT EXISTS(SELECT FROM proposal WHERE id=(arg->>'id')::uuid
     AND assistant_id=(payload->>'assistantId')::uuid AND action='draftCreate' AND input=payload->'input')
  THEN RAISE EXCEPTION '请本人核对卖家委托并确认代拟建议。'; END IF;
  PERFORM check_draft_mandate((payload->>'assistantId')::uuid,payload->'input');
 END IF;
END $fn$;
REVOKE ALL ON FUNCTION soulmate_web.guard_broker_draft(),soulmate_web.expire_broker_draft(),
 soulmate_web.check_draft_mandate(uuid,jsonb),soulmate_web.check_broker_access(text,text,jsonb),
 soulmate_web.check_broker_access_before_057(text,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
