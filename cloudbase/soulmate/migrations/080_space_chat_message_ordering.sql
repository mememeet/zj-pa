-- 080_space_chat_message_ordering.sql
-- Ensure user messages always precede assistant replies inserted in the same
-- transaction in soulmate_web.space_chat_message.

UPDATE soulmate_web.space_chat_message a
   SET created_at = a.created_at + interval '1 millisecond'
 WHERE a.kind = 'assistant'
   AND EXISTS (
     SELECT 1 FROM soulmate_web.space_chat_message u
      WHERE u.owner_id = a.owner_id
        AND u.domain = a.domain
        AND u.kind = 'user'
        AND u.created_at = a.created_at
   );

DO $patch_space_call$
DECLARE
 body text;
 patched text;
BEGIN
 IF to_regprocedure('soulmate_web.space_call(text,jsonb,uuid)') IS NOT NULL THEN
  body := pg_get_functiondef('soulmate_web.space_call(text,jsonb,uuid)'::regprocedure);
  patched := replace(
   body,
   'ORDER BY c.created_at ASC), ''[]''::jsonb)',
   'ORDER BY c.created_at ASC, CASE WHEN c.kind = ''user'' THEN 0 ELSE 1 END ASC, c.id ASC), ''[]''::jsonb)'
  );
  patched := replace(
   patched,
   'ORDER BY created_at DESC LIMIT 40',
   'ORDER BY created_at DESC, CASE WHEN kind = ''assistant'' THEN 0 ELSE 1 END ASC, id DESC LIMIT 40'
  );
  patched := replace(
   patched,
   'VALUES(owner_key, dom, ''assistant'', left(btrim(arg->>''assistantReply''), 3000));',
   'VALUES(owner_key, dom, ''assistant'', left(btrim(arg->>''assistantReply''), 3000), now() + interval ''1 millisecond'');'
  );
  patched := replace(
   patched,
   'INSERT INTO soulmate_web.space_chat_message(owner_id, domain, kind, body)
   VALUES(owner_key, dom, ''assistant'', left(btrim(arg->>''assistantReply''), 3000), now() + interval ''1 millisecond'');',
   'INSERT INTO soulmate_web.space_chat_message(owner_id, domain, kind, body, created_at)
   VALUES(owner_key, dom, ''assistant'', left(btrim(arg->>''assistantReply''), 3000), now() + interval ''1 millisecond'');'
  );
  IF patched <> body THEN
   EXECUTE patched;
  END IF;
 END IF;
END $patch_space_call$;
