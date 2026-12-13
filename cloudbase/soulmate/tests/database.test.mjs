import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

test("database isolates assistants and owners, deduplicates writes, and fences late model results", async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated;
      CREATE SCHEMA storage; CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS text LANGUAGE sql STABLE AS $$SELECT current_setting('request.jwt.sub',true)$$;
      CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      CREATE TABLE storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),bucket_id text REFERENCES storage.buckets(id),name text,owner_id text,metadata jsonb);
      ALTER TABLE storage.buckets ENABLE ROW LEVEL SECURITY; ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
      GRANT USAGE ON SCHEMA storage,auth TO authenticated,anon; GRANT ALL ON ALL TABLES IN SCHEMA storage TO authenticated,anon;
      CREATE SCHEMA anjia; CREATE TABLE anjia.migration(name text PRIMARY KEY,sha256 text NOT NULL);`);
    const { readdir } = await import("node:fs/promises");
    const legacy = new URL("../anjia-migrations/", import.meta.url);
    for (const name of (await readdir(legacy)).filter((name) => name.endsWith(".sql")).sort()) {
      await db.exec(await readFile(new URL(name, legacy), "utf8"));
    }
    const { prepareMigration } = await import("../scripts/prepare-migration.mjs");
    const { fileURLToPath } = await import("node:url");
    for (const name of [
      "001_soulmate.sql",
      "002_assistant_names_and_catalog.sql",
      "003_private_pg_storage.sql",
      "004_account_workspaces.sql",
      "005_public_business_errors.sql",
    ]) {
      if (name === "004_account_workspaces.sql") {
        await db.exec(`INSERT INTO soulmate_web.account(owner_id) VALUES('owner-migrate');
          INSERT INTO soulmate_web.assistant(id,owner_id,role,name) VALUES('11111111-1111-4111-8111-111111111111','owner-migrate','buyer','买房助理');
          INSERT INTO anjia.account(id,app_id,open_id) VALUES('22222222-2222-4222-8222-222222222222','soulmate-web','11111111-1111-4111-8111-111111111111');
          INSERT INTO anjia.demand(id,owner_id) VALUES('33333333-3333-4333-8333-333333333333','22222222-2222-4222-8222-222222222222');
          INSERT INTO anjia.demand_version(demand_id,revision,fields) VALUES('33333333-3333-4333-8333-333333333333',1,'{"area":"宝山"}');`);
      }
      const prepared = await prepareMigration(
        fileURLToPath(new URL(`../migrations/${name}`, import.meta.url)),
      );
      await db.exec(prepared);
      await db.exec(prepared);
    }
    const call = async (owner, op, arg = {}, request = randomUUID()) => {
      const response = (
        await db.query("SELECT public.soulmate_web_call($1,$2,$3,$4) AS value", [
          owner,
          op,
          JSON.stringify(arg),
          request,
        ])
      ).rows[0].value;
      if (response?._soulmate_error) throw Error(response._soulmate_error);
      return response;
    };
    const migrated = await call("owner-migrate", "state", {
      assistantId: "11111111-1111-4111-8111-111111111111",
    });
    assert.equal(migrated.business.demand.id, "33333333-3333-4333-8333-333333333333");
    assert.equal(migrated.business.demand.fields.area, "宝山");
    const a = await call("owner-one", "createAssistant", { role: "buyer" }),
      b = await call("owner-one", "createAssistant", { role: "buyer" });
    assert.notEqual(a.assistant.id, b.assistant.id);
    const names = (await call("owner-one", "bootstrap")).assistants.map((item) => item.name);
    assert.equal(new Set(names).size, 2);
    const { createRequire } = await import("node:module");
    const { createService } = createRequire(import.meta.url)("../functions/soulmate/service.js");
    const service = createService({ rpc: call });
    const saved = await service.dispatch("owner-one", {
      op: "business",
      input: {
        assistantId: a.assistant.id,
        channel: "business",
        action: "create",
        input: { text: "上海宝山，预算500万以内，两居" },
        label: "确认找房条件",
      },
    });
    assert.equal(saved.state.business.demand.fields.area, "宝山");
    assert.equal(saved.state.business.demand.fields.rooms, "二居");
    assert.equal(
      (await call("owner-one", "state", { assistantId: b.assistant.id })).business.demand,
      null,
    );
    await assert.rejects(
      service.dispatch("owner-one", {
        op: "business",
        input: {
          assistantId: b.assistant.id,
          channel: "business",
          action: "privateNote",
          input: { demand: saved.state.business.demand.id, revision: 1, text: "cross assistant" },
          label: "private note",
        },
      }),
      /不属于当前助理/,
    );
    const seller = await call("owner-one", "createAssistant", { role: "seller" });
    const seller2 = await call("owner-one", "createAssistant", { role: "seller" });
    const published = await service.dispatch("owner-one", {
      op: "business",
      input: {
        assistantId: seller.assistant.id,
        channel: "business",
        action: "publish",
        input: {
          title: "local fixture",
          city: "上海",
          area: "宝山",
          rooms: "二居",
          price: 450,
          facts: "local test",
          consent: true,
        },
        label: "publish fixture",
      },
    });
    assert.equal(published.state.business.list.length, 1);
    assert.equal(
      (await call("owner-one", "state", { assistantId: seller2.assistant.id })).business.list
        .length,
      0,
    );
    const principal = (await db.query("SELECT soulmate_web.principal('owner-one') AS id")).rows[0]
      .id;
    assert.equal(
      (
        await db.query("SELECT owner_id FROM anjia.demand WHERE id=$1", [
          saved.state.business.demand.id,
        ])
      ).rows[0].owner_id,
      principal,
    );
    assert.equal(
      (await db.query("SELECT seller_id FROM anjia.listing WHERE id=$1", [published.result.id]))
        .rows[0].seller_id,
      principal,
    );
    await db.query("UPDATE anjia.listing SET status='published' WHERE id=$1", [
      published.result.id,
    ]);
    const ownListings = await service.dispatch("owner-one", {
      op: "businessRead",
      input: {
        assistantId: a.assistant.id,
        channel: "business",
        action: "listings",
        input: { city: "上海", demand: saved.state.business.demand.id },
      },
    });
    assert.equal(ownListings.result.list.length, 0);
    const broker = await call("owner-one", "createAssistant", { role: "broker" });
    const broker2 = await call("owner-one", "createAssistant", { role: "broker" });
    await service.dispatch("owner-one", {
      op: "business",
      input: {
        assistantId: broker.assistant.id,
        channel: "business",
        action: "applyBroker",
        input: {
          name: "本地测试",
          city: "上海",
          organization: "测试",
          verificationRef: "fixture",
          agreed: true,
        },
        label: "qualification fixture",
      },
    });
    const sharedQualification = await call("owner-one", "state", {
      assistantId: broker2.assistant.id,
    });
    assert.equal(sharedQualification.business.broker.name, "本地测试");
    assert.equal(sharedQualification.business.demand, null);
    const catalog = await service.dispatch("owner-one", {
      op: "businessRead",
      input: {
        assistantId: a.assistant.id,
        channel: "catalog",
        action: "catalogSearch",
        input: { demand: saved.state.business.demand.id, city: "上海", limit: 10 },
      },
    });
    assert.equal(catalog.result.filters.max_price_wan, 500);
    assert.equal(catalog.result.filters.bedrooms, 2);
    assert.equal(
      (await call("owner-one", "state", { assistantId: b.assistant.id })).business.demand,
      null,
    );
    await assert.rejects(call("owner-two", "state", { assistantId: a.assistant.id }), /权限/);
    const op = randomUUID();
    await call(
      "owner-one",
      "saveMemory",
      { assistantId: a.assistant.id, text: "只给第一位助理" },
      op,
    );
    await call(
      "owner-one",
      "saveMemory",
      { assistantId: a.assistant.id, text: "只给第一位助理" },
      op,
    );
    assert.equal((await call("owner-one", "bootstrap")).memories.length, 1);
    assert.equal(
      (await call("owner-one", "runtimeContext", { assistantId: b.assistant.id })).memories.length,
      0,
    );
    await assert.rejects(
      call("owner-one", "saveMemory", { assistantId: a.assistant.id, text: "different" }, op),
      /编号/,
    );
    await call("owner-one", "saveConnection", {
      label: "Test",
      settings: { baseUrl: "https://example.com/v1", model: "test" },
      secret: "encrypted-test-fixture",
      assistantIds: [a.assistant.id],
    });
    const boot = await call("owner-one", "bootstrap");
    assert.equal("secret" in boot.connections[0], false);
    assert.equal(
      (await call("owner-one", "runtimeContext", { assistantId: b.assistant.id })).connection,
      null,
    );
    const assistantId = a.assistant.id,
      request = randomUUID();
    const sent = await call(
      "owner-one",
      "send",
      { assistantId, text: "hello", assets: [] },
      request,
    );
    assert.equal(
      (await call("owner-one", "send", { assistantId, text: "hello", assets: [] }, request)).runId,
      sent.runId,
    );
    await assert.rejects(
      call("owner-one", "send", { assistantId, text: "another turn", assets: [] }),
      /还在回复/,
    );
    const runId = sent.runId,
      oldAttempt = randomUUID(),
      newAttempt = randomUUID();
    await call("owner-one", "claimRun", { assistantId, runId, attemptId: oldAttempt });
    await call("owner-one", "cancelRun", { assistantId, runId });
    await call("owner-one", "retryRun", { assistantId, runId });
    await call("owner-one", "claimRun", { assistantId, runId, attemptId: newAttempt });
    await call("owner-one", "finishRun", {
      assistantId,
      runId,
      attemptId: oldAttempt,
      text: "stale reply",
    });
    assert.equal(
      (await call("owner-one", "state", { assistantId })).messages.some(
        (m) => m.body === "stale reply",
      ),
      false,
    );
    await call("owner-one", "finishRun", {
      assistantId,
      runId,
      attemptId: newAttempt,
      text: "current reply",
      title: "测试助理",
    });
    const done = await call("owner-one", "state", { assistantId });
    assert.equal(done.messages.filter((m) => m.body === "current reply").length, 1);
    assert.equal(done.runs[0].status, "completed");
    assert.equal(
      (await call("owner-one", "state", { assistantId: b.assistant.id })).messages.length,
      1,
    );
    const intent = await call("owner-one", "assetIntent", {
      assistantId,
      name: "fixture.txt",
      mime: "text/plain",
      size: 5,
    });
    await assert.rejects(
      call("owner-one", "assetCommit", {
        assistantId: b.assistant.id,
        id: intent.id,
        fileId: `cloud://test/${intent.cloud_path}`,
      }),
      /素材/,
    );
    await assert.rejects(
      call("owner-one", "assetCommit", {
        assistantId,
        id: intent.id,
        fileId: "cloud://test/wrong",
      }),
      /素材/,
    );
    await assert.rejects(
      call("owner-one", "assetCommit", { assistantId, id: intent.id, fileId: intent.cloud_path }),
      /上传尚未完成/,
    );
    const path = intent.cloud_path.slice(intent.cloud_path.indexOf("/") + 1);
    await db.query("SELECT set_config('request.jwt.sub',$1,false)", ["owner-two"]);
    await db.exec("SET ROLE authenticated");
    await assert.rejects(
      db.query(
        "INSERT INTO storage.objects(bucket_id,name,owner_id,metadata) VALUES('soulmate-web-assets',$1,'owner-two',$2)",
        [path, JSON.stringify({ size: 5, mimetype: "text/plain" })],
      ),
      /row-level security/,
    );
    await db.exec("RESET ROLE");
    await db.query("SELECT set_config('request.jwt.sub',$1,false)", ["owner-one"]);
    await db.exec("SET ROLE authenticated");
    await db.query(
      "INSERT INTO storage.objects(bucket_id,name,owner_id,metadata) VALUES('soulmate-web-assets',$1,'owner-one',$2)",
      [path, JSON.stringify({ size: 5, mimetype: "text/plain" })],
    );
    await db.exec("RESET ROLE");
    const committed = await call("owner-one", "assetCommit", {
      assistantId,
      id: intent.id,
      fileId: intent.cloud_path,
    });
    assert.equal(committed.file_id, intent.cloud_path);
    await db.query("SELECT set_config('request.jwt.sub',$1,false)", ["owner-two"]);
    await db.exec("SET ROLE authenticated");
    assert.equal((await db.query("SELECT * FROM storage.objects")).rows.length, 0);
    await db.exec("RESET ROLE; SET ROLE anon");
    assert.equal((await db.query("SELECT * FROM storage.objects")).rows.length, 0);
    await db.exec("RESET ROLE; SET ROLE service_role");
    await assert.rejects(db.query("SELECT * FROM soulmate_web.connection"), /permission denied/);
    await assert.rejects(
      db.query("SELECT public.soulmate_web_call_internal('owner-one','bootstrap','{}',NULL)"),
      /permission denied/,
    );
    await db.exec("RESET ROLE");
    const managed = createService({
      rpc: (owner, op, arg, requestKey) => call(owner, op, arg, requestKey ?? null),
      box: { open: () => "server-owned-fixture-key" },
      defaultConnection: () => ({
        label: "Managed model",
        settings: {
          execution: "cloud",
          baseUrl: "https://example.com/v1",
          model: "fixture",
          reasoningEffort: "low",
          maxTokens: 8192,
        },
        encryptedSecret: "sealed-server-fixture",
      }),
    });
    const fresh = await managed.dispatch("wechat:fresh-user", {
      op: "createAssistant",
      input: { role: "buyer" },
    });
    const freshBoot = await managed.dispatch("wechat:fresh-user", { op: "bootstrap" });
    assert.equal(freshBoot.connections.length, 1);
    assert.deepEqual(freshBoot.connections[0].assistant_ids, [fresh.assistant.id]);
    assert.equal(freshBoot.connections[0].settings.reasoningEffort, "low");
    assert.equal("secret" in freshBoot.connections[0], false);
  } finally {
    await db.close();
  }
});
