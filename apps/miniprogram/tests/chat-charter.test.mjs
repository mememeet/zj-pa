import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import vm from "node:vm";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: `
      import "./pages/chat/index";
      export { call, reset } from "./lib/api";
      export { feedbackObserver } from "./lib/feedback";
      export { Details } from "./lib/details";
    `,
    resolveDir: new URL("../src/", import.meta.url).pathname,
  },
  alias: {
    "@rakazo/contracts/soulmate-client": new URL(
      "../../../packages/contracts/src/soulmate/client.ts",
      import.meta.url,
    ).pathname,
  },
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

const denied = { error: { message: "请先阅读并同意《知己社区公约》。" } };
const credit = (accepted) => ({
  charter_accepted: accepted,
  charter_version: accepted ? "v2" : "",
});

function chat(role, { accepted = false, summary = true, storage = new Map() } = {}) {
  const state = {
    assistant: { id: role, role, name: "测试", facts: {} },
    messages: [{ id: "old", kind: "assistant", body: "上次的消息", parts: [] }],
    assets: [{ id: "file" }],
    runs: [],
    business: {},
    journeys: { cases: [], brokers: [] },
  };
  const calls = [],
    menus = [],
    modals = [],
    choices = [],
    feedback = [];
  let sequence = 0;
  let page;
  const wx = {
    getStorageSync: (key) => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
    removeStorageSync: (key) => storage.delete(key),
    getSystemInfoSync: () => ({ theme: "light" }),
    setBackgroundColor() {},
    setNavigationBarColor() {},
    setNavigationBarTitle() {},
    nextTick: (fn) => fn(),
    getRandomValues: async () => ({ randomValues: new Uint8Array(16).fill(++sequence).buffer }),
    showActionSheet: async (menu) => {
      menus.push(menu);
      const choice = choices.shift();
      if (choice === undefined) throw Error("cancel");
      return { tapIndex: choice };
    },
    showModal: async (modal) => {
      modals.push(modal);
      return { confirm: true };
    },
    cloud: {
      async callFunction({ data }) {
        calls.push(data);
        const { op, input } = data;
        const ok = (value) => ({ result: { data: structuredClone(value) } });
        if (op === "bootstrap")
          return ok({
            assistants: [state.assistant],
            preferences: { lastAssistant: role },
            credit: summary ? credit(accepted) : undefined,
          });
        if (op === "state") return ok(state);
        if (op === "acceptCharter") {
          accepted = true;
          return ok({ credit: credit(true) });
        }
        if (
          ["brokerMatch", "directConnect", "send", "businessRead", "mandates"].includes(op) &&
          !accepted
        )
          return { result: denied };
        if (op === "send") {
          state.messages.push({ id: "new", kind: "user", body: input.text, parts: input.assets });
          return ok(state);
        }
        if (op === "businessRead") return ok({ result: [] });
        if (op === "mandates") return ok({ sources: [], work: [], requests: [] });
        if (op === "directConnect") return ok({ role, demandId: "demand" });
        if (op === "brokerMatch") return ok({ approved: true, demands: [{ summary: {} }] });
        return ok({});
      },
    },
  };
  const module = { exports: {} };
  vm.runInNewContext(outputFiles[0].text, {
    module,
    wx,
    Page: (definition) => {
      page = definition;
    },
    getCurrentPages: () => [page],
    setTimeout: () => 0,
    clearTimeout() {},
  });
  module.exports.feedbackObserver((value) => {
    if (value) feedback.push(value);
  });
  page._alive = true;
  page._generation = 0;
  page.data.id = role;
  page.setData = (patch, done) => {
    Object.assign(page.data, patch);
    done?.();
  };
  const originalConfirmCharter = page.confirmCharter.bind(page);
  page.confirmCharter = async () => {
    const promise = originalConfirmCharter();
    menus.push({
      mode: page.data.charterMode,
      itemList: ["查看完整公约", "我已阅读并同意", "暂时返回"],
    });
    while (choices.length) {
      const choice = choices.shift();
      if (choice === 0) {
        modals.push({ title: "知己社区公约", content: "12. 知己能替你做什么" });
        continue;
      }
      if (choice === 1) page.agreeCharter();
      else page.closeCharter();
      return promise;
    }
    page.closeCharter();
    return promise;
  };
  return { page, state, calls, wx, menus, modals, choices, feedback, ...module.exports };
}

test("case changes preserve the conversation draft and cannot land after the page hides", async () => {
  const { page, state, calls } = chat("seller", { accepted: true });
  await page.refresh();
  page._visible = true;
  page.data.text = "未发送的草稿";
  const item = { id: "c", title: "咨询", status: "consulting", messages: [] };
  state.journeys.cases.push(item);
  await setImmediate();
  const start = calls.length;
  await page.refreshCases();
  assert.equal(page.data.thread.journeys.cases[0].status, "consulting");
  assert.equal(page.data.text, "未发送的草稿");
  item.status = "closed";
  const pending = page.refreshCases();
  page._visible = false;
  await pending;
  assert.equal(page.data.thread.journeys.cases[0].status, "consulting");
  page._visible = true;
  await page.refreshCases();
  assert.equal(page.data.thread.journeys.cases[0].status, "closed");
  assert.ok(calls.slice(start).every((x) => x.op === "state"));
});

test("concurrent old chats skip unsigned overviews and silently handle missing summaries", async () => {
  for (const summary of [true, false]) {
    const chats = ["buyer", "seller", "broker"].map((role) => chat(role, { summary }));
    for (const { page } of chats) {
      page.data.matchCards = [{ id: "previous" }];
      page.data.directCards = [{ id: "previous" }];
    }
    await Promise.all(chats.map(({ page }) => page.refresh()));
    await setImmediate();
    for (const { page, calls, menus, modals, feedback } of chats) {
      assert.equal(page.data.error, "");
      assert.equal(page.data.messages[0].body, "上次的消息");
      assert.equal(page.data.matchCards.length + page.data.directCards.length, 0);
      assert.equal(menus.length + modals.length + feedback.length, 0);
      assert.ok(!calls.some((c) => c.op === "acceptCharter"));
      const reads = calls.filter((c) => c.input.action === "overview");
      assert.equal(reads.length, summary ? 0 : page.data.id === "broker" ? 1 : 2);
    }
  }
});

test("viewing and returning keeps the unsent text and file across restart, retry needs explicit consent", async () => {
  const storage = new Map();
  const first = chat("buyer", { storage });
  await first.page.refresh();
  first.page.editDraft("看一下这套房");
  first.page.data.attachments = first.state.assets;
  first.choices.push(0, 2);
  await first.page.send();
  assert.deepEqual(Array.from(first.menus[0].itemList), [
    "查看完整公约",
    "我已阅读并同意",
    "暂时返回",
  ]);
  assert.equal(first.modals[0].title, "知己社区公约");
  assert.match(first.modals[0].content, /12\. 知己能替你做什么/);
  assert.equal(first.calls.filter((c) => c.op === "acceptCharter").length, 0);
  assert.equal(first.state.messages.length, 1);
  const restarted = chat("buyer", { storage });
  await restarted.page.refresh();
  assert.equal(restarted.menus.length, 0);
  restarted.page.editSend();
  assert.equal(restarted.page.data.text, "看一下这套房");
  assert.equal(restarted.page.data.attachments[0].id, "file");
  restarted.choices.push(1);
  await restarted.page.send();
  const requests = restarted.calls.filter((c) => ["send", "acceptCharter"].includes(c.op));
  assert.deepEqual(
    requests.map((c) => c.op),
    ["send", "acceptCharter", "send"],
  );
  assert.deepEqual({ ...requests[1].input }, { version: "v2", agreed: true });
  assert.equal(requests[0].requestId, requests[2].requestId);
  assert.equal(restarted.menus.length, 1);
  assert.equal(restarted.page.data.outgoing, null);
  assert.equal(restarted.state.messages.length, 2);
  await restarted.page.loadDirectConnect();
  assert.equal(restarted.page.data.directHasDemand, true);
});

test("declining a handoff requires explicit retry even after consent changes elsewhere", async () => {
  const key = "soulmate:handoff:buyer";
  const storage = new Map([[key, { text: "找房", requestId: "forward" }]]);
  const first = chat("buyer", { storage });
  first.choices.push(2);
  await first.page.refresh();
  assert.ok(first.page.data.handoffError);
  assert.equal(first.state.messages.length, 1);
  const next = chat("buyer", { storage, accepted: true });
  await next.page.refresh();
  assert.equal(next.calls.filter((c) => c.op === "send").length, 0);
  assert.ok(next.page.data.handoffError);
  await next.page.receiveHandoff({ type: "tap" });
  assert.deepEqual(
    next.calls.filter((c) => c.op === "send").map((c) => c.requestId),
    ["forward"],
  );
  assert.equal(storage.has(key), false);
});

test("manual refresh can be cancelled, then retried, and an accepted account loads without a prompt", async () => {
  for (const [role, refresh] of [
    ["seller", "checkDirectStatus"],
    ["broker", "checkMatchStatus"],
  ]) {
    const { page, choices, menus, calls, feedback } = chat(role);
    await page.refresh();
    await page[refresh]();
    assert.equal(menus.length, 1);
    assert.equal(feedback.at(-1).tone, "error");
    assert.equal(
      calls.some((c) => c.op === "acceptCharter"),
      false,
    );
    choices.push(1);
    await page[refresh]();
    assert.equal(menus.length, 2);
    assert.equal(feedback.at(-1).tone, "info");
    assert.equal(calls.filter((c) => c.op === "acceptCharter").length, 1);
    const next = chat(role, { accepted: true });
    await next.page.refresh();
    await setImmediate();
    assert.equal(next.menus.length, 0);
    assert.ok(next.page.data.matchLeads);
    assert.equal(next.page.data.directRole, role === "seller" ? "seller" : "");
  }
});

test("concurrent explicit checks share consent and a repeated denial never opens another menu", async () => {
  const { call, wx, choices, menus } = chat("buyer");
  let agreements = 0;
  wx.cloud.callFunction = async ({ data: { op } }) => {
    if (op === "acceptCharter") {
      agreements++;
      return { result: { data: {} } };
    }
    return { result: denied };
  };
  choices.push(1);
  await Promise.all(
    ["brokerMatch", "directConnect"].map((op) =>
      assert.rejects(call(op, { assistantId: "buyer", action: "overview" }), /社区公约/),
    ),
  );
  assert.equal(menus.length, 1);
  assert.equal(agreements, 1);
});

test("cancelling the native menu leaves the broker invitation and seller pitch editable", async () => {
  const listing = { id: "listing", revision: 1 };
  const lead = { demandId: "demand", revision: 2 };
  const broker = chat("broker");
  const seller = chat("seller");
  broker.page.data.selectedSuggestion = { listing, demand: lead };
  broker.page.data.inviteNote = "先核对预算";
  seller.page.data.pitchSheet = { listing, lead };
  seller.page.data.pitchText = "周末可看，时间另约";
  await broker.page.confirmInvite();
  await seller.page.confirmPitchToBuyer();
  assert.equal(broker.page.data.selectedSuggestion.listing.id, "listing");
  assert.equal(broker.page.data.inviteNote, "先核对预算");
  assert.equal(seller.page.data.pitchSheet.lead.demandId, "demand");
  assert.equal(seller.page.data.pitchText, "周末可看，时间另约");
  for (const { calls, menus, page } of [broker, seller]) {
    assert.equal(menus.length, 1);
    assert.equal(calls.length, 1);
    assert.equal(page.data.busy, false);
  }
});

test("a charter choice made after logout cannot accept or replay under another account", async () => {
  const { page, call, calls, reset } = chat("buyer");
  page.confirmCharter = async () => {
    reset();
    return true;
  };
  await assert.rejects(call("send", { assistantId: "buyer", text: "找房" }), /登录状态已变化/);
  assert.deepEqual(
    calls.map((c) => c.op),
    ["send"],
  );
});

test("broker history labels work without event payloads and never change messages or proposals", () => {
  const { page, state } = chat("broker");
  state.messages = [
    { id: "1", kind: "event", body: "serviceReply", parts: [] },
    { id: "2", kind: "event", body: "", parts: [{ action: "serviceProgress" }] },
    { id: "3", kind: "event", body: "futureAction", parts: [] },
    { id: "4", kind: "event", body: "撤回共同会话授权", parts: [{ action: "jointConsent" }] },
    { id: "5", kind: "user", body: "serviceReply", parts: [] },
  ];
  state.proposals = [{ id: "old", action: "serviceAck", label: "serviceAck", status: "confirmed" }];
  page.update(state);
  assert.deepEqual(
    Array.from(page.data.messages, (m) => m.body),
    ["回复办理委托", "更新办理进展", "安家事项", "撤回共同会话授权", "serviceReply"],
  );
  assert.equal(page.data.proposals[0].label, "确认办理服务完成");
  assert.equal(state.messages[0].body, "serviceReply");
  assert.equal(state.proposals[0].label, "serviceAck");
  state.business.broker = { name: "测试", city: "上海", status: "approved" };
  state.messages = [
    { id: "6", kind: "assistant", body: "我会帮你准备审核资料。", parts: [] },
    { id: "7", kind: "event", body: "历史记录 applyBroker", parts: [] },
  ];
  page.update(state);
  assert.match(page.data.messages[0].body, /已通过审核/);
  assert.equal(page.data.messages[1].body, "历史记录 · 提交经纪人入驻申请");
});

test("broker checklist separates visits and availability, showing only the grants still in force", async () => {
  const { Details, state, call, calls, choices, menus } = chat("broker");
  state.business.broker = { name: "测试", city: "上海", status: "approved" };
  const assignment = {
    id: "work",
    client: 1,
    kind: "buyer",
    source: "home",
    revision: 1,
    scope: "prepare",
    status: "granted",
    summary: { city: "上海", budget: "350万" },
  };
  const panel = { work: [], requests: [], sources: [] };
  const view = new Details(
    {
      async call(op, arg) {
        const result = await call(op, arg);
        return op === "mandates" ? panel : result;
      },
    },
    {},
    state,
  );
  choices.push(1);
  await view.load("broker");
  assert.equal(menus.length, 1);
  const checklist = view.rows.find((r) => r.key === "service-check").body;
  assert.match(checklist, /二手房带看[\s\S]*房况[\s\S]*产权/);
  assert.match(checklist, /新房接待[\s\S]*报备授权[\s\S]*样板间/);
  assert.match(checklist, /可用时段仅供协商[\s\S]*确认时间和地点/);
  assert.ok(view.rows.some((r) => /委托代买.*委托代卖/.test(r.label)));
  panel.work = [assignment];
  await view.load("broker");
  assert.ok(view.rows.some((r) => r.key === "mandate-work" && r.label.includes("350万")));
  assert.ok(!view.rows.some((r) => /没有可跟进/.test(r.label)));
  panel.work = [];
  panel.history = [{ ...assignment, exclusive: { status: "released", endReason: "revoked" } }];
  await view.load("broker");
  assert.ok(!view.rows.some((r) => r.key === "mandate-work" || r.label?.includes("350万")));
  const old = view.rows.find((r) => r.key === "service-work");
  assert.equal(old.caption, "已撤回委托");
  assert.equal(old.actions.length, 0);
  assert.ok(
    calls.every(
      ({ op, input }) =>
        op === "acceptCharter" ||
        (op === "businessRead" && input.action === "board") ||
        (op === "mandates" && input.action === "list"),
    ),
  );
});
