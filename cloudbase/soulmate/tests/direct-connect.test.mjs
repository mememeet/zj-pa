import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { historicalOrder } from "./billing-legacy.mjs";
import { database } from "./fixture.mjs";

const require = createRequire(import.meta.url);
const directConnect = require("../functions/soulmate/direct-connect");
const brokerMatch = require("../functions/soulmate/broker-match");
const wechatPay = require("../functions/soulmate/wechat-pay");
const { createService } = require("../functions/soulmate/service");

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
  return { env, signFromWechat, encryptNotification };
}

async function seedDirectScenario(t) {
  const { db, rpc } = await database();
  t.after(() => db.close());

  const wxAppId = "wxc2195a06039d19b2";
  const buyerOpenId = "openid_direct_buyer_001";
  const sellerOpenId = "openid_direct_seller_001";
  const brokerOpenId = "openid_direct_broker_001";
  const opsOwner = "ops-reviewer-direct-001";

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

  // Approved Shanghai broker (used to verify broker_visible = false isolation!)
  const brokerActor = (await db.query("SELECT soulmate_web.principal($1) AS id", [brokerOwner]))
    .rows[0].id;
  await db.query(
    `INSERT INTO anjia.broker(account_id,name,city,organization,status,covenant_version,agreed_at)
     VALUES($1,'陈岚','上海','安家地产公司','approved','pilot-1',now())`,
    [brokerActor],
  );

  // Seller uploads 1 photo + 1 public video
  const photoIntent = await rpc(sellerOwner, "assetIntent", {
    assistantId: sellerBot,
    name: "living.jpg",
    mime: "image/jpeg",
    size: 4096,
  });
  await db.query(
    `INSERT INTO storage.objects(bucket_id,name,owner_id,metadata) VALUES('soulmate-web-assets',$1,$2,$3)`,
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
    name: "walkthrough.mp4",
    mime: "video/mp4",
    size: 81920,
  });
  await db.query(
    `INSERT INTO storage.objects(bucket_id,name,owner_id,metadata) VALUES('soulmate-web-assets',$1,$2,$3)`,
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

  // Seller publishes home WITHOUT enabling broker_visible (default false)
  const draftRes = await rpc(sellerOwner, "business", {
    assistantId: sellerBot,
    channel: "journey",
    action: "draftCreate",
    label: "保存房屋资料",
    input: {
      op: "draftCreate",
      data: {
        title: "奉贤南桥花园三房",
        city: "上海",
        area: "奉贤南桥",
        rooms: "三房两厅两卫",
        price: 480,
        facts: "100平，南北通透，精装修，满五唯一，步行8分钟至5号线南桥新城站",
        photoAssetIds: [photoIntent.id],
        videoAssetIds: [videoIntent.id],
        evidence_ref: "SH-DEED-DIRECT-001",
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
        title: "奉贤南桥花园三房",
        city: "上海",
        area: "奉贤南桥",
        rooms: "三房两厅两卫",
        price: 480,
        facts: "100平，南北通透，精装修，满五唯一，步行8分钟至5号线南桥新城站",
        evidence_ref: "SH-DEED-DIRECT-001",
      },
      approvedPhotos: [photoIntent.id],
      approvedVideos: [videoIntent.id],
      data: { identity_confirmed: true, rights_confirmed: true, share_confirmed: true },
    },
  });
  const listingId = submitted.result.listing_id;
  await db.query("UPDATE anjia.listing SET status='published' WHERE id=$1", [listingId]);
  // Keep broker_visible = false explicitly!
  const listingRow = (
    await db.query("SELECT id,revision FROM anjia.listing WHERE id=$1", [listingId])
  ).rows[0];

  // Young Shanghai buyer creates strict demand (徐汇 420万 + private commute note to 陆家嘴)
  const demandRes = await rpc(buyerOwner, "business", {
    assistantId: buyerBot,
    channel: "business",
    action: "create",
    label: "保存找房需求",
    input: {
      text: "想在上海徐汇买一套95平以上三房，预算420万以内",
      fields: {
        city: "上海",
        area: "徐汇",
        budget: "420万以内",
        rooms: "三房",
        size: "95平以上",
      },
      _fingerprint: "direct-buyer-demand-1",
    },
  });
  const demandId = demandRes.result.demand;
  await db.query(`UPDATE soulmate_web.assistant SET buyer_private=$2::jsonb WHERE id=$1`, [
    buyerBot,
    JSON.stringify({
      id: demandId,
      fields: {
        workArea: "陆家嘴",
        commuteTime: "45分钟内",
        secretNote: "个人隐私不对外公开",
      },
    }),
  ]);

  const service = createService({
    rpc,
    box: { seal: (v) => v, open: (v) => v },
    complete: async () => "ok",
  });

  return {
    db,
    rpc,
    service,
    wxAppId,
    buyerOpenId,
    sellerOpenId,
    buyerOwner,
    sellerOwner,
    brokerOwner,
    buyerBot,
    sellerBot,
    brokerBot,
    listingId: listingRow.id,
    listingRevision: listingRow.revision,
    demandId,
  };
}

test("no-broker direct connect: isolation, 0-match relaxation, Agent checks, Mode A/B, legacy WeChat orders, 2-party chat & meetup boundaries", async (t) => {
  const s = await seedDirectScenario(t);
  const wx = makeWxEnv();

  // 1. Isolation: broker_visible=false listing MUST NOT appear in brokerMatch overview
  const brokerView = await brokerMatch.dispatch(
    s.brokerOwner,
    "brokerMatch",
    { assistantId: s.brokerBot, action: "overview" },
    crypto.randomUUID(),
    s.rpc,
    { env: wx.env },
  );
  assert.equal(brokerView.listings.length, 0, "broker must not see broker_visible=false home");

  // 2. Young Shanghai buyer hits 0 exact matches, keeps the district and price ceiling, even with no exact results
  const buyerOv0 = await s.service.dispatch(
    s.buyerOwner,
    { op: "directConnect", input: { assistantId: s.buyerBot, action: "overview" } },
    undefined,
    { env: wx.env },
  );
  assert.equal(buyerOv0.role, "buyer");
  assert.equal(buyerOv0.exactListings.length, 0);
  assert.deepEqual(buyerOv0.relaxedListings, []);
  assert.ok(buyerOv0.relaxAdvice.length >= 1, "should give explicit relax advice");
  assert.equal(buyerOv0.sellerVisible, false);

  // 3. Buyer Agent inspects listing (replaces broker due diligence)
  const inspected = await directConnect.dispatch(
    s.buyerOwner,
    "directConnect",
    { assistantId: s.buyerBot, action: "inspectListing", listingId: s.listingId },
    crypto.randomUUID(),
    s.rpc,
    { env: wx.env },
  );
  assert.equal(inspected.listing.id, s.listingId);
  assert.equal(inspected.report.score, 0);
  assert.ok(inspected.report.verified.some((v) => v.includes("1 张实拍照片")));
  assert.ok(inspected.report.verified.some((v) => v.includes("1 段看房视频")));
  assert.ok(inspected.report.gaps.length >= 1);
  assert.ok(inspected.report.commuteNote.includes("陆家嘴"));
  assert.ok(inspected.report.suggestedQuestion.includes("奉贤南桥花园三房"));

  // 4. Mode A: Buyer initiates free direct connect -> Seller Agent checks buyer (public only) -> Seller declines
  const req1 = await directConnect.dispatch(
    s.buyerOwner,
    "directConnect",
    {
      assistantId: s.buyerBot,
      action: "requestFromBuyer",
      listingId: s.listingId,
      listingRevision: s.listingRevision,
      question: inspected.report.suggestedQuestion,
    },
    crypto.randomUUID(),
    s.rpc,
    { env: wx.env },
  );
  assert.equal(req1.reused, false);
  assert.equal(req1.connect.status, "pending");
  assert.equal(req1.connect.initiatedBy, "buyer");

  const sellerOv1 = await directConnect.dispatch(
    s.sellerOwner,
    "directConnect",
    { assistantId: s.sellerBot, action: "overview" },
    crypto.randomUUID(),
    s.rpc,
    { env: wx.env },
  );
  assert.equal(sellerOv1.myListings[0].brokerVisible, false);
  assert.equal(sellerOv1.buyerLeads.length, 0, "buyer has not opted into sellerVisible yet");
  assert.equal(sellerOv1.connects.length, 1);
  const eval1 = sellerOv1.connects[0].buyerEvaluation;
  assert.equal(eval1.score, 0);
  assert.ok(eval1.privacyNotice.includes("未查阅任何私人聊天或交易记录"));
  assert.ok(!JSON.stringify(sellerOv1).includes("个人隐私不对外公开"));
  assert.ok(!JSON.stringify(sellerOv1).includes("陆家嘴"));

  // Seller declines Mode A request -> buyer explicitly receives rejection, no charge
  const declined1 = await directConnect.dispatch(
    s.sellerOwner,
    "directConnect",
    { assistantId: s.sellerBot, action: "decline", connectId: req1.connect.id },
    crypto.randomUUID(),
    s.rpc,
    { env: wx.env },
  );
  assert.equal(declined1.connect.status, "declined");
  assert.equal(declined1.connect.sellerDecision, "declined");

  const buyerAfterDecline = await directConnect.dispatch(
    s.buyerOwner,
    "directConnect",
    { assistantId: s.buyerBot, action: "overview" },
    crypto.randomUUID(),
    s.rpc,
    { env: wx.env },
  );
  assert.equal(buyerAfterDecline.connects[0].status, "declined");
  assert.equal(buyerAfterDecline.connects[0].sellerDecision, "declined");
  await assert.rejects(
    () =>
      directConnect.dispatch(
        s.buyerOwner,
        "directConnect",
        { assistantId: s.buyerBot, action: "payCheckout", connectId: req1.connect.id },
        crypto.randomUUID(),
        s.rpc,
        { env: wx.env, platform: { WX_APPID: s.wxAppId, WX_OPENID: s.buyerOpenId } },
      ),
    /按次付费/,
  );

  // 5. Mode B: Buyer turns on sellerVisible -> Seller sees lead + pitches listing -> Buyer pays -> Seller declines -> refund_review -> webhook refund
  const toggleRes = await directConnect.dispatch(
    s.buyerOwner,
    "directConnect",
    { assistantId: s.buyerBot, action: "toggleSellerShare", sellerVisible: true },
    crypto.randomUUID(),
    s.rpc,
    { env: wx.env },
  );
  assert.equal(toggleRes.sellerVisible, true);

  const sellerOv2 = await directConnect.dispatch(
    s.sellerOwner,
    "directConnect",
    { assistantId: s.sellerBot, action: "overview" },
    crypto.randomUUID(),
    s.rpc,
    { env: wx.env },
  );
  assert.equal(sellerOv2.buyerLeads.length, 1);
  assert.equal(sellerOv2.buyerLeads[0].demandId, s.demandId);
  assert.equal(sellerOv2.buyerLeads[0].evaluation.score, 0);
  assert.ok(!JSON.stringify(sellerOv2.buyerLeads).includes("个人隐私不对外公开"));

  const pitchRes = await directConnect.dispatch(
    s.sellerOwner,
    "directConnect",
    {
      assistantId: s.sellerBot,
      action: "pitchFromSeller",
      listingId: s.listingId,
      listingRevision: s.listingRevision,
      demandId: s.demandId,
      demandRevision: sellerOv2.buyerLeads[0].revision,
      pitch: "我这套奉贤南桥花园三房满五唯一、步行8分钟到地铁，价格诚意可谈，欢迎来看房。",
    },
    crypto.randomUUID(),
    s.rpc,
    { env: wx.env },
  );
  assert.equal(pitchRes.connect.initiatedBy, "seller");
  const connect2Id = pitchRes.connect.id;

  await assert.rejects(
    s.rpc(s.buyerOwner, "directConnect", {
      assistantId: s.buyerBot,
      action: "payOrder",
      connectId: connect2Id,
    }),
    /按次付费/,
  );
  const buyer = { owner: s.buyerOwner, bot: s.buyerBot };
  const seller = { owner: s.sellerOwner, bot: s.sellerBot };
  const buyerPrepay = await historicalOrder(
    s.db,
    s.rpc,
    "directConnect",
    connect2Id,
    buyer,
    wx.env,
  );
  assert.equal(buyerPrepay.provider, "wechat_jsapi");
  assert.equal(buyerPrepay.amountCents, 990);

  const buyerWebhook = wx.encryptNotification({
    appid: s.wxAppId,
    mchid: wx.env.ANJIA_WXPAY_MCH_ID,
    out_trade_no: buyerPrepay.orderId.replace(/-/g, ""),
    transaction_id: "4200002222202612160001",
    trade_type: "JSAPI",
    trade_state: "SUCCESS",
    amount: { total: 990, currency: "CNY" },
    payer: { openid: s.buyerOpenId },
  });
  const whRes = await wechatPay.handleWebhook(
    { httpMethod: "POST", headers: buyerWebhook.headers, body: buyerWebhook.raw },
    s.rpc,
    wx.env,
  );
  assert.equal(whRes.statusCode, 204);

  // Seller declines after buyer paid -> buyer order enters refund_review
  await directConnect.dispatch(
    s.sellerOwner,
    "directConnect",
    { assistantId: s.sellerBot, action: "decline", connectId: connect2Id },
    crypto.randomUUID(),
    s.rpc,
    { env: wx.env },
  );
  const buyerRefundCheck = await directConnect.dispatch(
    s.buyerOwner,
    "directConnect",
    { assistantId: s.buyerBot, action: "overview" },
    crypto.randomUUID(),
    s.rpc,
    { env: wx.env },
  );
  const card2 = buyerRefundCheck.connects.find((c) => c.id === connect2Id);
  assert.equal(card2.status, "declined");
  assert.equal(card2.myPayment, "refund_review");

  // Refund webhook settles direct_payment -> refunded
  const refundWebhook = wx.encryptNotification(
    {
      mchid: wx.env.ANJIA_WXPAY_MCH_ID,
      out_trade_no: buyerPrepay.orderId.replace(/-/g, ""),
      refund_id: "5030002222202612160001",
      refund_status: "SUCCESS",
      amount: { refund: 990 },
    },
    "REFUND.SUCCESS",
  );
  const rwhRes = await wechatPay.handleWebhook(
    { httpMethod: "POST", headers: refundWebhook.headers, body: refundWebhook.raw },
    s.rpc,
    wx.env,
  );
  assert.equal(rwhRes.statusCode, 204);

  const buyerAfterRefund = await directConnect.dispatch(
    s.buyerOwner,
    "directConnect",
    { assistantId: s.buyerBot, action: "overview" },
    crypto.randomUUID(),
    s.rpc,
    { env: wx.env },
  );
  assert.equal(buyerAfterRefund.connects.find((c) => c.id === connect2Id).myPayment, "refunded");

  // Replaying the earlier success after a refund cannot reactivate the old payment.
  assert.equal(
    (
      await wechatPay.handleWebhook(
        { httpMethod: "POST", headers: buyerWebhook.headers, body: buyerWebhook.raw },
        s.rpc,
        wx.env,
      )
    ).statusCode,
    204,
  );
  assert.equal(
    (
      await s.rpc(s.buyerOwner, "directConnect", {
        action: "orderLookup",
        orderId: buyerPrepay.orderId,
      })
    ).status,
    "refunded",
  );

  // 6. Two historical payments can still finish opening their direct chat.
  const req3 = await directConnect.dispatch(
    s.buyerOwner,
    "directConnect",
    {
      assistantId: s.buyerBot,
      action: "requestFromBuyer",
      listingId: s.listingId,
      listingRevision: s.listingRevision,
      question: "周末下午方便看房吗？我想重点看采光和物业情况。",
    },
    crypto.randomUUID(),
    s.rpc,
    { env: wx.env },
  );
  const connect3Id = req3.connect.id;

  // Buyer pays via webhook
  const bOrder3 = await historicalOrder(s.db, s.rpc, "directConnect", connect3Id, buyer, wx.env);
  const bWh3 = wx.encryptNotification({
    appid: s.wxAppId,
    mchid: wx.env.ANJIA_WXPAY_MCH_ID,
    out_trade_no: bOrder3.orderId.replace(/-/g, ""),
    transaction_id: "4200002222202612160002",
    trade_type: "JSAPI",
    trade_state: "SUCCESS",
    amount: { total: 990, currency: "CNY" },
    payer: { openid: s.buyerOpenId },
  });
  await wechatPay.handleWebhook(
    { httpMethod: "POST", headers: bWh3.headers, body: bWh3.raw },
    s.rpc,
    wx.env,
  );

  // Seller pays via active payVerify
  const sOrder3 = await historicalOrder(s.db, s.rpc, "directConnect", connect3Id, seller, wx.env);
  const sVerify3 = await directConnect.dispatch(
    s.sellerOwner,
    "directConnect",
    { assistantId: s.sellerBot, action: "payVerify", orderId: sOrder3.orderId },
    crypto.randomUUID(),
    s.rpc,
    {
      env: wx.env,
      wxRequest: async () => ({
        appid: s.wxAppId,
        mchid: wx.env.ANJIA_WXPAY_MCH_ID,
        out_trade_no: sOrder3.orderId.replace(/-/g, ""),
        transaction_id: "4200002222202612160003",
        trade_type: "JSAPI",
        trade_state: "SUCCESS",
        amount: { total: 990, currency: "CNY" },
        payer: { openid: s.sellerOpenId },
      }),
    },
  );
  assert.equal(sVerify3.paid, true);
  assert.equal(sVerify3.opened, true);
  assert.ok(sVerify3.caseId);

  // Re-requesting the already-opened listing reuses it cleanly without charging again
  const reusedReq = await directConnect.dispatch(
    s.buyerOwner,
    "directConnect",
    {
      assistantId: s.buyerBot,
      action: "requestFromBuyer",
      listingId: s.listingId,
      listingRevision: s.listingRevision,
      question: "再确认一下看房时间",
    },
    crypto.randomUUID(),
    s.rpc,
    { env: wx.env },
  );
  assert.equal(reusedReq.reused, true);
  assert.equal(reusedReq.connect.id, connect3Id);
  assert.equal(reusedReq.connect.status, "open");

  // 7. 2-party direct chat & viewing meetup boundaries
  await directConnect.dispatch(
    s.buyerOwner,
    "directConnect",
    {
      assistantId: s.buyerBot,
      action: "sendMessage",
      connectId: connect3Id,
      text: "你好，我已经看到房源视频了，这周六下午两点可以看房吗？",
    },
    crypto.randomUUID(),
    s.rpc,
  );
  await directConnect.dispatch(
    s.sellerOwner,
    "directConnect",
    {
      assistantId: s.sellerBot,
      action: "sendMessage",
      connectId: connect3Id,
      text: "欢迎，周六下午三点我在小区东门等你，产证复印件也会带好。",
    },
    crypto.randomUUID(),
    s.rpc,
  );

  const future1 = new Date(Date.now() + 48 * 3600 * 1000).toISOString();
  const future2 = new Date(Date.now() + 72 * 3600 * 1000).toISOString();

  // Meetup 1: Buyer creates -> Seller counters -> Buyer confirms -> confirmed!
  const m1State = await directConnect.dispatch(
    s.buyerOwner,
    "directConnect",
    {
      assistantId: s.buyerBot,
      action: "createMeetup",
      connectId: connect3Id,
      title: "实地看房",
      scheduledAt: future1,
      place: "奉贤南桥花园东门",
      address: "上海市奉贤区南桥路88号",
      latitude: 30.917,
      longitude: 121.474,
      note: "看客厅采光和车位",
    },
    crypto.randomUUID(),
    s.rpc,
  );
  const m1 = m1State.meetups[0];
  assert.equal(m1.status, "proposed");
  assert.equal(m1.buyerConfirmed, true);
  assert.equal(m1.sellerConfirmed, false);

  const m1Counter = await directConnect.dispatch(
    s.sellerOwner,
    "directConnect",
    {
      assistantId: s.sellerBot,
      action: "replyMeetup",
      connectId: connect3Id,
      meetupId: m1.id,
      revision: m1.revision,
      decision: "counter",
      scheduledAt: future2,
      place: "奉贤南桥花园南门",
    },
    crypto.randomUUID(),
    s.rpc,
  );
  const m1AfterCounter = m1Counter.meetups.find((x) => x.id === m1.id);
  assert.equal(m1AfterCounter.status, "countered");
  assert.equal(m1AfterCounter.sellerConfirmed, true);
  assert.equal(m1AfterCounter.buyerConfirmed, false);

  const m1Confirm = await directConnect.dispatch(
    s.buyerOwner,
    "directConnect",
    {
      assistantId: s.buyerBot,
      action: "replyMeetup",
      connectId: connect3Id,
      meetupId: m1.id,
      revision: m1AfterCounter.revision,
      decision: "confirm",
    },
    crypto.randomUUID(),
    s.rpc,
  );
  const m1Confirmed = m1Confirm.meetups.find((x) => x.id === m1.id);
  assert.equal(m1Confirmed.status, "confirmed");
  assert.equal(m1Confirmed.buyerConfirmed, true);
  assert.equal(m1Confirmed.sellerConfirmed, true);

  const respond = (choice, seller = false, revision = m1Confirmed.revision) =>
    directConnect.dispatch(
      seller ? s.sellerOwner : s.buyerOwner,
      "directConnect",
      {
        assistantId: seller ? s.sellerBot : s.buyerBot,
        action: "viewingFeedback",
        connectId: connect3Id,
        meetupId: m1.id,
        revision,
        choice,
      },
      crypto.randomUUID(),
      s.rpc,
    );
  await assert.rejects(respond("pause"), /时间/);
  await s.db.query(
    "UPDATE soulmate_web.direct_meetup SET scheduled_at=now()-interval '1 hour' WHERE id=$1",
    [m1.id],
  );
  await assert.rejects(respond("pause", true), /买家/);
  await assert.rejects(respond("pause", false, 99), /更新/);
  assert.equal((await respond("pause")).meetups.find((m) => m.id === m1.id).followup, "pause");
  assert.equal((await respond("pause")).meetups.find((m) => m.id === m1.id).followup, "pause");
  await assert.rejects(respond("report"), /已反馈/);
  assert.equal(
    (await s.rpc(s.buyerOwner, "directConnect", { assistantId: s.buyerBot, action: "overview" }))
      .searchPaused,
    true,
  );
  const otherState = await s.rpc(s.sellerOwner, "directConnect", {
    assistantId: s.sellerBot,
    action: "chatState",
    connectId: connect3Id,
  });
  assert.equal(otherState.meetups.find((m) => m.id === m1.id).followup, undefined);
  await respond("resume");
  assert.equal(
    (await s.rpc(s.buyerOwner, "directConnect", { assistantId: s.buyerBot, action: "overview" }))
      .searchPaused,
    false,
  );

  // Meetup 2: Seller creates -> Buyer declines -> Seller also declines (endedBy = both)
  const m2State = await directConnect.dispatch(
    s.sellerOwner,
    "directConnect",
    {
      assistantId: s.sellerBot,
      action: "createMeetup",
      connectId: connect3Id,
      title: "二次复看",
      scheduledAt: future2,
      place: "小区物业中心",
    },
    crypto.randomUUID(),
    s.rpc,
  );
  const m2 = m2State.meetups.find((x) => x.title === "二次复看");
  const m2Dec1 = await directConnect.dispatch(
    s.buyerOwner,
    "directConnect",
    {
      assistantId: s.buyerBot,
      action: "replyMeetup",
      connectId: connect3Id,
      meetupId: m2.id,
      revision: m2.revision,
      decision: "decline",
    },
    crypto.randomUUID(),
    s.rpc,
  );
  const m2After1 = m2Dec1.meetups.find((x) => x.id === m2.id);
  assert.equal(m2After1.status, "declined");
  assert.equal(m2After1.endedBy, "buyer");

  const m2Dec2 = await directConnect.dispatch(
    s.sellerOwner,
    "directConnect",
    {
      assistantId: s.sellerBot,
      action: "replyMeetup",
      connectId: connect3Id,
      meetupId: m2.id,
      revision: m2After1.revision,
      decision: "decline",
    },
    crypto.randomUUID(),
    s.rpc,
  );
  const m2After2 = m2Dec2.meetups.find((x) => x.id === m2.id);
  assert.equal(m2After2.status, "declined");
  assert.equal(m2After2.endedBy, "both");

  // Meetup 3: Buyer creates -> Buyer cancels
  const m3State = await directConnect.dispatch(
    s.buyerOwner,
    "directConnect",
    {
      assistantId: s.buyerBot,
      action: "createMeetup",
      connectId: connect3Id,
      title: "临时取消测试",
      scheduledAt: future2,
      place: "地铁站口",
    },
    crypto.randomUUID(),
    s.rpc,
  );
  const m3 = m3State.meetups.find((x) => x.title === "临时取消测试");
  assert.equal(m3State.canScheduleMeetup, true);
  await s.db.query("UPDATE anjia.listing SET status='withdrawn' WHERE id=$1", [s.listingId]);
  for (const decision of ["confirm", "counter"]) {
    await assert.rejects(
      s.rpc(s.sellerOwner, "directConnect", {
        assistantId: s.sellerBot,
        action: "replyMeetup",
        connectId: connect3Id,
        meetupId: m3.id,
        revision: m3.revision,
        decision,
        scheduledAt: future2,
        place: "南门",
      }),
      /停止公开/,
    );
  }
  const m3Cancel = await directConnect.dispatch(
    s.buyerOwner,
    "directConnect",
    {
      assistantId: s.buyerBot,
      action: "replyMeetup",
      connectId: connect3Id,
      meetupId: m3.id,
      revision: m3.revision,
      decision: "cancel",
    },
    crypto.randomUUID(),
    s.rpc,
  );
  assert.equal(m3Cancel.meetups.find((x) => x.id === m3.id).status, "canceled");
  assert.ok(m3Cancel.messages.length >= 6);
  assert.equal(m3Cancel.canScheduleMeetup, false);
});

test("three distinct, complete direct recommendations prompt once per demand version, without a fee or penalty", async (t) => {
  const s = await seedDirectScenario(t);
  const call = (action, input = {}) =>
    directConnect.dispatch(
      s.buyerOwner,
      "directConnect",
      { assistantId: s.buyerBot, action, ...input },
      crypto.randomUUID(),
      s.rpc,
    );
  await s.db.query(
    `INSERT INTO anjia.listing(seller_id,title,city,area,rooms,price_wan,facts,profile,publication_consent_at,status)
    SELECT l.seller_id,'合格房源'||n,'上海','徐汇','三房',410,'南向采光','{"unit":{"grossAreaSqm":100}}',now(),'published'
    FROM anjia.listing l CROSS JOIN generate_series(1,5) n WHERE l.id=$1`,
    [s.listingId],
  );
  await s.db.query(
    "INSERT INTO soulmate_web.workspace_record SELECT $1,'listing',id,$2 FROM anjia.listing WHERE title LIKE '合格房源%'",
    [s.sellerOwner, s.sellerBot],
  );
  const initial = await call("overview");
  const items = initial.exactListings;
  assert.equal(items.length, 5);
  const arg = { demandId: initial.demandId, demandRevision: initial.demandRevision };
  const skip = (item, extra = {}) =>
    call("skipCandidate", { ...arg, listingId: item.id, listingRevision: item.revision, ...extra });
  await assert.rejects(skip({ id: s.listingId, revision: s.listingRevision }), /待核实/);
  await assert.rejects(skip(items[0], { demandRevision: 99 }), /更新/);
  assert.equal((await skip(items[0])).askToAdjust, false);
  await assert.rejects(skip(items[0]), /更新/);
  assert.equal((await call("overview")).exactListings.length, 4);
  assert.equal((await skip(items[1])).askToAdjust, false);
  assert.equal((await skip(items[2])).askToAdjust, true);
  assert.equal((await skip(items[3])).askToAdjust, false);
  assert.equal((await call("overview")).exactListings.length, 1);
  assert.equal(
    (await s.db.query("SELECT count(*)::int n FROM soulmate_web.direct_payment")).rows[0].n,
    0,
  );
  await call("requestFromBuyer", {
    listingId: items[4].id,
    listingRevision: items[4].revision,
    question: "可以看房吗？",
  });
  assert.equal(
    (await s.db.query("SELECT count(*)::int n FROM soulmate_web.recommendation_feedback")).rows[0]
      .n,
    0,
  );
});
