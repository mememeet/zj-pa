BEGIN;
UPDATE storage.buckets SET allowed_mime_types=array_append(allowed_mime_types,'video/mp4')
 WHERE id='soulmate-web-assets' AND NOT public AND NOT ('video/mp4'=ANY(allowed_mime_types));
COMMIT;
