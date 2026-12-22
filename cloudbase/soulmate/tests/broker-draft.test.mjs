import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";
import { database } from "./fixture.mjs";

const require = createRequire(import.meta.url);
const { createService } = require("../functions/soulmate/service.js");
const { brokerTurn, sellerMandate } = require("../functions/soulmate/proposal.js");
const checklist =
  "先别约，也不改身份资料。能单独给我建一份只有自己看的“宝山周六带看准备”草稿吗？我在大华、上大板块能带看，周六上午十点或下午两点有空。客户代约授权、房子还卖不卖、业主是否同意和见面地点都留待确认。别关联旧委托或发出去，存不了就直接告诉我。";
const refusal =
  "我没房子要卖，不确认那张房屋草稿。别建房源、别代约、别对外发。只在这里写个我周六带看前能照着用的二手房核对单，列出我能去的时段、怎么判断能不能代约、要跟业主核实什么、谁确认后才算约成。还没确定的都标出来。";
const draftRequest = "请按示例小区的卖家委托，代拟一份房屋草稿，先给我核对。";
const data = { title: "示例小区", city: "上海", area: "宝山", rooms: "三居", price: 490 };
const draft = { action: "draftCreate", input: { data } };

// Exercise the actual chat page's card selection without a device or cloud calls.
async function openChat(thread) {
  const bundle = await build({
    entryPoints: [
      new URL("../../../apps/miniprogram/src/pages/chat/index.ts", import.meta.url).pathname,
    ],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "neutral",
    define: {
      __SOULMATE_ENV__: '"fixture"',
      __SOULMATE_FUNCTION__: '"fixture"',
      __SOULMATE_HTTP_AUTH__: "false",
    },
  });
  let page;
  vm.runInNewContext(bundle.outputFiles[0].text, {
    module: { exports: {} },
    Page: (p) => {
      page = p;
    },
    wx: { setNavigationBarTitle() {} },
  });
  page.setData = (patch) => Object.assign(page.data, patch);
  page.update(thread);
  return page;
}

async function setup(t) {
  const { db, rpc } = await database();
  t.after(() => db.close());
  const owner = "broker-draft";
  const assistantId = (await rpc(owner, "createAssistant", { role: "broker" })).assistant.id;
  const {
    rows: [broker],
  } = await db.query(
    "INSERT INTO anjia.broker(account_id,name,city,status,verification_ref) VALUES(soulmate_web.principal($1),'样本经纪','上海','approved','fixture') RETURNING account_id",
    [owner],
  );
  await rpc(owner, "saveConnection", {
    label: "fixture",
    settings: { model: "fixture", execution: "local" },
    secret: "fixture",
    assistantIds: [assistantId],
  });
  const service = createService({
    rpc,
    runtime: () => import("../.build/function/agent-runtime.mjs"),
  });
  const { agent } = service;
  async function turn(text) {
    const { runId } = await rpc(owner, "send", { assistantId, text, assets: [] });
    const scope = { assistantId, jobId: runId, attemptId: randomUUID() };
    await rpc(owner, "jobClaim", { ...scope, mode: "local" });
    const { request } = await agent.request(owner, scope);
    const tool = (name, input) => agent.tool(owner, scope, name, input, randomUUID());
    const inspected = await tool("inspect_anjia", { profile: {} });
    return {
      tools: request.tools,
      tool,
      inspected,
      finish: (reply = "测试回复", profile) =>
        agent.finish(owner, scope, JSON.stringify({ reply, profile })),
    };
  }
  const seller = "draft-seller";
  const sellerBot = (await rpc(seller, "createAssistant", { role: "seller" })).assistant.id;
  async function publish(title) {
    const listing = randomUUID();
    await db.query(
      "INSERT INTO anjia.listing(id,seller_id,city,area,title,rooms,price_wan,publication_consent_at,status) VALUES($1,soulmate_web.principal($2),'上海','宝山',$3,'三居',490,now(),'published')",
      [listing, seller, title],
    );
    await db.query("INSERT INTO soulmate_web.workspace_record VALUES($1,'listing',$2,$3)", [
      seller,
      listing,
      sellerBot,
    ]);
    await rpc(seller, "sellerMarket", {
      assistantId: sellerBot,
      action: "visibility",
      listing,
      revision: 1,
      consentVersion: 0,
      brokerVisible: true,
    });
    return listing;
  }
  const listing = await publish(data.title);
  const mandate = (action, input) =>
    rpc(seller, "mandates", {
      assistantId: sellerBot,
      action,
      revision: 1,
      agreed: true,
      ...input,
    });
  return {
    db,
    turn,
    direct: (input) =>
      service.dispatch(owner, {
        op: "business",
        input: { assistantId, channel: "journey", action: "draftCreate", input, label: "代拟草稿" },
      }),
    grant: async (title) =>
      mandate("grant", {
        source: title ? await publish(title) : listing,
        consentVersion: 1,
        broker: broker.account_id,
        scope: "prepare",
      }),
    prepare: (id) =>
      rpc(owner, "mandates", {
        assistantId,
        action: "prepare",
        id,
        revision: 1,
        focus: "price",
        agreed: true,
      }),
    revoke: (id) => mandate("revoke", { id }),
    reopen: () => rpc(owner, "state", { assistantId }),
    approve: (id, agreed) =>
      service.dispatch(owner, { op: "approveProposal", input: { assistantId, id, agreed } }),
  };
}

test("checklist retention cannot inherit a mandate or pick a different client after earlier turns", async (t) => {
  const { turn, grant, prepare, reopen } = await setup(t);
  await grant();
  const second = await grant("另一处花园");
  const original = await turn(draftRequest);
  assert.deepEqual(original.inspected.sellerMandate, data);
  await original.finish();
  const makeList = await turn("列个明天带看前的核对单，只给我自己看。");
  await makeList.finish("测试核对单");
  const follow = await turn("上面这份能保留下来吗？我在示例区。");
  assert.equal(follow.inspected.privateChecklistSaved, false);
  assert.equal(follow.inspected.sellerMandate, undefined);
  assert.ok(follow.tools.every((tool) => tool.readOnly && tool.name !== "describe_action"));
  for (const [name, input] of [
    ["propose_action", draft],
    ["propose_memory", { text: "核对单" }],
  ]) {
    const denied = await follow.tool(name, input);
    assert.equal(denied.readOnly, true);
    assert.equal(denied.saved, false);
  }
  const result = await follow.finish("未经核实的保存回执", { area: "示例区" });
  assert.ok(result.messages.at(-1).body.includes("复制到自己的备忘录"));
  assert.notEqual(result.business.brokerDraft?.area, "示例区");
  assert.doesNotMatch(result.messages.at(-1).body, /未经核实|示例小区|另一处花园/);
  await prepare(second.id);
  for (const request of ["按这份委托代拟房屋草稿", "按另一处花园的当前委托代拟房屋草稿"]) {
    const ambiguous = await turn(request);
    assert.equal(ambiguous.inspected.sellerMandate, null);
    assert.equal((await ambiguous.tool("propose_action", draft)).readOnly, true);
    await ambiguous.finish();
  }
  const state = await reopen();
  assert.deepEqual(state.proposals, []);
  assert.deepEqual(state.journeys.drafts, []);
});

test("mentioning or asking about drafts is not a request or a refusal", () => {
  for (const text of [
    "如果我不确认那张房屋草稿会怎样？",
    "客户提到“帮我新建房源”，我需要什么授权？",
    "请解释新建房屋草稿",
    "别取消房屋草稿，先核对一下价格。",
    "帮我列个带看清单，其中有一步是新建房源。",
  ]) {
    assert.equal(brokerTurn(text).decline, false);
    assert.equal(brokerTurn(text).draft, false);
  }
  const grant = { kind: "seller", scope: "prepare", status: "granted", summary: data };
  for (const work of [
    [{ ...grant, kind: "buyer" }],
    [{ ...grant, scope: "view" }],
    [{ ...grant, status: "posted" }],
    [grant, grant],
  ])
    assert.equal(sellerMandate(work, draftRequest), undefined);
});

test("the migration retires unverified broker draft cards without disturbing other decisions", async (t) => {
  const { db } = await database({
    beforeMigration: async (connection, name) => {
      if (!name.startsWith("057_")) return;
      await connection.exec(`
        INSERT INTO soulmate_web.account(owner_id) VALUES('prior-broker');
        INSERT INTO soulmate_web.assistant(owner_id,role,name) VALUES('prior-broker','broker','旧会话');
        INSERT INTO soulmate_web.agent_job(id,owner_id,assistant_id,source)
          SELECT gen_random_uuid(),owner_id,id,'chat' FROM soulmate_web.assistant WHERE owner_id='prior-broker';
        INSERT INTO soulmate_web.proposal(assistant_id,job_id,execution_id,channel,action,input,label,status)
          SELECT j.assistant_id,j.id,x.key,x.channel,x.action,'{}','示例',x.status
          FROM soulmate_web.agent_job j CROSS JOIN (VALUES
            ('a','journey','draftCreate','pending'),
            ('b','memory','saveMemory','pending'),
            ('c','journey','draftCreate','confirmed')
          ) x(key,channel,action,status) WHERE j.owner_id='prior-broker';
      `);
    },
  });
  t.after(() => db.close());
  const { rows } = await db.query("SELECT status FROM soulmate_web.proposal ORDER BY execution_id");
  assert.deepEqual(
    rows.map((p) => p.status),
    ["expired", "pending", "confirmed"],
  );
});

test("a private showing checklist and follow-up cannot propose, save, or contact anyone", async (t) => {
  const { turn, reopen, db } = await setup(t);
  for (const text of [checklist, refusal]) {
    const request = await turn(text);
    assert.ok(request.tools.every((tool) => tool.readOnly && tool.name !== "describe_action"));
    assert.equal(request.inspected.privateChecklistSaved, false);
    for (const [tool, input] of [
      ["propose_action", draft],
      ["propose_action", { action: "message", input: { data: { text: "带看" } } }],
      ["propose_memory", { text: "带看准备" }],
    ])
      assert.equal((await request.tool(tool, input)).requiresConfirmation, false);
    const state = await request.finish();
    assert.equal(state.proposals.length, 0);
    assert.equal(state.journeys.drafts.length, 0);
  }
  const page = await openChat(await reopen());
  assert.equal(page.data.proposals.length, 0);
  assert.equal((await db.query("SELECT * FROM anjia.journey_draft")).rows.length, 0);
  assert.equal(
    (await db.query("SELECT * FROM soulmate_web.message WHERE kind='event'")).rows.length,
    0,
  );
});

test("a spoken refusal closes the previous draft card across re-entry and prevents late approval", async (t) => {
  const { turn, grant, reopen, approve } = await setup(t);
  await grant();
  const positive = await turn(draftRequest);
  const { proposalId } = await positive.tool("propose_action", draft);
  const page = await openChat(await positive.finish());
  assert.equal(page.data.proposals[0].preview[1].value, data.title);
  const tap = { currentTarget: { dataset: { id: proposalId } } };
  page.proposal(tap);
  assert.equal(page.data.selectedProposal.id, proposalId);
  const declined = await turn(refusal);
  assert.equal((await declined.tool("propose_action", draft)).requiresConfirmation, false);
  await declined.finish();
  const state = await reopen();
  assert.equal(state.proposals.length, 1);
  assert.equal(state.proposals[0].status, "rejected");
  assert.equal(state.journeys.drafts.length, 0);
  const returned = await openChat(state);
  returned.proposal(tap);
  assert.equal(returned.data.selectedProposal, null);
  await assert.rejects(approve(proposalId, true), /已处理/);
});

test("drafting requires current intent, seller authorization, exact scope and owner confirmation", async (t) => {
  const { turn, grant, revoke, approve, reopen, db, direct } = await setup(t);
  const noMandate = await turn(draftRequest);
  assert.equal(noMandate.inspected.sellerMandate, null);
  assert.equal((await noMandate.tool("propose_action", draft)).requiresConfirmation, false);
  await noMandate.finish();
  const first = await grant();
  const question = await turn("请问如何新建房屋草稿？");
  for (const tool of question.tools.filter((tool) => tool.inputSchema.properties.action))
    assert.ok(!tool.inputSchema.properties.action.enum.includes("draftCreate"));
  assert.equal((await question.tool("propose_action", draft)).ok, false);
  await question.finish();
  const authorized = await turn(draftRequest);
  assert.deepEqual(authorized.inspected.sellerMandate, data);
  for (const name of ["describe_action", "propose_action"]) {
    const tool = authorized.tools.find((tool) => tool.name === name);
    assert.deepEqual(tool.inputSchema.properties.action.enum, ["draftCreate"]);
  }
  assert.deepEqual(
    JSON.parse((await authorized.tool("describe_action", draft)).input),
    draft.input,
  );
  assert.equal(
    (await authorized.tool("propose_action", { ...draft, input: { data: { ...data, price: 1 } } }))
      .ok,
    false,
  );
  const p = await authorized.tool("propose_action", draft);
  assert.equal(p.requiresConfirmation, true);
  await assert.rejects(authorized.tool("propose_action", draft), /已有房屋草稿或待确认建议/);
  const proposed = await authorized.finish();
  assert.equal(proposed.proposals.length, 1);
  await assert.rejects(direct(proposed.proposals[0].input), /本人核对/);
  await revoke(first.id);
  assert.equal((await reopen()).proposals[0].status, "expired");
  await assert.rejects(approve(p.proposalId, true), /卖家委托/);
  assert.equal((await reopen()).journeys.drafts.length, 0);
  await grant();
  const current = await turn(draftRequest);
  const next = await current.tool("propose_action", draft);
  await current.finish();
  await assert.rejects(approve(next.proposalId, false), /确认/);
  assert.equal((await reopen()).journeys.drafts.length, 0);
  const receipt = await approve(next.proposalId, true);
  assert.deepEqual(receipt.result.body, { ...data, source: "broker" });
  assert.equal(receipt.result.listing_id, null);
  assert.equal((await approve(next.proposalId, true)).result.id, receipt.result.id);
  assert.equal((await reopen()).journeys.drafts.length, 1);
  assert.equal((await db.query("SELECT * FROM anjia.listing")).rows.length, 1);
});
