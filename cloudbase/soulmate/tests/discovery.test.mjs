import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { database } from "./fixture.mjs";

const { createService } = createRequire(import.meta.url)("../functions/soulmate/service.js");

test("026 upgrade preserves existing home, role and session, public lookup requires revocable, edition-bound approval", async (t) => {
  const owner = "sample-upgrade";
  let previous;
  const { db, rpc } = await database({
    beforeMigration: async (db, name) => {
      if (!name.startsWith("027")) return;
      async function call(op, arg = {}) {
        return (
          await db.query("SELECT public.soulmate_web_call($1,$2,$3,$4) AS v", [
            owner,
            op,
            JSON.stringify(arg),
            randomUUID(),
          ])
        ).rows[0].v;
      }
      await call("bootstrap");
      const broker = await call("createAssistant", { role: "broker" });
      const buyer = await call("createAssistant", { role: "buyer" });
      previous = { broker: broker.assistant.id, buyer: buyer.assistant.id };
      await call("draft", { assistantId: previous.buyer, text: "升级前的草稿" });
      await db.exec(`INSERT INTO anjia_catalog.batch(key,active) VALUES('release',true);
    INSERT INTO anjia_catalog.project(key,name,city,district,address,batch_key)
    SELECT 'p'||n,'测试项目'||n,'上海','宝山','private-address','release' FROM generate_series(1,6) n;
    INSERT INTO anjia_catalog.item(key,project_key,kind,title,city,district,status,source_key,batch_key,attributes,price_min_wan)
    SELECT 'key-'||key,key,CASE WHEN key='p1' THEN 'resale_listing' ELSE 'new_home_product' END,
     'internal-title',city,district,'reference','private-source','release','{"phone":"private-contact"}',500
    FROM anjia_catalog.project;`);
    },
  });
  t.after(() => db.close());
  const { dispatch } = createService({ rpc });
  const call = (op, input) => dispatch(owner, { op, input });
  assert.equal(
    (await call("state", { assistantId: previous.buyer })).assistant.draft,
    "升级前的草稿",
  );
  assert.equal((await call("createAssistant", { role: "broker" })).assistant.id, previous.broker);
  const lookup = (extra = {}) =>
    call("discoverySearch", { city: "上海", district: "宝山", ...extra });
  assert.deepEqual((await lookup()).items, []);
  await assert.rejects(lookup({ messages: ["private"] }));
  await db.exec(`INSERT INTO soulmate_web.discovery_approval(item_key,batch_key,project_key,name,city,district,min_wan,expires_at)
 SELECT 'key-'||key,batch_key,key,name,city,district,500,now()+interval '1 day' FROM anjia_catalog.project`);
  const { items } = await lookup();
  assert.deepEqual(
    items.map((x) => x.name),
    ["测试项目2", "测试项目3", "测试项目4"],
  );
  assert.ok(!/internal|private|key-/.test(JSON.stringify(items)));
  const ref = items[0].path.split("=")[1];
  const resolve = () => call("discoveryResolve", { ref });
  await rpc("isolated", "bootstrap");
  await db.query(
    "INSERT INTO soulmate_web.review_member(owner_id,seat,group_key) VALUES ('isolated','buyer','fixture')",
  );
  assert.deepEqual((await rpc("isolated", "discoveryResolve", { ref })).items, []);
  const [item] = (await resolve()).items;
  assert.equal(item.key, "key-p2");
  const detail = await call("businessRead", {
    assistantId: previous.buyer,
    channel: "catalog",
    action: "catalogDetail",
    input: { key: item.key },
  });
  assert.equal(detail.result.key, item.key);
  await db.exec(
    "UPDATE soulmate_web.discovery_approval SET revoked_at=now() WHERE project_key='p2'; UPDATE anjia_catalog.item SET status='withdrawn' WHERE project_key='p3'; UPDATE anjia_catalog.item SET price_min_wan=600 WHERE project_key='p4'; UPDATE soulmate_web.discovery_approval SET reviewed_at=now()-interval '2 days',expires_at=now()-interval '1 day' WHERE project_key='p5'",
  );
  assert.deepEqual((await resolve()).items, []);
  assert.deepEqual(
    (await lookup()).items.map((x) => x.name),
    ["测试项目6"],
  );
  await db.exec("UPDATE anjia_catalog.batch SET active=false");
  assert.deepEqual((await lookup()).items, []);
  await db.exec("SET ROLE authenticated");
  await assert.rejects(db.query("SELECT * FROM soulmate_web.discovery_approval"));
});
