BEGIN;

CREATE TABLE IF NOT EXISTS soulmate_web.property_inquiry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL REFERENCES soulmate_web.account(owner_id),
  assistant_id uuid NOT NULL REFERENCES soulmate_web.assistant(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  item_key text NOT NULL,
  title text NOT NULL,
  city text NOT NULL DEFAULT '',
  district text NOT NULL DEFAULT '',
  price text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  visit_time text NOT NULL DEFAULT '',
  note text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'notified', 'contacted', 'closed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_id, request_id)
);

CREATE INDEX IF NOT EXISTS property_inquiry_owner_idx
  ON soulmate_web.property_inquiry (owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS property_inquiry_status_idx
  ON soulmate_web.property_inquiry (status, created_at DESC);

ALTER TABLE soulmate_web.property_inquiry ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON soulmate_web.property_inquiry FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION soulmate_web.submit_property_inquiry(
  owner_key text,
  arg jsonb,
  request_key uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pg_catalog, soulmate_web
AS $fn$
DECLARE
  v_assistant uuid;
  v_req uuid := coalesce(request_key, gen_random_uuid());
  v_item text := btrim(coalesce(arg->>'itemKey', ''));
  v_title text := btrim(coalesce(arg->>'title', ''));
  v_city text := btrim(coalesce(arg->>'city', ''));
  v_district text := btrim(coalesce(arg->>'district', ''));
  v_price text := btrim(coalesce(arg->>'price', ''));
  v_phone text := btrim(coalesce(arg->>'phone', ''));
  v_visit text := btrim(coalesce(arg->>'visitTime', ''));
  v_note text := btrim(coalesce(arg->>'note', ''));
  v_masked_phone text := '';
  v_existing record;
  v_inserted record;
  v_body text;
BEGIN
  IF owner_key IS NULL OR length(btrim(owner_key)) NOT BETWEEN 3 AND 200 THEN
    RAISE EXCEPTION '请先登录。';
  END IF;
  IF arg->'agreed' IS DISTINCT FROM 'true'::jsonb THEN
    RAISE EXCEPTION '请先勾选确认提交咨询意向。';
  END IF;
  IF length(v_item) = 0 OR length(v_item) > 200 OR length(v_title) = 0 OR length(v_title) > 160 THEN
    RAISE EXCEPTION '房源信息不完整，请重新选择后再试。';
  END IF;
  IF length(v_phone) > 0 AND v_phone !~ '^1[3-9][0-9]{9}$' THEN
    RAISE EXCEPTION '请输入有效的 11 位手机号码。';
  END IF;

  v_assistant := (arg->>'assistantId')::uuid;
  PERFORM 1 FROM soulmate_web.assistant
    WHERE id = v_assistant AND owner_id = owner_key AND role = 'buyer';
  IF NOT FOUND THEN
    RAISE EXCEPTION '当前买房知己不存在或无权操作。';
  END IF;

  SELECT * INTO v_existing
    FROM soulmate_web.property_inquiry
    WHERE owner_id = owner_key AND request_id = v_req;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'inquiry', jsonb_build_object(
        'id', v_existing.id,
        'itemKey', v_existing.item_key,
        'title', v_existing.title,
        'status', v_existing.status,
        'createdAt', v_existing.created_at
      )
    );
  END IF;

  INSERT INTO soulmate_web.property_inquiry (
    owner_id, assistant_id, request_id, item_key, title, city, district, price, phone, visit_time, note
  ) VALUES (
    owner_key, v_assistant, v_req, v_item, v_title, left(v_city, 40), left(v_district, 60),
    left(v_price, 60), v_phone, left(v_visit, 120), left(v_note, 600)
  )
  RETURNING * INTO v_inserted;

  IF length(v_phone) = 11 THEN
    v_masked_phone := left(v_phone, 3) || '****' || right(v_phone, 4);
  END IF;

  v_body := '已提交「' || v_title || '」咨询意向，已通知项目售楼部与平台运营跟进。'
    || CASE WHEN length(v_visit) > 0 THEN chr(10) || '期望时间：' || left(v_visit, 120) ELSE '' END
    || CASE WHEN length(v_masked_phone) > 0 THEN chr(10) || '预留电话：' || v_masked_phone ELSE '' END
    || CASE WHEN length(v_note) > 0 THEN chr(10) || '咨询说明：' || left(v_note, 300) ELSE '' END;

  INSERT INTO soulmate_web.message (assistant_id, kind, body, parts)
  VALUES (
    v_assistant,
    'event',
    v_body,
    jsonb_build_array(
      jsonb_build_object('action', 'propertyInquiry', 'inquiryId', v_inserted.id, 'itemKey', v_item)
    )
  );

  UPDATE soulmate_web.assistant SET updated_at = now() WHERE id = v_assistant;
  UPDATE public.soulmate_web_signal
    SET revision = revision + 1, changed_at = now()
    WHERE owner_id = owner_key;

  RETURN jsonb_build_object(
    'inquiry', jsonb_build_object(
      'id', v_inserted.id,
      'itemKey', v_inserted.item_key,
      'title', v_inserted.title,
      'status', v_inserted.status,
      'createdAt', v_inserted.created_at
    )
  );
END;
$fn$;

REVOKE ALL ON FUNCTION soulmate_web.submit_property_inquiry(text, jsonb, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

DO $wrap$
BEGIN
  IF to_regprocedure('public.soulmate_web_call_before_inquiry_065(text,text,jsonb,uuid)') IS NOT NULL THEN
    RETURN;
  END IF;
  ALTER FUNCTION public.soulmate_web_call(text, text, jsonb, uuid)
    RENAME TO soulmate_web_call_before_inquiry_065;
  REVOKE ALL ON FUNCTION public.soulmate_web_call_before_inquiry_065(text, text, jsonb, uuid)
    FROM PUBLIC, anon, authenticated, service_role;

  CREATE FUNCTION public.soulmate_web_call(
    owner_key text,
    op text,
    arg jsonb DEFAULT '{}',
    request_key uuid DEFAULT NULL
  )
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, soulmate_web
  AS $fn$
  BEGIN
    IF op = 'submitPropertyInquiry' THEN
      BEGIN
        RETURN soulmate_web.submit_property_inquiry(owner_key, arg, request_key);
      EXCEPTION WHEN SQLSTATE 'P0001' THEN
        RETURN jsonb_build_object('_soulmate_error', SQLERRM);
      END;
    END IF;
    RETURN public.soulmate_web_call_before_inquiry_065(owner_key, op, arg, request_key);
  END;
  $fn$;

  REVOKE ALL ON FUNCTION public.soulmate_web_call(text, text, jsonb, uuid)
    FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.soulmate_web_call(text, text, jsonb, uuid)
    TO service_role;
END $wrap$;

COMMIT;
