import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

async function load(name) {
  const bundle = await build({
    entryPoints: [new URL(`../src/lib/${name}.ts`, import.meta.url).pathname],
    format: "cjs",
    platform: "neutral",
    bundle: true,
    write: false,
    define: {
      __SOULMATE_ENV__: '"fixture"',
      __SOULMATE_FUNCTION__: '"fixture"',
      __SOULMATE_HTTP_AUTH__: "false",
    },
  });
  const context = { module: { exports: {} } };
  vm.runInNewContext(bundle.outputFiles[0].text, context);
  return context.module.exports;
}
const { Details } = await load("details");
const proposed = {
  status: "proposed",
  time: "2099-01-01T01:00:00Z",
  revision: 3,
  proposed_by: "broker",
  seller_confirmed: false,
  buyer_confirmed: false,
};

function panel(side, appointment, data = {}) {
  const c = {
    id: "case",
    side,
    title: "测试园",
    revision: 7,
    listing_id: "listing",
    listing_status: "published",
    demand_id: "demand",
    status: "connected",
    messages: [],
    evidence: [],
    data: { conversation_open: true, appointment, ...data },
  };
  const thread = {
    assistant: { id: "bot", role: side, facts: {} },
    business: { demand: { id: "demand", fields: { city: "上海" }, revision: 1 } },
    journeys: { cases: [c], brokers: [] },
  };
  const writes = [];
  const view = new Details(
    {
      async call(_op, arg) {
        writes.push(arg);
        return { state: thread, result: c };
      },
    },
    {},
    thread,
    () => {},
  );
  view.kind = "case";
  view.id = c.id;
  view.render();
  return {
    view,
    writes,
    action: (name) => [...view.actions.values()].find((a) => a.label === name),
    check: () => view.rows.some((r) => r.kind === "checklist"),
  };
}

test("seller sees the buyer's original question and may propose in an open conversation", async () => {
  const { view, writes, action, check } = panel("seller", null, { question: "阳台朝南吗？" });
  assert.match(JSON.stringify(view.rows), /阳台朝南吗/);
  const propose = action("提出看房预约");
  assert.ok(propose.consent);
  await propose.run({ time: "2099-03-01 10:00" });
  assert.equal(writes[0].input.data.time, "2099-03-01T02:00:00.000Z");
  assert.equal(check(), false);
  assert.equal(
    panel("seller", null, { conversation_open: false }).action("提出看房预约"),
    undefined,
  );
});

test("broker can only suggest, principals can decline or counter and see the checklist only once confirmed", async () => {
  assert.ok(panel("broker").action("建议看房时间"));
  assert.equal(
    panel("broker", undefined, { conversation_open: false }).action("建议看房时间"),
    undefined,
  );
  assert.equal(panel("broker", proposed).action("回复预约"), undefined);
  for (const side of ["seller", "buyer"]) {
    const { action, check, writes } = panel(side, proposed);
    const reply = action("回复预约");
    assert.ok(reply.consent);
    assert.equal(check(), false);
    assert.ok(reply.fields[0].options.some((o) => o.value === "cancel" && o.label === "婉拒预约"));
    await reply.run({ decision: "counter", time: "2099-01-02 10:00" });
    assert.equal(writes[0].input.data.appointment_revision, 3);
    assert.equal(writes[0].input.revision, 7);
    assert.equal(writes[0].input.case, "case");
    const waiting = panel(side, { ...proposed, [side + "_confirmed"]: true });
    assert.equal(waiting.action("回复预约"), undefined);
    assert.ok(waiting.action("调整预约"));
  }
  for (const side of ["buyer", "seller", "broker"]) {
    const confirmed = panel(side, {
      ...proposed,
      status: "confirmed",
      buyer_confirmed: true,
      seller_confirmed: true,
    });
    assert.equal(confirmed.check(), true);
    assert.equal(!!confirmed.action("调整预约"), side !== "broker");
    assert.equal(!!confirmed.action("记录接待反馈"), side === "seller");
    for (const label of [
      "继续谈",
      "不合适，继续找",
      "暂时停找",
      "反馈成交，去核价",
      "更多 · 结束寻找",
    ])
      assert.equal(!!confirmed.action(label), side === "buyer");
    if (side === "buyer") {
      await confirmed.action("不合适，继续找").run({});
      assert.equal(confirmed.writes[0].input.data.followup, "skip");
      assert.equal(confirmed.writes[0].input.data.appointment_revision, 3);
      assert.equal(
        panel(side, { ...proposed, status: "confirmed" }, { visit_buyer: "已看房" }).action(
          "继续谈",
        ),
        undefined,
      );
    }
    const stale = panel(side, { ...proposed, status: "confirmed" }, { conditions_changed: true });
    assert.equal(stale.check(), false);
    assert.equal(stale.action("调整预约"), undefined);
  }
});

test("the buyer demand screen adds mandates after demand actions", () => {
  const { view } = panel("buyer");
  view.kind = "demand";
  view.showMandates = () => view.text("委托入口");
  view.render();
  assert.equal(view.rows.at(-1).label, "委托入口");
});

test("seller links stay on the matching listing and never use a case from another role", async () => {
  const { renderSellerCases } = await load("detail-case");
  const { view } = panel("seller");
  const current = view.thread.journeys.cases[0];
  view.thread.business.list = [{ id: "listing" }, { id: "another" }];
  view.thread.journeys.cases.push({
    ...current,
    id: "wrong",
    listing_id: "another",
    side: "buyer",
  });
  view.rows = [
    { key: "listing-listing", actions: [{ label: "下架" }] },
    { key: "listing-another" },
  ];
  const calls = [];
  view.navigate = (...args) => calls.push(args);
  renderSellerCases(view, view.thread);
  assert.equal(view.rows[1].actions, undefined);
  assert.equal(view.rows[0].actions[1].label, "下架");
  await view.actions.get(view.rows[0].actions[0].key).run({});
  assert.deepEqual(calls, [["case", "case"]]);
});
