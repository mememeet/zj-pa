import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

const trial = {
  commissionRateBps: 10,
  subscription: { active: false, scope: "account" },
  subscriptionFeeCents: 2900,
  subscriptionDays: 30,
  payMode: "local_sandbox",
};
const paidPlan = {
  ...trial,
  subscription: { scope: "account", active: true, expiresAt: "2099-01-01T00:00:00Z" },
};
const pending = {
  id: "deal",
  version: 2,
  status: "proposed",
  dealPriceWan: 500,
  buyerConfirmed: true,
  sellerConfirmed: false,
  myPaymentStatus: "not_applicable",
  myCommissionCents: 0,
  myDueCents: 0,
};
const bill = {
  ...pending,
  status: "confirmed_unpaid",
  sellerConfirmed: true,
  myPaymentStatus: "unpaid",
  myApplies: true,
  myCommissionCents: 500000,
  myDueCents: 20000,
  myRefundCents: 0,
  availableAt: "2020-01-01T07:00:00Z",
  dueAt: "2099-01-08T07:00:00Z",
};
const target = {
  id: "target",
  myRole: "seller",
  status: "pending",
  initiatedBy: "buyer",
  listing: { title: "测试三房", price: 500 },
  myIntentAccepted: true,
  peerIntentAccepted: true,
  myPayment: "unpaid",
  myBillingMode: "subscription",
};

async function load(path, dispatch) {
  const compiled = await build({
    entryPoints: [new URL(`../src/${path}.ts`, import.meta.url).pathname],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "neutral",
    target: "es2020",
    define: {
      __SOULMATE_ENV__: '"fixture"',
      __SOULMATE_FUNCTION__: '"fixture"',
      __SOULMATE_HTTP_AUTH__: "false",
    },
  });
  const storage = new Map();
  const calls = [];
  let page;
  const module = { exports: {} };
  vm.runInNewContext(compiled.outputFiles[0].text, {
    module,
    Page: (definition) => {
      page = definition;
    },
    setTimeout: () => 0,
    clearTimeout: () => {},
    wx: {
      getStorageSync: (key) => storage.get(key),
      setStorageSync: (key, value) => storage.set(key, value),
      removeStorageSync: (key) => storage.delete(key),
      getRandomValues: async () => ({ randomValues: new Uint8Array(16).buffer }),
      showModal: async () => ({ confirm: true, content: "核对说明" }),
      cloud: {
        callFunction: async ({ data: { op, input } }) => {
          calls.push(structuredClone(input));
          return { result: { data: await dispatch(op, input) } };
        },
      },
    },
  });
  if (!page) return module.exports;
  page._generation = 1;
  page._alive = true;
  page.setData = (patch, done) => {
    Object.assign(page.data, patch);
    done?.();
  };
  return { page, calls };
}
const tap = (dataset) => ({ currentTarget: { dataset } });
const agree = { detail: { value: ["yes"] } };
const billing = await load("lib/billing");

test("previewing either buyer plan and canceling makes no order and gives no chat consent", async () => {
  const { page, calls } = await load("pages/chat/index", assert.fail);
  const card = { ...target, myRole: "buyer", myBillingMode: null };
  page.data.id = "buyer";
  page.data.directCards = [card];
  const choose = () =>
    page.handlePlanAction(tap({ id: card.id, kind: "direct_connect", action: "choose" }));
  assert.match(billing.planStatus(card, "卖家"), /尚未开聊/);
  const explanation = billing.feePreview(card.listing.price);
  assert.match(explanation, /预览方案不会开通服务或扣款/);
  assert.match(explanation, /主账号订阅.*免成交服务费/);
  assert.match(explanation, /未成交不收费.*1‰.*5000.00/);
  for (const status of [trial, paidPlan, { ...trial, payMode: "unavailable" }]) {
    page.data.accountPlan = billing.subscriptionView(status);
    await choose();
    assert.equal(page.data.billingConsent, false);
    assert.equal(page.data.billingSheet.estimate, "5000.00");
    page.selectBillingPlan(tap({ plan: "subscription" }));
    assert.equal(page.data.billingPlan, status.payMode === "unavailable" ? "" : "subscription");
    assert.equal(page.data.billingPurchase, status === trial);
    if (page.data.billingPlan) page.toggleBillingConsent(agree);
    page.selectBillingPlan(tap({ plan: "commission_1pm" }));
    assert.equal(page.data.billingPurchase, false);
    assert.equal(page.data.billingConsent, false);
    page.toggleBillingConsent(agree);
    page.closeBillingSheet();
    await page.confirmBillingAction();
    assert.equal(page.data.billingSheet, null);
    assert.equal(page.data.billingPlan, "");
    assert.equal(page.data.billingConsent, false);
  }
  assert.equal(calls.length, 0);
});

test("D30 holds a potential duplicate for review without charging for another plan", () => {
  const card = { ...target, identityReview: true };
  assert.equal(billing.planActions(card).canChoose, false);
  assert.match(billing.planStatus(card, "买家"), /核对期间不重复计费/);
  assert.equal(billing.planActions({ ...card, identityReview: false }).canChoose, true);
});

test("personal 1‰ estimate is independent and zero never falls back to an old contact fee", () => {
  assert.equal(billing.formatYuan(0), "0.00");
  assert.equal(billing.estimateFee(500), "5000.00");
  assert.equal(billing.estimateFee(480.01), "4800.10");
  assert.equal(billing.estimateFee(0), "");
  for (const invalid of ["", "0", "0.001", "500.123", "1e3", "1000000.01", "-1"]) {
    assert.equal(billing.parseDealPrice(invalid), null);
  }
  assert.equal(billing.parseDealPrice("500.01"), 500.01);
  assert.equal(billing.subscriptionView(paidPlan).active, true);
  assert.equal(
    billing.subscriptionView({
      subscription: { ...paidPlan.subscription, expiresAt: "2000-01-01" },
    }).active,
    false,
  );
});

test("a trial receipt cannot charge real money, select a plan or lose the order on retry", async () => {
  const calls = [];
  const request = async () => "original";
  for (const status of [
    { ...trial, payMode: "unavailable", subscriptionFeeCents: null },
    { ...trial, payMode: "wechat_jsapi" },
    { ...trial, subscriptionFeeCents: 9900 },
    { ...trial, subscriptionDays: 31 },
  ]) {
    await assert.rejects(
      billing.simulatePayment(assert.fail, request, "seller", status),
      /无法支付/,
    );
  }
  const rpc = async (op, input) => {
    assert.equal(op, "billing");
    calls.push(structuredClone(input));
    if (calls.length === 1) throw Error("timeout");
    if (input.action === "subscribeCheckout")
      return { orderId: "original", mode: "local_sandbox", amountCents: 2900 };
    return { orderId: input.orderId, paid: true };
  };
  await assert.rejects(billing.simulatePayment(rpc, request, "seller", trial), /timeout/);
  await billing.simulatePayment(rpc, assert.fail, "seller", trial);
  assert.deepEqual(calls[0], calls[1]);
  assert.deepEqual(calls[1], {
    assistantId: "seller",
    action: "subscribeCheckout",
    orderId: "original",
    nonRefundableAck: true,
  });
  assert.deepEqual(calls[2], {
    assistantId: "seller",
    action: "subscribeVerify",
    orderId: "original",
    sandboxConfirm: true,
  });
});

test("a bill uses only the outstanding balance, checks the version and blocks mismatched receipts", async () => {
  const view = billing.dealView(bill, "buyer");
  assert.match(view.statusLabel, /待补 ¥200.00/);
  assert.match(view.dueText, /01-08 15:00/);
  const calls = [];
  const bad = async (_, input) => {
    calls.push(structuredClone(input));
    return { orderId: "bill", mode: "local_sandbox", amountCents: 500000 };
  };
  await assert.rejects(
    billing.simulatePayment(bad, async () => "bill", "buyer", trial, view),
    /金额不一致/,
  );
  assert.deepEqual(calls, [
    {
      assistantId: "buyer",
      action: "commissionCheckout",
      orderId: "bill",
      dealId: "deal",
      version: 2,
    },
  ]);
  const good = async (_, input) => {
    if (input.action === "commissionCheckout")
      return { orderId: "bill", mode: "local_sandbox", amountCents: 20000 };
    assert.equal(input.action, "commissionVerify");
    assert.equal(input.sandboxConfirm, true);
    return { orderId: input.orderId, paid: true };
  };
  const checking = billing.dealView({ ...bill, myPaymentStatus: "pending" }, "buyer");
  await billing.checkCommissionReceipt(
    async (_, input) => {
      assert.deepEqual(structuredClone(input), {
        assistantId: "buyer",
        action: "commissionVerify",
        orderId: "bill",
      });
      return { orderId: input.orderId, paid: false, status: "pending" };
    },
    "buyer",
    checking,
  );
  assert.equal((await billing.simulatePayment(good, assert.fail, "buyer", trial, view)).paid, true);
});

test("pending, disputed, refunded, free and historical records never offer payment", () => {
  for (const patch of [
    pending,
    { disputed: true },
    { status: "disputed" },
    { version: undefined },
    { myPaymentStatus: "paid" },
    { myPaymentStatus: "pending" },
    { myPaymentStatus: "paused" },
    { myPaymentStatus: "refund_review", myRefundCents: 20000 },
    { myApplies: false },
    { myDueCents: 0 },
    { status: "confirmed_free" },
    { availableAt: null },
    { availableAt: "2099-01-01T07:00:00Z" },
    { dueAt: null },
    { dueAt: "2001-01-01" },
    { buyerConfirmed: false },
  ])
    assert.equal(billing.dealView({ ...bill, ...patch }, "buyer").canPayCommission, false);
  const free = billing.dealView(
    { ...bill, status: "confirmed_free", myApplies: false, myCommissionCents: 0 },
    "buyer",
  );
  assert.match(free.statusLabel, /无需付款/);
  assert.equal(free.canDisputePayment, false);
  assert.match(
    billing.dealView({ ...bill, myPaymentStatus: "refund_review", myRefundCents: 20000 }, "buyer")
      .statusLabel,
    /待退 ¥200.00/,
  );
  const paused = billing.dealView({ ...bill, disputed: true, myPaymentStatus: "paused" }, "buyer");
  assert.match(paused.statusLabel, /本人账单暂停/);
  assert.equal(paused.canReport || paused.canPayCommission || paused.canDisputePayment, false);
  assert.equal(billing.dealView({ ...pending, status: "disputed" }, "seller").canDeny, true);
  const broker = billing.dealView(bill, "broker");
  assert.equal(broker.canPayCommission || broker.canDispute || broker.canConfirmDeal, false);
  assert.equal(broker.feeText, "");
});

test("direct acceptance, editable selection, withdrawal and original-order lookup use distinct actions", async () => {
  const card = { ...target, myIntentAccepted: false, myBillingMode: null };
  const { page, calls } = await load("pages/chat/index", (op, input) => {
    if (op === "directConnect" && input.action === "overview") return { connects: [card] };
    if (input.action === "status") return paidPlan;
    if (input.action === "acceptIntent") card.myIntentAccepted = true;
    if (input.action === "consentWithPlan") card.myBillingMode = input.mode;
    if (input.action === "withdrawPlan") card.myBillingMode = null;
    return { opened: false };
  });
  page.data.id = "seller";
  await page.loadDirectConnect();
  await page.loadBillingStatus();
  const action = (name) =>
    page.handlePlanAction(tap({ id: target.id, kind: "direct_connect", action: name }));
  await action("choose");
  assert.equal(page.data.billingSheet, null);
  await action("acceptIntent");
  await action("choose");
  assert.equal(page.data.billingPlan, "");
  assert.equal(page.data.billingSheet.estimate, "5000.00");
  for (const plan of ["commission_1pm", "subscription"]) {
    page.selectBillingPlan(tap({ plan }));
    page.toggleBillingConsent(agree);
    await page.confirmBillingAction();
    assert.equal(card.myBillingMode, plan);
    await action("choose");
    assert.equal(page.data.billingPlan, "");
    assert.equal(page.data.billingConsent, false);
  }
  page.closeBillingSheet();
  await action("withdrawPlan");
  assert.equal(card.myBillingMode, null);
  Object.assign(card, { myPayment: "pending", myOrderId: "old" });
  await page.loadDirectConnect();
  await action("verify");
  assert.deepEqual(
    calls.find((input) => input.action === "payVerify"),
    { assistantId: "seller", action: "payVerify", orderId: "old" },
  );
  assert.ok(!calls.some((input) => input.action === "payCheckout"));
});

test("a different party confirming during rescheduling requires review of the new version", async () => {
  const { page, calls } = await load("pages/group/index", () => ({}));
  const match = { ...target, status: "open", broker: { name: "经纪人" } };
  const slot = {
    id: "appointment",
    revision: 1,
    status: "proposed",
    combination: "all_three",
    place: "南门",
    scheduledAt: "2099-12-26T06:00:00Z",
    proposedBy: "broker",
  };
  page.applyState({ match, meetups: [slot] });
  page.openReschedule(tap({ id: slot.id }));
  assert.ok(page.data.meetupSheetOpen);
  page.data.formTime = "15:00";
  page.applyState({ match, meetups: [{ ...slot, revision: 2, buyerConfirmed: true }] });
  assert.equal(page.data.rescheduleChanged, true);
  assert.equal(page.data.formTime, "15:00");
  page.reviewMeetupChange();
  assert.ok(page.data.cardsExpanded && !page.data.meetupSheetOpen);
  page.openReschedule(tap({ id: slot.id }));
  assert.equal(page.data.rescheduleChanged, false);
  assert.equal(page.data.rescheduleRevision, 2);
  assert.ok(!calls.some((x) => x.action === "replyMeetup"));
});

test("withdrawal closes an open scheduling sheet without hiding cancellation or chat history", async () => {
  const { page, calls } = await load("pages/group/index", () => ({}));
  const match = { ...target, myRole: "buyer", status: "open", broker: { name: "经纪人" } };
  const slot = {
    id: "m",
    revision: 1,
    status: "proposed",
    combination: "all_three",
    scheduledAt: "2099-12-26T07:00:00Z",
    proposedBy: "seller",
  };
  page.applyState({ match, meetups: [slot], canScheduleMeetup: true });
  page.openCreateMeetup();
  assert.ok(page.data.meetupSheetOpen);
  page.applyState({ match, meetups: [slot], canScheduleMeetup: false });
  assert.equal(page.data.meetupSheetOpen, false);
  assert.equal(page.data.meetups[0].canConfirm, false);
  assert.equal(page.data.meetups[0].canReply, true);
  page.openCreateMeetup();
  page.openReschedule(tap({ id: slot.id }));
  assert.equal(page.data.meetupSheetOpen, false);
  await page.submitMeetup();
  await page.replyMeetup(tap({ id: slot.id, decision: "confirm" }));
  assert.equal(calls.length, 0);
});

test("a future three-party card from an old server stays actionable for the missing broker", async () => {
  const { page } = await load("pages/group/index", () => ({}));
  const match = { ...target, myRole: "broker", status: "open", broker: { name: "经纪人" } };
  const slot = {
    id: "m",
    revision: 4,
    status: "confirmed",
    combination: "all_three",
    place: "南门",
    scheduledAt: "2099-12-26T07:00:00Z",
    proposedBy: "seller",
    buyerConfirmed: true,
    sellerConfirmed: true,
    brokerConfirmed: false,
  };
  page.applyState({ match, meetups: [slot] });
  assert.ok(page.data.meetups[0].canConfirm);
  assert.equal(page.data.meetups[0].isConfirmed, false);
  assert.match(page.data.cardsSummary, /待确认/);
  page.applyState({ match, meetups: [{ ...slot, revision: 5, brokerConfirmed: true }] });
  assert.equal(page.data.meetups[0].canConfirm, false);
  assert.ok(page.data.meetups[0].isConfirmed);
  page.applyState({ match, meetups: [{ ...slot, combination: "buyer_seller" }] });
  assert.ok(page.data.meetups[0].isConfirmed);
});

test("a group with both subscriptions can report zero-fee deals, contest and re-report but never confirm a disputed version", async () => {
  const match = { ...target, billingLocked: true, status: "open", broker: { name: "经纪人" } };
  const { page, calls } = await load("pages/group/index", (op) =>
    op === "brokerMatch" ? { match } : {},
  );
  Object.assign(page.data, { assistantId: "seller", matchId: target.id });
  await page.refresh();
  assert.equal(page.data.canReportDeal, true);
  page.openDealSheet();
  page.inputDealPrice({ detail: { value: "500.123" } });
  await page.submitDealReport();
  assert.equal(
    calls.some((v) => v.action === "reportDeal"),
    false,
  );
  page.inputDealPrice({ detail: { value: "500" } });
  assert.equal(page.data.dealPreviewFee, "");
  await page.submitDealReport();
  assert.ok(!("version" in calls.find((v) => v.action === "reportDeal")));
  match.deal = pending;
  await page.refresh();
  await page.replyDeal(tap({ decision: "dispute" }));
  assert.deepEqual(
    calls.find((v) => v.action === "confirmDeal"),
    {
      assistantId: "seller",
      action: "confirmDeal",
      dealId: "deal",
      version: 2,
      decision: "dispute",
      reason: "核对说明",
    },
  );
  match.deal = { ...pending, status: "disputed", disputed: true };
  await page.refresh();
  await page.replyDeal(tap({ decision: "confirm" }));
  assert.equal(calls.filter((v) => v.action === "confirmDeal").length, 1);
  page.openDealSheet();
  page.inputDealPrice({ detail: { value: "480" } });
  await page.submitDealReport();
  assert.deepEqual(calls.filter((v) => v.action === "reportDeal").at(-1), {
    assistantId: "seller",
    action: "reportDeal",
    targetKind: "broker_match",
    targetId: target.id,
    dealPriceWan: 480,
    version: 2,
  });
  match.deal = { ...pending, dealPriceWan: 480, version: 3 };
  await page.refresh();
  await page.replyDeal(tap({ decision: "confirm" }));
  assert.deepEqual(calls.filter((v) => v.action === "confirmDeal").at(-1), {
    assistantId: "seller",
    action: "confirmDeal",
    dealId: "deal",
    version: 3,
    dealPriceWan: 480,
    decision: "confirm",
  });
  match.deal = { ...pending, status: "confirmed_free", sellerConfirmed: true };
  await page.refresh();
  assert.match(page.data.dealView.statusLabel, /无需付款/);
  match.myRole = "broker";
  match.deal = pending;
  await page.refresh();
  assert.equal(page.data.canReportDeal, false);
  assert.equal(page.data.dealView.canConfirmDeal, false);
});

test("buying a subscription never consents to a chat and an expired choice never starts checkout", async () => {
  let status = trial;
  const { page, calls } = await load("pages/chat/index", (op, input) => {
    if (op === "directConnect") return { connects: [{ ...target, myBillingMode: null }] };
    if (input.action === "status") return status;
    if (input.action === "subscribeCheckout")
      return { mode: "local_sandbox", amountCents: 2900, orderId: input.orderId };
    if (input.action === "subscribeVerify") {
      status = paidPlan;
      return { paid: true, orderId: input.orderId };
    }
    return {};
  });
  page.data.id = "seller";
  await page.loadDirectConnect();
  await page.loadBillingStatus();
  await page.handlePlanAction(tap({ action: "choose", kind: "direct_connect", id: target.id }));
  page.selectBillingPlan(tap({ plan: "subscription" }));
  page.toggleBillingConsent(agree);
  await page.confirmBillingAction();
  assert.equal(page.data.accountPlan.active, true);
  assert.equal(page.data.billingConsent, false);
  assert.equal(page.data.billingPlan, "");
  assert.equal(page.data.billingSheet.targetId, target.id);
  page.selectBillingPlan(tap({ plan: "subscription" }));
  page.toggleBillingConsent(agree);
  status = trial;
  await page.loadBillingStatus();
  await page.confirmBillingAction();
  assert.equal(calls.filter((v) => v.action === "subscribeCheckout").length, 1);
  assert.equal(
    calls.some((v) => v.action === "consentWithPlan"),
    false,
  );
});

test("only a currently open match links its own case to a group", async () => {
  const match = { ...target, status: "open", caseId: "mine", broker: { name: "经纪人" } };
  const { page } = await load("pages/chat/index", () => ({
    matches: [match, { ...match, caseId: "other", id: "next", status: "invited" }],
  }));
  page.data.id = "seller";
  await page.loadMatches();
  assert.deepEqual(structuredClone(page.data.caseGroups), {
    mine: "/pages/group/index?assistantId=seller&matchId=target",
  });
  match.status = "closed";
  await page.loadMatches("seller", page._generation, true);
  assert.deepEqual(structuredClone(page.data.caseGroups), {});
});

test("an invitation reuses the original subscription after expiry and cannot switch the locked plan", async () => {
  const invitation = { ...target, status: "invited", broker: { name: "经纪人" }, reusedPlan: true };
  const { page, calls } = await load("pages/chat/index", (op, input) => {
    if (op === "brokerMatch") return { matches: [invitation] };
    if (input.action === "status") return trial;
    return {};
  });
  page.data.id = "seller";
  await page.loadMatches();
  await page.loadBillingStatus();
  await page.handlePlanAction(tap({ id: target.id, kind: "broker_match", action: "choose" }));
  page.selectBillingPlan(tap({ plan: "commission_1pm" }));
  assert.equal(page.data.billingPlan, "subscription");
  page.toggleBillingConsent(agree);
  await page.confirmBillingAction();
  assert.deepEqual(
    calls.find((v) => v.action === "consentWithPlan"),
    {
      assistantId: "seller",
      targetKind: "broker_match",
      targetId: "target",
      action: "consentWithPlan",
      agreed: true,
      mode: "subscription",
    },
  );
  assert.equal(
    calls.some((v) => v.action === "subscribeCheckout"),
    false,
  );
});
