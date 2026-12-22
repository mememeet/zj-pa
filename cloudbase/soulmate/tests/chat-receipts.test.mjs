import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { database } from "./fixture.mjs";

const require = createRequire(import.meta.url);
const { createService } = require("../functions/soulmate/service.js");
const { secretBox } = require("../functions/soulmate/provider.js");
const { intakeReply } = require("../functions/soulmate/intake.js");
const { quickIntake } = require("../functions/soulmate/quick-intake.js");
const { contactGuidance, receiptTopic } = require("../functions/soulmate/chat-receipts.js");

test("a question about availability cannot change the draft or confirm an appointment", async (t) => {
  const { db, rpc } = await database();
  t.after(() => db.close());
  const owner = "private-time-sample";
  await rpc(owner, "bootstrap");
  const assistantId = (await rpc(owner, "createAssistant", { role: "seller" })).assistant.id;
  const box = secretBox(Buffer.alloc(32, 9).toString("base64"));
  await rpc(owner, "saveConnection", {
    label: "offline",
    settings: { execution: "cloud", baseUrl: "https://example.com/v1", model: "fixture" },
    secret: box.seal("fixture"),
    assistantIds: [assistantId],
  });
  const service = createService({
    rpc,
    box,
    runtime: () => import("../.build/function/agent-runtime.mjs"),
  });
  const start = async (text) => {
    const jobId = (await rpc(owner, "send", { assistantId, text, assets: [] })).runId;
    const scope = { assistantId, jobId, attemptId: randomUUID() };
    assert.ok((await rpc(owner, "jobClaim", { ...scope, mode: "cloud" })).claimed);
    await service.agent.tool(owner, scope, "inspect_anjia", {}, randomUUID());
    return scope;
  };
  const finish = (scope, home) =>
    service.agent.finish(owner, scope, JSON.stringify({ reply: "未经核实的回执", home }));
  const before = await finish(
    await start("房屋信息\n城市：上海\n可看时间：周六下午，需先确认\n保存到我的房屋"),
    {},
  );
  const draft = before.journeys.drafts[0];
  assert.equal(draft.body.viewingTime, "周六下午，需先确认");
  const readOnly = createService({
    rpc,
    box,
    complete: () => assert.fail("a saved time needs no model"),
    runtime: () => import("../.build/function/agent-runtime.mjs"),
  });
  const receipt = await readOnly.dispatch(owner, {
    op: "send",
    requestId: randomUUID(),
    input: { assistantId, text: "能帮我预留周六下午两点到三点的看房时间吗？不要约人", assets: [] },
  });
  assert.equal(receipt.messages.at(-1).kind, "assistant");
  assert.match(receipt.messages.at(-1).body, /周六下午，需先确认/);
  assert.equal(receipt.journeys.drafts[0].revision, draft.revision);
  assert.deepEqual(receipt.proposals, []);
  const candidate = { showingTime: "周六14点" };
  const question = await finish(await start("能仅给自己预留周六14点吗？"), candidate);
  assert.equal(question.journeys.drafts[0].revision, draft.revision);
  assert.notEqual(question.messages.at(-1).body, "未经核实的回执");
  const check = await start("先核对可看时段，周五晚上七点，预算至少365万，两个月内买房");
  const { request } = await service.agent.request(owner, check);
  assert.ok(request.tools.every((t) => t.readOnly && t.name !== "describe_action"));
  const blocked = await service.agent.tool(
    owner,
    check,
    "propose_memory",
    { text: "周五晚上七点" },
    randomUUID(),
  );
  assert.equal(blocked.readOnly, true);
  const checked = await finish(check, {
    viewingTime: "周五晚上七点",
    amount: "365万",
    plan: "两个月内买房",
  });
  assert.deepEqual(checked.journeys.drafts, before.journeys.drafts);
  const followUp = await readOnly.dispatch(owner, {
    op: "send",
    requestId: randomUUID(),
    input: { assistantId, text: "刚才提到的哪些保存了，哪些只在聊天里？", assets: [] },
  });
  const body = followUp.messages.at(-1).body;
  assert.ok(body.includes("周六下午，需先确认"));
  for (const [label, quote] of [
    ["时段", "周五晚上七点"],
    ["预算筛选", "预算至少365万"],
    ["购房期限", "两个月内买房"],
  ])
    assert.ok(body.includes(`${label}「${quote}」仅在聊天中提及`));
  assert.deepEqual(followUp.journeys.drafts, before.journeys.drafts);
  assert.deepEqual(followUp.proposals, []);
  const scope = await start("可看时间改为周六14点");
  await finish(scope, candidate);
  const snapshot = await rpc(owner, "state", { assistantId });
  assert.equal(snapshot.journeys.drafts[0].body.viewingTime, candidate.showingTime);
  assert.equal(
    snapshot.journeys.drafts[0].body.profile?.transaction?.transactionTermsAndShowing
      ?.showingAvailability,
    undefined,
  );
  assert.equal(snapshot.journeys.drafts[0].revision, draft.revision + 1);
  assert.equal(snapshot.journeys.cases.length, 0);
  assert.equal(snapshot.business.list.length, 0);
  await assert.rejects(
    db.query("SELECT soulmate_web.save_seller_home($1,$2,$3)", [
      owner,
      assistantId,
      JSON.stringify({
        draft: draft.id,
        revision: draft.revision,
        data: { viewingTime: "旧版本" },
      }),
    ]),
  );
  assert.equal(
    (await rpc(owner, "state", { assistantId })).journeys.drafts[0].body.viewingTime,
    candidate.showingTime,
  );
});

function readOnlyPlan(
  role,
  text,
  { drafts = [], list = [], history = [], later = [], broker } = {},
) {
  const job = { source: "chat", id: "turn" };
  const state = {
    assistant: { role },
    journeys: { drafts, cases: [] },
    business: { list, broker },
    runs: [{ id: job.id, message_id: "current" }],
    messages: [...history, { id: "current", kind: "user", body: text }, ...later],
  };
  const plan = quickIntake({ job, context: { state, connection: {} } });
  assert.deepEqual(plan.payload, {});
  assert.equal(plan.search, undefined);
  return plan.answer.reply;
}

test("availability stays scoped to the source turn and distinguishes private notes from consultation hours", () => {
  const drafts = [
    {
      body: {
        askingWan: 510,
        size: "87平",
        viewingTime: "周三晚上，预算不低于460万",
        profile: {
          transaction: { transactionTermsAndShowing: { showingAvailability: "星期日上午" } },
        },
      },
    },
  ];
  const history = [
    { kind: "user", body: "假设周五下午五点可看，预算300万。" },
    { kind: "user", body: "核对可看时段，周三晚上，预算不低于460万，半年内购房" },
    { kind: "assistant", body: "已调整为周四下午三点，预算550万，一个月内购房。" },
  ];
  const later = [{ kind: "user", body: "核对可看时间，周一上午，预算620万" }];
  const body = readOnlyPlan("seller", "再核对一下刚才的时段和筛选", { drafts, history, later });
  assert.match(body, /87平，挂牌价 510 万元/);
  assert.ok(body.includes("可看时间（仅自己可见）为「周三晚上，预算不低于460万」"));
  assert.ok(body.includes("授权咨询可见的时段为「星期日上午」"));
  assert.ok(body.includes("购房期限「半年内购房」仅在聊天中提及"));
  assert.doesNotMatch(
    body,
    /周五|周一|周四|300万|550万|620万|一个月|460万」仅在聊天|周三晚上」仅在聊天/,
  );
  const plain = readOnlyPlan("seller", "可看时间是什么？", { drafts, history });
  assert.doesNotMatch(plain, /购房期限|预算筛选|550万|半年内/);
  const partial = readOnlyPlan("seller", "核对可看时段，4点", {
    drafts: [{ body: { viewingTime: "周日14点", askingWan: 470, plan: "两个月内卖房" } }],
  });
  assert.ok(partial.includes("周日14点"));
  assert.doesNotMatch(partial, /「4点」已写|预算筛选|购房期限/);
  const replacement = readOnlyPlan("seller", "刚才说错了，核对可看时间，周六下午，预算改成390万", {
    drafts,
    history,
  });
  assert.ok(replacement.includes("预算筛选「预算改成390万」"));
  assert.doesNotMatch(replacement, /预算筛选「预算不低于460万」/);
});

test("a general viewing inquiry checks the saved notes even without repeating their values", () => {
  const ask = (drafts) =>
    readOnlyPlan("seller", "这套房保存了哪些可看时段、预算筛选和购房期限？只查记录。", {
      drafts,
    });
  const empty = { body: { askingWan: 500 } };
  const noted = { body: { facts: "买家预算至少480万，两个月内买房" } };
  const reply = ask([empty]);
  assert.match(reply, /未查到已保存的预算筛选/);
  assert.match(reply, /未查到已保存的购房期限/);
  const found = ask([noted]);
  assert.match(found, /预算筛选相关备注「买家预算至少480万」/);
  assert.match(found, /购房期限相关备注「两个月内买房」/);
  assert.match(found, /不会自动筛选买家/);
  assert.doesNotMatch(ask([empty, noted]), /480万|未查到已保存的预算筛选/);
});

test("no draft, a submitted home and ambiguous homes expose only applicable actions", () => {
  const check = (opts) => readOnlyPlan("seller", "核对可看时间，周二下午三点", opts);
  const empty = check({});
  assert.ok(empty.includes("还没有房屋草稿"));
  assert.ok(empty.includes("「保存到我的房屋」"));
  assert.doesNotMatch(empty, /「修改可看时间」|「填写可看时间」/);
  const first = { body: { community: "示例苑", viewingTime: "周日全天" } };
  const second = { body: { community: "样例花园", viewingTime: "周四上午" } };
  const submitted = { ...first, listing_id: "submitted" };
  const list = [{ id: "submitted" }];
  const archived = check({ drafts: [submitted], list });
  assert.ok(archived.includes("周日全天"));
  assert.doesNotMatch(archived, /修改可看时间|编辑房屋信息|保存可看时间/);
  for (const opts of [{ drafts: [first, second] }, { drafts: [submitted, second], list }]) {
    const ambiguous = check(opts);
    assert.ok(ambiguous.includes("多套房屋"));
    assert.doesNotMatch(ambiguous, /周日全天|周四上午|示例苑|样例花园|仅在聊天/);
  }
});

test("only the latest related user conditions survive across an uninterrupted viewing discussion", () => {
  const history = [
    { kind: "user", body: "可看时间先讨论周日上午" },
    { kind: "user", body: "买家预算至少410万" },
    { kind: "assistant", body: "旧答复提到周二和两个月内购房" },
    { kind: "user", body: "预算改为430万，半年内买房" },
  ];
  const review = () =>
    readOnlyPlan("seller", "刚才哪些只在聊天里？核对可看时间和筛选", { history });
  const receipt = review();
  assert.ok(receipt.includes("周日上午"));
  assert.ok(receipt.includes("预算改为430万"));
  assert.ok(receipt.includes("半年内买房"));
  assert.doesNotMatch(receipt, /410万|周二|两个月/);
  history.push({ kind: "user", body: "先说说装修要点" });
  assert.doesNotMatch(review(), /周日上午|430万|半年内/);
});

test("a buyer privacy inquiry cannot share or patch a demand, and a combined lookup retains the saved filters", async (t) => {
  const { db, rpc } = await database();
  t.after(() => db.close());
  const owner = "buyer-receipt";
  const assistantId = (await rpc(owner, "createAssistant", { role: "buyer" })).assistant.id;
  const box = secretBox(Buffer.alloc(32, 8).toString("base64"));
  await rpc(owner, "saveConnection", {
    label: "fixture",
    settings: { execution: "cloud", baseUrl: "https://example.com/v1", model: "fixture" },
    secret: box.seal("fixture"),
    assistantIds: [assistantId],
  });
  const lib = await import("../.build/function/agent-runtime.mjs");
  const service = createService({
    rpc,
    box,
    runtime: async () => ({
      ...lib,
      PiCloudRuntime: class {
        constructor() {
          assert.fail("unexpected model request");
        }
      },
    }),
    complete: () => assert.fail("unexpected extraction"),
  });
  const send = (text) =>
    service.dispatch(owner, {
      op: "send",
      requestId: randomUUID(),
      input: { assistantId, text, assets: [] },
    });
  const initial = await send("找房条件\n城市：上海\n区域：宝山\n预算：480万\n保存到我的需求并找房");
  const text = "向经纪人共享时，谁能看到我的电话和上海的找房条件？";
  const { runId } = await rpc(owner, "send", { assistantId, text, assets: [] });
  const scope = { assistantId, jobId: runId, attemptId: randomUUID() };
  assert.ok((await rpc(owner, "jobClaim", { ...scope, mode: "cloud" })).claimed);
  const tool = (name, input) => service.agent.tool(owner, scope, name, input, randomUUID());
  assert.equal((await tool("inspect_anjia", {})).readOnly, true);
  assert.equal((await tool("propose_action", { action: "confirm" })).readOnly, true);
  const result = await service.agent.finish(
    owner,
    scope,
    JSON.stringify({
      reply: "未经核实的回执",
      profile: { preferences: "电话" },
    }),
  );
  assert.equal(result.messages.at(-1).body, contactGuidance(text));
  assert.deepEqual(result.business.demand, initial.business.demand);
  const mixed = await send("按原条件再找，有合适的提醒我。怎么保护手机号？");
  assert.deepEqual(mixed.lastSearch.fields, initial.lastSearch.fields);
  assert.ok(mixed.messages.at(-1).body.includes("已按原条件查找"));
  assert.ok(mixed.messages.at(-1).body.includes("「共享找房需求」"));
  assert.deepEqual(mixed.business.demand, initial.business.demand);
  assert.deepEqual(mixed.proposals, []);

  await db.exec(`INSERT INTO anjia.account(app_id,open_id) VALUES('fixture','walking-seller');
    INSERT INTO anjia.listing(seller_id,city,area,title,rooms,price_wan,publication_consent_at,status)
    SELECT id,'上海','宝山','晨园 · 三房','三房',460,now(),'published'
    FROM anjia.account WHERE open_id='walking-seller'`);
  const ask = () => send("晨园这套105平方米的三房，从小区走到最近的地铁站要多久？只看已有资料。");
  const seen = await ask();
  assert.match(seen.messages.at(-1).body, /晨园.*挂牌 460 万元.*无法核实/);
  assert.deepEqual(seen.business.demand, initial.business.demand);
  await db.exec("UPDATE anjia.listing SET status='withdrawn' WHERE title='晨园 · 三房'");
  const gone = await ask();
  assert.doesNotMatch(gone.messages.at(-1).body, /460|查到了/);
  assert.deepEqual(gone.business.demand, initial.business.demand);
});

test("a walking time question uses a current matching listing and never infers minutes", () => {
  const { walkingQuestion, walkingReceipt } = require("../functions/soulmate/chat-receipts.js");
  const name = walkingQuestion("请问晨园这套三房，走到最近的地铁站要多久？");
  assert.equal(name, "晨园");
  assert.equal(walkingQuestion("晨园这套到地铁步行要多久，帮我约看"), undefined);
  const item = { title: "晨园 · 三房", price_wan: 480, facts: "私人值", distance: 500 };
  const receipt = walkingReceipt(name, { list: [item] });
  assert.match(receipt, /晨园.*挂牌 480 万元.*无法核实/);
  assert.doesNotMatch(receipt, /私人值|500|\d+分钟/);
  for (const list of [[], [item, item], [{ ...item, title: "晨园东区" }]])
    assert.doesNotMatch(walkingReceipt(name, { list }), /480|查到了/);
});

test("asking about alerts and number protection cannot turn generated text into an activation receipt", () => {
  const body = "有新房源能提醒我吗？怎么不公开手机号？";
  const state = {
    assistant: { role: "buyer" },
    business: {},
    messages: [{ kind: "user", id: "m", body }],
    runs: [{ id: "r", message_id: "m" }],
  };
  const reply = intakeReply({ text: "unverified" }, state, "r");
  assert.equal(reply.text, contactGuidance(body));
  assert.equal(readOnlyPlan("buyer", body), reply.text);
  assert.ok(reply.text.includes("「共享找房需求」"));
  assert.ok(reply.text.includes("「联系卖家」"));
  assert.ok(reply.text.includes("「保存事项通知偏好」"));
  assert.ok(reply.text.includes("无法确认有虚拟号码保护"));
  assert.equal(readOnlyPlan("buyer", "对方能看到我的电话号码吗？"), contactGuidance("虚拟号"));
  assert.equal(receiptTopic("buyer", "找三房，不公开电话，先看看房源"), undefined);
  assert.equal(receiptTopic("broker", "有新委托提醒吗"), undefined);
});

test("view-only lead guidance neither assumes missing consent nor sends an invitation", () => {
  const question = "房源是仅供查看，推荐给买家还需要哪些权限？";
  const approved = readOnlyPlan("broker", question, { broker: { status: "approved" } });
  assert.ok(approved.includes("不能据此判断哪一方还没授权"));
  assert.ok(approved.includes("同城线索收件箱"));
  assert.ok(
    !readOnlyPlan("broker", question, { broker: { status: "pending" } }).includes("同城线索收件箱"),
  );
});

test("mixed questions keep consent separate from buying and private reminders", () => {
  const buyer = readOnlyPlan(
    "buyer",
    "我想买房，找一套100平左右的二手房，至少三房，总价最多500万。先确认谁能看到我的电话，能不能先看房？",
  );
  assert.match(buyer, /未保存条件或联系卖家/);
  assert.match(buyer, /编辑找房条件/);
  const broker = readOnlyPlan(
    "broker",
    "请在本次对话里给我留一条私人带看提醒，出发前核对到场时间和集合地点。仅自己可见，不联系任何人，也不创建预约。能存进我的私人带看清单吗？",
    { broker: { status: "approved" } },
  );
  assert.match(broker, /不能把带看清单单独存为草稿/);
  assert.match(broker, /复制到自己的备忘录/);
});

test("only approved brokers are directed to the service checklist", () => {
  const text = "怎么保留带看清单？";
  const pending = readOnlyPlan("broker", text, { broker: { status: "pending" } });
  const approved = readOnlyPlan("broker", text, { broker: { status: "approved" } });
  assert.ok(pending.includes("复制到自己的备忘录"));
  assert.ok(pending.includes("侧栏「我的安家事项」"));
  assert.ok(!pending.includes("「接待与带看核对单」"));
  assert.ok(approved.includes("「接待与带看核对单」"));
});
