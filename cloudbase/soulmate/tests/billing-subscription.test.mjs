import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { database } from "./fixture.mjs";

const require = createRequire(import.meta.url);
const billing = require("../functions/soulmate/billing");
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

const sandbox = { ANJIA_WXPAY_LOCAL_SANDBOX: "true" };
const fee = "commission_1pm";
const sub = "subscription";

async function setup(t) {
  const { db, rpc } = await database();
  t.after(() => db.close());
  const service = createService({ rpc });
  const party = async (role, name = role, trial = true) => {
    const owner = `fee-test-${name}`;
    await rpc(owner, "bootstrap");
    if (trial) {
      await db.query(
        "INSERT INTO soulmate_web.review_member(owner_id,seat,group_key) VALUES($1,$2,'fee')",
        [owner, role],
      );
    }
    const bot = (await rpc(owner, "createAssistant", { role })).assistant.id;
    const actor = (
      await db.query(`SELECT soulmate_web.${trial ? "review_principal" : "principal"}($1) id`, [
        owner,
      ])
    ).rows[0].id;
    const call = (action, args = {}, requestId = crypto.randomUUID()) =>
      service.dispatch(
        owner,
        { op: "billing", requestId, input: { assistantId: bot, action, ...args } },
        undefined,
        { env: sandbox },
      );
    return { bot, actor, owner, call };
  };
  const buyer = await party("buyer");
  const seller = await party("seller");
  const demand = crypto.randomUUID();
  await db.query("INSERT INTO anjia_workbench.demand(id,owner_id) VALUES($1,$2)", [
    demand,
    buyer.actor,
  ]);
  await db.query("INSERT INTO anjia_workbench.demand_version VALUES($1,1,$2,now())", [
    demand,
    { city: "上海", rooms: "三房" },
  ]);
  await db.query("INSERT INTO soulmate_web.workspace_record VALUES($1,'demand',$2,$3)", [
    buyer.owner,
    demand,
    buyer.bot,
  ]);
  async function request(publisher = seller, evidence) {
    const listing = crypto.randomUUID();
    await db.query(
      `INSERT INTO anjia_workbench.listing(id,seller_id,city,area,title,rooms,price_wan,facts,publication_consent_at,status)
       VALUES($1,$2,'上海','宝山','测试小区1号楼','三房',500,'测试房源',now(),'published')`,
      [listing, publisher.actor],
    );
    await db.query("INSERT INTO soulmate_web.workspace_record VALUES($1,'listing',$2,$3)", [
      publisher.owner,
      listing,
      publisher.bot,
    ]);
    if (evidence) {
      await db.query(
        "INSERT INTO anjia_workbench.journey_draft(author_id,seller_id,listing_id,body) VALUES($1,$1,$2,$3)",
        [publisher.actor, listing, { evidence_ref: evidence }],
      );
    }
    const { connect } = await rpc(buyer.owner, "directConnect", {
      action: "requestFromBuyer",
      assistantId: buyer.bot,
      listingId: listing,
      listingRevision: 1,
      question: "周末可看房吗？",
    });
    return { targetKind: "direct_connect", targetId: connect.id };
  }
  async function open(buyerPlan = fee, sellerPlan = fee) {
    const target = await request();
    await seller.call("acceptIntent", target);
    const choices = await Promise.all([
      choose(buyer, target, buyerPlan),
      choose(seller, target, sellerPlan),
    ]);
    assert.equal(choices.filter((r) => r.opened).length, 1);
    assert.equal(choices.find((r) => r.opened).card.billingLocked, true);
    return target;
  }
  return { db, rpc, party, buyer, seller, request, open, demand };
}

const choose = (person, target, mode, key) =>
  person.call("consentWithPlan", { ...target, mode, agreed: true }, key);
const report = async (person, target, dealPriceWan = 500, version) =>
  (await person.call("reportDeal", { ...target, dealPriceWan, version })).deal;
const vote = async (person, deal, decision = "confirm", extras = {}) =>
  (
    await person.call("confirmDeal", {
      dealId: deal.id,
      decision,
      version: deal.version,
      ...extras,
    })
  ).deal;

async function subscribe(person) {
  const order = await person.call("subscribeCheckout", { nonRefundableAck: true });
  assert.equal(order.mode, "local_sandbox");
  assert.equal(order.amountCents, 3000);
  const verify = () =>
    person.call("subscribeVerify", { orderId: order.orderId, sandboxConfirm: true });
  const [first, replay] = await Promise.all([verify(), verify()]);
  assert.equal(first.paid, true);
  assert.equal(first.opened, false);
  assert.deepEqual(first, replay);
  return first.subscription;
}

test("D23–28: shared expiry, manual trial renewal and no real checkout", async (t) => {
  const { db, rpc, buyer, party } = await setup(t);
  const live = await party("buyer", "public", false);
  const otherBot = (await rpc(live.owner, "createAssistant", { role: "seller" })).assistant.id;
  await db.query(
    `INSERT INTO soulmate_web.role_subscription(room,owner_id,role,expires_at)
      VALUES('live',$1,'buyer',now()+interval '12 days'),('live',$1,'seller',now()+interval '5 days')`,
    [live.owner],
  );
  const { subscription, payMode, subscriptionFeeCents } = await live.call("status");
  const other = await rpc(live.owner, "billing", { assistantId: otherBot, action: "status" });
  assert.equal(subscription.expiresAt, other.subscription.expiresAt);
  assert.equal(subscription.scope, "account");
  assert.equal(subscription.overlapReview, true);
  assert.equal(subscription.daysLeft, 12);
  assert.equal(payMode, "unavailable");
  assert.equal(subscriptionFeeCents, null);
  await assert.rejects(live.call("subscribeCheckout", { nonRefundableAck: true }), /隔离试用/);
  await assert.rejects(
    billing.dispatch(
      live.owner,
      "billing",
      {
        action: "subscribeCheckout",
        assistantId: live.bot,
        nonRefundableAck: true,
      },
      crypto.randomUUID(),
      rpc,
      { env: makeWxEnv().env, wxRequest: () => assert.fail() },
    ),
    /正式收费暂未开放/,
  );
  const status = await buyer.call("status");
  assert.equal(status.subscriptionFeeCents, 3000);
  assert.equal(status.subscriptionDays, 30);
  await assert.rejects(buyer.call("subscribeCheckout"), /模拟订阅/);
  const first = await subscribe(buyer);
  const next = await subscribe(buyer);
  assert.equal(first.daysLeft, 30);
  assert.equal(Date.parse(next.expiresAt) - Date.parse(first.expiresAt), 30 * 86400000);
  assert.equal((await db.query("SELECT * FROM soulmate_web.subscription_order")).rows.length, 2);
});

test("V15–17: free intent, withdrawal, retries, expiry and atomic lock on open", async (t) => {
  const { db, buyer, seller, request } = await setup(t);
  const target = await request();
  await assert.rejects(choose(buyer, target, fee), /接受意向/);
  const accepted = await seller.call("acceptIntent", target);
  assert.equal(accepted.card.peerIntentAccepted, true);
  assert.equal(accepted.card.myBillingMode, null);
  assert.equal(accepted.opened, false);
  await assert.rejects(choose(buyer, target, sub), /有效订阅/);
  const key = crypto.randomUUID();
  const initial = await choose(buyer, target, fee, key);
  assert.deepEqual(await choose(buyer, target, fee, key), initial);
  await assert.rejects(choose(buyer, target, sub, key), /请求编号/);
  assert.equal((await buyer.call("withdrawPlan", target)).card.myBillingMode, null);
  await choose(buyer, target, fee);
  await subscribe(buyer);
  assert.equal((await choose(buyer, target, sub)).card.myBillingMode, sub);
  await db.exec("UPDATE soulmate_web.account_subscription SET expires_at=now()-interval '1 hour'");
  assert.equal((await choose(seller, target, fee)).opened, false);
  assert.equal((await db.query("SELECT * FROM soulmate_web.billing_matter")).rows.length, 0);
  await subscribe(buyer);
  const opened = await choose(buyer, target, sub);
  assert.equal(opened.opened, true);
  assert.equal(opened.card.peerBillingMode, undefined);
  await db.exec("UPDATE soulmate_web.account_subscription SET expires_at=now()-interval '1 hour'");
  assert.equal((await choose(buyer, target, sub)).caseId, opened.caseId);
  await assert.rejects(choose(buyer, target, fee), /锁定/);
  await assert.rejects(seller.call("withdrawPlan", target), /锁定/);
  assert.equal((await db.query("SELECT * FROM soulmate_web.billing_matter")).rows.length, 1);
  assert.equal((await db.query("SELECT * FROM anjia_workbench.journey_payment")).rows.length, 0);
});

test("V16/V22: each fee payer owes 1‰, including mixed and free deals, with one confirmed version", async (t) => {
  const { db, buyer, seller, open, party } = await setup(t);
  const outsider = await party("buyer", "outsider");
  await subscribe(buyer);
  await subscribe(seller);
  for (const b of [fee, sub]) {
    for (const s of [fee, sub]) {
      const target = await open(b, s);
      await assert.rejects(report(buyer, target, 500.001), /两位小数/);
      const proposal = await report(buyer, target);
      assert.equal(proposal.myCommissionCents, 0);
      assert.equal(proposal.status, "proposed");
      await assert.rejects(vote(outsider, proposal), /当事人/);
      await assert.rejects(vote(buyer, proposal), /已经确认/);
      await assert.rejects(vote(seller, proposal, "confirm", { dealPriceWan: 480 }), /版本或金额/);
      const confirmed = await vote(seller, proposal);
      assert.equal(
        confirmed.status,
        b === sub && s === sub ? "confirmed_free" : "confirmed_unpaid",
      );
      assert.equal(confirmed.myCommissionCents, s === fee ? 500000 : 0);
      assert.equal(confirmed.myPaymentStatus, s === fee ? "unpaid" : "not_applicable");
      const mine = (await buyer.call("status")).bills.find((d) => d.id === proposal.id);
      assert.equal(mine.myCommissionCents, b === fee ? 500000 : 0);
      assert.equal(mine.sellerPaymentStatus, undefined);
      const { rows: bills } = await db.query(
        "SELECT * FROM soulmate_web.deal_bill WHERE deal_id=$1",
        [proposal.id],
      );
      assert.equal(bills.length, Number(b === fee) + Number(s === fee));
      for (const bill of bills) {
        assert.equal(bill.due_at - bill.available_at, 7 * 86400000);
        assert.equal(Number(bill.amount_cents), 500000);
      }
    }
  }
  assert.equal((await db.query("SELECT * FROM soulmate_web.commission_order")).rows.length, 0);
});

test("V22–24: rejection, changed price, deadline per side, one reminder and dispute pause", async (t) => {
  const { db, buyer, seller, open } = await setup(t);
  const target = await open();
  const first = await report(buyer, target);
  const rejected = await vote(seller, first, "no_deal");
  assert.equal(rejected.status, "disputed");
  assert.equal(rejected.disputed, true);
  await assert.rejects(vote(buyer, rejected), /重新申报/);
  const second = await report(seller, target, 480, rejected.version);
  assert.equal(second.version, 2);
  assert.equal(second.buyerConfirmed, false);
  await assert.rejects(vote(buyer, first), /版本/);
  await assert.rejects(report(buyer, target, 500, first.version), /版本/);
  assert.equal((await db.query("SELECT * FROM soulmate_web.deal_bill")).rows.length, 0);
  const confirmed = await vote(buyer, second);
  assert.equal(confirmed.myCommissionCents, 480000);
  const count = async (code) =>
    (
      await db.query(
        "SELECT count(*)::int n FROM anjia_workbench.system_message WHERE event_code=$1",
        [code],
      )
    ).rows[0].n;
  assert.equal(await count("deal_bill_issued"), 2);
  // Move only the buyer's bill into the last day.
  await db.exec(`UPDATE soulmate_web.deal_bill SET due_at=now()+interval '22 hours',
    available_at=now()-interval '146 hours' WHERE side='buyer'`);
  await buyer.call("status");
  await buyer.call("status");
  assert.equal(await count("deal_bill_due"), 1);
  const paused = await vote(seller, confirmed, "payment_dispute");
  assert.equal(paused.myPaymentStatus, "paused");
  assert.equal(paused.dueAt, null);
  assert.equal((await buyer.call("status")).bills[0].myPaymentStatus, "unpaid");
  const dispute = await vote(buyer, confirmed, "dispute", { reason: "总价有误" });
  assert.equal(dispute.dueAt, null);
  assert.equal(dispute.myDueCents, 0);
  assert.equal(
    (
      await db.query(
        "SELECT FROM anjia_workbench.system_message WHERE event_code = 'deal_bill_due' AND read_at IS NULL",
      )
    ).rows.length,
    0,
  );
  await assert.rejects(
    buyer.call("commissionCheckout", { dealId: first.id, version: second.version }),
  );
  assert.equal((await db.query("SELECT soulmate_web.billing_reminders() n")).rows[0].n, 0);
  const corrected = await report(buyer, target, 500, dispute.version);
  const reissued = await vote(seller, corrected);
  assert.equal(reissued.myDueCents, 500000);
  assert.ok(Date.parse(reissued.dueAt) > Date.parse(confirmed.dueAt));
  assert.equal(await count("deal_bill_issued"), 4);
  assert.equal(
    (await db.query("SELECT * FROM soulmate_web.deal_bill WHERE status='superseded'")).rows.length,
    2,
  );
});

test("V25: concurrent checkout, amount and owner checks, late receipt, refund and supplement", async (t) => {
  const { db, rpc, buyer, seller, open } = await setup(t);
  const target = await open();
  const deal = await vote(seller, await report(buyer, target));
  const checkout = () =>
    buyer.call("commissionCheckout", { dealId: deal.id, version: deal.version });
  const [first, replay] = await Promise.all([checkout(), checkout()]);
  assert.equal(replay.orderId, first.orderId);
  assert.equal(first.amountCents, 500000);
  assert.equal(first.deal.myPaymentStatus, "pending");
  assert.equal(first.deal.myDueCents, 0);
  const verify = { orderId: first.orderId, sandboxConfirm: true };
  await assert.rejects(seller.call("commissionVerify", verify), /订单不存在/);
  await assert.rejects(
    rpc(buyer.owner, "billing", {
      action: "commissionSettle",
      provider: "local_sandbox",
      merchant: "local-sandbox",
      appId: "local-sandbox",
      orderId: first.orderId,
      receipt: "incorrect",
      cents: 499999,
    }),
    /金额/,
  );
  await vote(seller, deal, "dispute");
  const next = await report(buyer, target, 480, deal.version);
  assert.equal((await vote(seller, next)).myDueCents, 480000);
  assert.equal((await buyer.call("status")).bills[0].myPaymentStatus, "pending");
  await assert.rejects(
    buyer.call("commissionCheckout", { dealId: next.id, version: next.version }),
  );
  const result = await buyer.call("commissionVerify", verify);
  assert.equal(result.deal.myRefundCents, 20000);
  assert.equal(result.deal.myPaymentStatus, "refund_review");
  assert.equal((await buyer.call("commissionVerify", verify)).deal.myDueCents, 0);
  assert.equal((await db.query("SELECT * FROM soulmate_web.billing_adjustment")).rows.length, 1);
  await vote(buyer, next, "dispute");
  const higher = await report(seller, target, 510, next.version);
  const supplemented = await vote(buyer, higher);
  assert.equal(supplemented.myDueCents, 10000);
  const balance = await buyer.call("commissionCheckout", {
    dealId: higher.id,
    version: higher.version,
  });
  assert.equal(balance.amountCents, 10000);
  const settled = await buyer.call("commissionVerify", {
    orderId: balance.orderId,
    sandboxConfirm: true,
  });
  assert.equal(settled.deal.myPaymentStatus, "paid");
  assert.deepEqual(
    (
      await db.query(
        "SELECT amount_cents FROM soulmate_web.commission_order WHERE status='paid' ORDER BY version",
      )
    ).rows.map((r) => Number(r.amount_cents)),
    [500000, 10000],
  );
  const cancelled = await vote(seller, higher, "no_deal");
  assert.equal(cancelled.status, "disputed");
  assert.equal((await vote(buyer, cancelled, "no_deal")).status, "no_deal");
  assert.equal(
    (
      await db.query(
        "SELECT * FROM soulmate_web.billing_adjustment WHERE kind='cancel_refund_review'",
      )
    ).rows.length,
    2,
  );
});

test("one connection can verify a subscription, a free deal and a paid commission in sequence", async (t) => {
  const { buyer, seller, open } = await setup(t);
  await subscribe(buyer);
  await subscribe(seller);
  assert.equal(
    (await vote(seller, await report(buyer, await open(sub, sub)))).status,
    "confirmed_free",
  );
  const d = await vote(seller, await report(buyer, await open()));
  for (const party of [buyer, seller]) {
    const { orderId } = await party.call("commissionCheckout", {
      dealId: d.id,
      version: d.version,
    });
    const receipt = await party.call("commissionVerify", { orderId, sandboxConfirm: true });
    assert.equal(receipt.deal.myPaymentStatus, "paid");
  }
  assert.equal((await buyer.call("status")).bills.find((item) => item.id === d.id).status, "paid");
  await subscribe(buyer);
});

test("V18: a direct case converted to a broker group keeps the lock and a single deal", async (t) => {
  const { db, rpc, buyer, seller, party, demand, open } = await setup(t);
  const broker = await party("broker");
  await db.query(
    "INSERT INTO anjia_workbench.broker(account_id,name,city,organization,status,verification_ref) VALUES($1,'样例经纪','上海','样例机构','approved','sample')",
    [broker.actor],
  );
  await subscribe(buyer);
  const direct = await open(sub, fee);
  const {
    rows: [{ listing_id: listing, case_id: caseId }],
  } = await db.query("SELECT listing_id,case_id FROM soulmate_web.billing_matter");
  await db.exec("UPDATE soulmate_web.account_subscription SET expires_at=now()-interval '1 day'");
  await rpc(seller.owner, "sellerMarket", {
    assistantId: seller.bot,
    action: "visibility",
    listing,
    revision: 1,
    brokerVisible: true,
    consentVersion: 0,
  });
  await rpc(buyer.owner, "business", {
    assistantId: buyer.bot,
    channel: "business",
    action: "confirm",
    label: "共享需求",
    input: {
      demand,
      revision: 1,
      city: "上海",
      audience: "approved_city_brokers",
      _fingerprint: "transfer-share",
    },
  });
  for (const [person, source] of [
    [buyer, demand],
    [seller, listing],
  ]) {
    await rpc(person.owner, "mandates", {
      assistantId: person.bot,
      action: "recommendations",
      source,
      revision: 1,
      recommendationVersion: 1,
      enabled: true,
      agreed: true,
    });
  }
  const { match } = await rpc(broker.owner, "brokerMatch", {
    assistantId: broker.bot,
    action: "invite",
    listingId: listing,
    demandId: demand,
    listingRevision: 1,
    demandRevision: 1,
  });
  const group = { targetKind: "broker_match", targetId: match.id };
  assert.equal((await buyer.call("acceptIntent", group)).card.reusedPlan, true);
  await seller.call("acceptIntent", group);
  await assert.rejects(choose(buyer, group, fee), /沿用/);
  await choose(buyer, group, sub);
  assert.equal((await choose(seller, group, fee)).caseId, caseId);
  await assert.rejects(report(broker, group), /买卖双方/);
  const deal = await report(seller, direct);
  await assert.rejects(report(buyer, group), /版本/);
  const confirmed = await vote(buyer, deal);
  assert.equal(confirmed.myCommissionCents, 0);
  const { matches } = await rpc(seller.owner, "brokerMatch", {
    action: "overview",
    assistantId: seller.bot,
  });
  assert.equal(matches[0].deal.id, deal.id);
  assert.equal(matches[0].deal.myCommissionCents, 500000);
  assert.equal((await db.query("SELECT * FROM soulmate_web.billing_matter")).rows.length, 1);
  assert.equal((await db.query("SELECT * FROM soulmate_web.deal_bill")).rows.length, 1);
});

async function reviewer(db, rpc, group = "fee") {
  const owner = `reviewer-${group}`;
  const service = createService({ rpc });
  await rpc(owner, "bootstrap");
  if (group === "live") {
    await db.query("INSERT INTO anjia.operator(account_id) VALUES(soulmate_web.principal($1))", [
      owner,
    ]);
  } else {
    await db.query(
      "INSERT INTO soulmate_web.review_member(owner_id,seat,group_key) VALUES($1,'ops',$2)",
      [owner, group],
    );
  }
  const home = () => service.dispatch(owner, { op: "opsHome", input: {} });
  const decide = (action, item, decision, reason, requestId = crypto.randomUUID(), actor = owner) =>
    service.dispatch(actor, {
      op: "opsOperation",
      requestId,
      input: {
        action,
        input: { reviewId: item.reviewId, version: item.version, decision, reason },
      },
    });
  return { owner, home, decide };
}

const identityAction = "resolveBillingIdentity";
const overlapAction = "resolveSubscriptionOverlap";

test("V18: same building and different units remain separate, co-owner evidence cannot merge parties", async (t) => {
  const { db, rpc, buyer, seller, request, party } = await setup(t);
  const ops = await reviewer(db, rpc);
  const original = await request(seller, "unit-a");
  await seller.call("acceptIntent", original);
  await choose(buyer, original, fee);
  await choose(seller, original, fee);
  const neighbor = await request(seller, "unit-b");
  assert.equal((await seller.call("acceptIntent", neighbor)).card.identityReview, false);
  await choose(buyer, neighbor, fee);
  assert.equal((await choose(seller, neighbor, fee)).opened, true);
  assert.equal((await ops.home()).billingIdentityReviews.length, 0);
  const coOwner = await party("seller", "co-owner");
  const candidate = await request(coOwner, "unit-a");
  const accepted = await coOwner.call("acceptIntent", candidate);
  assert.equal(accepted.card.identityReview, true);
  await assert.rejects(choose(buyer, candidate, fee), /核对/);
  const [review] = (await ops.home()).billingIdentityReviews;
  assert.equal(review.sameParties, false);
  await assert.rejects(ops.decide(identityAction, review, "same", "同一凭据"), /当事人不同/);
  await ops.decide(identityAction, review, "different", "不同发布权人，已核实独立交易");
  await choose(buyer, candidate, fee);
  const opened = await choose(coOwner, candidate, fee);
  assert.equal(opened.opened, true);
  assert.equal((await db.query("SELECT * FROM soulmate_web.billing_matter")).rows.length, 3);
  assert.equal((await db.query("SELECT * FROM soulmate_web.deal_bill")).rows.length, 0);
});

test("V18: relisting review is authorized, versioned, reversible before opening and cannot duplicate bills", async (t) => {
  const { db, rpc, buyer, seller, request } = await setup(t);
  const ops = await reviewer(db, rpc);
  const outside = await reviewer(db, rpc, "other");
  const original = await request(seller, "private-rights");
  await seller.call("acceptIntent", original);
  await choose(buyer, original, fee);
  await choose(seller, original, fee);
  const originalDeal = await vote(seller, await report(buyer, original));
  const candidate = await request(seller, "private-rights");
  const accepted = await seller.call("acceptIntent", candidate);
  assert.equal(accepted.card.identityReview, true);
  assert.ok(!JSON.stringify(accepted).includes("private-rights"));
  await assert.rejects(choose(buyer, candidate, fee), /核对/);
  await assert.rejects(report(buyer, candidate), /已开通/);
  const reviews = (await ops.home()).billingIdentityReviews;
  assert.equal(reviews.length, 1);
  const [r] = reviews;
  assert.equal(r.targetId, candidate.targetId);
  assert.ok(!JSON.stringify(reviews).includes("private-rights"));
  assert.equal((await outside.home()).billingIdentityReviews.length, 0);
  await assert.rejects(outside.decide(identityAction, r, "same", "越权尝试"), /本环境/);
  await assert.rejects(
    ops.decide(identityAction, r, "same", "越权尝试", undefined, buyer.owner),
    /仅运营/,
  );
  await assert.rejects(ops.decide(identityAction, r, "same", "  "), /核对依据/);
  await assert.rejects(
    rpc(ops.owner, "opsOperation", {
      action: identityAction,
      input: {
        reviewId: r.reviewId,
        version: r.version,
        decision: "same",
        reason: "越权",
        dealPriceWan: 500,
      },
    }),
    /复核事项/,
  );
  const pending = await ops.decide(identityAction, r, "needs_evidence", "请补充发布权依据");
  await assert.rejects(choose(seller, candidate, fee), /核对/);
  await assert.rejects(ops.decide(identityAction, r, "different", "旧版本"), /版本/);
  const correction = await ops.decide(identityAction, pending, "different", "初核为独立事项");
  const key = crypto.randomUUID();
  const confirm = () =>
    ops.decide(identityAction, correction, "same", "补充依据证明是原事项重发", key);
  const [first, replay] = await Promise.all([confirm(), confirm()]);
  assert.deepEqual(replay, first);
  await assert.rejects(
    ops.decide(identityAction, correction, "different", "篡改请求", key),
    /请求编号/,
  );
  assert.equal((await db.query("SELECT * FROM soulmate_web.billing_review_event")).rows.length, 3);
  assert.equal(
    (await db.query("SELECT FROM soulmate_web.direct_connect WHERE status='open'")).rows.length,
    1,
  );
  await assert.rejects(choose(seller, candidate, sub), /沿用/);
  assert.equal((await choose(buyer, candidate, fee)).card.reusedPlan, true);
  const reopened = await choose(seller, candidate, fee);
  assert.equal(reopened.opened, true);
  assert.equal(reopened.card.deal.id, originalDeal.id);
  assert.equal(reopened.card.deal.myCommissionCents, 500000);
  await assert.rejects(ops.decide(identityAction, first, "different", "不得事后改账"), /尚未开通/);
  await assert.rejects(report(buyer, candidate), /版本/);
  assert.equal((await db.query("SELECT * FROM soulmate_web.billing_matter")).rows.length, 1);
  assert.equal((await db.query("SELECT * FROM soulmate_web.deal_commission")).rows.length, 1);
  assert.equal((await db.query("SELECT * FROM soulmate_web.deal_bill")).rows.length, 2);
});

test("V18: verified resale after a prior transaction needs fresh choices and its own bill", async (t) => {
  const { db, rpc, buyer, seller, request } = await setup(t);
  const ops = await reviewer(db, rpc);
  await subscribe(buyer);
  await subscribe(seller);
  const original = await request(seller, "unit-resale");
  await seller.call("acceptIntent", original);
  await choose(buyer, original, sub);
  const prior = await choose(seller, original, sub);
  const oldDeal = await vote(seller, await report(buyer, original));
  assert.equal(oldDeal.status, "confirmed_free");
  await db.query("UPDATE anjia_workbench.listing SET status='withdrawn' WHERE id=$1", [
    oldDeal.listingId,
  ]);
  const resale = await request(seller, "unit-resale");
  assert.equal((await seller.call("acceptIntent", resale)).card.identityReview, true);
  const [review] = (await ops.home()).billingIdentityReviews;
  await ops.decide(identityAction, review, "different", "原交易已结束，重新核实本次出售权与时间");
  const first = await choose(buyer, resale, fee);
  assert.equal(first.card.reusedPlan, false);
  assert.equal(first.opened, false);
  const next = await choose(seller, resale, fee);
  assert.notEqual(next.caseId, prior.caseId);
  const newDeal = await vote(buyer, await report(seller, resale, 480));
  assert.notEqual(newDeal.id, oldDeal.id);
  assert.equal(newDeal.myCommissionCents, 480000);
  const bills = await db.query(
    "SELECT deal_id,side,amount_cents::int FROM soulmate_web.deal_bill ORDER BY side",
  );
  assert.deepEqual(bills.rows, [
    { deal_id: newDeal.id, side: "buyer", amount_cents: 480000 },
    { deal_id: newDeal.id, side: "seller", amount_cents: 480000 },
  ]);
  assert.equal(
    (await buyer.call("status")).bills.find((d) => d.id === oldDeal.id).status,
    "confirmed_free",
  );
});

test("D29: authenticated old subscription webhook settles once without implicitly consenting", async (t) => {
  const { db, rpc } = await setup(t);
  const wx = makeWxEnv();
  const appId = wx.env.ANJIA_WXPAY_APP_ID;
  const merchant = wx.env.ANJIA_WXPAY_MCH_ID;
  const openid = "fixture_legacy_buyer";
  const owner = wechatPay.ownerFromOpenId(appId, openid);
  await rpc(owner, "bootstrap");
  const bot = (await rpc(owner, "createAssistant", { role: "buyer" })).assistant.id;
  const other = (await rpc(owner, "createAssistant", { role: "seller" })).assistant.id;
  const orderId = crypto.randomUUID();
  await db.query(
    `INSERT INTO soulmate_web.subscription_order(id,room,owner_id,assistant_id,role,amount_cents,
       merchant_id,app_id,non_refundable_ack,target_kind,target_id)
      VALUES($1,'live',$2,$3,'buyer',9900,$4,$5,true,'direct_connect',gen_random_uuid())`,
    [orderId, owner, bot, merchant, appId],
  );
  const hook = (amount, payer = openid) => {
    const event = wx.encryptNotification({
      appid: appId,
      mchid: merchant,
      trade_state: "SUCCESS",
      trade_type: "JSAPI",
      transaction_id: "test-legacy-receipt",
      out_trade_no: orderId.replaceAll("-", ""),
      amount: { currency: "CNY", total: amount },
      payer: { openid: payer },
    });
    return wechatPay.handleWebhook(
      { httpMethod: "POST", body: event.raw, headers: event.headers },
      rpc,
      wx.env,
    );
  };
  assert.equal((await hook(3000)).statusCode, 400);
  assert.equal((await hook(9900, "different_payer")).statusCode, 400);
  assert.equal((await hook(9900)).statusCode, 204);
  assert.equal((await hook(9900)).statusCode, 204);
  const state = await rpc(owner, "billing", { assistantId: other, action: "status" });
  assert.equal(state.subscription.daysLeft, 30);
  const verified = await wechatPay.verifySubscriptionOrder({ owner, rpc, env: wx.env, orderId });
  assert.equal(verified.paid, true);
  assert.equal(verified.opened, false);
  assert.equal((await db.query("SELECT * FROM soulmate_web.billing_matter")).rows.length, 0);
});

test("V24: payment review restarts only the affected bill and overdue notices stop", async (t) => {
  const { db, rpc, buyer, seller, open } = await setup(t);
  const d = await vote(seller, await report(buyer, await open()));
  await vote(buyer, d, "payment_dispute");
  await db.query("SELECT soulmate_web.billing_resume($1,1,'buyer',gen_random_uuid())", [d.id]);
  const restored = (await buyer.call("status")).bills[0];
  assert.equal(restored.myPaymentStatus, "unpaid");
  assert.equal(Date.parse(restored.dueAt) - Date.parse(restored.availableAt), 7 * 86400000);
  assert.equal((await seller.call("status")).bills[0].dueAt, d.dueAt);
  await db.exec(
    "UPDATE soulmate_web.deal_bill SET due_at=now()-interval '1 hour' WHERE side='seller'",
  );
  await db.exec(
    "UPDATE soulmate_web.deal_bill SET due_at=now()+interval '2 hours' WHERE side='buyer'",
  );
  for (const p of [seller, buyer]) {
    const inbox = await rpc(p.owner, "systemMessages");
    assert.equal(
      inbox.items.filter((item) => item.event_code === "deal_bill_due").length,
      Number(p === buyer),
    );
  }
  assert.equal((await db.query("SELECT soulmate_web.billing_reminders() n")).rows[0].n, 0);
});

test("V15: an opening failure rolls the last consent, lock and journey back together", async (t) => {
  const { db, buyer, seller, request } = await setup(t);
  const target = await request();
  await seller.call("acceptIntent", target);
  await choose(buyer, target, fee);
  await db.exec(`CREATE FUNCTION fail_open() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'fixture-open-failed'; END $$;
    CREATE TRIGGER fail_open BEFORE INSERT ON soulmate_web.billing_matter
    FOR EACH ROW EXECUTE FUNCTION fail_open()`);
  await assert.rejects(choose(seller, target, fee), /fixture-open-failed/);
  const {
    rows: [after],
  } = await db.query("SELECT * FROM soulmate_web.direct_connect WHERE id=$1", [target.targetId]);
  assert.equal(after.status, "pending");
  assert.equal(after.case_id, null);
  assert.equal(after.seller_billing_mode, null);
  assert.equal(after.buyer_billing_mode, fee);
  assert.equal((await db.query("SELECT * FROM anjia_workbench.journey")).rows.length, 0);
  assert.equal((await db.query("SELECT * FROM soulmate_web.billing_matter")).rows.length, 0);
});

test("V31: preview, migrate twice, verify each overlapping receipt and preserve the original ledger", async (t) => {
  const owner = "legacy-role-holder";
  const oldOrders = async (db) =>
    (await db.query("SELECT * FROM soulmate_web.subscription_order ORDER BY id")).rows;
  const oldRoles = async (db) =>
    (await db.query("SELECT * FROM soulmate_web.role_subscription ORDER BY room,role")).rows;
  let beforeOrders;
  let beforeRoles;
  const { db, rpc } = await database({
    async beforeMigration(connection, name) {
      if (!name.startsWith("046_")) return;
      await connection.exec(`
        INSERT INTO soulmate_web.account(owner_id) VALUES('legacy-role-holder');
        INSERT INTO soulmate_web.assistant(owner_id,role,name)
         VALUES('legacy-role-holder','buyer','样例买家'),('legacy-role-holder','seller','样例卖家');
        INSERT INTO soulmate_web.subscription_order(id,room,owner_id,assistant_id,role,amount_cents,
          duration_days,non_refundable_ack,provider,status,paid_at,receipt_ref)
         SELECT gen_random_uuid(),'live',owner_id,id,role,9900,30,true,'wechat_jsapi','paid',
          now()-CASE role WHEN 'buyer' THEN interval '15 days' ELSE interval '5 days' END,
          'fixture-private-receipt-'||role FROM soulmate_web.assistant;
        INSERT INTO soulmate_web.role_subscription(room,owner_id,role,started_at,expires_at,last_order_id)
         SELECT room,owner_id,role,paid_at,paid_at+interval '30 days',id FROM soulmate_web.subscription_order;
        INSERT INTO soulmate_web.subscription_order(id,room,owner_id,assistant_id,role,amount_cents,status)
         SELECT gen_random_uuid(),'live',owner_id,id,role,9900,'pending' FROM soulmate_web.assistant WHERE role='buyer';
        INSERT INTO soulmate_web.role_subscription(room,owner_id,role,started_at,expires_at)
         VALUES ('review:archive','legacy-role-holder','buyer',now()-interval '50 days',now()-interval '20 days'),
                ('review:archive','legacy-role-holder','seller',now()-interval '20 days',now()+interval '10 days');
      `);
      beforeOrders = await oldOrders(connection);
      beforeRoles = await oldRoles(connection);
    },
  });
  t.after(() => db.close());
  const service = createService({ rpc });
  const ops = await reviewer(db, rpc, "live");
  const foreign = await reviewer(db, rpc, "archive");
  const paid = beforeOrders.filter((order) => order.status === "paid");
  const latest = beforeRoles.find((row) => row.room === "live" && row.role === "seller");
  const status = (order) =>
    service.dispatch(owner, {
      op: "billing",
      input: { assistantId: order.assistant_id, action: "status" },
    });
  const batch = crypto.randomUUID();
  const backfill = async (apply, id = batch) =>
    (
      await db.query("SELECT soulmate_web.billing_backfill_subscriptions($1,$2) AS summary", [
        id,
        apply,
      ])
    ).rows[0].summary;
  const ceiling = async () =>
    (await db.query("SELECT * FROM soulmate_web.account_subscription ORDER BY room")).rows;

  assert.deepEqual(await backfill(false), {
    wouldChange: 2,
    applied: 0,
    reviewsAdded: 0,
    overlapItems: 2,
  });
  assert.deepEqual(await ceiling(), []);
  const preflight = (await ops.home()).subscriptionOverlapReviews;
  assert.equal(preflight.length, 2);
  assert.ok(preflight[0].groupId);
  assert.equal(preflight[0].groupId, preflight[1].groupId);
  assert.equal((await status(paid[0])).subscription.overlapReview, true);
  assert.deepEqual(await backfill(true), {
    wouldChange: 2,
    applied: 2,
    reviewsAdded: 0,
    overlapItems: 2,
  });
  const migrated = await ceiling();
  const live = migrated.find((entry) => entry.room === "live");
  assert.equal(live.last_order_id, latest.last_order_id);
  assert.equal(live.expires_at.getTime(), latest.expires_at.getTime());
  for (const order of paid) {
    const result = await status(order);
    assert.equal(result.subscription.daysLeft, 25);
    assert.equal(Date.parse(result.subscription.expiresAt), latest.expires_at.getTime());
    assert.equal(result.subscriptionFeeCents, null);
    assert.equal(result.payMode, "unavailable");
    const legacy = await rpc(owner, "billing", { action: "subscribeLookup", orderId: order.id });
    assert.equal(legacy.amountCents, 9900);
    assert.equal(legacy.status, "paid");
  }
  const repeated = { wouldChange: 0, applied: 0, reviewsAdded: 0, overlapItems: 2 };
  assert.deepEqual(await backfill(true), repeated);
  assert.deepEqual(await ceiling(), migrated);
  const audit = (await db.query("SELECT * FROM soulmate_web.billing_subscription_migration")).rows;
  assert.equal(audit.length, 2);
  assert.ok(
    audit.every((r) => r.rule === "D28" && r.batch_id === batch && r.before_expiry === null),
  );

  const reviews = (await ops.home()).subscriptionOverlapReviews;
  assert.deepEqual(reviews, preflight);
  assert.deepEqual(reviews.map((r) => r.orderId).sort(), paid.map((o) => o.id).sort());
  assert.ok(reviews.every((r) => r.amountCents === 9900 && r.outcome === "review"));
  assert.ok(!JSON.stringify(reviews).includes("fixture-private-receipt"));
  assert.equal((await foreign.home()).subscriptionOverlapReviews.length, 0);
  await assert.rejects(foreign.decide(overlapAction, reviews[0], "verified", "跨环境"), /未找到/);
  await assert.rejects(
    ops.decide(overlapAction, reviews[0], "verified", "自行核账", undefined, owner),
    /仅运营/,
  );
  await db.query("INSERT INTO anjia.operator(account_id) VALUES(soulmate_web.principal($1))", [
    owner,
  ]);
  const ownQueue = await service.dispatch(owner, { op: "opsHome", input: {} });
  assert.deepEqual(ownQueue.subscriptionOverlapReviews, []);
  await assert.rejects(
    ops.decide(overlapAction, reviews[0], "verified", "运营自行核账", undefined, owner),
    /未找到可核对/,
  );
  await assert.rejects(ops.decide(overlapAction, reviews[0], "refund", "不能直接退款"), /复核事项/);
  const replayKey = crypto.randomUUID();
  const verify = () =>
    ops.decide(overlapAction, reviews[0], "verified", "已核对第一笔回执", replayKey);
  assert.deepEqual(await verify(), await verify());
  assert.equal((await status(paid[0])).subscription.overlapReview, true);
  const check = await ops.decide(overlapAction, reviews[1], "needs_evidence", "需核对原始协议");
  await assert.rejects(ops.decide(overlapAction, reviews[1], "verified", "旧版不能通过"), /版本/);
  const duplicate = await ops.decide(overlapAction, check, "duplicate", "重叠实付需财务核对");
  assert.equal((await status(paid[1])).subscription.overlapReview, true);
  assert.deepEqual(await backfill(true, crypto.randomUUID()), repeated);
  assert.equal(
    (await ops.home()).subscriptionOverlapReviews.find((r) => r.reviewId === duplicate.reviewId)
      .outcome,
    "duplicate",
  );
  await ops.decide(overlapAction, duplicate, "verified", "补充材料核验完成，保留原权益");
  assert.equal((await status(paid[0])).subscription.overlapReview, false);
  assert.equal((await db.query("SELECT * FROM soulmate_web.billing_review_event")).rows.length, 4);
  assert.deepEqual(await ceiling(), migrated);
  assert.deepEqual(await oldRoles(db), beforeRoles);
  assert.deepEqual(await oldOrders(db), beforeOrders);
  await db.exec(
    "UPDATE soulmate_web.account_subscription SET expires_at=expires_at+interval '30 days' WHERE room='live'",
  );
  assert.deepEqual(await backfill(true), repeated);
  assert.equal((await status(paid[0])).subscription.daysLeft, 55);
  assert.equal((await db.query("SELECT * FROM soulmate_web.deal_bill")).rows.length, 0);
  assert.equal(
    (
      await db.query(`SELECT has_function_privilege('service_role',
    'soulmate_web.billing_backfill_subscriptions(uuid,boolean)','EXECUTE') AS allowed`)
    ).rows[0].allowed,
    false,
  );
});
