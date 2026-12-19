import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

test("D42 returns to the authorized meeting or transaction and clears the banner", async () => {
  const { outputFiles } = await build({
    entryPoints: [new URL("../src/lib/details.ts", import.meta.url).pathname],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "neutral",
    define: {
      __SOULMATE_ENV__: '"fixture"',
      __SOULMATE_FUNCTION__: '"fixture-function"',
      __SOULMATE_HTTP_AUTH__: "false",
    },
  });
  const links = [];
  const panels = [];
  const context = {
    module: { exports: {} },
    wx: {
      navigateTo({ url }) {
        links.push(url);
      },
    },
  };
  vm.runInNewContext(outputFiles[0].text, context);
  const { Details } = context.module.exports;
  const boot = {};
  const thread = {
    assistant: { id: "current", role: "buyer" },
    business: {},
    journeys: { cases: [{ id: "item" }] },
  };
  let opened;
  const client = {
    async call(op, args) {
      if (op === "state") return thread;
      if (op === "systemMessages") return { unread_count: 1, items: [message] };
      assert.equal(op, "markSystemMessagesRead");
      assert.equal(args.id, message.id);
      return { unread_count: 0, opened, items: [] };
    },
  };
  const view = new Details(
    client,
    boot,
    thread,
    () => {},
    async (kind, id) => panels.push([kind, id]),
    () => {},
    () => {},
  );
  let message;
  const follow = async (kind, expired = false) => {
    message = {
      id: "notification",
      category: kind === "credit" ? "credit" : "trade",
      event_code: kind === "direct_connect" ? "appointment_changed" : "deal_bill_due",
      created_at: "2026-12-17T00:00:00Z",
      priority: "urgent",
      title: "本次事项",
      body: "描述",
      target: {
        kind,
        assistantId: "current",
        id: "item",
        appointmentId: kind === "direct_connect" ? "meetup" : undefined,
      },
    };
    await view.load("systemMessages");
    assert.equal(boot.system_messages.unread_count, 1);
    const row = view.rows.find((r) => r.kind === "record");
    assert.equal(row.badge, "优先处理");
    assert.equal(
      row.actions[0].label,
      kind === "credit" ? "信用明细" : kind === "direct_connect" ? "查看预约" : "查看交易",
    );
    opened = expired ? null : { ...message, read_at: message.created_at };
    await view.actions.get(row.actions[0].key).run({});
    assert.equal(boot.system_messages.latest_unread, null);
    assert.equal(thread.system_messages.unread_count, 0);
  };
  await follow("direct_connect");
  await follow("broker_match");
  await follow("case");
  await follow("credit");
  await follow("direct_connect", true);
  assert.match(view.notice, /失效/);
  assert.deepEqual(links, [
    "/pages/group/index?assistantId=current&mode=direct&connectId=item",
    "/pages/group/index?assistantId=current&matchId=item",
  ]);
  assert.deepEqual(panels, [
    ["case", "item"],
    ["credit", undefined],
  ]);
});
