import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { database } from "./fixture.mjs";

const require = createRequire(import.meta.url);
const { createService } = require("../functions/soulmate/service.js");
const { secretBox } = require("../functions/soulmate/provider.js");
const { quickIntake, lookupText } = require("../functions/soulmate/quick-intake.js");

test("only unambiguous private intake can use the short path", async () => {
  const state = {
    assistant: { role: "buyer" },
    business: {},
    journeys: {},
    runs: [{ id: "r", message_id: "m" }],
    messages: [{ id: "m", kind: "user", body: "三房、100平" }],
  };
  const job = { source: "chat", id: "r" };
  const plan = (raw) =>
    quickIntake({ job, context: { connection: {}, state } }, async () => {
      assert.ok(raw);
      return raw;
    });
  assert.deepEqual((await plan()).payload.profile, { rooms: "三房", size: "100平" });
  state.messages[0].body = "深圳市南山区，两房，85平，预算600万。帮我查一下房源？";
  const original = state.messages[0].body;
  state.messages[0].body = "帮我看看上海宝山的房子";
  const browse = await plan();
  assert.deepEqual(browse.search, {
    city: "上海",
    district: "宝山",
    requestQuote: state.messages[0].body,
  });
  assert.equal(browse.direct, true);
  state.messages[0].body = "上海宝山有哪些三房可以看？";
  const rooms = await plan();
  assert.deepEqual(rooms.payload.profile, { city: "上海", area: "宝山", rooms: "三房" });
  assert.equal(rooms.search.requestQuote, state.messages[0].body);
  state.messages[0].body = "第二个项目离哪个地铁站近？有图吗？";
  const empty = await plan();
  assert.equal(empty.direct, true);
  assert.equal(empty.readKey, undefined);
  assert.deepEqual(empty.payload, {});
  state.messages[0].body = original;
  const combined = await plan();
  assert.deepEqual(combined.payload.profile, {
    city: "深圳",
    area: "南山",
    rooms: "两房",
    size: "85平",
    budget: "600万",
  });
  assert.equal(combined.search.city, "深圳");
  state.messages[0].body = "杭州西湖，三房，450万左右";
  assert.equal(
    (await plan('{"city":"杭州","area":"西湖","rooms":"三房","budget":"450万左右"}')).direct,
    false,
  );
  state.messages[0].body = "上海房贷";
  assert.equal(await plan("{}"), null);
  state.messages[0].body = "三房、100平";
  state.business.demand = { handoff: { id: "s" } };
  assert.equal(await plan(), null);
  state.business = {};
  job.checkpoint = "saved";
  assert.equal(await plan(), null);
  delete job.checkpoint;
  state.assets = [{ file_id: "a" }];
  assert.equal(await plan(), null);
  state.assets = [];
  for (const body of [
    "帮我共享三房条件",
    "不要保存",
    "朋友想看两房",
    "换一套",
    "暂不查房",
    "帮我提交审核",
  ]) {
    state.messages[0].body = body;
    assert.equal(await plan(), null);
  }
  state.messages[0].body = "我想在上海买三房";
  for (const raw of [
    "{}",
    "bad",
    '{"city":"上海","budget":"400万"}',
    '{"temporary":true,"city":"上海"}',
    '{"city":"上海","search":"看看有哪些房源"}',
  ])
    assert.equal(await plan(raw), null);
  state.assistant.role = "broker";
  state.business.broker = { status: "pending" };
  assert.equal(await plan(), null);
  state.assistant.role = "seller";
  state.journeys.drafts = [{ body: { intake: true, size: "85平" } }];
  for (const priceKind of ["到手价", "挂牌价"]) {
    state.messages[0].body = priceKind + "450万";
    assert.deepEqual((await plan()).payload.home, { amount: "450万", priceKind });
  }
  state.messages[0].body = "450万";
  assert.deepEqual((await plan()).payload.home, { amount: "450万" });
  for (const body of [
    "面积改成95平，还是98平",
    "面积是90平到110平",
    "面积写错了，可能是95平",
    "面积改为90平，朝南吗",
    "面积改成100平，没装修",
  ]) {
    state.messages[0].body = body;
    assert.equal(await plan("{}"), null);
  }
  state.messages[0].body = "建筑面积更正为94.5平方米，南北通透、精装修";
  assert.deepEqual((await plan()).payload.home, {
    size: "94.5平方米",
    features: "南北通透、精装修",
  });
  state.journeys.drafts = [{ body: { intake: true } }, { body: { intake: true } }];
  assert.equal(await plan(), null);
  assert.notEqual(
    lookupText({ reference: { list: [] }, authorizedListings: [] }),
    lookupText({ ok: false }),
  );
});

test("short turns share audited lookup, atomic private writes and broker review boundaries", async (t) => {
  const { db, rpc } = await database();
  t.after(() => db.close());
  const box = secretBox(Buffer.alloc(32, 3).toString("base64"));
  let calls = 0,
    expected,
    lookups = 0,
    offline = false;
  const service = createService({
    rpc: (user, op, arg, ...args) => {
      if (op === "businessRead" && arg.action === "catalogSearch") {
        lookups++;
        if (offline) throw Error("offline");
      }
      return rpc(user, op, arg, ...args);
    },
    box,
    runtime: () => import("../.build/function/agent-runtime.mjs"),
    complete: async (_s, _k, m) => {
      calls++;
      assert.equal(m.length, 2);
      assert.ok(expected);
      return JSON.stringify(expected);
    },
  });
  async function setup(role) {
    const owner = `speed-${role}`;
    await rpc(owner, "bootstrap");
    await db.query(
      "INSERT INTO soulmate_web.review_member(owner_id,seat,group_key) VALUES($1,$2,'speed-test')",
      [owner, role],
    );
    const assistantId = (await rpc(owner, "createAssistant", { role })).assistant.id;
    await rpc(owner, "saveConnection", {
      label: "fixture",
      settings: { execution: "cloud", baseUrl: "https://models.example.com/v1", model: "fixture" },
      secret: box.seal("fixture"),
      assistantIds: [assistantId],
    });
    return async (text, data) => {
      const before = calls;
      expected = data;
      const result = await service.dispatch(owner, {
        op: "send",
        input: { assistantId, text, assets: [] },
      });
      assert.equal(calls - before, data ? 1 : 0);
      assert.equal(result.proposals.length, 0);
      assert.equal(result.runs.at(-1).status, "completed");
      return result;
    };
  }
  const location = { city: "上海", area: "浦东" };
  const buy = await setup("buyer");
  const a = await buy("上海浦东");
  await buy("两房，90平");
  assert.equal(lookups, 0);
  const b = await buy("380万，不考虑通勤");
  assert.equal(lookups, 1);
  assert.equal(b.business.demand.id, a.business.demand.id);
  assert.equal(b.business.demand.fields.budget, "380万");
  offline = true;
  const c = await buy("预算改成400万");
  assert.equal(lookups, 2);
  assert.equal(c.business.demand.fields.budget, "400万");
  assert.equal(c.business.demand.revision, 4);
  const sell = await setup("seller");
  await sell("上海浦东的三房，500万");
  const first = await sell("张江，110平，到手价");
  const changed = await sell("面积说错了，是108平，朝南，去年刚装修。");
  assert.equal(changed.journeys.drafts.length, 1);
  assert.equal(changed.journeys.drafts[0].id, first.journeys.drafts[0].id);
  const body = changed.journeys.drafts[0].body;
  assert.equal(body.size, "108平");
  assert.equal(body.features, "朝南，去年刚装修");
  assert.equal(body.netWan, 500);
  await sell("楼下有个很大的花园", { features: "楼下有个很大的花园" });
  assert.ok(!body.askingWan);
  const serve = await setup("broker");
  await serve("上海浦东");
  const identity = { name: "小林", organization: "测试机构" };
  await serve("我叫小林，所属机构是测试机构");
  await serve("怎么提交？");
  const guide = await serve("姓名和公司还要再填吗？我现在点哪里？");
  assert.deepEqual(guide.business.brokerDraft, { ...location, ...identity });
  assert.ok(!guide.business.broker);
});
