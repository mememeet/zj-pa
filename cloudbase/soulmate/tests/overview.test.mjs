import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { database } from "./fixture.mjs";

const require = createRequire(import.meta.url);
const { createService } = require("../functions/soulmate/service.js");
const { decisionFor, planFor } = require("../functions/soulmate/overview.js");
const owner = "overview-test-owner",
  other = "overview-other-owner";
const plan = (extra) => ({
  action: "route",
  domain: "anjia",
  role: "buyer",
  city: "上海",
  assistantIds: [],
  forceNew: false,
  historyOnly: false,
  scopes: [],
  reply: "",
  ...extra,
});
test("overview names, routing receipts, owner boundaries and scoped grants", async (t) => {
  const { db, rpc } = await database();
  let chosen = plan(),
    calls = 0;
  const contexts = [];
  const service = createService({
    rpc: async (...args) => {
      const value = await rpc(...args);
      return args[1] === "overviewReceipt" && value === null ? {} : value;
    },
    box: { open: () => "test-key" },
    defaultConnection: () => ({ settings: { model: "fixture" }, encryptedSecret: "fixture" }),
    complete: async (_s, _k, m) => {
      calls++;
      contexts.push(JSON.parse(m[1].content));
      return JSON.stringify(chosen);
    },
  });
  const dispatch = (op, input = {}, requestId = randomUUID(), who = owner) =>
    service.dispatch(who, { op, input, requestId });
  try {
    await t.test("mandatory name and Unicode length validation", async () => {
      await assert.rejects(dispatch("overviewSend", { text: "帮我找房子" }), /命名/);
      assert.equal(calls, 0);
      await assert.rejects(dispatch("overviewName", { name: "" }), /名字/);
      await assert.rejects(
        dispatch("overviewName", { name: "一二三四五六七八九十一二三" }),
        /名字/,
      );
      const openMini = () => dispatch("overviewState", { useDefaultName: true });
      assert.equal((await openMini()).name, "小安");
      await dispatch("overviewName", { name: "小知" });
      assert.equal((await openMini()).name, "小知");
      assert.equal((await dispatch("overviewState")).name, "小知");
    });
    await t.test(
      "home starts an independent task even if the model picked a similar assistant",
      async () => {
        const home = (text, req) =>
          dispatch("overviewSend", { entry: "home", text }, req, "independent");
        await dispatch("overviewName", { name: "小安" }, randomUUID(), "independent");
        const old = await home("上海宝山找三房");
        const before = await rpc("independent", "state", { assistantId: old.assistantId });
        chosen = plan({ assistantIds: [old.assistantId] });
        const id = randomUUID();
        const fresh = await home("上海宝山看三房", id);
        assert.notEqual(fresh.assistantId, old.assistantId);
        assert.equal(fresh.created, true);
        assert.deepEqual(await home("上海宝山看三房", id), fresh);
        assert.deepEqual(
          (await rpc("independent", "state", { assistantId: old.assistantId })).messages,
          before.messages,
        );
        assert.equal((await home("继续上次的找房，看看三房")).assistantId, old.assistantId);
        chosen = plan({ assistantIds: [old.assistantId, fresh.assistantId] });
        assert.equal((await home("上次找房进展如何")).kind, "chat");
        chosen = plan({ assistantIds: [fresh.assistantId] });
        assert.equal(
          (await dispatch("overviewSend", { text: "预算六百万那次" }, randomUUID(), "independent"))
            .assistantId,
          fresh.assistantId,
        );
        chosen = plan({ assistantIds: [old.assistantId, fresh.assistantId] });
        assert.equal((await home("宝山附近，100平，预算五百万")).created, true);
        for (const [role, text] of [
          ["seller", "上海卖房"],
          ["broker", "我是经纪人，想入驻"],
        ]) {
          chosen = plan({ role });
          const previous = await home(text);
          chosen = plan({ role, assistantIds: [previous.assistantId] });
          const next = await home(text);
          assert.equal(next.created, role === "seller");
          assert.equal(next.assistantId === previous.assistantId, role === "broker");
          assert.equal(
            (await rpc("independent", "state", { assistantId: next.assistantId })).assistant.role,
            role,
          );
        }
        chosen = plan({ assistantIds: [fresh.assistantId], historyOnly: true });
        assert.equal((await home("打开上次的聊天")).text, "");
        chosen = plan();
      },
    );
    let first;
    await t.test("new route creates one assistant and no duplicate domain message", async () => {
      const req = randomUUID();
      first = await dispatch("overviewSend", { text: "帮我找上海的房子" }, req);
      assert.equal(first.kind, "route");
      assert.equal(first.created, true);
      assert.equal(first.text, "帮我找上海的房子");
      const twice = await dispatch("overviewSend", { text: "帮我找上海的房子" }, req);
      assert.deepEqual(first, twice);
      assert.equal((await rpc(owner, "bootstrap")).assistants.length, 1);
      assert.equal(
        (await rpc(owner, "state", { assistantId: first.assistantId })).messages.length,
        1,
      );
      await assert.rejects(dispatch("overviewSend", { text: "另一条想法" }, req), /操作编号/);
    });
    await t.test("existing/history/explicit-new/ambiguity/closed domains", async () => {
      chosen = plan({ assistantIds: [first.assistantId], historyOnly: true });
      const history = await dispatch("overviewSend", { text: "继续上次的聊天" });
      assert.equal(history.assistantId, first.assistantId);
      assert.equal(history.text, "");
      chosen = plan({ forceNew: true });
      await dispatch("overviewSend", { text: "另外新建买房知己" });
      assert.equal((await rpc(owner, "bootstrap")).assistants.length, 2);
      chosen = plan({ city: "" });
      const choice = await dispatch("overviewSend", { text: "帮我找房子" });
      assert.equal(choice.kind, "choice");
      assert.equal(choice.choices.length, 2);
      const selected = await dispatch("overviewChoose", {
        turnId: choice.turnId,
        assistantId: first.assistantId,
      });
      assert.equal(selected.assistantId, first.assistantId);
      assert.equal(selected.text, "帮我找房子");
      chosen = plan({ domain: "food", role: null });
      const openSpace = await dispatch("overviewSend", { text: "想吃好吃的" });
      assert.equal(openSpace.kind, "space");
      assert.equal(openSpace.domain, "food");
      assert.equal((await rpc(owner, "bootstrap")).assistants.length, 2);
    });
    await t.test(
      "default context and progress never include raw messages or memories",
      async () => {
        await rpc(owner, "saveMemory", {
          assistantId: first.assistantId,
          text: "PRIVATE-MEMORY-MARKER",
        });
        await db.query(
          "INSERT INTO soulmate_web.message(assistant_id,kind,body) VALUES($1,'user','RAW-CHAT-MARKER')",
          [first.assistantId],
        );
        chosen = plan({ action: "summary", city: "" });
        const result = await dispatch("overviewSend", { text: "看看各位知己的进展" });
        assert.equal(result.kind, "summary");
        assert.equal(result.sources.length, 2);
        const context = contexts.at(-1);
        assert.doesNotMatch(JSON.stringify(context), /PRIVATE-MEMORY-MARKER|RAW-CHAT-MARKER/);
        assert.doesNotMatch(JSON.stringify(result), /PRIVATE-MEMORY-MARKER|RAW-CHAT-MARKER/);
      },
    );
    await t.test(
      "message digest contains only a validated topic from a completed domain turn",
      async () => {
        const sent = await rpc(owner, "send", {
          assistantId: first.assistantId,
          text: "RAW-DOMAIN-QUESTION",
          assets: [],
        });
        const attemptId = randomUUID();
        await rpc(owner, "claimRun", {
          assistantId: first.assistantId,
          runId: sent.runId,
          attemptId,
        });
        await rpc(owner, "finishRun", {
          assistantId: first.assistantId,
          runId: sent.runId,
          attemptId: randomUUID(),
          text: "PRIVATE-REPLY",
          summaryTopic: "budget",
        });
        assert.equal(
          (await rpc(owner, "overviewContext")).assistants.find((a) => a.id === first.assistantId)
            .topic,
          null,
        );
        await rpc(owner, "finishRun", {
          assistantId: first.assistantId,
          runId: sent.runId,
          attemptId,
          text: "PRIVATE-REPLY",
          summaryTopic: "commute",
        });
        const context = await rpc(owner, "overviewContext");
        assert.equal(context.assistants.find((a) => a.id === first.assistantId).topic, "commute");
        assert.doesNotMatch(JSON.stringify(context), /RAW-DOMAIN-QUESTION|PRIVATE-REPLY/);
      },
    );
    await t.test(
      "private access requires explicit scope, owner, session and nonexpired grant",
      async () => {
        const sessionId = randomUUID();
        await dispatch("overviewName", { name: "别人的知己" }, randomUUID(), other);
        const otherBot = await rpc(other, "createAssistant", { role: "seller" });
        await assert.rejects(
          dispatch("overviewGrant", {
            assistantId: otherBot.assistant.id,
            scopes: ["memory"],
            duration: "once",
            sessionId,
            agreed: true,
          }),
          /权限/,
        );
        await assert.rejects(
          dispatch("overviewGrant", {
            assistantId: first.assistantId,
            scopes: ["memory"],
            duration: "once",
            sessionId,
            agreed: false,
          }),
          /确认/,
        );
        const grant = await dispatch("overviewGrant", {
          assistantId: first.assistantId,
          scopes: ["memory"],
          duration: "once",
          sessionId,
          agreed: true,
        });
        await assert.rejects(
          dispatch("overviewRead", { grantId: grant.grantId, sessionId: randomUUID() }),
          /失效/,
        );
        const memory = await dispatch("overviewRead", { grantId: grant.grantId, sessionId });
        assert.equal(memory.memories[0].body, "PRIVATE-MEMORY-MARKER");
        assert.equal(memory.messages, undefined);
        await assert.rejects(
          dispatch("overviewRead", { grantId: grant.grantId, sessionId }),
          /失效/,
        );
        const reusable = await dispatch("overviewGrant", {
          assistantId: first.assistantId,
          scopes: ["messages"],
          duration: "session",
          sessionId,
          agreed: true,
        });
        const read = await dispatch("overviewRead", { grantId: reusable.grantId, sessionId });
        assert.ok(read.messages.some((m) => m.body === "RAW-CHAT-MARKER"));
        assert.equal(read.memories, undefined);
        await dispatch("overviewRevoke", { grantId: reusable.grantId });
        await assert.rejects(
          dispatch("overviewRead", { grantId: reusable.grantId, sessionId }),
          /失效/,
        );
        const expired = await dispatch("overviewGrant", {
          assistantId: first.assistantId,
          scopes: ["memory"],
          duration: "session",
          sessionId,
          agreed: true,
        });
        await db.query(
          "UPDATE soulmate_web.overview_grant SET expires_at=now()-interval '1 minute' WHERE id=$1",
          [expired.grantId],
        );
        await assert.rejects(
          dispatch("overviewRead", { grantId: expired.grantId, sessionId }),
          /失效/,
        );
        assert.doesNotMatch(
          JSON.stringify(await dispatch("overviewState")),
          /PRIVATE-MEMORY-MARKER|RAW-CHAT-MARKER/,
        );
      },
    );
    await t.test(
      "foreign model targets and client-supplied internal decisions are refused",
      async () => {
        chosen = plan({ assistantIds: [randomUUID()] });
        await assert.rejects(dispatch("overviewSend", { text: "打开别人的聊天" }));
        await assert.rejects(
          dispatch("overviewApply", { decision: { kind: "route", create: true, role: "buyer" } }),
          /不可用/,
        );
        await dispatch("overviewName", { name: "小满" });
        assert.equal((await rpc(owner, "bootstrap")).overview.name, "小满");
        assert.equal((await rpc(owner, "bootstrap")).assistants.length, 2);
      },
    );
  } finally {
    await db.close();
  }
});
test("routing validates model structure, filters city and preserves clarification", () => {
  const assistants = [
    { id: randomUUID(), role: "buyer", city: "上海" },
    { id: randomUUID(), role: "seller", city: "杭州" },
  ];
  const context = { assistants };
  assistants[0].name = "宝山找三房";
  assert.deepEqual(decisionFor(plan(), context, "打开宝山找三房"), {
    kind: "route",
    assistantId: assistants[0].id,
    historyOnly: true,
  });
  assert.equal(
    decisionFor(plan({ assistantIds: [assistants[0].id] }), context, "宝山找三房").create,
    true,
  );
  assert.throws(() => planFor("not JSON", context));
  assert.throws(() => planFor(JSON.stringify(plan({ role: "admin" })), context));
  assert.equal(decisionFor(plan({ city: "杭州" }), context).create, true);
  assert.equal(
    decisionFor(plan({ action: "clarify", reply: "先买房还是卖房？" }), context).kind,
    "chat",
  );
  assert.equal(
    decisionFor(
      plan({ action: "private", assistantIds: [assistants[0].id], scopes: ["memory"] }),
      context,
    ).kind,
    "permission",
  );
});

test("domain topic parsing accepts enum metadata and never carries free-form private text", () => {
  const { parseReply } = require("../functions/soulmate/reply.js");
  assert.deepEqual(
    parseReply(JSON.stringify({ reply: "正文", title: "名称", summaryTopic: "commute" })),
    { text: "正文", title: "名称", summaryTopic: "commute" },
  );
  assert.equal(
    parseReply(JSON.stringify({ reply: "正文", title: "名称", summaryTopic: "private text" }))
      .summaryTopic,
    undefined,
  );
});

test("onboarding keeps legacy messages and separate broker histories across both entry points", async (t) => {
  const legacyOwner = "legacy-fixture";
  const { db, rpc } = await database({
    async beforeMigration(db, name) {
      if (name !== "028_onboarding.sql") return;
      await db.exec(`
        INSERT INTO soulmate_web.account(owner_id) VALUES('legacy-fixture');
        INSERT INTO soulmate_web.assistant(id,owner_id,role,name,created_at,overview_city)
        VALUES ('11111111-1111-4111-8111-111111111111','legacy-fixture','broker','原会话甲','2026-01-01','上海'),
               ('22222222-2222-4222-8222-222222222222','legacy-fixture','broker','原会话乙','2026-01-02','杭州');
        INSERT INTO soulmate_web.message(assistant_id,kind,body)
          SELECT id,'assistant','你好，我是小安，会帮你整理客户事项和服务进展。你主要在哪个城市提供服务？'
          FROM soulmate_web.assistant WHERE owner_id='legacy-fixture';
        INSERT INTO soulmate_web.message(assistant_id,kind,body)
          SELECT id,'user',name FROM soulmate_web.assistant WHERE owner_id='legacy-fixture';
      `);
    },
  });
  t.after(() => db.close());
  const existing = await rpc(legacyOwner, "createAssistant", { role: "broker" });
  assert.equal(existing.assistant.name, "原会话甲");
  assert.equal(existing.messages.length, 2);
  assert.ok(existing.messages.some((m) => m.body.endsWith("你主要在哪个城市提供服务？")));
  assert.ok(existing.messages.some((m) => m.kind === "user" && m.body === "原会话甲"));
  const context = await rpc(legacyOwner, "overviewContext");
  assert.equal(context.assistants.length, 2);
  const fresh = plan({ role: "broker", city: "北京", forceNew: true });
  const choice = decisionFor(fresh, context, "我要处理经纪服务");
  assert.equal(choice.kind, "choice");
  assert.equal(choice.choices.length, 2);
  const selected = choice.choices.find((a) => a.name === "原会话乙");
  const route = decisionFor({ ...fresh, assistantIds: [selected.id], historyOnly: true }, context);
  assert.equal(route.assistantId, selected.id);
  assert.ok(route.historyOnly);
  const second = await rpc(legacyOwner, "state", { assistantId: selected.id });
  assert.equal(second.messages.length, 2);
  assert.ok(second.messages.some((m) => m.kind === "user" && m.body === "原会话乙"));

  // Simulate a stale model decision made before a concurrent create committed.
  const account = "stale-route";
  await rpc(account, "overviewName", { name: "小安" });
  const apply = (city, request) =>
    rpc(
      account,
      "overviewApply",
      {
        text: "经纪服务",
        decision: { kind: "route", create: true, role: "broker", city },
      },
      request,
    );
  const first = await apply("上海", randomUUID());
  assert.ok(first.created);
  const request = randomUUID();
  const stale = await apply("杭州", request);
  assert.deepEqual(await apply("杭州", request), stale);
  assert.equal(stale.created, false);
  assert.equal(stale.assistantId, first.assistantId);
  const resumed = await rpc(account, "createAssistant", { role: "broker" });
  assert.equal(resumed.assistant.id, first.assistantId);
  assert.equal(resumed.assistant.overview_city, "上海");
  assert.equal(resumed.messages.length, 1);
  assert.equal((await rpc(account, "bootstrap")).assistants.length, 1);
});
