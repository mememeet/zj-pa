import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { database } from "./fixture.mjs";

const { createService } = createRequire(import.meta.url)("../functions/soulmate/service.js");
const time = (day) => `2099-02-0${day}T02:00:00.000Z`;

async function setup(t, review = true) {
  const { db, rpc } = await database();
  t.after(() => db.close());
  const { dispatch } = createService({ rpc });
  const schema = review ? "anjia_workbench" : "anjia";
  const owner = (role) => "guard-" + role;
  const bot = {},
    actor = {};
  for (const role of ["buyer", "seller", "broker", ...(review ? ["ops"] : [])]) {
    await rpc(owner(role), "bootstrap");
    if (review)
      await db.query(
        "INSERT INTO soulmate_web.review_member(owner_id,seat,group_key) VALUES ($1,$2,'guard')",
        [owner(role), role],
      );
    if (role === "ops") continue;
    bot[role] = (await rpc(owner(role), "createAssistant", { role })).assistant.id;
    actor[role] = (
      await db.query(`SELECT soulmate_web.${review ? "review_principal" : "principal"}($1) AS id`, [
        owner(role),
      ])
    ).rows[0].id;
  }
  const state = (role) => rpc(owner(role), "state", { assistantId: bot[role] });
  const current = async (role) => (await state(role)).journeys.cases[0];
  const write = async (role, action, input, requestId = randomUUID(), assistantId = bot[role]) =>
    (
      await dispatch(owner(role), {
        op: "business",
        requestId,
        input: {
          assistantId,
          channel: action === "create" ? "business" : "journey",
          action,
          input,
          label: action,
        },
      })
    ).result;
  const listing = randomUUID();
  await db.query(
    `INSERT INTO ${schema}.listing(id,seller_id,city,area,title,rooms,price_wan,publication_consent_at,status)
    VALUES ($1,$2,'上海','宝山','测试园','三居',420,now(),'published')`,
    [listing, actor.seller],
  );
  await db.query("INSERT INTO soulmate_web.workspace_record VALUES ($1,'listing',$2,$3)", [
    owner("seller"),
    listing,
    bot.seller,
  ]);
  await db.query(
    `INSERT INTO ${schema}.broker(account_id,city,name,status) VALUES ($1,'上海','测试经纪人','approved')`,
    [actor.broker],
  );
  const { demand } = await write("buyer", "create", { text: "上海宝山三房" });
  const open = {
    listing,
    listing_revision: 1,
    demand,
    demand_revision: 1,
    data: { consult_consent: true, question: "朝向如何？" },
  };
  const act = async (role, action, data = {}, c, requestId) => {
    c ??= await current(role);
    return write(role, action, { case: c.id, revision: c.revision, data }, requestId);
  };
  async function connect() {
    await write("buyer", "open", open);
    for (const side of ["buyer", "seller"]) {
      await act(side, "connectConfirm", { consent: true });
      await act(side, "payRequest");
      const c = await current(side);
      await dispatch(owner("ops"), {
        op: "reviewOperation",
        requestId: randomUUID(),
        input: {
          action: "testReceipt",
          input: {
            case: c.id,
            revision: c.revision,
            data: { side, status: "paid", reference: "OFFLINE" },
          },
        },
      });
    }
  }
  return { db, rpc, owner, bot, actor, open, write, state, current, act, connect };
}

test("direct consultations check listing, workspace and explicit consent and never bypass payment", async (t) => {
  const { db, rpc, owner, bot, open, write, current, act } = await setup(t, false);
  await assert.rejects(write("buyer", "open", { ...open, listing_revision: 2 }), /挂牌|版本/);
  await assert.rejects(
    write("buyer", "open", { ...open, data: { consult_consent: "true", question: "?" } }),
    /确认/,
  );
  await assert.rejects(write("buyer", "open", open, randomUUID(), bot.seller), /权限|助理/);
  const other = (await rpc(owner("buyer"), "createAssistant", { role: "buyer" })).assistant.id;
  await assert.rejects(write("buyer", "open", open, randomUUID(), other), /需求/);
  const c = await write("buyer", "open", open);
  assert.equal((await current("seller")).data.question, open.data.question);
  assert.equal((await write("buyer", "open", open)).id, c.id);
  assert.equal((await db.query("SELECT count(*)::int n FROM anjia.journey_task")).rows[0].n, 1);
  await act("seller", "humanAnswer", { text: "朝南" });
  assert.equal((await current("buyer")).messages[0].body, "朝南");
  await assert.rejects(act("seller", "book", { time: time(1) }), /会话/);
  await act("buyer", "connectConfirm", { consent: true });
  await assert.rejects(act("buyer", "payRequest"), /支付/);
  await assert.rejects(act("buyer", "visit", { text: "未预约" }), /会话|预约/);
});

test("direct proposals, counteroffers, cancellation and decline are versioned on the same case", async (t) => {
  const { act, current, connect, db } = await setup(t);
  await connect();
  const c = await current("seller"),
    id = randomUUID();
  const proposal = await act("seller", "book", { time: time(1) }, c, id);
  assert.equal((await act("seller", "book", { time: time(1) }, c, id)).revision, proposal.revision);
  assert.equal(proposal.data.appointment.seller_confirmed, true);
  await assert.rejects(act("seller", "bookingReply", { decision: "confirm" }), /确认/);
  await assert.rejects(act("buyer", "book", { time: time(2) }), /预约/);
  await assert.rejects(
    act("buyer", "bookingReply", { decision: "confirm", appointment_revision: 99 }),
    /更新/,
  );
  const confirmed = await act("buyer", "bookingReply", { decision: "confirm" });
  assert.equal(confirmed.data.appointment.status, "confirmed");
  const counter = await act("buyer", "bookingReply", { decision: "counter", time: time(2) });
  assert.equal(counter.data.appointment.seller_confirmed, false);
  await assert.rejects(act("seller", "bookingReply", { decision: "confirm" }, confirmed), /更新/);
  await act("seller", "bookingReply", {
    decision: "cancel",
    appointment_revision: counter.data.appointment.revision,
  });
  assert.equal((await current("buyer")).data.appointment.status, "declined");
  await assert.rejects(act("seller", "bookingReply", { decision: "confirm" }), /预约/);
  await act("buyer", "book", { time: time(3) });
  await act("buyer", "bookingReply", { decision: "cancel" });
  assert.equal((await current("seller")).data.appointment.status, "canceled");
  await act("seller", "book", { time: time(4) });
  await db.exec(
    "UPDATE anjia_workbench.journey SET data=jsonb_set(data,'{appointment,time}','\"2000-01-01T00:00:00Z\"')",
  );
  await assert.rejects(act("buyer", "bookingReply", { decision: "confirm" }), /时间/);
  await db.exec("UPDATE anjia_workbench.listing SET status='withdrawn'");
  await assert.rejects(
    act("buyer", "bookingReply", { decision: "counter", time: time(5) }),
    /失效/,
  );
  assert.equal(
    (await db.query("SELECT count(*)::int n FROM anjia_workbench.journey_payment")).rows[0].n,
    2,
  );
});

test("only the joint delegate may suggest, and both principals decide before sharing a confirmed visit", async (t) => {
  const { act, actor, current, connect, db, state, owner, bot, rpc } = await setup(t);
  await connect();
  const delegate = { broker: actor.broker, consent: true };
  await act("seller", "delegate", delegate);
  await act("seller", "jointConsent", { consent: true });
  await assert.rejects(act("broker", "book", { time: time(1) }), /授权|会话/);
  await act("buyer", "jointConsent", { consent: true });
  const before = await current("broker"),
    id = randomUUID();
  const proposed = await act(
    "broker",
    "book",
    { time: time(1), buyer_confirmed: true, side: "buyer" },
    before,
    id,
  );
  assert.equal(proposed.data.appointment.proposed_by, "broker");
  assert.equal(proposed.data.appointment.buyer_confirmed, false);
  assert.equal(proposed.data.buyer_fields, undefined);
  for (const decision of ["cancel", "confirm"])
    await assert.rejects(act("broker", "bookingReply", { decision }), /本人|买卖/);
  await act("seller", "bookingReply", { decision: "confirm" });
  assert.equal((await current("buyer")).data.appointment.status, "proposed");
  await act("buyer", "bookingReply", { decision: "confirm" });
  assert.equal((await current("broker")).data.appointment.status, "confirmed");
  await act("seller", "bookingReply", { decision: "counter", time: time(2) });
  await act("buyer", "bookingAccept", { accept: true });
  for (const role of ["buyer", "broker", "seller"]) {
    const a = (await current(role)).data.appointment;
    assert.equal(a.status, "confirmed");
    assert.equal(a.time, time(2));
  }
  const stale = await current("broker");
  const job = (await db.query("SELECT id FROM soulmate_web.agent_job WHERE kind='broker_handoff'"))
    .rows[0];
  for (const change of ["city='北京'", "status='suspended'"]) {
    await db.exec("UPDATE anjia_workbench.broker SET " + change);
    assert.equal(await current("broker"), undefined);
    assert.equal(
      (
        await rpc(owner("broker"), "jobClaim", {
          assistantId: bot.broker,
          jobId: job.id,
          attemptId: randomUUID(),
        })
      ).claimed,
      false,
    );
    await assert.rejects(act("broker", "message", { text: "越权" }, stale), /授权|会话/);
    await db.exec("UPDATE anjia_workbench.broker SET city='上海',status='approved'");
  }
  await act("seller", "revoke");
  assert.equal(await current("broker"), undefined);
  await assert.rejects(
    act("broker", "book", { time: time(1), buyer_confirmed: true, side: "buyer" }, before, id),
    /授权|失效/,
  );
  assert.ok(!JSON.stringify(await state("broker")).includes(time(1)));
  assert.equal((await current("buyer")).data.appointment.status, "confirmed");
  await act("seller", "delegate", delegate);
  assert.equal((await current("broker")).data.appointment, undefined);
  await db.exec("UPDATE anjia_workbench.listing SET status='withdrawn'");
  assert.equal(await current("broker"), undefined);
});

test("cached seller-side candidates use the buyer's approved room constraint and recheck withdrawal", async (t) => {
  const { db, owner, actor, act, connect, bot, rpc, open } = await setup(t);
  await db.query("UPDATE anjia_workbench.demand_version SET fields=$2 WHERE demand_id=$1", [
    open.demand,
    JSON.stringify({ city: "上海", rooms: "至少三房", preferences: "PRIVATE" }),
  ]);
  await connect();
  await rpc(owner("buyer"), "business", {
    assistantId: bot.buyer,
    channel: "business",
    action: "confirm",
    label: "共享找房需求",
    input: {
      demand: open.demand,
      revision: 1,
      city: "上海",
      audience: "approved_city_brokers",
      _fingerprint: "share",
    },
  });
  const opt = (enabled, recommendationVersion) =>
    rpc(owner("buyer"), "mandates", {
      assistantId: bot.buyer,
      action: "recommendations",
      agreed: true,
      source: open.demand,
      revision: 1,
      enabled,
      recommendationVersion,
    });
  await opt(true, 1);
  await act("seller", "delegate", { broker: actor.broker, consent: true });
  const [job] = (
    await db.query("SELECT id FROM soulmate_web.agent_job WHERE kind='broker_handoff'")
  ).rows;
  const scope = { assistantId: bot.broker, jobId: job.id, attemptId: randomUUID() };
  await rpc(owner("broker"), "jobClaim", scope);
  const candidates = async () =>
    (await rpc(owner("broker"), "jobContext", scope)).job.authorizedContext.candidates;
  assert.deepEqual((await candidates())[0].summary, { city: "上海", rooms: "至少三房" });
  await opt(false, 2);
  assert.deepEqual(await candidates(), []);
});

test("retracting joint consent invalidates the broker time, protects messages and preserves direct access", async (t) => {
  const { db, owner, actor, act, current, connect, write, bot, rpc } = await setup(t);
  await connect();
  await act("buyer", "delegate", { broker: actor.broker, consent: true });
  const job = (await db.query("SELECT id FROM soulmate_web.agent_job WHERE kind='broker_handoff'"))
    .rows[0];
  const scope = { assistantId: bot.broker, jobId: job.id, attemptId: randomUUID() };
  assert.equal((await rpc(owner("broker"), "jobClaim", scope)).claimed, true);
  const context = await rpc(owner("broker"), "jobContext", scope);
  assert.deepEqual(
    context.job.authorizedContext.candidates,
    [],
    "other listings need explicit visibility",
  );
  await act("buyer", "jointConsent", { consent: true });
  await act("seller", "jointConsent", { consent: true });
  await act("buyer", "message", { text: "看房前请确认" });
  const broker = await current("broker");
  assert.equal(broker.messages.at(-1).sender_role, "buyer");
  await act("broker", "book", { time: time(3) });
  const pending = await current("buyer");
  await act("seller", "jointConsent", { consent: false });
  assert.deepEqual((await current("broker")).messages, []);
  assert.equal((await current("broker")).data.appointment, undefined);
  await assert.rejects(act("buyer", "bookingReply", { decision: "confirm" }, pending), /更新/);
  await act("seller", "jointConsent", { consent: true });
  await assert.rejects(act("buyer", "bookingReply", { decision: "confirm" }), /失效/);
  await act("buyer", "book", { time: time(4) });
  await act("seller", "bookingReply", { decision: "confirm" });
  const confirmed = await current("seller");
  await assert.rejects(
    write(
      "buyer",
      "bookingReply",
      { case: confirmed.id, revision: confirmed.revision, data: { decision: "cancel" } },
      randomUUID(),
      bot.seller,
    ),
    /权限|助理/,
  );
  await act("seller", "visit", { text: "已完成" });
  await assert.rejects(act("buyer", "bookingReply", { decision: "cancel" }), /看房结果/);
  await db.exec("UPDATE anjia_workbench.journey_grant SET expires_at=now()-interval '1 second'");
  assert.equal(await current("broker"), undefined);
  await assert.rejects(rpc(owner("broker"), "jobContext", scope), /授权/);
  assert.equal((await current("buyer")).data.appointment.status, "confirmed");
});

test("viewing feedback is private, one-shot and cannot confirm a sale", async (t) => {
  const { act, current, connect, db } = await setup(t);
  await connect();
  await act("buyer", "book", { time: time(1) });
  await act("seller", "bookingReply", { decision: "confirm" });
  const data = { text: "暂时停找", followup: "pause" };
  await assert.rejects(act("seller", "visit", data), /买家/);
  await assert.rejects(act("buyer", "visit", { ...data, followup: "finish" }), /确认/);
  await assert.rejects(act("buyer", "visit", { ...data, appointment_revision: 999 }), /更新/);
  const before = await current("buyer"),
    rid = randomUUID();
  await act("buyer", "visit", data, before, rid);
  await act("buyer", "visit", data, before, rid);
  await assert.rejects(act("buyer", "visit", { ...data, followup: "report" }), /已反馈/);
  const buyer = await current("buyer"),
    seller = await current("seller");
  assert.equal(buyer.data.followup, "pause");
  assert.equal(seller.data.followup, undefined);
  assert.equal(seller.data.visit_buyer, "已看房");
  assert.equal(buyer.data.appointment.status, "confirmed");
  assert.equal(buyer.data.buyer_search, "paused");
  assert.equal(buyer.data.terms, undefined);
  assert.equal((await db.query("SELECT * FROM soulmate_web.viewing_result")).rows.length, 1);
  await act("buyer", "resume");
  assert.equal((await current("buyer")).data.buyer_search, "active");
});
