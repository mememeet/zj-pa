import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { database } from "./fixture.mjs";

const { createService } = createRequire(import.meta.url)("../functions/soulmate/service.js");

test("credit score starts at 80 on master account, diminishes toward 100, enforces lifetime regret (-5 then -20 + restrict), fake-info expulsion, and appeal reversal", async () => {
  const { db, rpc } = await database();
  try {
    const service = createService({ rpc });
    const users = {
      buyer: "credit-buyer",
      seller: "credit-seller",
      broker: "credit-broker",
      ops: "credit-ops",
    };

    for (const [seat, owner] of Object.entries(users)) {
      const boot = await service.dispatch(owner, { op: "bootstrap" });
      assert.equal(boot.credit.score, 80);
      assert.equal(boot.credit.score_text, "80分");
      assert.equal(boot.credit.regret_remaining, 1);
      assert.equal(boot.credit.charter_accepted, false);
      await db.query(
        "INSERT INTO soulmate_web.review_member(owner_id,seat,group_key) VALUES($1,$2,$3)",
        [owner, seat, "credit-fixture"],
      );
    }

    // Charter requires explicit checkbox agreement.
    await assert.rejects(
      service.dispatch(users.buyer, {
        op: "acceptCharter",
        input: { version: "v1", agreed: false },
      }),
      /社区公约/,
    );
    const accepted = await service.dispatch(users.buyer, {
      op: "acceptCharter",
      input: { version: "v1", agreed: true },
    });
    assert.equal(accepted.credit.charter_accepted, true);
    assert.equal(accepted.credit.charter_version, "v1");

    // Master account shares credit across roles (buyer + seller assistants under same normal account).
    const multiOwner = "credit-multi-role";
    await service.dispatch(multiOwner, { op: "bootstrap" });
    const multiBuyerBot = (
      await service.dispatch(multiOwner, { op: "createAssistant", input: { role: "buyer" } })
    ).assistant.id;
    const multiSellerBot = (
      await service.dispatch(multiOwner, { op: "createAssistant", input: { role: "seller" } })
    ).assistant.id;
    await service.dispatch(multiOwner, {
      op: "acceptCharter",
      input: { version: "v1", agreed: true },
    });
    const mBuyerState = await rpc(multiOwner, "state", { assistantId: multiBuyerBot });
    const mSellerState = await rpc(multiOwner, "state", { assistantId: multiSellerBot });
    assert.equal(mBuyerState.credit.account_id, mSellerState.credit.account_id);
    assert.equal(mBuyerState.credit.charter_accepted, true);
    assert.equal(mSellerState.credit.charter_accepted, true);

    const buyerBot = (
      await service.dispatch(users.buyer, { op: "createAssistant", input: { role: "buyer" } })
    ).assistant.id;
    const sellerBot = (
      await service.dispatch(users.seller, { op: "createAssistant", input: { role: "seller" } })
    ).assistant.id;
    const brokerBot = (
      await service.dispatch(users.broker, { op: "createAssistant", input: { role: "broker" } })
    ).assistant.id;

    const biz = async (owner, botId, channel, action, input = {}) =>
      (
        await service.dispatch(owner, {
          op: "business",
          input: { assistantId: botId, channel, action, input, label: `test ${action}` },
        })
      ).result;
    const opsOp = (action, input) =>
      service.dispatch(users.ops, { op: "opsOperation", input: { action, input } });

    // Setup broker + 3 published listings so we can test deal completion + regret 1 + regret 2.
    await biz(users.broker, brokerBot, "business", "applyBroker", {
      name: "信用测试经纪人",
      city: "上海",
      organization: "测试机构",
      verificationRef: "TEST-CERT-01",
      agreed: true,
    });
    const opsInit = await service.dispatch(users.ops, { op: "opsHome", input: {} });
    const brokerId = opsInit.brokers[0].account_id;
    await opsOp("reviewBroker", { id: brokerId, approve: true, reason: "" });

    const createPublishedListing = async (title, price) => {
      const pub = await biz(users.seller, sellerBot, "business", "publish", {
        title,
        city: "上海",
        area: "浦东",
        rooms: "两居",
        facts: "真实核验测试房源",
        price,
        consent: true,
      });
      await opsOp("reviewListing", {
        id: pub.id,
        revision: 1,
        approve: true,
        reason: "",
      });
      return pub.id;
    };

    const l1 = await createPublishedListing("信用房源一号", 400);
    const l2 = await createPublishedListing("信用房源二号", 420);
    const l3 = await createPublishedListing("信用房源三号", 450);

    const demand = await biz(users.buyer, buyerBot, "business", "create", {
      text: "上海浦东，预算500万以内，两居",
    });

    const openToConsensus = async (listingId) => {
      const opened = await biz(users.buyer, buyerBot, "journey", "open", {
        listing: listingId,
        demand: demand.demand,
        demand_revision: 1,
        data: { consult_consent: true, question: "请确认房屋状态" },
      });
      const act = async (owner, botId, action, data = {}) => {
        const st = await rpc(owner, "state", { assistantId: botId });
        const c = st.journeys.cases.find((x) => x.id === opened.id);
        return biz(owner, botId, "journey", action, {
          case: opened.id,
          revision: c.revision,
          data,
        });
      };
      // Check participant_credits exposed with exact score text in 2-party case.
      assert.ok(Array.isArray(opened.participant_credits));
      assert.equal(opened.participant_credits.length, 2);
      assert.equal(opened.participant_credits[0].role, "buyer");
      assert.match(opened.participant_credits[0].score_text, /分$/);

      // Delegate broker & check 3-party participant_credits.
      await act(users.seller, sellerBot, "delegate", { broker: brokerId, consent: true });
      const threeParty = (
        await rpc(users.buyer, "state", { assistantId: buyerBot })
      ).journeys.cases.find((x) => x.id === opened.id);
      assert.equal(threeParty.participant_credits.length, 3);
      assert.equal(threeParty.participant_credits[2].role, "broker");

      await act(users.buyer, buyerBot, "connectConfirm", { consent: true });
      await act(users.seller, sellerBot, "connectConfirm", { consent: true });
      await act(users.buyer, buyerBot, "payRequest");
      await act(users.seller, sellerBot, "payRequest");
      for (const side of ["buyer", "seller"]) {
        const c = (await rpc(users.ops, "reviewOpsHome")).cases.find((x) => x.id === opened.id);
        await service.dispatch(users.ops, {
          op: "reviewOperation",
          input: {
            action: "testReceipt",
            input: {
              case: opened.id,
              revision: c.revision,
              data: { side, status: "paid", reference: `PAY-${side}` },
            },
          },
        });
      }
      const future = new Date(Date.now() + 2 * 86400 * 1000).toISOString();
      await act(users.buyer, buyerBot, "book", { time: future });
      await act(users.seller, sellerBot, "bookingReply", { decision: "confirm" });
      await act(users.buyer, buyerBot, "visit", { text: "已按时看房" });
      await act(users.seller, sellerBot, "visit", { text: "买家准时看房" });
      await act(users.buyer, buyerBot, "terms", { price: 400, conditions: "正常过户" });
      await act(users.buyer, buyerBot, "termsConfirm", { version: 1 });
      const consensusCase = await act(users.seller, sellerBot, "termsConfirm", { version: 1 });
      assert.equal(consensusCase.status, "consensus");
      assert.ok(consensusCase.payment_due_at, "consensus stamps 3-day payment deadline");
      return { id: opened.id, act };
    };

    // Case 1: full deal completion -> visit (+1.5 from 80 -> 81.5) + deal (+6 * ((100-81.5)/20)^1.5 = +5.33 -> 86.83)
    const c1 = await openToConsensus(l1);
    await c1.act(users.buyer, buyerBot, "handling", { mode: "self" });
    await c1.act(users.seller, sellerBot, "handling", { mode: "self" });
    for (const kind of ["contract", "registration", "funds", "handover"]) {
      const c = (await rpc(users.ops, "reviewOpsHome")).cases.find((x) => x.id === c1.id);
      await service.dispatch(users.ops, {
        op: "reviewOperation",
        input: {
          action: "evidence",
          input: { case: c1.id, revision: c.revision, data: { kind, reference: `EV-${kind}` } },
        },
      });
    }
    await c1.act(users.buyer, buyerBot, "resultConfirm");
    await c1.act(users.seller, sellerBot, "resultConfirm");
    await c1.act(users.seller, sellerBot, "sold");

    const buyerAfterDeal = await service.dispatch(users.buyer, { op: "creditProfile" });
    assert.ok(buyerAfterDeal.summary.score > 86 && buyerAfterDeal.summary.score < 88);
    // System messages pushed automatically for visit (+1.5) & deal (+6 weighted) gains!
    const buyerInboxAfterDeal = await service.dispatch(users.buyer, { op: "systemMessages" });
    assert.equal(buyerInboxAfterDeal.unread_count, 2);
    assert.ok(
      buyerInboxAfterDeal.items.some(
        (m) => m.event_code === "deal_completed" && m.severity === "positive",
      ),
    );
    const readRes = await service.dispatch(users.buyer, {
      op: "markSystemMessagesRead",
      input: { all: true },
    });
    assert.equal(readRes.unread_count, 0);

    // Broker also received deal reward (+6 from 80 -> 86).
    const brokerAfterDeal = await service.dispatch(users.broker, { op: "creditProfile" });
    assert.equal(brokerAfterDeal.summary.score, 86);
    assert.equal(brokerAfterDeal.summary.score_text, "86分");

    // Diminishing returns toward 100: repeated high-value rewards yield strictly smaller deltas and never exceed 100.
    const opsHomeNow = await service.dispatch(users.ops, { op: "opsHome", input: {} });
    const brokerCreditAcct = opsHomeNow.credits.find((x) => x.account_id === brokerId);
    assert.ok(brokerCreditAcct);
    let prevDelta = Infinity;
    for (let i = 0; i < 6; i++) {
      const r = await opsOp("creditAdjust", {
        accountId: brokerId,
        eventCode: "verified_listing_contribution",
        reason: `实勘核验贡献 #${i + 1}`,
      });
      assert.ok(
        r.delta > 0 && r.delta < prevDelta,
        "marginal gain decreases as score approaches 100",
      );
      assert.ok(r.score_after <= 100, "score never exceeds 100");
      prevDelta = r.delta;
    }

    // Case 2: 1st unilateral post-deal regret -> consumes lifetime allowance AND deducts -5 pts.
    const c2 = await openToConsensus(l2);
    const beforeRegret1 = (await service.dispatch(users.buyer, { op: "creditProfile" })).summary
      .score;
    await c2.act(users.buyer, buyerBot, "close", {
      reason: "个人临时改变购房计划",
      mutual_release: false,
    });
    const afterRegret1 = await service.dispatch(users.buyer, { op: "creditProfile" });
    assert.equal(afterRegret1.summary.regret_used, true);
    assert.equal(afterRegret1.summary.regret_remaining, 0);
    assert.equal(Number((beforeRegret1 - afterRegret1.summary.score).toFixed(2)), 5);
    const regret1Msg = await service.dispatch(users.buyer, { op: "systemMessages" });
    assert.ok(regret1Msg.unread_count >= 1);
    assert.equal(regret1Msg.items[0].event_code, "deal_regret_first");
    assert.equal(regret1Msg.items[0].severity, "warning");

    // Case 3: 2nd unilateral post-deal regret ("第二次反悔无效") -> -20 pts + 30d restriction!
    const c3 = await openToConsensus(l3);
    const beforeRegret2 = (await service.dispatch(users.buyer, { op: "creditProfile" })).summary
      .score;
    await c3.act(users.buyer, buyerBot, "close", {
      reason: "再次反悔不买了",
      mutual_release: false,
    });
    const afterRegret2 = await service.dispatch(users.buyer, { op: "creditProfile" });
    assert.equal(Number((beforeRegret2 - afterRegret2.summary.score).toFixed(2)), 20);
    assert.equal(afterRegret2.summary.status, "restricted");
    assert.ok(afterRegret2.summary.restricted_until);

    // Restricted account is blocked from opening new cases!
    const l4 = await createPublishedListing("信用房源四号", 460);
    await assert.rejects(
      biz(users.buyer, buyerBot, "journey", "open", {
        listing: l4,
        demand: demand.demand,
        demand_revision: 1,
        data: { consult_consent: true, question: "受限账号尝试发起新咨询" },
      }),
      /信用分受限/,
    );

    // Low-score charter quiz repair (< 75) works once and adds +3 capped at 75.
    const afterQuiz = await service.dispatch(users.buyer, { op: "completeCharterQuiz" });
    assert.equal(afterQuiz.summary.score, Number((afterRegret2.summary.score + 3).toFixed(2)));
    await assert.rejects(service.dispatch(users.buyer, { op: "completeCharterQuiz" }), /365 天/);

    // User submits 7-day appeal on the -20 deduction; Ops approves -> reversal restores score & active status!
    const repeatEntry = afterQuiz.ledger.find((e) => e.event_code === "deal_regret_repeat");
    assert.ok(repeatEntry);
    await service.dispatch(users.buyer, {
      op: "submitCreditAppeal",
      input: { ledgerId: repeatEntry.id, reason: "确属政策突变更名导致无法履约，附证明" },
    });
    const opsWithAppeals = await service.dispatch(users.ops, { op: "opsHome", input: {} });
    assert.equal(opsWithAppeals.stats.pendingAppeals, 1);
    await opsOp("creditAppealReview", {
      ledgerId: repeatEntry.id,
      approve: true,
      reason: "核实政策不可抗力属实，予以撤销恢复",
    });
    const buyerRestored = await service.dispatch(users.buyer, { op: "creditProfile" });
    assert.equal(buyerRestored.summary.status, "active");
    assert.ok(buyerRestored.summary.score >= 80);

    // Intentional fake info expulsion: single verified violation -> score 0, expelled, broker suspended, writes blocked!
    await opsOp("creditAdjust", {
      accountId: brokerId,
      eventCode: "fake_info_expel",
      reason: "核实故意发布虚假低价钓鱼房源",
    });
    const expelledBroker = await service.dispatch(users.broker, { op: "creditProfile" });
    assert.equal(expelledBroker.summary.score, 0);
    assert.equal(expelledBroker.summary.status, "expelled");
    assert.equal(expelledBroker.summary.tier_label, "已清出");
    const expelledInbox = await service.dispatch(users.broker, { op: "systemMessages" });
    assert.equal(expelledInbox.items[0].event_code, "fake_info_expel");
    assert.equal(expelledInbox.items[0].severity, "danger");
    assert.match(expelledInbox.items[0].title, /清出/);
    await assert.rejects(
      biz(users.broker, brokerBot, "business", "offer", { handoff: demand.demand }),
      /清出平台/,
    );
  } finally {
    await db.close();
  }
});
