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
  const code = out.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
}

function mockWx(overrides = {}) {
  const store = new Map();
  const calls = [];
  globalThis.wx = {
    getStorageSync: (k) => store.get(k),
    setStorageSync: (k, v) => store.set(k, v),
    removeStorageSync: (k) => store.delete(k),
    canIUse: () => true,
    requestPayment: ({ success, ...rest }) => {
      calls.push(["requestPayment", rest]);
      success?.({});
    },
    previewImage: async (arg) => {
      calls.push(["previewImage", arg]);
    },
    previewMedia: async (arg) => {
      calls.push(["previewMedia", arg]);
    },
    openLocation: ({ success, ...rest }) => {
      calls.push(["openLocation", rest]);
      success?.({});
    },
    showModal: async (arg) => {
      calls.push(["showModal", arg]);
      return { confirm: true };
    },
    addPhoneCalendar: async (arg) => {
      calls.push(["addPhoneCalendar", arg]);
    },
    ...overrides,
  };
  return { store, calls };
}

test("payForMatch executes WeChat JSAPI requestPayment, caches orderId and verifies settlement", async () => {
  const mod = await loadModule("lib/broker-match.ts");
  const { store, calls } = mockWx();
  assert.equal(mod.formatYuan(990), "9.90");

  const rpcCalls = [];
  const callFn = async (op, input) => {
    rpcCalls.push([op, input]);
    if (input.action === "payCheckout") {
      return {
        paid: false,
        mode: "wechat_jsapi",
        orderId: "11111111-1111-4111-8111-111111111111",
        amountCents: 990,
        paymentParams: {
          timeStamp: "1797078000",
          nonceStr: "abc123",
          package: "prepay_id=wx_prepay_001",
          signType: "RSA",
          paySign: "signed",
        },
      };
    }
    if (input.action === "payVerify") {
      return {
        orderId: input.orderId,
        paid: true,
        status: "paid",
        opened: true,
        caseId: "22222222-2222-4222-8222-222222222222",
      };
    }
    throw Error("unexpected");
  };

  const res = await mod.payForMatch(callFn, "bot-buyer", "match-1", 990);
  assert.equal(res.paid, true);
  assert.equal(res.opened, true);
  assert.equal(calls.filter(([name]) => name === "requestPayment").length, 1);
  assert.equal(store.has(mod.payOrderStorageKey("bot-buyer", "match-1")), false);
  assert.equal(rpcCalls[1][1].action, "payVerify");
});

test("multi-combination meetup helpers enforce participants, map pin and phone calendar", async () => {
  const mod = await loadModule("lib/broker-match.ts");
  const { calls } = mockWx();

  assert.deepEqual(
    mod.combinationOptionsForRole("broker").map((x) => x.value),
    ["all_three", "broker_buyer", "broker_seller"],
  );
  assert.deepEqual(
    mod.combinationOptionsForRole("buyer").map((x) => x.value),
    ["all_three", "broker_buyer", "buyer_seller"],
  );

  const meetup = {
    id: "m-1",
    revision: 2,
    combination: "broker_buyer",
    title: "先碰头看周边",
    scheduledAt: new Date(Date.now() + 7200 * 1000).toISOString(),
    place: "奉贤新城地铁站",
    address: "上海市奉贤区百秀路",
    latitude: 30.917,
    longitude: 121.482,
    proposedBy: "broker",
    brokerConfirmed: true,
    buyerConfirmed: true,
    sellerConfirmed: false,
    status: "confirmed",
    createdAt: new Date().toISOString(),
  };

  assert.equal(mod.canReplyMeetup(meetup, "seller"), false);
  assert.equal(mod.canReplyMeetup(meetup, "buyer"), true);
  assert.equal(mod.alreadyConfirmedMeetup(meetup, "buyer"), true);
  assert.equal(mod.meetupParticipantSummary(meetup), "经纪人已确认 · 买家已确认");

  await mod.openMeetupLocation(meetup);
  assert.equal(calls[0][0], "openLocation");
  assert.equal(calls[0][1].latitude, 30.917);

  const added = await mod.addMeetupToCalendar("bot-buyer", meetup);
  assert.equal(added, true);
  assert.equal(
    calls.some(([name]) => name === "addPhoneCalendar"),
    true,
  );
});

test("openPublicListingMedia opens signed photos and videos cleanly", async () => {
  const mod = await loadModule("lib/broker-match.ts");
  const { calls } = mockWx();
  const callFn = async (_op, input) => ({
    url: `https://example.invalid/${input.action}/${input.index}`,
  });

  await mod.openPublicListingMedia(callFn, "bot-buyer", "listing-1", 1, "photo", 2);
  await mod.openPublicListingMedia(callFn, "bot-buyer", "listing-1", 1, "video", 1);

  assert.equal(calls[0][0], "previewImage");
  assert.equal(calls[0][1].urls.length, 2);
  assert.equal(calls[1][0], "previewMedia");
  assert.equal(calls[1][1].sources[0].type, "video");
});
