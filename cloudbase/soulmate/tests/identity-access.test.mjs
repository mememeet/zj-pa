import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { database } from "./fixture.mjs";

const require = createRequire(import.meta.url);
const { createService } = require("../functions/soulmate/service.js");
const { createBrokerVerifier } = require("../functions/soulmate/broker-verification.js");
const { brokerCity } = require("../functions/soulmate/identity.js");

const agreement = { version: "v3", agreed: true };
const action = (assistantId, channel, action, input = {}) => ({
  assistantId,
  channel,
  action,
  input,
});

test("C01 and D03–05: earlier chats, tools and proposals cannot evade an account's current consent or real-name review", async (t) => {
  const { db, rpc } = await database({ identity: "fresh" });
  t.after(() => db.close());
  const owner = "identity-personal";
  const service = createService({ rpc });
  const buyer = (await rpc(owner, "createAssistant", { role: "buyer" })).assistant.id;
  const seller = (await rpc(owner, "createAssistant", { role: "seller" })).assistant.id;
  const search = action(buyer, "business", "listings", { city: "南京" });
  const publish = action(seller, "business", "publish", {
    city: "北京",
    area: "海淀",
    title: "测试房源",
    rooms: "两居",
    price: 480,
    facts: "测试",
    identity_confirmed: true,
    verified: true,
    realName: "verified",
  });
  await rpc(owner, "draft", { assistantId: buyer, text: "南京两房" });
  await db.query(
    `UPDATE anjia.account_credit SET charter_version='v2',charter_accepted_at=now()
    WHERE account_id=soulmate_web.principal($1)`,
    [owner],
  );
  for (const [op, input] of [
    ["businessRead", search],
    ["businessRead", action(buyer, "catalog", "catalogSearch", { city: "上海" })],
    ["discoverySearch", { city: "上海" }],
    ["send", { assistantId: buyer, text: "南京两房" }],
    ["jobListings", { assistantId: buyer }],
    ["stepStart", { name: "find_properties" }],
    ["overviewApply", { decision: { kind: "route", assistantId: buyer } }],
  ]) {
    const result = await db.query("SELECT soulmate_web.identity_requirement($1,$2,$3) AS gate", [
      owner,
      op,
      JSON.stringify(input),
    ]);
    assert.equal(result.rows[0].gate, null);
  }
  await rpc(owner, "businessRead", search);
  for (const [op, input] of [
    ["submitPropertyInquiry", { assistantId: buyer, agreed: true, title: "示例", itemKey: "demo" }],
    ["directConnect", { assistantId: buyer, action: "replyMeetup" }],
    ["billing", { assistantId: buyer, action: "confirmDeal", decision: "confirm" }],
    ["creditFeedback", { kind: "fulfillment" }],
    ["communityVote", { kind: "approve" }],
    ["business", action(buyer, "journey", "termsConfirm")],
    ["commitProposal", { business: publish }],
  ])
    await assert.rejects(rpc(owner, op, input), /公约/);
  await assert.rejects(rpc(owner, "acceptCharter", { ...agreement, agreed: false }), /公约/);
  await assert.rejects(rpc(owner, "acceptCharter", { ...agreement, version: "v1" }), /公约/);
  await assert.rejects(rpc(owner, "acceptCharter", { ...agreement, version: "v2" }), /公约/);
  const accepted = await service.dispatch(owner, { op: "acceptCharter", input: { ...agreement } });
  const again = await rpc(owner, "acceptCharter", agreement);
  assert.equal(again.credit.charter_accepted_at, accepted.credit.charter_accepted_at);
  assert.equal((await rpc(owner, "state", { assistantId: buyer })).assistant.draft, "南京两房");
  await rpc(owner, "businessRead", search);
  assert.equal((await rpc(owner, "identityStatus")).realName, "unverified");
  for (const [op, input] of [
    ["business", action(buyer, "business", "confirm")],
    ["business", action(buyer, "journey", "delegate")],
    ["mandates", { assistantId: buyer, action: "grant" }],
    ["directConnect", { assistantId: buyer, action: "requestFromBuyer" }],
    ["billing", { assistantId: seller, action: "acceptIntent" }],
    ["billing", { assistantId: buyer, action: "consentWithPlan" }],
    ["space", { action: "connect" }],
  ])
    await assert.rejects(rpc(owner, op, input), /实名/);

  await assert.rejects(
    service.dispatch(owner, {
      op: "requestIdentityReview",
      input: { actor: randomUUID(), verified: true },
    }),
    /本人/,
  );
  await assert.rejects(rpc(owner, "requestIdentityReview", { status: "verified" }), /本人/);
  const ask = () => service.dispatch(owner, { op: "requestIdentityReview" });
  assert.equal((await ask()).realName, "pending");
  assert.equal((await ask()).presence, "unverified");
  const pending = async () =>
    (await db.query("SELECT id FROM soulmate_web.identity_review WHERE status='pending'")).rows;
  assert.equal((await pending()).length, 1);
  const decide = async (review, status) =>
    db.query(
      "SELECT soulmate_web.resolve_identity_review('anjia',$1,$2,$3,now()+interval '1 day')",
      [review, randomUUID(), status],
    );
  const first = (await pending())[0].id;
  await decide(first, "failed");
  assert.equal((await rpc(owner, "identityStatus")).realName, "failed");
  await assert.rejects(
    rpc(owner, "directConnect", { assistantId: buyer, action: "requestFromBuyer" }),
    /实名/,
  );
  await ask();
  await assert.rejects(decide(first, "verified"), /已变化/);
  const second = (await pending())[0].id;
  await decide(second, "verified");
  const status = await rpc(owner, "identityStatus");
  assert.equal(status.realName, "verified");
  assert.equal(status.presence, "unverified");
  assert.equal((await db.query("SELECT count(*)::int n FROM anjia.listing")).rows[0].n, 0);
  const key = randomUUID();
  const confirmed = { ...publish, input: { ...publish.input, consent: true }, label: "发布房源" };
  const submit = () =>
    service.dispatch(owner, { op: "business", input: structuredClone(confirmed), requestId: key });
  const receipt = await submit();
  assert.equal((await submit()).result.id, receipt.result.id);
  assert.equal((await db.query("SELECT count(*)::int n FROM anjia.listing")).rows[0].n, 1);
  await decide(second, "revoked");
  await assert.rejects(
    rpc(owner, "directConnect", { assistantId: buyer, action: "requestFromBuyer" }),
    /实名/,
  );
  assert.equal((await rpc(owner, "identityStatus")).realName, "revoked");
  await ask();
  const third = (await pending())[0].id;
  await decide(third, "verified");
  await db.query(
    "UPDATE soulmate_web.identity_review SET decided_at=now()-interval '2 days', valid_until=now()-interval '1 day' WHERE id=$1",
    [third],
  );
  assert.equal((await rpc(owner, "identityStatus")).realName, "expired");
  await assert.rejects(
    rpc(owner, "directConnect", { assistantId: buyer, action: "requestFromBuyer" }),
    /实名/,
  );
  assert.equal((await ask()).realName, "pending");
  assert.equal((await rpc("identity-second", "identityStatus")).realName, "unverified");
  await db.query(
    "INSERT INTO soulmate_web.review_member(owner_id,seat,group_key) VALUES($1,'buyer','isolated')",
    [owner],
  );
  assert.equal((await rpc(owner, "identityStatus")).charterAccepted, false);
  const perms = (
    await db.query(`SELECT
    has_table_privilege('service_role','soulmate_web.identity_review','UPDATE') AS write,
    has_function_privilege('service_role','public.soulmate_web_call_before_identity_049(text,text,jsonb,uuid)','EXECUTE') AS bypass,
    has_function_privilege('authenticated','soulmate_web.resolve_identity_review(text,uuid,uuid,text,timestamptz)','EXECUTE') AS decide`)
  ).rows[0];
  assert.deepEqual(perms, { write: false, bypass: false, decide: false });
});

test("D06–09: suspension removes old authority, preserves appointments and personal workspaces", async (t) => {
  const owner = "identity-agent",
    client = "identity-client",
    ops = "identity-ops";
  const matchId = randomUUID();
  const { db, rpc } = await database({
    identity: "fresh",
    async beforeMigration(connection, name) {
      if (!name.startsWith("045_")) return;
      // An existing group from before the new grant and identity requirements.
      await connection.exec(`INSERT INTO soulmate_web.account(owner_id) VALUES
        ('identity-agent'),('identity-other-buyer'),('identity-other-seller');
        INSERT INTO soulmate_web.assistant(owner_id,role,name) VALUES
        ('identity-agent','broker','经纪服务'),('identity-other-buyer','buyer','买方'),
        ('identity-other-seller','seller','卖方');`);
      await connection.query(
        `INSERT INTO soulmate_web.broker_match(id,room,
        broker_bot,broker_id,broker_owner,buyer_bot,buyer_id,buyer_owner,seller_bot,seller_id,seller_owner,
        listing_id,listing_revision,consent_version,demand_id,demand_revision,city,status)
        SELECT $1,'live',b.id,soulmate_web.principal(b.owner_id),b.owner_id,
          c.id,soulmate_web.principal(c.owner_id),c.owner_id,s.id,soulmate_web.principal(s.owner_id),s.owner_id,
          gen_random_uuid(),1,1,gen_random_uuid(),1,'上海','open'
        FROM soulmate_web.assistant b,soulmate_web.assistant c,soulmate_web.assistant s
        WHERE b.owner_id='identity-agent' AND c.owner_id='identity-other-buyer' AND s.owner_id='identity-other-seller'`,
        [matchId],
      );
    },
  });
  t.after(() => db.close());
  const broker = (await rpc(owner, "createAssistant", { role: "broker" })).assistant.id;
  const personal = (await rpc(owner, "createAssistant", { role: "buyer" })).assistant.id;
  const seller = (await rpc(owner, "createAssistant", { role: "seller" })).assistant.id;
  const clientBot = (await rpc(client, "createAssistant", { role: "buyer" })).assistant.id;
  await rpc(ops, "bootstrap");
  await rpc(owner, "acceptCharter", agreement);
  const {
    rows: [{ actor, buyer, reviewer }],
  } = await db.query(
    "SELECT soulmate_web.principal($1) actor, soulmate_web.principal($2) buyer, soulmate_web.principal($3) reviewer",
    [owner, client, ops],
  );
  await db.query("INSERT INTO anjia.operator(account_id) VALUES($1)", [reviewer]);
  const service = createService({ rpc });
  const review = (decision) =>
    service.dispatch(ops, {
      op: "opsOperation",
      input: {
        action: "reviewBroker",
        input: { id: actor, decision, reason: "测试复核依据" },
      },
    });
  const sandbox = createService({
    rpc,
    brokerVerifier: createBrokerVerifier({ env: { BROKER_VERIFY_PROVIDER: "sandbox" } }),
  });
  await assert.rejects(
    sandbox.dispatch(owner, { op: "brokerVerifyStep", input: { step: "all" } }),
    /隔离/,
  );
  await db.query(
    `INSERT INTO anjia.broker(account_id,name,city,broker_type,cert_no,id_card_hash,covenant_version,
     agreed_at,verification_ref,materials,verification) VALUES($1,'示例','上海','individual','test-ref','test-hash',
     'broker-kyc-v2',now(),'test','{"id_card_front":{},"id_card_back":{},"qualification_cert":{}}',
     '{"provider":"sandbox","overall_status":"passed"}')`,
    [actor],
  );
  await assert.rejects(review("approved"), /模拟/);
  await db.query(
    `UPDATE anjia.broker SET verification='{"provider":"offline-test","overall_status":"passed"}'
    WHERE account_id=$1`,
    [actor],
  );
  await review("approved");
  assert.equal(brokerCity(" 上海市 "), "上海");
  assert.throws(() => brokerCity("上海、南京"), /一座/);
  const draft = (bot, source) =>
    service.dispatch(owner, {
      op: "business",
      input: {
        ...action(bot, "journey", "draftCreate", {
          data: { source, city: "南京", title: "示例", price: 480 },
        }),
        label: "保存房屋草稿",
      },
    });
  await assert.rejects(draft(broker, "broker"), /审核城市/);
  await draft(seller, "seller");
  const privateState = await rpc(owner, "state", { assistantId: personal });
  assert.equal(privateState.business.broker, undefined);
  assert.equal(
    (await rpc(owner, "businessRead", action(personal, "business", "home"))).result.broker,
    undefined,
  );
  const demand = randomUUID(),
    listing = randomUUID(),
    matter = randomUUID();
  await db.query("INSERT INTO anjia.demand(id,owner_id) VALUES($1,$2)", [demand, buyer]);
  await db.query(`INSERT INTO anjia.demand_version VALUES($1,1,'{"city":"上海"}',now())`, [demand]);
  await db.query("INSERT INTO soulmate_web.workspace_record VALUES($1,'demand',$2,$3)", [
    client,
    demand,
    clientBot,
  ]);
  await db.query(
    `INSERT INTO anjia.listing(id,seller_id,city,area,title,rooms,price_wan,publication_consent_at,status)
    VALUES($1,soulmate_web.principal('identity-owner'),'上海','浦东','示例','两房',480,now(),'published')`,
    [listing],
  );
  await db.query(
    `INSERT INTO anjia.journey(id,listing_id,demand_id,buyer_id,seller_id,demand_revision,listing_revision,data)
    VALUES($1,$2,$3,$4,soulmate_web.principal('identity-owner'),1,1,
      jsonb_build_object('appointment','{"status":"confirmed"}'::jsonb,
      'handling_buyer',jsonb_build_object('broker',$5::uuid,'status','accepted')))`,
    [matter, listing, demand, buyer, actor],
  );
  await db.query(
    `INSERT INTO anjia.journey_grant(case_id,side,client_id,broker_id,fields)
    VALUES($1,'buyer',$2,$3,'{"city":"上海"}')`,
    [matter, buyer, actor],
  );
  await db.query(
    `INSERT INTO soulmate_web.mandate(room,principal_bot,broker_bot,broker_id,client_no,kind,source_id,revision,consent_version,scope)
    VALUES('live',$1,$2,$3,1,'buyer',$4,1,0,'prepare')`,
    [clientBot, broker, actor, demand],
  );
  const work = async () =>
    (await rpc(owner, "mandates", { action: "list", assistantId: broker })).work;
  assert.equal((await work()).length, 1);
  assert.equal((await rpc(owner, "state", { assistantId: broker })).journeys.cases.length, 1);
  await db.query("UPDATE anjia.broker SET cert_valid_until='2020-01-01' WHERE account_id=$1", [
    actor,
  ]);
  await assert.rejects(work(), /暂停/);
  assert.equal(
    (await rpc(owner, "brokerMatch", { action: "overview", assistantId: broker })).approved,
    false,
  );
  assert.equal((await rpc(owner, "state", { assistantId: broker })).journeys.cases.length, 0);
  await db.query("UPDATE anjia.broker SET cert_valid_until='长期' WHERE account_id=$1", [actor]);
  await review("suspended");
  await assert.rejects(work(), /暂停/);
  const oldGroup = () =>
    rpc(owner, "brokerMatch", { action: "groupState", assistantId: broker, matchId });
  await assert.rejects(oldGroup(), /暂停/);
  const affected = (await rpc(ops, "opsBrokerDetail", { id: actor })).affectedClients;
  assert.equal(affected.find((item) => item.source === "mandate")?.clientNo, 1);
  assert.deepEqual(affected.map((item) => item.source).sort(), [
    "journey",
    "mandate",
    "match",
    "match",
  ]);
  const group = await db.query(
    "SELECT status, broker_access_ended_at IS NOT NULL AS ended FROM soulmate_web.broker_match WHERE id=$1",
    [matchId],
  );
  assert.deepEqual(group.rows[0], { status: "open", ended: true });
  const info = (
    await db.query(
      `SELECT j.data->'appointment' AS appointment,j.data ? 'handling_buyer' AS assigned,
    g.end_reason AS reason FROM anjia.journey j JOIN anjia.journey_grant g ON g.case_id=j.id WHERE j.id=$1`,
      [matter],
    )
  ).rows[0];
  assert.deepEqual(info, {
    appointment: { status: "confirmed" },
    assigned: false,
    reason: "broker_suspended",
  });
  const messages = await db.query(
    "SELECT body FROM anjia.system_message WHERE account_id=$1 AND event_code='broker_interrupted'",
    [buyer],
  );
  assert.equal(messages.rows.length, 1);
  assert.doesNotMatch(messages.rows[0].body, /测试复核依据/);
  await review("restored");
  await assert.rejects(oldGroup(), /授权已失效/);
  assert.equal((await work()).length, 0);
  assert.equal((await rpc(owner, "state", { assistantId: broker })).journeys.cases.length, 0);
});
