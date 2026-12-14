import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { database } from "./fixture.mjs";

const require = createRequire(import.meta.url);
const { createService } = require("../functions/soulmate/service.js");
const { secretBox } = require("../functions/soulmate/provider.js");

test("wait for enough information unless this turn explicitly requests a lookup", () => {
  const { lookupReady } = require("../functions/soulmate/intake.js");
  const state = {
    runs: [{ id: "r", message_id: "m" }],
    messages: [{ kind: "user", id: "m", body: "上海宝山" }],
    assistant: { role: "buyer" },
    business: {},
  };
  state.messages[0].body = "先看看";
  assert.equal(lookupReady(state, "r", {}, "先看看"), false);
  state.messages[0].body = "上海宝山";
  const location = { city: "上海", area: "宝山" };
  assert.equal(lookupReady(state, "r", location, "上海宝山"), false);
  state.business.demand = { fields: location };
  state.messages[0].body = "三房，100平";
  assert.equal(lookupReady(state, "r", { rooms: "三房", size: "100平" }, "先看看"), false);
  state.messages[0].body = "先看看";
  assert.equal(lookupReady(state, "r", {}, "先看看"), true);
  state.business.demand.fields.rooms = "三房";
  state.messages[0].body = "483万，先不要查";
  assert.equal(lookupReady(state, "r", { budget: "483万", deferSearch: true }), false);
});
test("buyer corrections stay private and broker onboarding follows account review", async (t) => {
  const { db, rpc } = await database();
  t.after(() => db.close());
  const box = secretBox(Buffer.alloc(32, 3).toString("base64"));
  const lib = await import("../.build/function/agent-runtime.mjs");
  let profile;
  const service = createService({
    rpc,
    box,
    runtime: async () => ({
      ...lib,
      PiCloudRuntime: class {
        async *run(request) {
          await request.executeTool("inspect_anjia", { profile }, "read");
          yield { type: "done", text: JSON.stringify({ reply: "收到。" }) };
        }
      },
    }),
  });
  for (const role of ["buyer", "broker", "ops"]) {
    const owner = `test-${role}`;
    await rpc(owner, "bootstrap");
    await db.query(
      "INSERT INTO soulmate_web.review_member(owner_id,seat,group_key) VALUES($1,$2,'intake-test')",
      [owner, role],
    );
  }
  async function setup(role) {
    const owner = `test-${role}`;
    const assistantId = (await rpc(owner, "createAssistant", { role })).assistant.id;
    await rpc(owner, "saveConnection", {
      label: "fixture",
      settings: { execution: "cloud", baseUrl: "https://models.example.com/v1", model: "fixture" },
      secret: box.seal("fixture"),
      assistantIds: [assistantId],
    });
    return {
      send: (text, data) => {
        profile = data;
        return service.dispatch(owner, { op: "send", input: { assistantId, text, assets: [] } });
      },
      read: () => rpc(owner, "state", { assistantId }),
      write: (action, input) =>
        service.dispatch(owner, {
          op: "business",
          requestId: randomUUID(),
          input: { assistantId, channel: "business", action, input, label: "确认" },
        }),
    };
  }
  const b = await setup("buyer");
  const first = await b.send("上海宝山", { city: "上海", area: "宝山", budget: "500万" });
  const id = first.business.demand.id;
  assert.equal(first.business.demand.fields.city, "上海");
  assert.ok(!first.business.demand.fields.budget);
  await b.send("三房，100平", { rooms: "三房", size: "100平" });
  const saved = await b.send("483万，不考虑通勤", { budget: "483万", commute: "不考虑通勤" });
  assert.equal(saved.proposals.length, 0);
  const d = saved.business.demand;
  assert.equal(d.id, id);
  assert.equal(d.revision, 3);
  assert.equal(d.fields.size, "100平");
  assert.equal(d.fields.area, "宝山");
  assert.equal(d.fields.budget, "483万");
  await b.send("顺便看看浦东呢", { temporary: true, area: "浦东" });
  assert.equal((await b.read()).business.demand.revision, 3);
  await b.write("confirm", {
    demand: id,
    revision: 3,
    city: "上海",
    audience: "approved_city_brokers",
  });
  const shared = await b.send("改到500万", { budget: "500万" });
  assert.equal(shared.business.demand.fields.budget, "483万");
  assert.equal(shared.assistant.buyer_changes.fields.budget, "500万");
  const handoff = shared.business.demand.handoff.id;
  await b.write("withdraw", { demand: id, revision: shared.business.demand.revision, handoff });
  assert.equal((await b.read()).business.demand.fields.budget, "500万");
  const r = await setup("broker");
  assert.equal(
    (await r.read()).messages[0].body,
    "你好，我是小安。请告诉我你的服务范围和从业信息，我会帮你准备审核资料。",
  );
  await r.send("上海宝山", { city: "上海", area: "宝山" });
  const application = {
    name: "测试经纪人",
    organization: "测试机构",
    city: "上海",
    verificationRef: "TEST",
    agreed: true,
  };
  const draft = await r.send("测试经纪人，测试机构", {
    name: application.name,
    organization: application.organization,
  });
  assert.equal(draft.business.brokerDraft.area, "宝山");
  assert.ok(!draft.business.broker);
  await assert.rejects(r.write("applyBroker", { ...application, agreed: false }));
  await r.write("applyBroker", application);
  assert.equal((await r.read()).business.broker.status, "pending");
  await assert.rejects(r.write("applyBroker", application));
  const brokerId = (await rpc("test-ops", "reviewOpsHome")).brokers[0].account_id;
  const review = (approve) =>
    service.dispatch("test-ops", {
      op: "reviewOperation",
      input: {
        action: "reviewBroker",
        input: { id: brokerId, approve, reason: approve ? "" : "请补充有效凭据" },
      },
    });
  await review(false);
  const returned = (await r.read()).business.broker;
  assert.equal(returned.status, "returned");
  assert.equal(returned.review_note, "请补充有效凭据");
  await r.write("applyBroker", { ...application, verificationRef: "TEST-NEW" });
  await review(true);
  assert.equal((await r.read()).business.broker.status, "approved");
  const again = await rpc("test-broker", "createAssistant", { role: "broker" });
  assert.equal(again.business.broker.status, "approved");
  assert.equal(again.business.brokerDraft.area, "宝山");
  assert.equal(again.business.broker.name, application.name);
});

test("same turn lookup and subsequent pages use budget, district, bedrooms and approximate size", async (t) => {
  const { db, rpc } = await database();
  t.after(() => db.close());
  const owner = "fixture-buyer";
  await rpc(owner, "bootstrap");
  const assistantId = (await rpc(owner, "createAssistant", { role: "buyer" })).assistant.id;
  const box = secretBox(Buffer.alloc(32, 3).toString("base64"));
  const lib = await import("../.build/function/agent-runtime.mjs");
  await rpc(owner, "saveConnection", {
    label: "fixture",
    settings: { execution: "cloud", baseUrl: "https://models.example.com/v1", model: "fixture" },
    secret: box.seal("fixture"),
    assistantIds: [assistantId],
  });
  await db.exec(`INSERT INTO anjia_catalog.batch(key,active) VALUES('b',true);
 INSERT INTO anjia_catalog.project(key,name,city,district,batch_key) VALUES('p','示例','上海','宝山','b');
 INSERT INTO anjia_catalog.item(key,project_key,kind,title,city,district,bedrooms,area_min_sqm,area_max_sqm,price_min_wan,status,source_key,batch_key)
 SELECT code,'p','resale_listing',code,'上海',area,n,sz,sz,cost,'reference','s','b' FROM
 (VALUES ('uncertain','宝山',null,100,420),('tooMuch','宝山',null,100,580),('near','宝山区',3,101,481),('far','宝山',3,75,400),('over','宝山',3,100,500),('two','宝山',2,100,400),('east','浦东',3,98,450)) v(code,area,n,sz,cost);
 INSERT INTO anjia.account(app_id,open_id) VALUES('fixture','seller');
 INSERT INTO anjia.listing(seller_id,city,area,title,rooms,price_wan,publication_consent_at,status)
 SELECT a.id,'上海',area,code,rooms,cost,now(),'published' FROM anjia.account a CROSS JOIN
 (VALUES ('match','宝山区','三房2厅2卫',450),('over','宝山','三房',500),('east','浦东','三房',450),('two','宝山','两房',400)) v(code,area,rooms,cost)
 WHERE a.app_id='fixture';`);
  let match;
  let offline = false;
  const service = createService({
    rpc: (user, op, arg, ...rest) => {
      if (offline && op === "businessRead" && arg.action === "catalogSearch")
        throw Error("offline");
      return rpc(user, op, arg, ...rest);
    },
    box,
    runtime: async () => ({
      ...lib,
      PiCloudRuntime: class {
        async *run(request) {
          await request.executeTool(
            "inspect_anjia",
            {
              profile: {
                city: "上海",
                area: "宝山",
                rooms: "三房",
                size: "100平",
                budget: offline ? "500万" : "483万",
              },
            },
            "inspect",
          );
          match = await request.executeTool("find_properties", { city: "上海" }, "search");
          yield { type: "done", text: JSON.stringify({ reply: "已查询。" }) };
        }
      },
    }),
  });
  const result = await service.dispatch(owner, {
    op: "send",
    input: { assistantId, text: "上海宝山，三房，100平，483万", assets: [] },
  });
  assert.deepEqual(
    match?.reference?.list.map((x) => x.key),
    ["near", "far"],
  );
  assert.deepEqual(
    match.authorizedListings.map((l) => l.title),
    ["match"],
  );
  assert.equal(match.rankingOnly.target_area_sqm, 100);
  assert.equal(match.applied.min_area_sqm, undefined);
  assert.equal(match.applied.max_area_sqm, undefined);
  assert.equal(match.applied.max_price_wan, 483);
  assert.equal(match.applied.bedrooms, 3);
  assert.deepEqual(
    match.reference.pending.map((x) => x.key),
    ["uncertain"],
  );
  assert.deepEqual(
    result.propertyCards?.items.map((x) => [x.ord, x.key, x.pending]),
    [
      [1, "near", false],
      [2, "far", false],
      [3, "uncertain", true],
    ],
  );
  assert.deepEqual(
    (await rpc(owner, "state", { assistantId })).propertyCards,
    result.propertyCards,
  );
  const demand = result.business.demand.id;
  const search = async (action, args = {}) =>
    (
      await service.dispatch(owner, {
        op: "businessRead",
        input: {
          assistantId,
          channel: action === "listings" ? "business" : "catalog",
          action,
          input: { city: "上海", demand, limit: 1, ...args },
        },
      })
    ).result;
  assert.equal((await search("catalogSearch")).list[0].key, "near");
  assert.equal((await search("catalogSearch", { offset: 1 })).list[0].key, "far");
  assert.equal((await search("catalogSearch", { district: "浦东" })).list[0].key, "east");
  assert.deepEqual(
    (await search("listings")).list.map((x) => x.title),
    ["match"],
  );
  assert.deepEqual(
    (await search("listings", { district: "浦东" })).list.map((x) => x.title),
    ["east"],
  );
  assert.equal((await rpc(owner, "state", { assistantId })).business.demand.fields.area, "宝山");
  assert.equal((await search("catalogSearch", { district: "西湖" })).total, 0);
  await db.exec("UPDATE anjia_catalog.item SET status='withdrawn' WHERE key='near'");
  assert.deepEqual(
    (await rpc(owner, "state", { assistantId })).propertyCards.items.map((x) => x.ord),
    [2, 3],
  );
  offline = true;
  const retry = await service.dispatch(owner, {
    op: "send",
    input: { assistantId, text: "改到500万", assets: [] },
  });
  assert.equal(match.ok, false);
  assert.equal(retry.business.demand.id, demand);
  assert.equal(retry.business.demand.fields.budget, "500万");
  offline = false;
  assert.equal((await search("catalogSearch")).list[0].key, "over");
  assert.equal((await rpc(owner, "state", { assistantId })).business.demand.revision, 2);
});
