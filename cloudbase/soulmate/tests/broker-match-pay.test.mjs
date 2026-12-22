import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { test } from "node:test";
import { historicalOrder } from "./billing-legacy.mjs";
import { database } from "./fixture.mjs";

const require = createRequire(import.meta.url);
const brokerMatch = require("../functions/soulmate/broker-match");
const wechatPay = require("../functions/soulmate/wechat-pay");
const sellerMarket = require("../functions/soulmate/seller-market");
const { createService } = require("../functions/soulmate/service");

test("missing public area explains an empty match and only an explicit listing area enables it", async () => {
  const listing = {
    id: "a",
    city: "上海",
    area: "宝山",
    rooms: "三房",
    price: 480,
    title: "宝山三房",
  };
  const demand = {
    demandId: "b",
    summary: {
      city: "上海",
      area: "宝山",
      rooms: "至少三房",
      budget: "最多500万",
      size: "100平左右",
    },
  };
  const overview = () =>
    brokerMatch.dispatch(
      "broker",
      "brokerMatch",
      { assistantId: crypto.randomUUID(), action: "overview" },
      crypto.randomUUID(),
      async (_, op) =>
        op === "billing"
          ? {}
          : { approved: true, listings: [listing], demands: [demand], matches: [] },
    );
  const missing = await overview();
  assert.equal(missing.suggestions.length, 0);
  assert.match(missing.matchNotice, /缺少面积/);
  listing.title += " 105㎡";
  const matched = await overview();
  assert.equal(matched.suggestions.length, 1);
  assert.equal(matched.matchNotice, undefined);
  assert.ok(matched.suggestions[0].reasons.some((r) => r.includes("105㎡")));
});

function makeWxEnv() {
  const mchKeys = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const wxKeys = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const apiV3Key = "0123456789abcdef0123456789abcdef";
  const env = {
    ANJIA_WXPAY_ENABLED: "true",
    ANJIA_WXPAY_APP_ID: "wxc2195a06039d19b2",
    ANJIA_WXPAY_MCH_ID: "1900009999",
    ANJIA_WXPAY_MCH_SERIAL: "MCHSERIAL0001",
    ANJIA_WXPAY_PRIVATE_KEY: mchKeys.privateKey,
    ANJIA_WXPAY_VERIFY_ID: "PUB_KEY_ID_0001",
    ANJIA_WXPAY_VERIFY_KEY: wxKeys.publicKey,
    ANJIA_WXPAY_API_V3_KEY: apiV3Key,
    ANJIA_WXPAY_NOTIFY_URL: "https://example.invalid/wxpay/notify",
    ANJIA_GROUP_FEE_CENTS: "990",
  };
  const signFromWechat = (raw) => {
    const ts = String(Math.floor(Date.now() / 1000));
    const nonce = crypto.randomBytes(8).toString("hex");
    const sig = crypto
      .sign("RSA-SHA256", Buffer.from(`${ts}\n${nonce}\n${raw}\n`), wxKeys.privateKey)
      .toString("base64");
    return {
      "wechatpay-timestamp": ts,
      "wechatpay-nonce": nonce,
      "wechatpay-serial": env.ANJIA_WXPAY_VERIFY_ID,
      "wechatpay-signature": sig,
    };
  };
  const encryptNotification = (payload, eventType = "TRANSACTION.SUCCESS") => {
    const nonce = crypto.randomBytes(6).toString("hex");
    const aad = "transaction";
    const cipher = crypto.createCipheriv("aes-256-gcm", Buffer.from(apiV3Key), Buffer.from(nonce));
    cipher.setAAD(Buffer.from(aad));
    const encrypted = Buffer.concat([
      cipher.update(JSON.stringify(payload), "utf8"),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
    const raw = JSON.stringify({
      event_type: eventType,
      resource: {
        algorithm: "AEAD_AES_256_GCM",
        nonce,
        associated_data: aad,
        ciphertext: encrypted.toString("base64"),
      },
    });
    return { raw, headers: signFromWechat(raw) };
  };
  return { env, mchKeys, wxKeys, signFromWechat, encryptNotification };
}

async function seedThreeParties(t) {
  const { db, rpc } = await database();
  t.after(() => db.close());

  const wxAppId = "wxc2195a06039d19b2";
  const buyerOpenId = "openid_buyer_001";
  const sellerOpenId = "openid_seller_001";
  const brokerOpenId = "openid_broker_001";
  const opsOwner = "ops-reviewer-001";

  const buyerOwner = wechatPay.ownerFromOpenId(wxAppId, buyerOpenId);
  const sellerOwner = wechatPay.ownerFromOpenId(wxAppId, sellerOpenId);
  const brokerOwner = wechatPay.ownerFromOpenId(wxAppId, brokerOpenId);

  for (const owner of [buyerOwner, sellerOwner, brokerOwner, opsOwner]) {
    await rpc(owner, "bootstrap");
  }
  const opsActor = (await db.query("SELECT soulmate_web.principal($1) AS id", [opsOwner])).rows[0]
    .id;
  await db.query("INSERT INTO anjia.operator(account_id) VALUES($1) ON CONFLICT DO NOTHING", [
    opsActor,
  ]);

  const buyerBot = (await rpc(buyerOwner, "createAssistant", { role: "buyer" })).assistant.id;
  const sellerBot = (await rpc(sellerOwner, "createAssistant", { role: "seller" })).assistant.id;
  const brokerBot = (await rpc(brokerOwner, "createAssistant", { role: "broker" })).assistant.id;

  // 1. Approve broker in Shanghai
  const brokerActor = (await db.query("SELECT soulmate_web.principal($1) AS id", [brokerOwner]))
    .rows[0].id;
  await db.query(
    `INSERT INTO anjia.broker(account_id,name,city,organization,status,covenant_version,agreed_at)
     VALUES($1,'陈岚','上海','安家地产公司','approved','pilot-1',now())`,
    [brokerActor],
  );

  // 2. Seller uploads 1 photo + 1 video, creates draft, submits with approvedPhotos & approvedVideos, ops approves, enables brokerVisible
  const photoIntent = await rpc(sellerOwner, "assetIntent", {
    assistantId: sellerBot,
    name: "living-room.jpg",
    mime: "image/jpeg",
    size: 4096,
  });
  await db.query(
    `INSERT INTO storage.objects(bucket_id,name,owner_id,metadata)
     VALUES('soulmate-web-assets',$1,$2,$3)`,
    [
      photoIntent.cloud_path.replace(/^soulmate-web-assets\//, ""),
      sellerOwner,
      JSON.stringify({ mimetype: "image/jpeg", size: 4096 }),
    ],
  );
  await rpc(sellerOwner, "assetCommit", {
    assistantId: sellerBot,
    id: photoIntent.id,
    fileId: photoIntent.cloud_path,
  });

  const videoIntent = await rpc(sellerOwner, "assetIntent", {
    assistantId: sellerBot,
    name: "tour.mp4",
    mime: "video/mp4",
    size: 81920,
  });
  await db.query(
    `INSERT INTO storage.objects(bucket_id,name,owner_id,metadata)
     VALUES('soulmate-web-assets',$1,$2,$3)`,
    [
      videoIntent.cloud_path.replace(/^soulmate-web-assets\//, ""),
      sellerOwner,
      JSON.stringify({ mimetype: "video/mp4", size: 81920 }),
    ],
  );
  await rpc(sellerOwner, "assetCommit", {
    assistantId: sellerBot,
    id: videoIntent.id,
    fileId: videoIntent.cloud_path,
  });

  const draftRes = await rpc(sellerOwner, "business", {
    assistantId: sellerBot,
    channel: "journey",
    action: "draftCreate",
    label: "保存房屋资料",
    input: {
      op: "draftCreate",
      data: {
        title: "奉贤南桥花园100平三房",
        city: "上海",
        area: "奉贤南桥",
        rooms: "三房两厅两卫",
        price: 480,
        facts: "100平，南北通透，精装修，近地铁",
        photoAssetIds: [photoIntent.id],
        videoAssetIds: [videoIntent.id],
        evidence_ref: "SH-DEED-2026-001",
      },
    },
  });
  const draft = draftRes.result;
  const submitted = await rpc(sellerOwner, "business", {
    assistantId: sellerBot,
    channel: "journey",
    action: "draftSubmit",
    label: "提交房屋审核",
    input: {
      op: "draftSubmit",
      draft: draft.id,
      revision: draft.revision,
      review: {
        title: "奉贤南桥花园100平三房",
        city: "上海",
        area: "奉贤南桥",
        rooms: "三房两厅两卫",
        price: 480,
        facts: "100平，南北通透，精装修，近地铁",
        evidence_ref: "SH-DEED-2026-001",
      },
      approvedPhotos: [photoIntent.id],
      approvedVideos: [videoIntent.id],
      data: { identity_confirmed: true, rights_confirmed: true, share_confirmed: true },
    },
  });
  const listingId = submitted.result.listing_id;

  // Ops approves listing
  await db.query("UPDATE anjia.listing SET status='published' WHERE id=$1", [listingId]);

  // Seller enables broker visibility
  const vis = await rpc(sellerOwner, "sellerMarket", {
    assistantId: sellerBot,
    action: "visibility",
    listing: listingId,
    revision: 1,
    brokerVisible: true,
    consentVersion: 0,
  });
  assert.equal(vis.brokerVisible, true);

  // 3. Buyer creates demand & shares with same-city brokers (handoff)
  const createdDemand = await rpc(buyerOwner, "business", {
    assistantId: buyerBot,
    channel: "business",
    action: "create",
    label: "保存找房条件",
    input: {
      _fingerprint: "fp-buyer-create-1",
      text: "想在上海奉贤买一套100平左右的房子，至少三房，预算460万左右",
      fields: {
        city: "上海",
        area: "奉贤",
        rooms: "至少三房",
        size: "100平",
        budget: "460万左右",
        commute: "PRIVATE-WORK",
        preferences: "PRIVATE-NOTES",
      },
    },
  });
  const demandId = createdDemand.result.demand;
  const demandRev = createdDemand.result.revision ?? 1;
  await rpc(buyerOwner, "business", {
    assistantId: buyerBot,
    channel: "business",
    action: "confirm",
    label: "共享找房需求",
    input: {
      _fingerprint: "fp-buyer-confirm-1",
      demand: demandId,
      revision: demandRev,
      city: "上海",
      audience: "approved_city_brokers",
    },
  });

  for (const [owner, assistantId, source] of [
    [sellerOwner, sellerBot, listingId],
    [buyerOwner, buyerBot, demandId],
  ]) {
    await rpc(owner, "mandates", {
      action: "recommendations",
      assistantId,
      source,
      revision: 1,
      recommendationVersion: 1,
      enabled: true,
      agreed: true,
    });
  }

  return {
    db,
    rpc,
    wxAppId,
    buyer: { owner: buyerOwner, bot: buyerBot, openId: buyerOpenId },
    seller: { owner: sellerOwner, bot: sellerBot, openId: sellerOpenId },
    broker: { owner: brokerOwner, bot: brokerBot, openId: brokerOpenId },
    listingId,
    demandId,
    demandRev,
  };
}

test("revoking a shared lead advances the broker signal without exposing other users' changes", async (t) => {
  const { db, rpc, buyer, seller, broker, listingId, demandId } = await seedThreeParties(t);
  const { signalKey } = await rpc(broker.owner, "bootstrap");
  const revision = async () => {
    const { rows } = await db.query(
      "SELECT revision FROM public.soulmate_web_signal WHERE key=$1",
      [signalKey],
    );
    assert.equal(rows.length, 1);
    return Number(rows[0].revision);
  };
  for (const [user, source] of [
    [buyer, demandId],
    [seller, listingId],
  ]) {
    const before = await revision();
    const input = {
      action: "recommendations",
      assistantId: user.bot,
      source,
      revision: 1,
      recommendationVersion: 2,
      enabled: false,
      agreed: true,
    };
    const id = crypto.randomUUID();
    await rpc(user.owner, "mandates", input, id);
    const after = await revision();
    assert.ok(after > before);
    await rpc(user.owner, "mandates", input, id);
    assert.equal(await revision(), after);
  }
  await db.query("select set_config('request.jwt.sub',$1,false)", [broker.owner]);
  await db.exec("SET ROLE authenticated");
  const { rows } = await db.query("select key from public.soulmate_web_signal");
  assert.deepEqual(rows, [{ key: signalKey }]);
});

test("public seller videos work for buyers and same-city authorized brokers", async (t) => {
  const { rpc, buyer, seller, broker, listingId } = await seedThreeParties(t);
  const sellerHome = await rpc(seller.owner, "businessRead", {
    assistantId: seller.bot,
    channel: "business",
    action: "sellerHome",
    input: {},
  });
  assert.equal(sellerHome.result.list[0].photoCount, 1);
  assert.equal(sellerHome.result.list[0].videoCount, 1);

  const buyerVideo = await sellerMarket.dispatch(
    buyer.owner,
    "sellerMarket",
    { assistantId: buyer.bot, action: "video", listing: listingId, revision: 1, index: 0 },
    null,
    rpc,
  );
  assert.equal(buyerVideo.bucket, "soulmate-web-assets");
  assert.ok(buyerVideo.path.length > 20);

  const brokerVideo = await sellerMarket.dispatch(
    broker.owner,
    "sellerMarket",
    { assistantId: broker.bot, action: "video", listing: listingId, revision: 1, index: 0 },
    null,
    rpc,
  );
  assert.equal(brokerVideo.bucket, "soulmate-web-assets");
});

test("inbox questions read the broker's authorized counts without a proposal or a model", async (t) => {
  const { rpc, broker } = await seedThreeParties(t);
  const { secretBox } = require("../functions/soulmate/provider.js");
  const box = secretBox(Buffer.alloc(32, 9).toString("base64"));
  await rpc(broker.owner, "saveConnection", {
    label: "offline",
    settings: { execution: "cloud", baseUrl: "https://example.com/v1", model: "fixture" },
    secret: box.seal("fixture"),
    assistantIds: [broker.bot],
  });
  const service = createService({
    rpc,
    box,
    complete: () => assert.fail("inbox needs no model"),
    runtime: () => import("../.build/function/agent-runtime.mjs"),
  });
  const receipt = await service.dispatch(broker.owner, {
    op: "send",
    requestId: crypto.randomUUID(),
    input: {
      assistantId: broker.bot,
      text: "看看同城线索收件箱，有没有已向经纪人开放的买家需求？只查现有记录和授权范围，不代办、不联系。",
      assets: [],
    },
  });
  assert.equal(receipt.messages.at(-1).kind, "assistant");
  assert.match(receipt.messages.at(-1).body, /买家需求 1 条.*卖家房源 1 套/);
  assert.deepEqual(receipt.proposals, []);
  assert.ok(!receipt.steps.some((s) => s.tool_name === "propose_action"));
});

test("full C-A-A-C flow: broker Agent fuzzy match -> invite -> free preview -> legacy WeChat orders -> 3-party chat -> multi-combination meetups", async (t) => {
  const ctx = await seedThreeParties(t);
  const { rpc, wxAppId, buyer, seller, broker, listingId, demandId, demandRev } = ctx;
  const wx = makeWxEnv();

  // 1. Broker Agent receives both same-city leads & computes fuzzy match suggestion
  const overview = await brokerMatch.dispatch(
    broker.owner,
    "brokerMatch",
    { assistantId: broker.bot, action: "overview" },
    crypto.randomUUID(),
    rpc,
    { env: wx.env },
  );
  assert.equal(overview.approved, true);
  assert.equal(overview.listings.length, 1);
  assert.equal(overview.listings[0].photoCount, 1);
  assert.equal(overview.listings[0].videoCount, 1);
  assert.equal(overview.demands.length, 1);
  assert.equal(overview.suggestions.length, 1);
  assert.ok(
    overview.suggestions[0].score >= 80,
    `expected high score, got ${overview.suggestions[0].score}`,
  );
  assert.equal(overview.feeCents, 990);
  assert.equal(overview.payMode, "wechat_jsapi");

  // 2. Broker confirms & sends match invitation
  const invited = await brokerMatch.dispatch(
    broker.owner,
    "brokerMatch",
    {
      assistantId: broker.bot,
      action: "invite",
      listingId,
      listingRevision: 1,
      demandId,
      demandRevision: demandRev,
      brokerNote: "这套南桥三房带实拍和视频，离买家预算很近，拉大家聊聊。",
    },
    crypto.randomUUID(),
    rpc,
    { env: wx.env },
  );
  const matchId = invited.match.id;
  assert.equal(invited.match.status, "invited");
  assert.equal(invited.match.feeCents, 990);

  // 3. Buyer & Seller can freely see the full match invitation card BEFORE paying
  const buyerView = await brokerMatch.dispatch(
    buyer.owner,
    "brokerMatch",
    { assistantId: buyer.bot, action: "overview" },
    crypto.randomUUID(),
    rpc,
    { env: wx.env },
  );
  assert.equal(buyerView.matches.length, 1);
  assert.equal(buyerView.matches[0].listing.title, "奉贤南桥花园100平三房");
  assert.equal(buyerView.matches[0].listing.videoCount, 1);
  assert.equal(buyerView.matches[0].myPayment, "unpaid");

  // Unpaid group access must be rejected
  await assert.rejects(
    brokerMatch.dispatch(
      buyer.owner,
      "brokerMatch",
      { assistantId: buyer.bot, action: "groupState", matchId },
      crypto.randomUUID(),
      rpc,
      { env: wx.env },
    ),
    /三方群聊尚未开通/,
  );

  // New checkout is blocked before any provider call, including on old clients.
  await assert.rejects(
    brokerMatch.dispatch(
      buyer.owner,
      "brokerMatch",
      { assistantId: buyer.bot, action: "payCheckout", matchId },
      crypto.randomUUID(),
      rpc,
      { env: wx.env, wxRequest: () => assert.fail("unexpected provider call") },
    ),
    /按次付费/,
  );
  await assert.rejects(
    rpc(buyer.owner, "brokerMatch", { assistantId: buyer.bot, action: "payOrder", matchId }),
    /按次付费/,
  );
  const buyerCheckout = await historicalOrder(ctx.db, rpc, "brokerMatch", matchId, buyer, wx.env);
  assert.equal(buyerCheckout.amountCents, 990);
  assert.equal(buyerCheckout.status, "pending");

  // Buyer settles via signed + AES-256-GCM encrypted WeChat Pay v3 webhook!
  const buyerOutTradeNo = buyerCheckout.orderId.replace(/-/g, "");
  const buyerHook = wx.encryptNotification({
    appid: wxAppId,
    mchid: wx.env.ANJIA_WXPAY_MCH_ID,
    out_trade_no: buyerOutTradeNo,
    transaction_id: "420000202612160001",
    trade_type: "JSAPI",
    trade_state: "SUCCESS",
    amount: { total: 990, currency: "CNY" },
    payer: { openid: buyer.openId },
  });
  const hookRes = await wechatPay.handleWebhook(
    { httpMethod: "POST", path: "/wxpay/notify", headers: buyerHook.headers, body: buyerHook.raw },
    rpc,
    wx.env,
  );
  assert.equal(hookRes.statusCode, 204);

  // After only buyer paid, group is still waiting for seller!
  const afterBuyer = await brokerMatch.dispatch(
    buyer.owner,
    "brokerMatch",
    { assistantId: buyer.bot, action: "overview" },
    crypto.randomUUID(),
    rpc,
    { env: wx.env },
  );
  assert.equal(afterBuyer.matches[0].status, "invited");
  assert.equal(afterBuyer.matches[0].myPayment, "paid");
  assert.equal(afterBuyer.matches[0].peerPayment, undefined);

  // 5. Seller settles an existing order via active query.
  const sellerCheckout = await historicalOrder(ctx.db, rpc, "brokerMatch", matchId, seller, wx.env);
  const sellerOutTradeNo = sellerCheckout.orderId.replace(/-/g, "");
  const sellerVerify = await brokerMatch.dispatch(
    seller.owner,
    "brokerMatch",
    { assistantId: seller.bot, action: "payVerify", orderId: sellerCheckout.orderId },
    crypto.randomUUID(),
    rpc,
    {
      env: wx.env,
      wxRequest: async (method, path) => {
        assert.equal(method, "GET");
        assert.match(path, new RegExp(`/v3/pay/transactions/out-trade-no/${sellerOutTradeNo}`));
        return {
          appid: wxAppId,
          mchid: wx.env.ANJIA_WXPAY_MCH_ID,
          out_trade_no: sellerOutTradeNo,
          transaction_id: "420000202612160002",
          trade_type: "JSAPI",
          trade_state: "SUCCESS",
          amount: { total: 990, currency: "CNY" },
          payer: { openid: seller.openId },
        };
      },
    },
  );
  assert.equal(sellerVerify.paid, true);
  assert.equal(sellerVerify.opened, true);
  assert.ok(sellerVerify.caseId);

  // 6. All three parties chat in the opened three-party group!
  await brokerMatch.dispatch(
    buyer.owner,
    "brokerMatch",
    {
      assistantId: buyer.bot,
      action: "sendMessage",
      matchId,
      text: "请问满五唯一吗？周末方便看房吗？",
    },
    crypto.randomUUID(),
    rpc,
    { env: wx.env },
  );
  await brokerMatch.dispatch(
    seller.owner,
    "brokerMatch",
    {
      assistantId: seller.bot,
      action: "sendMessage",
      matchId,
      text: "满五唯一，周六下午都在家，欢迎来看。",
    },
    crypto.randomUUID(),
    rpc,
    { env: wx.env },
  );

  // 7. Broker sends MULTIPLE meetup confirmation cards (all_three + broker_buyer + broker_seller)
  const t1 = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
  const t2 = new Date(Date.now() + 18 * 3600 * 1000).toISOString();
  const _g1 = await brokerMatch.dispatch(
    broker.owner,
    "brokerMatch",
    {
      assistantId: broker.bot,
      action: "createMeetup",
      matchId,
      combination: "all_three",
      title: "三方实地看房",
      scheduledAt: t1,
      place: "奉贤南桥花园南门",
      address: "上海市奉贤区南桥路188号",
      latitude: 30.9179,
      longitude: 121.4741,
      note: "请带好证件，提前十分钟门口碰头",
    },
    crypto.randomUUID(),
    rpc,
    { env: wx.env },
  );
  const g2 = await brokerMatch.dispatch(
    broker.owner,
    "brokerMatch",
    {
      assistantId: broker.bot,
      action: "createMeetup",
      matchId,
      combination: "broker_buyer",
      title: "经纪人与买家先碰头看周边",
      scheduledAt: t2,
      place: "奉贤新城地铁站2号口",
      address: "上海市奉贤区百秀路",
      latitude: 30.917,
      longitude: 121.482,
    },
    crypto.randomUUID(),
    rpc,
    { env: wx.env },
  );
  assert.equal(g2.meetups.length, 2);
  const mAllThree = g2.meetups.find((x) => x.combination === "all_three");
  const mBrokerBuyer = g2.meetups.find((x) => x.combination === "broker_buyer");

  // Seller cannot reply to broker_buyer meetup
  await assert.rejects(
    brokerMatch.dispatch(
      seller.owner,
      "brokerMatch",
      {
        assistantId: seller.bot,
        action: "replyMeetup",
        matchId,
        meetupId: mBrokerBuyer.id,
        decision: "confirm",
      },
      crypto.randomUUID(),
      rpc,
      { env: wx.env },
    ),
    /你不在本次见面组合内/,
  );

  // Buyer confirms broker_buyer -> immediately confirmed (since broker proposed it)
  const bbDone = await brokerMatch.dispatch(
    buyer.owner,
    "brokerMatch",
    {
      assistantId: buyer.bot,
      action: "replyMeetup",
      matchId,
      meetupId: mBrokerBuyer.id,
      decision: "confirm",
      revision: mBrokerBuyer.revision,
    },
    crypto.randomUUID(),
    rpc,
    { env: wx.env },
  );
  assert.equal(bbDone.meetups.find((x) => x.id === mBrokerBuyer.id).status, "confirmed");

  // All-three meetup requires BOTH buyer AND seller to confirm
  const afterBuyerConfirm = await brokerMatch.dispatch(
    buyer.owner,
    "brokerMatch",
    {
      assistantId: buyer.bot,
      action: "replyMeetup",
      matchId,
      meetupId: mAllThree.id,
      decision: "confirm",
      revision: mAllThree.revision,
    },
    crypto.randomUUID(),
    rpc,
    { env: wx.env },
  );
  assert.equal(afterBuyerConfirm.meetups.find((x) => x.id === mAllThree.id).status, "proposed");

  const afterSellerConfirm = await brokerMatch.dispatch(
    seller.owner,
    "brokerMatch",
    {
      assistantId: seller.bot,
      action: "replyMeetup",
      matchId,
      meetupId: mAllThree.id,
      decision: "confirm",
      revision: afterBuyerConfirm.meetups.find((x) => x.id === mAllThree.id).revision,
    },
    crypto.randomUUID(),
    rpc,
    { env: wx.env },
  );
  let confirmedAllThree = afterSellerConfirm.meetups.find((x) => x.id === mAllThree.id);
  assert.equal(confirmedAllThree.status, "confirmed");
  assert.equal(confirmedAllThree.latitude, 30.9179);
  assert.equal(confirmedAllThree.longitude, 121.4741);

  const reply = async (party, revision, patch = {}) => {
    const group = await brokerMatch.dispatch(
      party.owner,
      "brokerMatch",
      {
        assistantId: party.bot,
        action: "replyMeetup",
        matchId,
        meetupId: mAllThree.id,
        revision,
        decision: "confirm",
        ...patch,
      },
      crypto.randomUUID(),
      rpc,
      { env: wx.env },
    );
    return group.meetups.find((m) => m.id === mAllThree.id);
  };
  const changed = await reply(seller, confirmedAllThree.revision, {
    decision: "counter",
    scheduledAt: new Date(Date.now() + 86400000).toISOString(),
    place: "南门",
  });
  assert.equal(changed.brokerConfirmed, false);
  assert.equal(changed.buyerConfirmed, false);
  const waiting = await reply(buyer, changed.revision);
  assert.equal(waiting.status, "countered");
  assert.equal(waiting.sellerConfirmed, true);
  assert.equal(waiting.buyerConfirmed, true);
  assert.equal(waiting.brokerConfirmed, false);
  await assert.rejects(reply(broker, changed.revision), /更新/);
  // The previous service could mark the new time confirmed before the broker agreed.
  await ctx.db.query("UPDATE soulmate_web.group_meetup SET status='confirmed' WHERE id=$1", [
    mAllThree.id,
  ]);
  const migration = await readFile(
    new URL("../migrations/062_all_three_confirmations.sql", import.meta.url),
    "utf8",
  );
  await ctx.db.exec(migration);
  await ctx.db.exec(migration);
  const {
    rows: [repaired],
  } = await ctx.db.query(
    "SELECT revision,status,buyer_confirmed,seller_confirmed,broker_confirmed FROM soulmate_web.group_meetup WHERE id=$1",
    [mAllThree.id],
  );
  assert.deepEqual(repaired, {
    revision: waiting.revision + 1,
    status: "proposed",
    buyer_confirmed: true,
    seller_confirmed: true,
    broker_confirmed: false,
  });
  await assert.rejects(reply(broker, waiting.revision), /更新/);
  confirmedAllThree = await reply(broker, repaired.revision);
  assert.equal(confirmedAllThree.status, "confirmed");
  assert.equal(confirmedAllThree.brokerConfirmed, true);

  await ctx.db.query(
    "UPDATE soulmate_web.group_meetup SET scheduled_at=now()-interval '1 hour' WHERE id=$1",
    [mAllThree.id],
  );
  const follow = (party, choice) =>
    brokerMatch.dispatch(
      party.owner,
      "brokerMatch",
      {
        assistantId: party.bot,
        matchId,
        action: "viewingFeedback",
        meetupId: mAllThree.id,
        revision: confirmedAllThree.revision,
        choice,
      },
      crypto.randomUUID(),
      rpc,
    );
  await assert.rejects(follow(broker, "report"), /买家/);
  const outcome = await follow(buyer, "skip");
  assert.equal(outcome.meetups.find((m) => m.id === mAllThree.id).followup, "skip");
  const sellerAfter = await rpc(seller.owner, "brokerMatch", {
    assistantId: seller.bot,
    action: "groupState",
    matchId,
  });
  assert.equal(sellerAfter.meetups.find((m) => m.id === mAllThree.id).followup, undefined);
  await assert.rejects(follow(buyer, "report"), /已反馈/);

  // Ensure service.dispatch routes brokerMatch cleanly
  const svc = createService({ rpc });
  const svcOverview = await svc.dispatch(broker.owner, {
    op: "brokerMatch",
    input: { assistantId: broker.bot, action: "overview" },
  });
  assert.equal(svcOverview.matches.length, 1);
  assert.equal(svcOverview.matches[0].status, "open");
  assert.equal(svcOverview.matches[0].meetupsCount, 2);
  const groupSummary = async () => {
    const state = await rpc(broker.owner, "state", { assistantId: broker.bot });
    const group = state.journeys.cases.find((c) => c.id === sellerVerify.caseId);
    return group.grants.find((g) => g.side === "buyer").fields.summary;
  };
  assert.equal(overview.demands[0].summary.rooms, "至少三房");
  assert.deepEqual(await groupSummary(), overview.demands[0].summary);
  const { rows } = await ctx.db.query(
    "SELECT fields FROM anjia.journey_grant WHERE case_id=$1 AND side='buyer'",
    [sellerVerify.caseId],
  );
  assert.deepEqual(rows[0].fields.summary, overview.demands[0].summary);
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
  await rpc(buyer.owner, "mandates", {
    action: "recommendations",
    assistantId: buyer.bot,
    source: demandId,
    revision: demandRev,
    recommendationVersion: 2,
    enabled: false,
    agreed: true,
  });
  assert.deepEqual(await groupSummary(), {});

  // Closing visibility and unlisting each notify the same open group exactly once.
  const revoke = {
    assistantId: seller.bot,
    action: "visibility",
    listing: listingId,
    revision: 1,
    brokerVisible: false,
    consentVersion: 1,
  };
  const requestId = crypto.randomUUID();
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await rpc(seller.owner, "sellerMarket", revoke, requestId);
    assert.equal(result.brokerVisible, false);
  }
  await rpc(seller.owner, "business", {
    assistantId: seller.bot,
    channel: "business",
    action: "unlist",
    input: { listing: listingId, revision: 1, _fingerprint: "fp-seller-unlist" },
    label: "下架房屋",
  });
  const after = await rpc(buyer.owner, "brokerMatch", {
    assistantId: buyer.bot,
    action: "groupState",
    matchId,
  });
  assert.equal(after.canScheduleMeetup, false);
  await assert.rejects(
    rpc(seller.owner, "brokerMatch", {
      assistantId: seller.bot,
      action: "createMeetup",
      matchId,
      combination: "all_three",
      place: "南门",
      scheduledAt: new Date(Date.now() + 86400000).toISOString(),
    }),
    /停止公开/,
  );
  const notices = after.messages.filter((x) => /撤回经纪人可见授权|已下架/.test(x.body));
  assert.equal(notices.length, 2);
  assert.ok(notices.every((x) => x.senderRole === "seller" && x.kind === "meetup_notice"));
  const sent = await ctx.db.query(
    `SELECT count(*)::int AS n,count(distinct account_id)::int AS recipients
     FROM anjia.system_message WHERE event_code='listing_changed' AND meta->>'match_id'=$1`,
    [matchId],
  );
  assert.deepEqual(sent.rows, [{ n: 4, recipients: 2 }]);
});

test("declining an invitation after peer paid queues peer payment for refund_review", async (t) => {
  const ctx = await seedThreeParties(t);
  const { rpc, buyer, seller, broker, listingId, demandId, demandRev } = ctx;
  const sandboxEnv = { ANJIA_WXPAY_LOCAL_SANDBOX: "true", ANJIA_GROUP_FEE_CENTS: "990" };

  const invited = await brokerMatch.dispatch(
    broker.owner,
    "brokerMatch",
    {
      assistantId: broker.bot,
      action: "invite",
      listingId,
      listingRevision: 1,
      demandId,
      demandRevision: demandRev,
    },
    crypto.randomUUID(),
    rpc,
    { env: sandboxEnv },
  );
  const matchId = invited.match.id;

  const co = await historicalOrder(ctx.db, rpc, "brokerMatch", matchId, buyer, sandboxEnv);
  assert.equal(co.provider, "local_sandbox");
  const verified = await brokerMatch.dispatch(
    buyer.owner,
    "brokerMatch",
    { assistantId: buyer.bot, action: "payVerify", orderId: co.orderId, sandboxConfirm: true },
    crypto.randomUUID(),
    rpc,
    { env: sandboxEnv },
  );
  assert.equal(verified.paid, true);

  const declined = await brokerMatch.dispatch(
    seller.owner,
    "brokerMatch",
    { assistantId: seller.bot, action: "decline", matchId },
    crypto.randomUUID(),
    rpc,
    { env: sandboxEnv },
  );
  assert.equal(declined.match.status, "declined");
  assert.equal(declined.match.buyerPayment, undefined);
  const refund = await rpc(buyer.owner, "brokerMatch", {
    action: "orderLookup",
    orderId: co.orderId,
  });
  assert.equal(refund.status, "refund_review");
});

test("match invitation handles both-declined and blocks payment once declined", async (t) => {
  const ctx = await seedThreeParties(t);
  const { rpc, buyer, seller, broker, listingId, demandId, demandRev } = ctx;
  const sandboxEnv = { ANJIA_WXPAY_LOCAL_SANDBOX: "true", ANJIA_GROUP_FEE_CENTS: "990" };

  const invited = await brokerMatch.dispatch(
    broker.owner,
    "brokerMatch",
    {
      assistantId: broker.bot,
      action: "invite",
      listingId,
      listingRevision: 1,
      demandId,
      demandRevision: demandRev,
    },
    crypto.randomUUID(),
    rpc,
    { env: sandboxEnv },
  );
  const matchId = invited.match.id;

  const afterBuyer = await brokerMatch.dispatch(
    buyer.owner,
    "brokerMatch",
    { assistantId: buyer.bot, action: "decline", matchId },
    crypto.randomUUID(),
    rpc,
    { env: sandboxEnv },
  );
  assert.equal(afterBuyer.match.status, "declined");
  assert.equal(afterBuyer.match.buyerDecision, "declined");
  assert.equal(afterBuyer.match.sellerDecision, "pending");

  // Seller cannot pay on an already-declined match
  await assert.rejects(
    brokerMatch.dispatch(
      seller.owner,
      "brokerMatch",
      { assistantId: seller.bot, action: "payCheckout", matchId },
      crypto.randomUUID(),
      rpc,
      { env: sandboxEnv },
    ),
    /按次付费/,
  );

  // Seller can also record decline cleanly -> both declined
  const afterBoth = await brokerMatch.dispatch(
    seller.owner,
    "brokerMatch",
    { assistantId: seller.bot, action: "decline", matchId },
    crypto.randomUUID(),
    rpc,
    { env: sandboxEnv },
  );
  assert.equal(afterBoth.match.buyerDecision, "declined");
  assert.equal(afterBoth.match.sellerDecision, "declined");
});

test("meetups cover one-agrees-one-declines, both-decline, reschedule-then-decline, and post-confirm cancel", async (t) => {
  const ctx = await seedThreeParties(t);
  const { rpc, buyer, seller, broker, listingId, demandId, demandRev } = ctx;
  const sandboxEnv = { ANJIA_WXPAY_LOCAL_SANDBOX: "true", ANJIA_GROUP_FEE_CENTS: "990" };

  const invited = await brokerMatch.dispatch(
    broker.owner,
    "brokerMatch",
    {
      assistantId: broker.bot,
      action: "invite",
      listingId,
      listingRevision: 1,
      demandId,
      demandRevision: demandRev,
    },
    crypto.randomUUID(),
    rpc,
    { env: sandboxEnv },
  );
  const matchId = invited.match.id;
  for (const party of [buyer, seller]) {
    const co = await historicalOrder(ctx.db, rpc, "brokerMatch", matchId, party, sandboxEnv);
    await brokerMatch.dispatch(
      party.owner,
      "brokerMatch",
      { assistantId: party.bot, action: "payVerify", orderId: co.orderId, sandboxConfirm: true },
      crypto.randomUUID(),
      rpc,
      { env: sandboxEnv },
    );
  }

  const future = (h) => new Date(Date.now() + h * 3600 * 1000).toISOString();

  // Case A: Buyer confirms, Seller declines
  const s1 = await brokerMatch.dispatch(
    broker.owner,
    "brokerMatch",
    {
      assistantId: broker.bot,
      action: "createMeetup",
      matchId,
      combination: "all_three",
      title: "方案一：周六上午看房",
      scheduledAt: future(24),
      place: "奉贤南桥花园南门",
    },
    crypto.randomUUID(),
    rpc,
    { env: sandboxEnv },
  );
  const m1 = s1.meetups[0];
  await brokerMatch.dispatch(
    buyer.owner,
    "brokerMatch",
    {
      assistantId: buyer.bot,
      action: "replyMeetup",
      matchId,
      meetupId: m1.id,
      decision: "confirm",
    },
    crypto.randomUUID(),
    rpc,
    { env: sandboxEnv },
  );
  const m1After = await brokerMatch.dispatch(
    seller.owner,
    "brokerMatch",
    {
      assistantId: seller.bot,
      action: "replyMeetup",
      matchId,
      meetupId: m1.id,
      decision: "decline",
    },
    crypto.randomUUID(),
    rpc,
    { env: sandboxEnv },
  );
  const m1Final = m1After.meetups.find((x) => x.id === m1.id);
  assert.equal(m1Final.status, "declined");
  assert.equal(m1Final.endedBy, "seller");
  assert.equal(m1Final.buyerConfirmed, true);

  // Case B: Both buyer and seller decline
  const s2 = await brokerMatch.dispatch(
    broker.owner,
    "brokerMatch",
    {
      assistantId: broker.bot,
      action: "createMeetup",
      matchId,
      combination: "all_three",
      title: "方案二：周五晚间看房",
      scheduledAt: future(12),
      place: "奉贤南桥花园西门",
    },
    crypto.randomUUID(),
    rpc,
    { env: sandboxEnv },
  );
  const m2 = s2.meetups.find((x) => x.title === "方案二：周五晚间看房");
  await brokerMatch.dispatch(
    buyer.owner,
    "brokerMatch",
    {
      assistantId: buyer.bot,
      action: "replyMeetup",
      matchId,
      meetupId: m2.id,
      decision: "decline",
    },
    crypto.randomUUID(),
    rpc,
    { env: sandboxEnv },
  );
  const m2After = await brokerMatch.dispatch(
    seller.owner,
    "brokerMatch",
    {
      assistantId: seller.bot,
      action: "replyMeetup",
      matchId,
      meetupId: m2.id,
      decision: "decline",
    },
    crypto.randomUUID(),
    rpc,
    { env: sandboxEnv },
  );
  const m2Final = m2After.meetups.find((x) => x.id === m2.id);
  assert.equal(m2Final.status, "declined");
  assert.equal(m2Final.endedBy, "both");

  // Case C: Confirmed meetup then canceled by seller
  const s3 = await brokerMatch.dispatch(
    broker.owner,
    "brokerMatch",
    {
      assistantId: broker.bot,
      action: "createMeetup",
      matchId,
      combination: "all_three",
      title: "方案三：周日下午看房",
      scheduledAt: future(48),
      place: "奉贤南桥花园北门",
    },
    crypto.randomUUID(),
    rpc,
    { env: sandboxEnv },
  );
  const m3 = s3.meetups.find((x) => x.title === "方案三：周日下午看房");
  await brokerMatch.dispatch(
    buyer.owner,
    "brokerMatch",
    {
      assistantId: buyer.bot,
      action: "replyMeetup",
      matchId,
      meetupId: m3.id,
      decision: "confirm",
    },
    crypto.randomUUID(),
    rpc,
    { env: sandboxEnv },
  );
  await brokerMatch.dispatch(
    seller.owner,
    "brokerMatch",
    {
      assistantId: seller.bot,
      action: "replyMeetup",
      matchId,
      meetupId: m3.id,
      decision: "confirm",
    },
    crypto.randomUUID(),
    rpc,
    { env: sandboxEnv },
  );
  const m3Canceled = await brokerMatch.dispatch(
    seller.owner,
    "brokerMatch",
    {
      assistantId: seller.bot,
      action: "replyMeetup",
      matchId,
      meetupId: m3.id,
      decision: "cancel",
    },
    crypto.randomUUID(),
    rpc,
    { env: sandboxEnv },
  );
  const m3Final = m3Canceled.meetups.find((x) => x.id === m3.id);
  assert.equal(m3Final.status, "canceled");
  assert.equal(m3Final.endedBy, "seller");
});
