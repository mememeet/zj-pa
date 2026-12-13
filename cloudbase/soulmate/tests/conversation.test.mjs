import assert from "node:assert/strict";
import { test } from "node:test";
import { interruptions, roles } from "../evals/conversation-cases.mjs";
import { intakeReply, lookupReady } from "../functions/soulmate/intake.js";
import { displayedItems } from "../functions/soulmate/property-visuals.js";
import { secretBox } from "../functions/soulmate/provider.js";
import { quickIntake } from "../functions/soulmate/quick-intake.js";
import { createService } from "../functions/soulmate/service.js";
import { database } from "./fixture.mjs";

const guides = ["甲园", "乙园"].map((name, i) => ({
  name,
  aliases: [name],
  item_key: String(i + 1),
  facts: { 车位: "地上十个", 交付: "时间待定", 交通: "附近有轨道交通", 物业费: "暂无凭据" },
  units: [],
  citation: "示例图册",
}));
const cards = guides.map((g, i) => ({ ord: i + 1, title: g.name, key: g.item_key }));
function turn(role, body, history = [], extra = {}) {
  const job = { id: "r", source: "chat" };
  const state = {
    assistant: { role },
    business: {},
    journeys: {},
    runs: [{ id: "r", message_id: "m" }],
    messages: [...history, { kind: "user", id: "m", body }],
    ...extra,
  };
  return { job, context: { state, connection: true, guides } };
}

test("interruptions and spoken corrections across all roles never become a profile, home or search", () => {
  const cases = interruptions();
  assert.equal(cases.length, 108);
  for (const { role, text, topic } of cases) {
    const history = [
      { kind: "user", body: "我在看甲园" },
      { kind: "assistant", body: "甲园的项目资料已打开。" },
    ];
    for (const prior of [[], history]) {
      assert.equal(quickIntake(turn(role, text, prior)), null, `${role} ${topic} ${text}`);
    }
  }
});

test("do not select the last read in a comparison or silently replace a missing ordinal", () => {
  const state = {
    propertyCards: { items: [cards[0], { ...cards[1], focus_id: "m1" }] },
    steps: [{ job_id: "j1", tool_name: "read_property" }],
    runs: [
      { id: "j1", message_id: "m1" },
      { id: "r", message_id: "m" },
    ],
  };
  const plan = (text, history = []) => quickIntake(turn("buyer", text, history, state));
  assert.equal(plan("它的车位呢")?.readKey, "2");
  assert.equal(plan("第一个的物业费呢")?.readKey, "1");
  for (const q of [
    "第一个和第二个的车位",
    "第一套离车站多远",
    "第四个的车位",
    "第二个呢",
    "甲园车位多还是乙园多",
    "甲园车位多少，楼下吵不吵",
    "甲园车位多少，我预算300万",
    "甲园的地铁离车站最近吗",
    "乙园地铁怎么走",
    "甲园呢",
    "甲园有无障碍停车位吗",
    "这里面最适合我的是哪一个",
  ])
    assert.equal(plan(q), null, q);
  assert.equal(plan("第二个有地铁吗")?.guideView, "location");
  const unsupported = turn("buyer", "第二个有地铁吗", [], state);
  unsupported.context.guides = [];
  assert.equal(quickIntake(unsupported), null);
  state.steps.push({ job_id: "j1", tool_name: "read_property" });
  assert.ok(displayedItems(state).every((x) => !x.focus_id));
  assert.equal(plan("它的地图呢"), null);
  assert.equal(plan("车位多少"), null);
  assert.equal(plan("第二个车位多少")?.readKey, "2");
  assert.equal(plan("车位多少", [{ kind: "assistant", body: "甲园和乙园" }]), null);
  assert.equal(plan("第一个的地图")?.readKey, "1");
  assert.equal(
    plan("三房", [
      { kind: "user", body: "客户在看哪种户型" },
      { kind: "assistant", body: "客户想要几房" },
    ]),
    null,
  );
  for (const role of roles) {
    const plan = quickIntake(turn(role, "车位多少", [{ kind: "assistant", body: "先看乙园" }]));
    assert.equal(plan.guideView, "facts");
    assert.equal(plan.readKey, role === "buyer" ? "2" : undefined);
    assert.deepEqual(plan.payload, {});
  }
});

test("keep quoted hypotheticals, opt-outs and third party examples out of private records", () => {
  for (const role of roles) {
    for (const prefix of ["如果", "我朋友在", "客户在", "只是问问", "不要保存，", "帮同事问问，"]) {
      const { context } = turn(role, `${prefix}上海，三房，450万`);
      const data = { city: "上海", rooms: "三房", amount: "450万", budget: "450万" };
      const answer = intakeReply(
        { text: "fixture", profile: data, home: data },
        context.state,
        "r",
      );
      assert.deepEqual(answer, { text: "fixture" });
    }
  }
  const { context } = turn("buyer", "我预算改成420万，这里哪套采光好");
  assert.deepEqual(
    intakeReply({ text: "fixture", profile: { budget: "420万", area: "虚构" } }, context.state, "r")
      .profilePatch,
    { budget: "420万" },
  );
});

test("a destination within a commute quote cannot move the search or reset the comparison", () => {
  const state = {
    propertyCards: { items: cards },
    business: { demand: { fields: { city: "示例市", area: "北区", rooms: "三房" } } },
  };
  const body = "预算420万，这几套到南区车站哪个方便";
  const { context } = turn("buyer", body, [], state);
  const profile = { budget: "420万", area: "南区", commute: "到南区车站" };
  assert.deepEqual(intakeReply({ profile }, context.state, "r").profilePatch, {
    budget: "420万",
    commute: "到南区车站",
  });
  assert.equal(lookupReady(context.state, "r", profile, body), false);
  context.state.messages[0].body = "这几套太远，换一批，南区找房，到南区车站方便";
  assert.equal(lookupReady(context.state, "r", profile, "换一批"), true);
  assert.equal(intakeReply({ profile }, context.state, "r").profilePatch.area, "南区");
});

test("chat keeps candidates across a spoken correction and isolates mixed questions by role and assistant", async (t) => {
  const { db, rpc } = await database();
  t.after(() => db.close());
  const owner = "conversation-test";
  const box = secretBox(Buffer.alloc(32, 3).toString("base64"));
  const lib = await import("../.build/function/agent-runtime.mjs");
  await db.exec(`INSERT INTO anjia_catalog.batch(key,active) VALUES('b',true);
    INSERT INTO anjia_catalog.project(key,name,city,district,batch_key) VALUES('p','示例','上海','奉贤','b');
    INSERT INTO anjia_catalog.item(key,project_key,kind,title,city,district,status,source_key,batch_key,attributes)
    SELECT code,'p','new_home_product',code,'上海','奉贤','reference','s','b','{"station":"示例站"}'::jsonb FROM (VALUES ('a'),('b'),('c')) v(code);`);
  const calls = [];
  let facts = { profile: {} };
  const service = createService({
    rpc,
    box,
    complete: async () => assert.fail("unexpected extraction"),
    runtime: async () => ({
      ...lib,
      PiCloudRuntime: class {
        async *run(req) {
          const state = await req.executeTool("inspect_anjia", facts, "inspect");
          calls.push({ state, history: req.history, prompt: req.prompt });
          yield {
            type: "done",
            text: JSON.stringify({ reply: "fixture", summaryTopic: "commute" }),
          };
        }
      },
    }),
  });
  async function setup(role = "buyer") {
    const assistantId = (await rpc(owner, "createAssistant", { role })).assistant.id;
    await rpc(owner, "saveConnection", {
      label: "fixture",
      settings: { execution: "cloud", baseUrl: "https://models.example.com/v1", model: "fixture" },
      secret: box.seal("fixture"),
      assistantIds: [assistantId],
    });
    return (text) =>
      service.dispatch(owner, { op: "send", input: { assistantId, text, assets: [] } });
  }
  const ask = await setup();
  const list = await ask("上海奉贤有哪些房子？");
  assert.equal(list.propertyCards.items.length, 3);
  assert.equal(calls.length, 0);
  const first = "这几个到东站呢，到西站哪个方便。";
  const correction = "我是说到西西站最近的。";
  await ask(first);
  facts = { profile: { commute: "到西西站最近的" } };
  const after = await ask(correction);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].prompt, correction);
  assert.ok(calls[1].history.some((m) => m.role === "user" && m.content === first));
  for (const { state } of calls) {
    assert.deepEqual(
      state.displayedProperties.map((x) => x.key),
      list.propertyCards.items.map((x) => x.key),
    );
    assert.equal(state.displayedFilters.district, "奉贤");
    assert.ok(
      state.displayedProperties.every(
        (x) => x.station === "示例站" && !x.cover_file_id && !x.media,
      ),
    );
  }
  assert.equal(after.business.demand.fields.area, "奉贤");
  assert.equal(after.business.demand.fields.commute, facts.profile.commute);
  assert.equal(after.business.demand.id, list.business.demand.id);
  assert.equal(after.propertyCards.messageId, list.propertyCards.messageId);
  assert.equal(after.proposals.length, 0);
  facts = { profile: { budget: "400万" } };
  const opted = await ask("不要保存，预算400万能看到哪几套");
  assert.equal(opted.business.demand.fields.budget, undefined);
  const fresh = await setup();
  facts = { profile: {} };
  await fresh("这里面到车站最方便的那套");
  assert.deepEqual(calls.at(-1).state.displayedProperties, []);
  assert.ok(!calls.at(-1).history.some((m) => m.content === correction));

  const sell = await setup("seller");
  const initial = await sell("上海奉贤的三房，450万");
  facts = { home: { size: "96平" } };
  const mixed = await sell("补充一下面积96平，到手价和挂牌价有什么区别");
  const draft = mixed.journeys.drafts[0];
  assert.equal(draft.id, initial.journeys.drafts[0].id);
  assert.equal(draft.body.size, "96平");
  assert.equal(draft.body.unclassifiedWan, 450);
  assert.equal(draft.body.askingWan, undefined);
  facts = { home: { amount: "480万", priceKind: "挂牌价" } };
  const hypothetical = await sell("如果挂牌价480万会怎样");
  assert.equal(hypothetical.journeys.drafts[0].revision, draft.revision);
  assert.equal(hypothetical.proposals.length, 0);
  assert.equal(calls.at(-1).state.role, "seller");

  const broker = await setup("broker");
  const saved = await broker("上海奉贤");
  facts = { profile: { area: "新区" } };
  const client = await broker("客户在新区想买房，怎么核实楼栋间距");
  assert.deepEqual(client.business.brokerDraft, saved.business.brokerDraft);
  assert.equal(client.proposals.length, 0);
  assert.ok(!client.business.broker);
  assert.equal(calls.at(-1).state.role, "broker");
  assert.deepEqual(calls.at(-1).state.displayedProperties, []);
  assert.ok(!calls.at(-1).history.some((m) => m.content === correction));
});
