import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { database } from "./fixture.mjs";

const { createService } = createRequire(import.meta.url)("../functions/soulmate/service.js");

test("buyer, seller and broker complete the isolated transaction through the same authorized services", async () => {
  const { db, rpc } = await database();
  try {
    const users = {
      buyer: "review-buyer",
      seller: "review-seller",
      broker: "review-broker",
      ops: "review-ops",
    };
    for (const [seat, owner] of Object.entries(users)) {
      await rpc(owner, "bootstrap");
      await db.query(
        "INSERT INTO soulmate_web.review_member(owner_id,seat,group_key) VALUES($1,$2,$3)",
        [owner, seat, "cross-role-fixture"],
      );
    }
    const bots = {};
    for (const role of ["buyer", "seller", "broker"])
      bots[role] = (await rpc(users[role], "createAssistant", { role })).assistant.id;
    const service = createService({
      rpc: (owner, op, ...args) => {
        assert.notEqual(op, "runtimeReady", "business receipts must not wait on a model queue");
        return rpc(owner, op, ...args);
      },
      runtime: () => {
        throw Error("journey jobs run separately");
      },
      wake: async () => {},
    });
    const state = (role) => rpc(users[role], "state", { assistantId: bots[role] });
    const business = async (role, channel, action, input = {}) =>
      (
        await service.dispatch(users[role], {
          op: "business",
          input: { assistantId: bots[role], channel, action, input, label: `fixture ${action}` },
        })
      ).result;
    const ops = async (action, input) =>
      service.dispatch(users.ops, { op: "reviewOperation", input: { action, input } });
    const cases = async (role) => (await state(role)).journeys.cases;
    let caseId;
    const act = async (role, action, data = {}) => {
      const c = (await cases(role)).find((c) => c.id === caseId);
      assert.ok(c, `${role} can access case`);
      return business(role, "journey", action, { case: caseId, revision: c.revision, data });
    };
    const operator = async (action, data) => {
      const home = await rpc(users.ops, "reviewOpsHome");
      const c = home.cases.find((c) => c.id === caseId);
      return ops(action, { case: caseId, revision: c.revision, data });
    };
    const executeTasks = async (role) => {
      const ready = (
        await db.query(
          "SELECT id FROM soulmate_web.agent_job WHERE owner_id=$1 AND status='pending' ORDER BY created_at",
          [users[role]],
        )
      ).rows;
      for (const { id } of ready) {
        const attemptId = randomUUID(),
          scope = { assistantId: bots[role], jobId: id, attemptId };
        const claim = await rpc(users[role], "jobClaim", scope);
        if (!claim.claimed) continue;
        const context = await rpc(users[role], "jobContext", scope);
        assert.equal(JSON.stringify(context).includes("PRIVATE-DO-NOT-SHARE"), false);
        await rpc(users[role], "jobFinish", {
          ...scope,
          result: {
            text: "Offline structural test fixture; no model claim.",
            model: "offline-fixture",
            invocation: randomUUID(),
          },
        });
      }
    };
    await business("broker", "business", "applyBroker", {
      name: "测试经纪人",
      city: "上海",
      organization: "隔离测试机构",
      verificationRef: "TEST-QUALIFICATION",
      agreed: true,
    });
    const brokerHome = await rpc(users.ops, "reviewOpsHome");
    const brokerId = brokerHome.brokers[0].account_id;
    await ops("reviewBroker", { id: brokerId, approve: true, reason: "" });
    const draft = await business("seller", "journey", "draftCreate", {
      data: {
        title: "隔离测试房源",
        city: "上海",
        area: "宝山",
        rooms: "两居",
        price: 450,
        facts: "测试资料：有电梯，漏水情况待本人核实。",
        evidence_ref: "TEST-RIGHTS",
        auto_reply: true,
      },
    });
    await business("seller", "journey", "draftAssist", {
      draft: draft.id,
      revision: draft.revision,
    });
    await executeTasks("seller");
    await business("seller", "journey", "draftSubmit", {
      draft: draft.id,
      revision: draft.revision,
      data: { identity_confirmed: true, rights_confirmed: true, share_confirmed: true },
    });
    const listing = (await rpc(users.ops, "reviewOpsHome")).listings[0];
    await ops("reviewListing", {
      id: listing.id,
      revision: listing.revision,
      approve: true,
      reason: "",
    });
    const demand = await business("buyer", "business", "create", {
      text: "上海宝山，预算500万以内，两居",
    });
    for (const channel of ["business", "journey"]) {
      const found = await service.dispatch(users.buyer, {
        op: "businessRead",
        input: {
          assistantId: bots.buyer,
          channel,
          action: channel === "business" ? "listings" : "search",
          input: { demand: demand.demand, city: "上海" },
        },
      });
      assert.ok(JSON.stringify(found).includes(listing.id), `${channel} matches 两居 with 二居`);
    }
    assert.deepEqual(
      (
        await db.query(
          "SELECT soulmate_web.room_key('两居')=soulmate_web.room_key('2室') AS same, soulmate_web.room_key('二居')=soulmate_web.room_key('三居') AS different",
        )
      ).rows,
      [{ same: true, different: false }],
    );
    await business("buyer", "business", "confirm", {
      demand: demand.demand,
      revision: 1,
      city: "上海",
      audience: "approved_city_brokers",
    });
    const recommendations = async (enabled, recommendationVersion) =>
      service.dispatch(users.buyer, {
        op: "mandates",
        requestId: randomUUID(),
        input: {
          action: "recommendations",
          assistantId: bots.buyer,
          source: demand.demand,
          revision: 1,
          recommendationVersion,
          enabled,
          agreed: true,
        },
      });
    const { recommendationVersion } = await recommendations(true, 1);
    await rpc(users.buyer, "saveMemory", { assistantId: bots.buyer, text: "PRIVATE-DO-NOT-SHARE" });
    await business("buyer", "journey", "demandAssist", { demand: demand.demand });
    await executeTasks("buyer");
    const opened = await business("buyer", "journey", "open", {
      listing: listing.id,
      demand: demand.demand,
      demand_revision: 1,
      data: { consult_consent: true, question: "请核实电梯和漏水情况。" },
    });
    caseId = opened.id;
    await executeTasks("buyer");
    await executeTasks("seller");
    assert.equal((await cases("buyer"))[0].messages.length, 2);
    await act("seller", "humanAnswer", { text: "本人确认有电梯，漏水仍需现场复核。" });
    await act("seller", "delegate", { broker: brokerId, consent: true });
    let next = await rpc(users.broker, "runtimeReady", {});
    const oldScope = { assistantId: bots.broker, jobId: next.id, attemptId: randomUUID() };
    assert.equal((await rpc(users.broker, "jobClaim", oldScope)).claimed, true);
    const authorized = await rpc(users.broker, "jobContext", oldScope);
    assert.ok(
      authorized.job.authorizedContext.candidates.some((item) => item.summary),
      "seller delegation retains scoped buyer handoffs",
    );
    assert.equal(JSON.stringify(authorized).includes("PRIVATE-DO-NOT-SHARE"), false);
    await recommendations(false, recommendationVersion);
    const withdrawn = await rpc(users.broker, "jobContext", oldScope);
    assert.deepEqual(
      withdrawn.job.authorizedContext.candidates,
      [],
      "the same task loses its cached buyer handoff when the buyer stops recommendations",
    );
    await act("seller", "delegate", { broker: brokerId, consent: true });
    await assert.rejects(
      rpc(users.broker, "jobContext", oldScope),
      /授权/,
      "new consent cannot revive an old run",
    );
    assert.equal(
      (await rpc(users.broker, "jobClaim", { ...oldScope, attemptId: randomUUID() })).claimed,
      false,
    );
    next = await rpc(users.broker, "runtimeReady", {});
    const expiring = { assistantId: bots.broker, jobId: next.id, attemptId: randomUUID() };
    await rpc(users.broker, "jobClaim", expiring);
    await db.query(
      "UPDATE anjia_workbench.journey_grant SET expires_at=now()-interval '1 second' WHERE case_id=$1 AND side='seller'",
      [caseId],
    );
    await assert.rejects(rpc(users.broker, "jobContext", expiring), /授权/);
    const expired = await db.query(
      "SELECT public.anjia_workbench_journey('pc-workbench',$1,'expire',$2::jsonb,$3::uuid) AS value",
      [
        "soulmate-web-review:" + users.ops,
        JSON.stringify({ case: caseId, revision: (await cases("seller"))[0].revision, data: {} }),
        randomUUID(),
      ],
    );
    assert.equal(expired.rows[0].value._business_error, undefined);
    await act("seller", "delegate", { broker: brokerId, consent: true });
    await assert.rejects(
      rpc(users.broker, "jobFinish", { ...expiring, result: { text: "late result" } }),
      /停止|授权/,
    );
    await executeTasks("broker");
    await act("seller", "revoke", { reason: "测试结束卖方委托" });
    await assert.rejects(act("buyer", "message", { text: "before payment" }), /会话/);
    await act("buyer", "connectConfirm", { consent: true });
    await act("buyer", "payRequest");
    await operator("testReceipt", { side: "buyer", status: "paid", reference: "TEST-BUYER-PAID" });
    assert.equal((await cases("buyer"))[0].data.conversation_open, false);
    await act("seller", "connectConfirm", { consent: true });
    await act("seller", "payRequest");
    await operator("testReceipt", {
      side: "seller",
      status: "paid",
      reference: "TEST-SELLER-PAID",
    });
    assert.equal((await cases("buyer"))[0].data.conversation_open, true);
    await act("buyer", "message", { text: "请安排看房。" });
    await act("buyer", "delegate", { broker: brokerId, consent: true });
    await executeTasks("broker");
    assert.equal((await cases("broker"))[0].data.conversation_open, false);
    await assert.rejects(act("broker", "message", { text: "only one party consent" }), /会话/);
    await act("buyer", "jointConsent", { consent: true });
    await assert.rejects(act("broker", "message", { text: "still one party consent" }), /会话/);
    await act("seller", "jointConsent", { consent: true });
    assert.equal((await cases("broker"))[0].data.conversation_open, true);
    await act("broker", "message", { text: "双方授权齐备，协助协调。" });
    await act("buyer", "revoke", { reason: "测试撤回" });
    assert.equal((await cases("broker")).length, 0);
    await act("buyer", "resume", { consent: true });
    const appointment = new Date(Date.now() + 86400000).toISOString();
    await act("buyer", "book", { time: appointment });
    await executeTasks("buyer");
    await act("seller", "bookingReply", {
      decision: "counter",
      time: new Date(Date.now() + 172800000).toISOString(),
    });
    await act("buyer", "bookingAccept", { accept: true });
    await act("buyer", "visit", { text: "测试看房反馈，愿继续协商。" });
    await act("seller", "visit", { text: "测试接待反馈，愿继续协商。" });
    await act("buyer", "terms", { price: 448, conditions: "测试条件：按核实后的同版条款办理。" });
    await act("buyer", "termsConfirm", { version: 1 });
    await act("seller", "termsConfirm", { version: 1 });
    assert.equal((await cases("buyer"))[0].status, "consensus");
    await act("buyer", "handling", {
      mode: "broker",
      broker: brokerId,
      scope: "测试：协助准备办理资料，不收取购房款。",
      fee: 25,
    });
    await act("broker", "serviceReply", { side: "buyer", accept: true });
    await act("broker", "serviceProgress", { side: "buyer", text: "测试清单已核对。" });
    await act("buyer", "serviceAck", { consent: true });
    await act("seller", "handling", { mode: "self" });
    for (const kind of ["contract", "registration", "funds", "handover"])
      await operator("evidence", { kind, reference: `TEST-${kind}` });
    await act("buyer", "resultConfirm", { consent: true });
    await act("seller", "resultConfirm", { consent: true });
    await act("seller", "sold", { consent: true });
    assert.equal((await cases("buyer"))[0].status, "completed");
    assert.equal((await state("seller")).business.list[0].status, "withdrawn");
    assert.equal(
      (await db.query("SELECT count(*)::int AS n FROM anjia.journey")).rows[0].n,
      0,
      "primary transaction tables untouched",
    );
    await assert.rejects(rpc(users.buyer, "reviewOpsHome"), /运营/);
  } finally {
    await db.close();
  }
});
