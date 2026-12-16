import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { database } from "./fixture.mjs";

const require = createRequire(import.meta.url);
const billing = require("../functions/soulmate/billing");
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
    ANJIA_SUBSCRIPTION_FEE_CENTS: "9900",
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
  return { env, encryptNotification };
}

async function seedBillingScenario(t) {
  const { db, rpc } = await database();
  t.after(() => db.close());

  const wxAppId = "wxc2195a06039d19b2";
  const buyerOpenId = "openid_sub_buyer_001";
  const sellerOpenId = "openid_sub_seller_001";
  const seller2OpenId = "openid_sub_seller_002";
  const brokerOpenId = "openid_sub_broker_001";

  const buyerOwner = wechatPay.ownerFromOpenId(wxAppId, buyerOpenId);
  const sellerOwner = wechatPay.ownerFromOpenId(wxAppId, sellerOpenId);
  const seller2Owner = wechatPay.ownerFromOpenId(wxAppId, seller2OpenId);
  const brokerOwner = wechatPay.ownerFromOpenId(wxAppId, brokerOpenId);

  for (const owner of [buyerOwner, sellerOwner, seller2Owner, brokerOwner]) {
    await rpc(owner, "bootstrap");
  }

  // Note: buyerOwner ALSO creates a seller assistant to test strict cross-role subscription isolation!
  const buyerBot = (await rpc(buyerOwner, "createAssistant", { role: "buyer" })).assistant.id;
  const buyerAsSellerBot = (await rpc(buyerOwner, "createAssistant", { role: "seller" })).assistant
    .id;
  const sellerBot = (await rpc(sellerOwner, "createAssistant", { role: "seller" })).assistant.id;
  const seller2Bot = (await rpc(seller2Owner, "createAssistant", { role: "seller" })).assistant.id;
  const brokerBot = (await rpc(brokerOwner, "createAssistant", { role: "broker" })).assistant.id;

  const brokerActor = (await db.query("SELECT soulmate_web.principal($1) AS id", [brokerOwner]))
    .rows[0].id;
  await db.query(
    `INSERT INTO anjia.broker(account_id,name,city,organization,status,covenant_version,agreed_at)
     VALUES($1,'陈岚','上海','安家地产公司','approved','pilot-1',now())`,
    [brokerActor],
  );

  async function publishListing(owner, bot, title, price, brokerVisible) {
    const draft = (
      await rpc(owner, "business", {
        assistantId: bot,
        channel: "journey",
        action: "draftCreate",
        label: "保存房屋",
        input: {
          op: "draftCreate",
          data: {
            title,
            city: "上海",
            area: "奉贤南桥",
            rooms: "三房两厅两卫",
            price,
            facts: "100平，南北通透，精装修",
            evidence_ref: `DEED-${price}`,
          },
        },
      })
    ).result;
    const sub = await rpc(owner, "business", {
      assistantId: bot,
      channel: "journey",
      action: "draftSubmit",
      label: "提交审核",
      input: {
        op: "draftSubmit",
        draft: draft.id,
        revision: draft.revision,
        review: {
          title,
          city: "上海",
          area: "奉贤南桥",
          rooms: "三房两厅两卫",
          price,
          facts: "100平，南北通透，精装修",
          evidence_ref: `DEED-${price}`,
        },
        data: { identity_confirmed: true, rights_confirmed: true, share_confirmed: true },
      },
    });
    const listingId = sub.result.listing_id;
    await db.query("UPDATE anjia.listing SET status='published' WHERE id=$1", [listingId]);
    if (brokerVisible) {
      await rpc(owner, "sellerMarket", {
        assistantId: bot,
        action: "visibility",
        listing: listingId,
        revision: 1,
        brokerVisible: true,
        consentVersion: 0,
      });
    }
    return listingId;
  }

  const listing1 = await publishListing(sellerOwner, sellerBot, "奉贤南桥花园三房", 480, true);
  const listing2 = await publishListing(seller2Owner, seller2Bot, "奉贤金海湖电梯三房", 470, false);

  const demandRes = await rpc(buyerOwner, "business", {
    assistantId: buyerBot,
    channel: "business",
    action: "create",
    label: "保存找房条件",
    input: {
      text: "想在上海奉贤买三房，预算480万左右",
      fields: { city: "上海", area: "奉贤", rooms: "三房", size: "100平", budget: "480万" },
      _fingerprint: "sub-buyer-demand-1",
    },
  });
  const demandId = demandRes.result.demand;
  await rpc(buyerOwner, "business", {
    assistantId: buyerBot,
    channel: "business",
    action: "confirm",
    label: "共享需求给同城经纪人",
    input: {
      demand: demandId,
      revision: 1,
      city: "上海",
      audience: "approved_city_brokers",
      _fingerprint: "sub-buyer-confirm-1",
    },
  });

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
    seller2OpenId,
    buyerOwner,
    sellerOwner,
    seller2Owner,
    brokerOwner,
    buyerBot,
    buyerAsSellerBot,
    sellerBot,
    seller2Bot,
    brokerBot,
    listing1,
    listing2,
    demandId,
  };
}

test("¥99/mo non-refundable role subscription (isolated across buyer/seller) + 1‰ post-deal commission + anti-arbitrage lock", async (t) => {
  const s = await seedBillingScenario(t);
  const wx = makeWxEnv();

  // 1. Unsubscribed buyer cannot consent using subscription mode, and checkout requires explicit nonRefundableAck
  const req1 = await directConnect.dispatch(
    s.buyerOwner,
    "directConnect",
    {
      assistantId: s.buyerBot,
      action: "requestFromBuyer",
      listingId: s.listing1,
      listingRevision: 1,
      question: "周末方便看房吗？",
    },
    crypto.randomUUID(),
    s.rpc,
    { env: wx.env },
  );
  const dc1Id = req1.connect.id;

  await assert.rejects(
    () =>
      billing.dispatch(
        s.buyerOwner,
        "billing",
        {
          assistantId: s.buyerBot,
          action: "consentWithPlan",
          targetKind: "direct_connect",
          targetId: dc1Id,
          mode: "subscription",
          agreed: true,
        },
        crypto.randomUUID(),
        s.rpc,
        { env: wx.env },
      ),
    /暂无有效月度订阅/,
  );

  await assert.rejects(
    () =>
      billing.dispatch(
        s.buyerOwner,
        "billing",
        {
          assistantId: s.buyerBot,
          action: "subscribeCheckout",
          nonRefundableAck: false,
          targetKind: "direct_connect",
          targetId: dc1Id,
        },
        crypto.randomUUID(),
        s.rpc,
        { env: wx.env, platform: { WX_APPID: s.wxAppId, WX_OPENID: s.buyerOpenId } },
      ),
    /不支持退款/,
  );

  // 2. Buyer subscribes ¥99/30d via WeChat Pay v3 JSAPI with nonRefundableAck=true + webhook settlement
  const subPrepay = await s.service.dispatch(
    s.buyerOwner,
    {
      op: "billing",
      input: {
        assistantId: s.buyerBot,
        action: "subscribeCheckout",
        nonRefundableAck: true,
        targetKind: "direct_connect",
        targetId: dc1Id,
      },
    },
    undefined,
    {
      env: wx.env,
      platform: { WX_APPID: s.wxAppId, WX_OPENID: s.buyerOpenId },
      wxRequest: async () => ({ prepay_id: "wx_prepay_sub_buyer_99" }),
    },
  );
  assert.equal(subPrepay.mode, "wechat_jsapi");
  assert.equal(subPrepay.amountCents, 9900);
  assert.ok(subPrepay.paymentParams.paySign);

  const subWh = wx.encryptNotification({
    appid: s.wxAppId,
    mchid: wx.env.ANJIA_WXPAY_MCH_ID,
    out_trade_no: subPrepay.orderId.replace(/-/g, ""),
    transaction_id: "4200009900202612160001",
    trade_type: "JSAPI",
    trade_state: "SUCCESS",
    amount: { total: 9900, currency: "CNY" },
    payer: { openid: s.buyerOpenId },
  });
  const whRes = await wechatPay.handleWebhook(
    { httpMethod: "POST", headers: subWh.headers, body: subWh.raw },
    s.rpc,
    wx.env,
  );
  assert.equal(whRes.statusCode, 204);

  // Buyer status is active (30 days, nonRefundable=true) AND dc1 automatically got buyer_billing_mode='subscription'
  const buyerStatus = await billing.dispatch(
    s.buyerOwner,
    "billing",
    { assistantId: s.buyerBot, action: "status" },
    crypto.randomUUID(),
    s.rpc,
    { env: wx.env },
  );
  assert.equal(buyerStatus.subscription.active, true);
  assert.equal(buyerStatus.subscription.daysLeft, 30);
  assert.equal(buyerStatus.subscription.nonRefundable, true);

  // 3. Cross-role isolation: SAME owner switching to seller assistant has active=false!
  const sameOwnerSellerStatus = await billing.dispatch(
    s.buyerOwner,
    "billing",
    { assistantId: s.buyerAsSellerBot, action: "status" },
    crypto.randomUUID(),
    s.rpc,
    { env: wx.env },
  );
  assert.equal(sameOwnerSellerStatus.subscription.role, "seller");
  assert.equal(sameOwnerSellerStatus.subscription.active, false);

  // 4. Seller chooses 1‰ post-deal commission (zero upfront payment!) -> direct chat opens immediately!
  const sellerConsent = await billing.dispatch(
    s.sellerOwner,
    "billing",
    {
      assistantId: s.sellerBot,
      action: "consentWithPlan",
      targetKind: "direct_connect",
      targetId: dc1Id,
      mode: "commission_1pm",
      agreed: true,
    },
    crypto.randomUUID(),
    s.rpc,
    { env: wx.env },
  );
  assert.equal(sellerConsent.opened, true);
  assert.ok(sellerConsent.caseId);
  assert.equal(sellerConsent.card.buyerBillingMode, "subscription");
  assert.equal(sellerConsent.card.sellerBillingMode, "commission_1pm");

  // 5. Anti-arbitrage lock: Even if seller later buys a ¥99 seller subscription, seller CANNOT switch dc1 from commission_1pm to subscription!
  const sellerSubPrepay = await billing.dispatch(
    s.sellerOwner,
    "billing",
    {
      assistantId: s.sellerBot,
      action: "subscribeCheckout",
      nonRefundableAck: true,
    },
    crypto.randomUUID(),
    s.rpc,
    {
      env: wx.env,
      platform: { WX_APPID: s.wxAppId, WX_OPENID: s.sellerOpenId },
      wxRequest: async () => ({ prepay_id: "wx_prepay_sub_seller_99" }),
    },
  );
  const sellerSubVerify = await billing.dispatch(
    s.sellerOwner,
    "billing",
    { assistantId: s.sellerBot, action: "subscribeVerify", orderId: sellerSubPrepay.orderId },
    crypto.randomUUID(),
    s.rpc,
    {
      env: wx.env,
      wxRequest: async () => ({
        appid: s.wxAppId,
        mchid: wx.env.ANJIA_WXPAY_MCH_ID,
        out_trade_no: sellerSubPrepay.orderId.replace(/-/g, ""),
        transaction_id: "4200009900202612160002",
        trade_type: "JSAPI",
        trade_state: "SUCCESS",
        amount: { total: 9900, currency: "CNY" },
        payer: { openid: s.sellerOpenId },
      }),
    },
  );
  assert.equal(sellerSubVerify.subscription.active, true);

  await assert.rejects(
    () =>
      billing.dispatch(
        s.sellerOwner,
        "billing",
        {
          assistantId: s.sellerBot,
          action: "consentWithPlan",
          targetKind: "direct_connect",
          targetId: dc1Id,
          mode: "subscription",
          agreed: true,
        },
        crypto.randomUUID(),
        s.rpc,
        { env: wx.env },
      ),
    /已锁定计费方案/,
  );

  // 6. Deal confirmation & 1‰ WeChat Pay settlement: 480 万 -> ¥4,800 (480000 cents)
  // Buyer (subscription) owes ¥0; Seller (locked commission_1pm) pays ¥4,800.
  const reported = await billing.dispatch(
    s.buyerOwner,
    "billing",
    {
      assistantId: s.buyerBot,
      action: "reportDeal",
      targetKind: "direct_connect",
      targetId: dc1Id,
      dealPriceWan: 480,
    },
    crypto.randomUUID(),
    s.rpc,
    { env: wx.env },
  );
  assert.equal(reported.deal.commissionCents, 480000);
  assert.equal(reported.deal.buyerApplies, false);
  assert.equal(reported.deal.sellerApplies, true);
  assert.equal(reported.deal.status, "proposed");

  const confirmed = await billing.dispatch(
    s.sellerOwner,
    "billing",
    {
      assistantId: s.sellerBot,
      action: "confirmDeal",
      dealId: reported.deal.id,
      decision: "confirm",
    },
    crypto.randomUUID(),
    s.rpc,
    { env: wx.env },
  );
  assert.equal(confirmed.deal.status, "confirmed_unpaid");
  assert.equal(confirmed.deal.buyerPaymentStatus, "not_applicable");
  assert.equal(confirmed.deal.sellerPaymentStatus, "unpaid");

  // Buyer cannot be charged commission because buyer used monthly subscription
  await assert.rejects(
    () =>
      billing.dispatch(
        s.buyerOwner,
        "billing",
        { assistantId: s.buyerBot, action: "commissionCheckout", dealId: reported.deal.id },
        crypto.randomUUID(),
        s.rpc,
        { env: wx.env, platform: { WX_APPID: s.wxAppId, WX_OPENID: s.buyerOpenId } },
      ),
    /无需支付千分之一/,
  );

  // Seller pays ¥4,800 via WeChat Pay v3 JSAPI + webhook
  const commPrepay = await billing.dispatch(
    s.sellerOwner,
    "billing",
    { assistantId: s.sellerBot, action: "commissionCheckout", dealId: reported.deal.id },
    crypto.randomUUID(),
    s.rpc,
    {
      env: wx.env,
      platform: { WX_APPID: s.wxAppId, WX_OPENID: s.sellerOpenId },
      wxRequest: async () => ({ prepay_id: "wx_prepay_comm_4800" }),
    },
  );
  assert.equal(commPrepay.amountCents, 480000);
  const commWh = wx.encryptNotification({
    appid: s.wxAppId,
    mchid: wx.env.ANJIA_WXPAY_MCH_ID,
    out_trade_no: commPrepay.orderId.replace(/-/g, ""),
    transaction_id: "4200004800202612160003",
    trade_type: "JSAPI",
    trade_state: "SUCCESS",
    amount: { total: 480000, currency: "CNY" },
    payer: { openid: s.sellerOpenId },
  });
  const commWhRes = await wechatPay.handleWebhook(
    { httpMethod: "POST", headers: commWh.headers, body: commWh.raw },
    s.rpc,
    wx.env,
  );
  assert.equal(commWhRes.statusCode, 204);

  const chatAfterComm = await directConnect.dispatch(
    s.sellerOwner,
    "directConnect",
    { assistantId: s.sellerBot, action: "chatState", connectId: dc1Id },
    crypto.randomUUID(),
    s.rpc,
    { env: wx.env },
  );
  assert.equal(chatAfterComm.connect.deal.status, "paid");
  assert.equal(chatAfterComm.connect.deal.sellerPaymentStatus, "paid");

  // 7. Multi-reuse + Non-refundable on peer decline:
  // Buyer reuses SAME ¥99 subscription on a 2nd direct connect (listing2) -> seller2 declines -> buyer subscription stays active & non-refunded!
  const req2 = await directConnect.dispatch(
    s.buyerOwner,
    "directConnect",
    {
      assistantId: s.buyerBot,
      action: "requestFromBuyer",
      listingId: s.listing2,
      listingRevision: 1,
      question: "这套电梯三房满五唯一吗？",
    },
    crypto.randomUUID(),
    s.rpc,
    { env: wx.env },
  );
  const reuseConsent = await billing.dispatch(
    s.buyerOwner,
    "billing",
    {
      assistantId: s.buyerBot,
      action: "consentWithPlan",
      targetKind: "direct_connect",
      targetId: req2.connect.id,
      mode: "subscription",
      agreed: true,
    },
    crypto.randomUUID(),
    s.rpc,
    { env: wx.env },
  );
  assert.equal(reuseConsent.card.buyerBillingMode, "subscription");

  await directConnect.dispatch(
    s.seller2Owner,
    "directConnect",
    { assistantId: s.seller2Bot, action: "decline", connectId: req2.connect.id },
    crypto.randomUUID(),
    s.rpc,
    { env: wx.env },
  );
  const buyerStillActive = await billing.dispatch(
    s.buyerOwner,
    "billing",
    { assistantId: s.buyerBot, action: "status" },
    crypto.randomUUID(),
    s.rpc,
    { env: wx.env },
  );
  assert.equal(
    buyerStillActive.subscription.active,
    true,
    "subscription stays active on peer decline",
  );

  // 8. Buyer & Seller BOTH reuse their active ¥99 subscriptions on a broker_match -> 3-party group opens with ¥0 extra fee!
  const invited = await brokerMatch.dispatch(
    s.brokerOwner,
    "brokerMatch",
    {
      assistantId: s.brokerBot,
      action: "invite",
      listingId: s.listing1,
      listingRevision: 1,
      demandId: s.demandId,
      demandRevision: 1,
      brokerNote: "双方均已有订阅，可直接入群",
    },
    crypto.randomUUID(),
    s.rpc,
    { env: wx.env },
  );
  await billing.dispatch(
    s.buyerOwner,
    "billing",
    {
      assistantId: s.buyerBot,
      action: "consentWithPlan",
      targetKind: "broker_match",
      targetId: invited.match.id,
      mode: "subscription",
      agreed: true,
    },
    crypto.randomUUID(),
    s.rpc,
    { env: wx.env },
  );
  const matchOpened = await billing.dispatch(
    s.sellerOwner,
    "billing",
    {
      assistantId: s.sellerBot,
      action: "consentWithPlan",
      targetKind: "broker_match",
      targetId: invited.match.id,
      mode: "subscription",
      agreed: true,
    },
    crypto.randomUUID(),
    s.rpc,
    { env: wx.env },
  );
  assert.equal(matchOpened.opened, true);
  assert.ok(matchOpened.caseId);
});
