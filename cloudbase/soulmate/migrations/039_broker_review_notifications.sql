BEGIN;
-- Automatically push a clear status notification into the broker's assistant thread
-- whenever operations approves, returns, rejects, suspends, or restores their qualification.

CREATE FUNCTION soulmate_web.broker_return_field_label(field_key text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $fn$
 SELECT CASE field_key
  WHEN 'basic_info' THEN '基础信息'
  WHEN 'id_card_front' THEN '身份证人像面'
  WHEN 'id_card_back' THEN '身份证国徽面'
  WHEN 'face_snapshot' THEN '实人核身照'
  WHEN 'qualification_cert' THEN '行业资格证'
  WHEN 'business_license' THEN '机构营业执照'
  WHEN 'agency_filing' THEN '机构备案证明'
  WHEN 'employment_proof' THEN '门店在职/挂靠证明'
  ELSE field_key
 END
$fn$;

CREATE FUNCTION soulmate_web.notify_broker_review(ns text, broker_account_id uuid, arg jsonb) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 open_key text;
 broker_owner text;
 bot_id uuid;
 decision text;
 reason text := btrim(coalesce(arg->>'reason', ''));
 fields_text text := '';
 body_text text;
BEGIN
 IF ns = 'anjia' THEN
  SELECT open_id INTO open_key FROM anjia.account WHERE id = broker_account_id AND app_id = 'soulmate-web';
  IF open_key IS NULL OR left(open_key, 5) <> 'user:' THEN RETURN; END IF;
  broker_owner := substring(open_key FROM 6);
 ELSIF ns = 'anjia_workbench' THEN
  SELECT open_id INTO open_key FROM anjia_workbench.account WHERE id = broker_account_id AND app_id = 'pc-workbench';
  IF open_key IS NULL OR left(open_key, 20) <> 'soulmate-web-review:' THEN RETURN; END IF;
  broker_owner := substring(open_key FROM 21);
 ELSE
  RETURN;
 END IF;

 SELECT id INTO bot_id FROM soulmate_web.assistant
  WHERE owner_id = broker_owner AND role = 'broker'
  ORDER BY updated_at DESC, created_at ASC LIMIT 1;
 IF bot_id IS NULL THEN RETURN; END IF;

 decision := coalesce(
  nullif(btrim(coalesce(arg->>'decision', '')), ''),
  CASE WHEN arg->'approve' = 'true'::jsonb THEN 'approved' ELSE 'returned' END
 );

 IF jsonb_typeof(arg->'returnFields') = 'array' AND jsonb_array_length(arg->'returnFields') > 0 THEN
  SELECT string_agg(soulmate_web.broker_return_field_label(x), '、') INTO fields_text
   FROM jsonb_array_elements_text(arg->'returnFields') x;
 END IF;

 IF decision = 'approved' THEN
  body_text := '【审核通过】你的经纪人入驻申请已通过运营审核！现在可以打开「我的服务资料」查看接待与带看核对单、浏览本城已授权的买家找房需求并申请跟进。'
   || CASE WHEN reason <> '' THEN chr(10) || '审核备注：' || reason ELSE '' END;
 ELSIF decision = 'returned' THEN
  body_text := '【待补正】你的经纪人入驻申请已被运营退回补正。'
   || CASE WHEN reason <> '' THEN chr(10) || '退回原因：' || reason ELSE '' END
   || CASE WHEN fields_text <> '' THEN chr(10) || '需补正项：' || fields_text ELSE '' END
   || chr(10) || '请打开「我的服务资料」按提示修改并重新提交审核。';
 ELSIF decision = 'rejected' THEN
  body_text := '【未通过】你的经纪人入驻申请未通过运营审核。'
   || CASE WHEN reason <> '' THEN chr(10) || '未通过原因：' || reason ELSE '' END
   || chr(10) || '如需重新申请，请打开「我的服务资料」核对并更新证照后重新提交。';
 ELSIF decision = 'suspended' THEN
  body_text := '【资格已暂停】你的经纪人服务资格已被运营暂停，暂时无法查看或申请跟进新需求。'
   || CASE WHEN reason <> '' THEN chr(10) || '暂停原因：' || reason ELSE '' END;
 ELSIF decision = 'restored' THEN
  body_text := '【资格已恢复】你的经纪人服务资格已通过运营复核并恢复，现在可以继续查看本城授权需求并开展跟进服务。'
   || CASE WHEN reason <> '' THEN chr(10) || '复核说明：' || reason ELSE '' END;
 ELSE
  RETURN;
 END IF;

 INSERT INTO soulmate_web.message(assistant_id, kind, body, parts)
  VALUES(
   bot_id,
   'assistant',
   body_text,
   jsonb_build_array(jsonb_build_object(
    'type', 'broker_review_notice',
    'decision', decision,
    'reason', reason,
    'return_fields', coalesce(arg->'returnFields', '[]'::jsonb)
   ))
  );
 UPDATE soulmate_web.assistant SET updated_at = now() WHERE id = bot_id;
 PERFORM soulmate_web.signal(broker_owner);
END $fn$;

CREATE OR REPLACE FUNCTION soulmate_web.ops_operate(owner_key text, action text, input jsonb, request_key uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,soulmate_web AS $fn$
DECLARE
 ctx jsonb := soulmate_web.ops_context(owner_key);
 isolated boolean := (ctx->>'mode') = 'isolated';
 result jsonb;
BEGIN
 IF (ctx->>'allowed') IS DISTINCT FROM 'true' THEN
  RAISE EXCEPTION '仅运营人员可以执行审核操作。';
 END IF;
 IF isolated THEN
  result := soulmate_web.review_ops(owner_key, action, input, request_key);
  IF action = 'reviewBroker' THEN
   PERFORM soulmate_web.notify_broker_review('anjia_workbench', (input->>'id')::uuid, input);
  END IF;
  RETURN result;
 END IF;
 IF action NOT IN ('reviewBroker', 'reviewListing') THEN
  RAISE EXCEPTION '正式运营后台仅开放资质与房源审核操作。';
 END IF;
 result := public.anjia_business('soulmate-web', 'user:'||owner_key, action, input, request_key);
 IF result ? '_business_error' THEN RAISE EXCEPTION '%', result->>'_business_error'; END IF;
 IF action = 'reviewBroker' THEN
  PERFORM soulmate_web.notify_broker_review('anjia', (input->>'id')::uuid, input);
 END IF;
 RETURN result;
END $fn$;

REVOKE ALL ON FUNCTION
 soulmate_web.broker_return_field_label(text),
 soulmate_web.notify_broker_review(text,uuid,jsonb),
 soulmate_web.ops_operate(text,text,jsonb,uuid)
FROM PUBLIC;
COMMIT;
