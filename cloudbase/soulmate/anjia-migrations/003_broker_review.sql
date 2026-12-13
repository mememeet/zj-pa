BEGIN;
ALTER TABLE anjia.broker DROP CONSTRAINT broker_status_check;
ALTER TABLE anjia.broker ADD CONSTRAINT broker_status_check CHECK (status IN ('pending','approved','returned','suspended'));
ALTER TABLE anjia.broker ADD COLUMN organization text, ADD COLUMN verification_ref text,
  ADD COLUMN covenant_version text, ADD COLUMN agreed_at timestamptz, ADD COLUMN review_note text NOT NULL DEFAULT '';
COMMIT;
