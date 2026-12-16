import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

async function loadModule(rel) {
  const out = await build({
    entryPoints: [fileURLToPath(new URL(`../src/${rel}`, import.meta.url))],
    bundle: true,
    write: false,
    format: "esm",
    platform: "neutral",
    target: "es2020",
  });
  return import(
    `data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`
  );
}

function mockWx(overrides = {}) {
  const store = new Map();
  const calls = [];
  globalThis.wx = {
    getStorageSync: (k) => store.get(k),
    setStorageSync: (k, v) => store.set(k, v),
    removeStorageSync: (k) => store.delete(k),
    requestPayment: ({ success, ...rest }) => {
      calls.push(["requestPayment", rest]);
      success?.({});
    },
    showModal: async (arg) => {
      calls.push(["showModal", arg]);
      return { confirm: true };
    },
    ...overrides,
  };
  return { store, calls };
}

test("dealStatusLabel and billingModeLabel reflect 1‰ fees, subscription exemption, and no-deal ¥0", async () => {
  const billing = await loadModule("lib/billing.ts");
  assert.equal(billing.billingModeLabel("subscription"), "¥99/月角色订阅");
  assert.equal(billing.billingModeLabel("commission_1pm"), "成交后付 1‰");

  const baseDeal = {
    id: "deal-1",
    targetKind: "direct_connect",
    targetId: "dc-1",
    dealPriceWan: 480,
    rateBps: 10,
    commissionCents: 480000,
    proposedBy: "buyer",
    buyerConfirmed: true,
    sellerConfirmed: false,
    buyerApplies: false,
    sellerApplies: true,
    status: "proposed",
    buyerPaymentStatus: "not_applicable",
    sellerPaymentStatus: "unpaid",
    myApplies: true,
    myPaymentStatus: "unpaid",
  };
  assert.match(billing.dealStatusLabel(baseDeal, "seller"), /480 万.*4800\.00.*等待卖家核对/);
  assert.match(
    billing.dealStatusLabel(
      { ...baseDeal, status: "confirmed_unpaid", sellerConfirmed: true },
      "seller",
    ),
    /待支付 1‰ 平台手续费 ¥4800\.00/,
  );
  assert.match(
    billing.dealStatusLabel(
      { ...baseDeal, status: "confirmed_unpaid", sellerConfirmed: true, myApplies: false },
      "buyer",
    ),
    /月度订阅.*¥0/,
  );
  assert.match(billing.dealStatusLabel({ ...baseDeal, status: "no_deal" }, "seller"), /未成交.*¥0/);
});

test("payForSubscription requires nonRefundableAck and settles ¥99/30d via WeChat Pay JSAPI & sandbox", async () => {
  const billing = await loadModule("lib/billing.ts");
  const { store, calls } = mockWx();
  const rpcs = [];
  const callFn = async (op, input) => {
    rpcs.push([op, input]);
    if (input.action === "subscribeCheckout") {
      return {
        paid: false,
        mode: "wechat_jsapi",
        orderId: "sub-ord-1",
        amountCents: 9900,
        paymentParams: {
          timeStamp: "1700000000",
          nonceStr: "nonce99",
          package: "prepay_id=wx_sub_99",
          signType: "RSA",
          paySign: "sig99",
        },
      };
    }
    return { orderId: "sub-ord-1", paid: true, status: "paid", opened: true };
  };

  const res = await billing.payForSubscription(callFn, "bot-buyer", {
    targetKind: "direct_connect",
    targetId: "dc-1",
    feeCents: 9900,
    role: "buyer",
  });
  assert.equal(res.paid, true);
  assert.equal(res.opened, true);
  assert.equal(rpcs[0][0], "billing");
  assert.equal(rpcs[0][1].nonRefundableAck, true);
  assert.equal(calls[0][0], "requestPayment");
  assert.equal(store.size, 0);

  // Sandbox modal explicitly discloses non-refundable subscription
  const sb = mockWx();
  await billing.payForSubscription(
    async (_op, input) =>
      input.action === "subscribeCheckout"
        ? { paid: false, mode: "local_sandbox", orderId: "sub-sb-1", amountCents: 9900 }
        : { orderId: "sub-sb-1", paid: true, status: "paid" },
    "bot-seller",
    { role: "seller" },
  );
  assert.match(sb.calls[0][1].content, /不支持退款/);
});

test("payForCommission settles 1‰ post-deal commission via WeChat Pay JSAPI", async () => {
  const billing = await loadModule("lib/billing.ts");
  const { calls } = mockWx();
  const rpcs = [];
  const res = await billing.payForCommission(
    async (op, input) => {
      rpcs.push([op, input]);
      if (input.action === "commissionCheckout") {
        return {
          paid: false,
          mode: "wechat_jsapi",
          orderId: "comm-ord-1",
          amountCents: 480000,
          paymentParams: {
            timeStamp: "1700000000",
            nonceStr: "nonce4800",
            package: "prepay_id=wx_comm_4800",
            signType: "RSA",
            paySign: "sig4800",
          },
        };
      }
      return { orderId: "comm-ord-1", paid: true, status: "paid" };
    },
    "bot-seller",
    "deal-1",
    480000,
  );
  assert.equal(res.paid, true);
  assert.equal(rpcs[0][1].action, "commissionCheckout");
  assert.equal(rpcs[1][1].action, "commissionVerify");
  assert.equal(calls[0][0], "requestPayment");
});
