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
    myIntentAccepted: true,
    peerIntentAccepted: false,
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
      makeCard({
        myRole: "seller",
        myIntentAccepted: false,
        myDecision: "pending",
        peerDecision: "requested",
      }),
    ),
    /接受意向免费.*双方接受/,
  );
  assert.match(
    mod.directStatusLabel(makeCard({ myBillingMode: "subscription", myDecision: "agreed" })),
    /主账号订阅.*开通前可改/,
  );
  assert.match(
    mod.directStatusLabel(makeCard({ myBillingMode: "commission_1pm", myDecision: "agreed" })),
    /成交后付 1‰.*开通前可改/,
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
    /未产生费用/,
  );
  assert.match(
    mod.directStatusLabel(makeCard({ myPayment: "paid", myDecision: "agreed" })),
    /你已支付 ¥9\.90.*等待卖家/,
  );
  assert.doesNotMatch(
    mod.directStatusLabel(makeCard({ peerPayment: "paid", peerDecision: "agreed" })),
    /付款|9\.90/,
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

test("only the recipient accepts a direct intent before both sides choose", async () => {
  const { planActions } = await loadModule("lib/billing.ts");
  const card = makeCard({ myIntentAccepted: true, peerIntentAccepted: false });
  assert.equal(planActions(card).canAccept, false);
  assert.equal(planActions(card).canChoose, false);
  assert.equal(planActions({ ...card, myRole: "seller", myIntentAccepted: false }).canAccept, true);
  assert.equal(planActions({ ...card, peerIntentAccepted: true }).canChoose, true);
  const legacy = planActions({ ...card, myOrderId: "original", myPayment: "pending" });
  assert.equal(legacy.canVerifyOrder, true);
  assert.equal(legacy.canChoose, false);
});

test("resale direct-connect matching excludes new-home-only buyers and allows unlimited or resale buyers", async () => {
  const { createRequire } = await import("node:module");
  const req = createRequire(import.meta.url);
  const { classifyDirectListings } = req(
    "../../../cloudbase/soulmate/functions/soulmate/direct-connect.js",
  );
  const listing = {
    id: "l-1",
    revision: 1,
    city: "上海",
    area: "宝山",
    rooms: "三房两厅",
    price: 450,
    title: "示例次新三房",
    facts: "建面96㎡，满五唯一",
  };
  assert.equal(
    classifyDirectListings([listing], {
      city: "上海",
      area: "宝山",
      budget: "500万以内",
      kind: "新房",
    }).exact.length,
    0,
  );
  assert.equal(
    classifyDirectListings([listing], {
      city: "上海",
      area: "宝山",
      budget: "500万以内",
      kind: "不限",
    }).exact.length,
    1,
  );
  assert.equal(
    classifyDirectListings([listing], {
      city: "上海",
      area: "宝山",
      budget: "500万以内",
      kind: "二手房",
    }).exact.length,
    1,
  );
});
