import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { unicodeSql } from "./sql-ascii.cjs";

export async function prepareMigration(path) {
  const sql = await readFile(path, "utf8");
  const name = basename(path);
  if (!/^[0-9]{3}_[a-z0-9_]+\.sql$/.test(name)) throw Error("Invalid migration filename");
  const hash = createHash("sha256").update(sql).digest("hex");
  const body = sql.replace(/^BEGIN;\s*$/m, "").replace(/^COMMIT;\s*$/m, "");
  const wrapper = `BEGIN;
SELECT pg_advisory_xact_lock(hashtextextended('soulmate-web-migrations',0));
CREATE SCHEMA IF NOT EXISTS soulmate_web;
CREATE TABLE IF NOT EXISTS soulmate_web.migration(name text PRIMARY KEY,sha256 text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE soulmate_web.migration ENABLE ROW LEVEL SECURITY;
DO $soulmate_deploy$ BEGIN
 IF EXISTS(SELECT 1 FROM soulmate_web.migration WHERE name='${name}') THEN
  IF NOT EXISTS(SELECT 1 FROM soulmate_web.migration WHERE name='${name}' AND sha256='${hash}') THEN RAISE EXCEPTION 'Applied migration differs from source'; END IF;
  RETURN;
 END IF;
 ${body}
 INSERT INTO soulmate_web.migration(name,sha256) VALUES('${name}','${hash}');
END $soulmate_deploy$;
COMMIT;`;
  return unicodeSql(wrapper);
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.stdout.write(
    await prepareMigration(
      process.argv[2] || fileURLToPath(new URL("../migrations/001_soulmate.sql", import.meta.url)),
    ),
  );
}
