import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { prepareMigration } from "../scripts/prepare-migration.mjs";
export async function database({ until = "999", beforeMigration, identity = "sample" } = {}) {
  const db = new PGlite();
  await db.exec(`CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated;
 CREATE SCHEMA storage; CREATE SCHEMA auth;
 CREATE FUNCTION auth.uid() RETURNS text LANGUAGE sql STABLE AS $$SELECT current_setting('request.jwt.sub',true)$$;
 CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
 CREATE TABLE storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),bucket_id text REFERENCES storage.buckets(id),name text,owner_id text,metadata jsonb);
 ALTER TABLE storage.buckets ENABLE ROW LEVEL SECURITY; ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
 GRANT USAGE ON SCHEMA storage,auth TO authenticated,anon; GRANT ALL ON ALL TABLES IN SCHEMA storage TO authenticated,anon;
 CREATE SCHEMA anjia; CREATE TABLE anjia.migration(name text PRIMARY KEY,sha256 text NOT NULL);
 CREATE SCHEMA anjia_workbench; CREATE TABLE anjia_workbench.migration(name text PRIMARY KEY,sha256 text NOT NULL);
 CREATE TABLE anjia_workbench.developer(singleton boolean PRIMARY KEY, fingerprint text);`);
  const legacy = new URL("../anjia-migrations/", import.meta.url);
  for (const name of (await readdir(legacy)).filter((x) => x.endsWith(".sql")).sort()) {
    const source = await readFile(new URL(name, legacy), "utf8");
    await db.exec(source);
    if (!["007", "008", "009", "010"].includes(name.slice(0, 3))) {
      const copy = source
        .replace(/\banjia\b/g, "anjia_workbench")
        .replace(/\banjia_(business|health|journey)\b/g, "anjia_workbench_$1");
      await db.exec(copy);
    }
  }
  const dir = new URL("../migrations/", import.meta.url);
  for (const name of (await readdir(dir))
    .filter((x) => x.endsWith(".sql") && x.slice(0, 3) <= until)
    .sort()) {
    await beforeMigration?.(db, name);
    const sql = await prepareMigration(fileURLToPath(new URL(name, dir)));
    await db.exec(sql);
    await db.exec(sql);
  }
  // Older business samples start with the access prerequisites for their scenario.
  // Identity tests opt into fresh accounts. Raw SQL always executes the real guard.
  const prepareSample =
    identity === "sample" && until >= "049"
      ? (await import("./identity-sample.mjs")).prepareSample
      : null;
  const rpc = async (owner, op, arg = {}, request = randomUUID()) => {
    if (prepareSample) await prepareSample(db, owner, op, arg);
    const value = (
      await db.query("SELECT public.soulmate_web_call($1,$2,$3,$4) AS value", [
        owner,
        op,
        JSON.stringify(arg),
        request,
      ])
    ).rows[0].value;
    if (value?._soulmate_error) throw Error(value._soulmate_error);
    return value;
  };
  return { db, rpc };
}
