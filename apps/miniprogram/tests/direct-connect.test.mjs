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

function makeCard(patch = {}) {
  return {
    id: "dc-1",
    mode: "direct",
    initiatedBy: "buyer",
    status: "pending",
    city: "上海",
    question: "周末可以看房吗",
    pitch: "",
    feeCents: 990,
    caseId: null,
    listing: {
      id: "l-1",
      revision: 1,
      title: "奉贤南桥花园三房",
      city: "上海",
      area: "奉贤南桥",
      rooms: "三房",
      price: 480,
    },
    demand: {
      id: "d-1",
      revision: 1,
      summary: { city: "上海", area: "徐汇", budget: "420万以内" },
    },
    buyerDecision: "requested",
    sellerDecision: "pending",
    buyerPayment: "unpaid",
    sellerPayment: "unpaid",
    myRole: "buyer",
    myPayment: "unpaid",
    myOrderId: null,
    myDecision: "requested",
    peerDecision: "pending",
    peerPayment: "unpaid",
    meetupsCount: 0,
    ...patch,
  };
}

test("directStatusLabel covers pending, peer-paid, seller-declined, refund_review, refunded, both-declined, and open states", async () => {
  const mod = await loadModule("lib/direct-connect.ts");

  assert.match(mod.directStatusLabel(makeCard()), /已免费发出直连.*等待卖家回应/);
  assert.match(
    mod.directStatusLabel(
      makeCard({ myRole: "seller", myDecision: "pending", peerDecision: "requested" }),
    ),
    /买家发起了直连.*¥99\/月订阅.*1‰/,
  );
  assert.match(
    mod.directStatusLabel(makeCard({ myBillingMode: "subscription", myDecision: "agreed" })),
    /已用月度订阅确认.*等待卖家同意/,
  );
  assert.match(
    mod.directStatusLabel(makeCard({ myBillingMode: "commission_1pm", myDecision: "agreed" })),
    /成交后付 1‰.*成交前 ¥0/,
  );
  assert.match(
    mod.directStatusLabel(
      makeCard({
        status: "declined",
        sellerDecision: "declined",
        myBillingMode: "subscription",
        myDecision: "agreed",
      }),
    ),
    /月度订阅仍有效.*订阅费不退/,
  );
  assert.match(
    mod.directStatusLabel(makeCard({ myPayment: "paid", myDecision: "agreed" })),
    /你已支付 ¥9\.90.*等待卖家/,
  );
  assert.match(
    mod.directStatusLabel(makeCard({ peerPayment: "paid", peerDecision: "agreed" })),
    /卖家已同意并付款.*9\.90/,
  );
  assert.match(
    mod.directStatusLabel(
      makeCard({ status: "declined", sellerDecision: "declined", peerDecision: "declined" }),
    ),
    /卖家已婉拒本次直连，未产生费用/,
  );
  assert.match(
    mod.directStatusLabel(
      makeCard({
        status: "declined",
        sellerDecision: "declined",
        myPayment: "refund_review",
        myDecision: "agreed",
      }),
    ),
    /卖家已婉拒 · 你已付的 ¥9\.90 已进入退费核查/,
  );
  assert.match(
    mod.directStatusLabel(
      makeCard({
        status: "declined",
        sellerDecision: "declined",
        myPayment: "refunded",
        myDecision: "agreed",
      }),
    ),
    /已原路退回/,
  );
  assert.match(
    mod.directStatusLabel(
      makeCard({
        status: "declined",
        buyerDecision: "declined",
        sellerDecision: "declined",
      }),
    ),
    /买卖双方均已婉拒/,
  );
  assert.match(
    mod.directStatusLabel(makeCard({ status: "open", meetupsCount: 1 })),
    /买卖直聊已开通 · 1 个看房确认/,
  );
});

test("payForDirectConnect executes WeChat Pay v3 JSAPI checkout + requestPayment + payVerify and handles sandbox & cancel", async () => {
  const mod = await loadModule("lib/direct-connect.ts");
  const { store, calls } = mockWx();
  const rpcCalls = [];
  const callFn = async (op, input) => {
    rpcCalls.push([op, input]);
    if (input.action === "payCheckout") {
      return {
        paid: false,
        mode: "wechat_jsapi",
        orderId: "ord-direct-1",
        amountCents: 990,
        paymentParams: {
          timeStamp: "1700000000",
          nonceStr: "nonce123",
          package: "prepay_id=wx_direct_1",
          signType: "RSA",
          paySign: "sig123",
        },
      };
    }
    return { orderId: "ord-direct-1", paid: true, status: "paid", opened: true, caseId: "case-1" };
  };

  const res = await mod.payForDirectConnect(callFn, "bot-1", "dc-1", 990);
  assert.equal(res.paid, true);
  assert.equal(res.opened, true);
  assert.equal(calls[0][0], "requestPayment");
  assert.equal(rpcCalls[0][0], "directConnect");
  assert.equal(rpcCalls[1][1].action, "payVerify");
  assert.equal(store.size, 0, "order storage key cleaned up after settled");

  // Local sandbox confirm path
  mockWx();
  const sbCalls = [];
  const sbRes = await mod.payForDirectConnect(
    async (op, input) => {
      sbCalls.push([op, input]);
      if (input.action === "payCheckout") {
        return { paid: false, mode: "local_sandbox", orderId: "ord-sb-1", amountCents: 990 };
      }
      return { orderId: "ord-sb-1", paid: true, status: "paid", opened: false };
    },
    "bot-1",
    "dc-2",
    990,
  );
  assert.equal(sbRes.paid, true);
  assert.equal(sbCalls[1][1].sandboxConfirm, true);

  // User cancels payment
  mockWx({
    requestPayment: ({ fail }) => fail?.({ errMsg: "requestPayment:fail cancel" }),
  });
  await assert.rejects(
    () => mod.payForDirectConnect(callFn, "bot-1", "dc-3", 990),
    /已取消微信支付/,
  );
});
