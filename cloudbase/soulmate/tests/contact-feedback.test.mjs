import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import service from "../functions/soulmate/service.js";
import { database } from "./fixture.mjs";

async function blocked(promise) {
  let blockId;
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof service.PublicError);
    assert.equal(error.message, "疑似包含联系方式，消息未发送。");
    assert.deepEqual(Object.keys(error), ["contactBlockId"]);
    blockId = error.contactBlockId;
    assert.match(blockId, /^[a-f0-9-]{36}$/);
    return true;
  });
  return blockId;
}

test("D37 only a rejected sender may request a scoped review of a masked hit", async (t) => {
  const { db, rpc } = await database();
  t.after(() => db.close());
  const { dispatch } = service.createService({ rpc });
  const party = async (seat, group = "contact") => {
    const owner = `feedback-${group}-${seat}`;
    await rpc(owner, "bootstrap");
    await db.query(
      "INSERT INTO soulmate_web.review_member(owner_id,seat,group_key) VALUES($1,$2,$3)",
      [owner, seat, group],
    );
    const bot =
      seat === "ops"
        ? undefined
        : (await rpc(owner, "createAssistant", { role: seat })).assistant.id;
    const actor = (await db.query("SELECT soulmate_web.review_principal($1) id", [owner])).rows[0]
      .id;
    const call = (op, input, requestId = randomUUID()) =>
      dispatch(owner, { op, requestId, input: bot ? { assistantId: bot, ...input } : input });
    return {
      owner,
      bot,
      actor,
      call,
      feedback: (action, input) => call("contactFeedback", { action, ...input }),
    };
  };
  const buyer = await party("buyer");
  const seller = await party("seller");
  const ops = await party("ops");
  const outside = await party("ops", "outside");
  const listingId = randomUUID();
  await db.query(
    `INSERT INTO anjia_workbench.listing(id,seller_id,city,area,title,rooms,price_wan,facts,publication_consent_at,status)
     VALUES($1,$2,'上海','宝山','测试园','三居',420,'测试房源',now(),'published')`,
    [listingId, seller.actor],
  );
  await db.query("INSERT INTO soulmate_web.workspace_record VALUES ($1,'listing',$2,$3)", [
    seller.owner,
    listingId,
    seller.bot,
  ]);
  const {
    result: { demand },
  } = await buyer.call("business", {
    channel: "business",
    action: "create",
    label: "保存找房条件",
    input: { text: "上海宝山三房" },
  });
  const { connect } = await buyer.call("directConnect", {
    action: "requestFromBuyer",
    listingId,
    listingRevision: 1,
    question: "周末可以看房吗？",
  });
  const target = { targetKind: "direct_connect", targetId: connect.id };
  const direct = (text, id) =>
    buyer.call("directConnect", { action: "sendMessage", connectId: connect.id, text }, id);
  const draft = "不应保留这一段内容，车位编号 １２３-４５６７８ 后门见，微信 test_only";
  await assert.rejects(direct(draft), /开通/);
  assert.equal((await db.query("SELECT * FROM soulmate_web.contact_feedback")).rows.length, 0);
  await seller.call("billing", { action: "acceptIntent", ...target });
  const plan = { action: "consentWithPlan", ...target, mode: "commission_1pm", agreed: true };
  await buyer.call("billing", plan);
  const { caseId } = await seller.call("billing", plan);
  assert.ok(caseId);
  const messages = async () =>
    (
      await db.query(
        "SELECT body FROM anjia_workbench.journey_message WHERE case_id=$1 ORDER BY created_at",
        [caseId],
      )
    ).rows;
  const before = await messages();
  const requestId = randomUUID();
  const blockId = await blocked(direct(draft, requestId));
  assert.equal(await blocked(direct(draft, requestId)), blockId);
  assert.deepEqual(await messages(), before);
  const hits = (await db.query("SELECT * FROM soulmate_web.contact_feedback")).rows;
  assert.equal(hits.length, 1);
  assert.deepEqual(
    (
      await db.query("SELECT request_id FROM soulmate_web.operation WHERE request_id=$1", [
        requestId,
      ])
    ).rows,
    [],
  );
  const permissions = (
    await db.query(
      `SELECT has_table_privilege('service_role','soulmate_web.contact_feedback','SELECT') AS raw,
      has_function_privilege('service_role','public.soulmate_web_call_before_contact_052(text,text,jsonb,uuid)','EXECUTE') AS old_rpc,
      has_function_privilege('authenticated','soulmate_web.contact_feedback_call(text,jsonb)','EXECUTE') AS helper`,
    )
  ).rows[0];
  assert.deepEqual(permissions, { raw: false, old_rpc: false, helper: false });
  assert.match(hits[0].excerpt, /车位编号.*〔已隐藏〕.*后门见/);
  assert.doesNotMatch(hits[0].excerpt, /不应保留|[a-z0-9０-９]/i);
  assert.deepEqual(await ops.feedback("pending"), { items: [] });
  const review = { blockId, decision: "false_positive" };
  await assert.rejects(ops.feedback("review", review), /没有可核对/);
  await assert.rejects(seller.feedback("submit", { blockId }), /失效/);
  await assert.rejects(seller.feedback("submit", { blockId, assistantId: buyer.bot }), /失效/);
  await assert.rejects(buyer.feedback("submit", { blockId: randomUUID() }), /失效/);
  await assert.rejects(buyer.feedback("submit", { blockId, text: draft }), /仅可反馈/);
  const secondBot = (await rpc(buyer.owner, "createAssistant", { role: "buyer" })).assistant.id;
  await assert.rejects(buyer.feedback("submit", { blockId, assistantId: secondBot }), /失效/);
  await assert.rejects(
    rpc(buyer.owner, "contactFeedback", {
      action: "submit",
      assistantId: buyer.bot,
      blockId,
      text: draft,
    }),
    /仅可反馈/,
  );
  for (const input of [{ action: "pending" }, { action: "review", ...review }]) {
    await assert.rejects(dispatch(buyer.owner, { op: "contactFeedback", input }), /仅运营/);
  }
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await buyer.feedback("submit", { blockId }), { submitted: true });
  assert.deepEqual(await outside.feedback("pending"), { items: [] });
  await assert.rejects(outside.feedback("review", review), /没有可核对/);
  const { items } = await ops.feedback("pending");
  assert.equal(items.length, 1);
  assert.deepEqual(Object.keys(items[0]).sort(), ["blockId", "channel", "excerpt", "submittedAt"]);
  assert.equal(items[0].excerpt, hits[0].excerpt);
  assert.equal(items[0].channel, "directConnect");
  await assert.rejects(ops.feedback("review", { blockId, decision: "send" }), /处理结果/);
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await ops.feedback("review", review), { reviewed: true });
  await assert.rejects(ops.feedback("review", { blockId, decision: "keep_blocked" }), /已核对/);
  assert.deepEqual(await ops.feedback("pending"), { items: [] });
  const notices = (
    await db.query(
      "SELECT account_id,body FROM anjia_workbench.system_message WHERE event_code='contact_feedback_reviewed'",
    )
  ).rows;
  assert.equal(notices.length, 1);
  assert.equal(notices[0].account_id, buyer.actor);
  assert.match(notices[0].body, /误判.*未发送/);
  for (const person of [buyer, seller]) {
    const feed = await dispatch(person.owner, { op: "systemMessages" });
    assert.equal(
      feed.items.filter((item) => item.event_code === "contact_feedback_reviewed").length,
      person === buyer ? 1 : 0,
    );
  }
  assert.deepEqual(await messages(), before);
  const stale = await blocked(direct(draft));
  await db.query(
    "UPDATE soulmate_web.contact_feedback SET blocked_at=now()-interval '2 days' WHERE id=$1",
    [stale],
  );
  await assert.rejects(buyer.feedback("submit", { blockId: stale }), /失效/);
  await direct("南门的车位旁见");
  assert.deepEqual(await messages(), [...before, { body: "南门的车位旁见" }]);

  await t.test(
    "shared conversation and verified reply reject before the case or profile changes",
    async () => {
      const journey = async (person, action) => {
        const { revision } = (
          await db.query("SELECT revision FROM anjia_workbench.journey WHERE id=$1", [caseId])
        ).rows[0];
        return person.call("business", {
          channel: "journey",
          action,
          label: "发送消息",
          input: {
            case: caseId,
            revision,
            data: { text: "请加微信：sample_handle", client_side: "buyer" },
          },
        });
      };
      for (const [person, action] of [
        [buyer, "message"],
        [seller, "humanAnswer"],
      ]) {
        const hit = await blocked(journey(person, action));
        await person.feedback("submit", { blockId: hit });
        const { items } = await ops.feedback("pending");
        assert.equal(items[0].channel, action);
        assert.doesNotMatch(items[0].excerpt, /sample/);
        await ops.feedback("review", { blockId: hit, decision: "keep_blocked" });
      }
      assert.deepEqual(await messages(), [...before, { body: "南门的车位旁见" }]);
    },
  );

  await t.test(
    "three-party messages require the same guard and cannot be reported by another participant",
    async () => {
      const broker = await party("broker");
      await db.query(
        `INSERT INTO anjia_workbench.broker(account_id,city,name,status)
      VALUES ($1,'上海','测试经纪人','approved')`,
        [broker.actor],
      );
      await seller.call("sellerMarket", {
        action: "visibility",
        listing: listingId,
        revision: 1,
        brokerVisible: true,
        consentVersion: 0,
      });
      await buyer.call("business", {
        channel: "business",
        action: "confirm",
        label: "共享需求",
        input: { demand, revision: 1, city: "上海", audience: "approved_city_brokers" },
      });
      for (const [person, source] of [
        [buyer, demand],
        [seller, listingId],
      ]) {
        await person.call("mandates", {
          action: "recommendations",
          source,
          revision: 1,
          recommendationVersion: 1,
          enabled: true,
          agreed: true,
        });
      }
      const { match } = await broker.call("brokerMatch", {
        action: "invite",
        listingId,
        demandId: demand,
        listingRevision: 1,
        demandRevision: 1,
      });
      const group = { targetKind: "broker_match", targetId: match.id };
      for (const person of [buyer, seller])
        await person.call("billing", { action: "acceptIntent", ...group });
      await buyer.call("billing", { ...plan, ...group });
      assert.equal((await seller.call("billing", { ...plan, ...group })).caseId, caseId);
      const hit = await blocked(
        seller.call("brokerMatch", {
          action: "sendMessage",
          matchId: match.id,
          text: "预约编号 123\u200B45678",
        }),
      );
      await assert.rejects(broker.feedback("submit", { blockId: hit }), /失效/);
      await seller.feedback("submit", { blockId: hit });
      const { items } = await ops.feedback("pending");
      assert.equal(items.length, 1);
      assert.equal(items[0].channel, "brokerMatch");
      await db.query(
        `INSERT INTO anjia_workbench.journey_broker_chat
      (case_id,client_id,broker_id,side,grant_id,grant_accepted_at,status)
      SELECT case_id,client_id,broker_id,side,id,accepted_at,'opened'
      FROM anjia_workbench.journey_grant WHERE case_id=$1 AND side='buyer'`,
        [caseId],
      );
      const { revision } = (
        await db.query("SELECT revision FROM anjia_workbench.journey WHERE id=$1", [caseId])
      ).rows[0];
      const privateHit = await blocked(
        buyer.call("business", {
          channel: "journey",
          action: "brokerMessage",
          label: "经纪私聊",
          input: {
            case: caseId,
            revision,
            data: { text: "请联系 test@example.invalid", client_side: "buyer" },
          },
        }),
      );
      await buyer.feedback("submit", { blockId: privateHit });
      assert.ok((await ops.feedback("pending")).items.some((x) => x.channel === "brokerMessage"));
      assert.deepEqual(
        (await db.query("SELECT body FROM anjia_workbench.journey_broker_message")).rows,
        [],
      );
      assert.deepEqual(await messages(), [...before, { body: "南门的车位旁见" }]);
    },
  );
});
