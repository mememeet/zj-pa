import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { database } from "./fixture.mjs";

const { createService } = createRequire(import.meta.url)("../functions/soulmate/service.js");

test("community v3 — credit, participation and recovery", async (t) => {
  const { db, rpc } = await database({ identity: "fresh" });
  t.after(() => db.close());
  const service = createService({ rpc });
  const query = async (sql, args = []) => (await db.query(sql, args)).rows[0];
  const ids = {};
  for (const seat of [
    "buyer",
    "seller",
    "broker",
    "ops",
    "reviewer",
    "third",
    "outside",
    "juror1",
    "juror2",
    "juror3",
    "juror4",
  ]) {
    const owner = `credit-${seat}`;
    await rpc(owner, "bootstrap");
    await db.query(
      "INSERT INTO soulmate_web.review_member(owner_id,seat,group_key) VALUES($1,$2,$3)",
      [
        owner,
        seat.startsWith("juror")
          ? "buyer"
          : ["buyer", "seller", "broker"].includes(seat)
            ? seat
            : "ops",
        seat === "outside" ? "other" : "credit",
      ],
    );
    ids[seat] = (await rpc(owner, "creditProfile")).summary.account_id;
    if (seat.startsWith("juror"))
      await db.query("UPDATE anjia_workbench.account_credit SET score=$2 WHERE account_id=$1", [
        ids[seat],
        seat === "juror4" ? 89 : 90,
      ]);
    await rpc(owner, "acceptCharter", { agreed: true, version: "v3" });
  }
  const profile = (who = "buyer") => rpc(`credit-${who}`, "creditProfile");
  const operate = (seat, action, input) =>
    service.dispatch(`credit-${seat}`, { op: "opsOperation", input: { action, input } });
  const decide = (input, seat = "ops") =>
    operate(seat, "creditAdjust", { accountId: ids.buyer, reason: "核对事实及双方说明", ...input });
  const review = (ledgerId, seat = "reviewer", approve = true) =>
    operate(seat, "creditAppealReview", { ledgerId, approve, reason: "已独立核实" });
  const appeal = (ledgerId, reason = "请核对协商解除材料", newEvidence = false) =>
    service.dispatch("credit-buyer", {
      op: "submitCreditAppeal",
      input: { ledgerId, reason, newEvidence },
    });
  const makeCase = async (flip = false, buyerId = ids.buyer) => {
    const buyer = flip ? ids.seller : buyerId,
      seller = flip ? ids.buyer : ids.seller;
    const { id: listing } = await query(
      `INSERT INTO anjia_workbench.listing(seller_id,city,area,title,rooms,price_wan,publication_consent_at,status)
      VALUES($1,'测试城','测试区','示例房屋','三房',500,now(),'published') RETURNING id`,
      [seller],
    );
    const { id: demand } = await query(
      "INSERT INTO anjia_workbench.demand(owner_id) VALUES($1) RETURNING id",
      [buyer],
    );
    const { id } = await query(
      `INSERT INTO anjia_workbench.journey(listing_id,demand_id,buyer_id,seller_id,demand_revision,listing_revision,test_mode,data)
      VALUES($1,$2,$3,$4,1,1,true,'{"consensus_at":"2025-01-01","visit_buyer":"ok","visit_seller":"ok"}') RETURNING id`,
      [listing, demand, buyer, seller],
    );
    return { id, listing, buyer, seller, demand };
  };
  const confirmed = async (flip = false) => {
    const c = await makeCase(flip);
    const { id: deal } = await query(
      `INSERT INTO soulmate_web.deal_commission(room,target_kind,target_id,case_id,
      buyer_bot,buyer_owner,seller_bot,seller_owner,deal_price_wan,commission_cents,proposed_by,
      buyer_confirmed,seller_confirmed,status,listing_id,confirmed_at)
      VALUES('review:credit','direct_connect',gen_random_uuid(),$1,gen_random_uuid(),$2,gen_random_uuid(),$3,500,0,'buyer',
      true,true,'confirmed_free',$4,'2020-01-01') RETURNING id`,
      [
        c.id,
        flip ? "credit-seller" : "credit-buyer",
        flip ? "credit-buyer" : "credit-seller",
        c.listing,
      ],
    );
    await db.query(
      `INSERT INTO soulmate_web.deal_opinion(deal_id,version,owner_id,side,decision,price_wan)
      SELECT id,version,buyer_owner,'buyer','report',deal_price_wan FROM soulmate_web.deal_commission WHERE id=$1
      UNION ALL SELECT id,version,seller_owner,'seller','confirm',deal_price_wan FROM soulmate_web.deal_commission WHERE id=$1`,
      [deal],
    );
    return { ...c, deal };
  };
  const regret = (c, occurredAt) => ({
    eventCode: "deal_regret_repeat",
    evidenceRef: c.id,
    caseId: c.id,
    occurredAt,
    responsibility: "unilateral",
  });

  const act = (seat, op, input) => service.dispatch("credit-" + seat, { op, input });
  const vote = (c, seat, kind) =>
    act(seat, "communityVote", { caseId: c.id, kind, reason: "核查说明" });
  const cancel = (c) =>
    act("buyer", "cancelCommitment", { caseId: c.id, version: 1, confirmed: true });
  await t.test("Shanghai calendar month, cancellation and appeal replay", async () => {
    const c = await confirmed(),
      paid = await confirmed();
    await db.query(
      "UPDATE soulmate_web.deal_commission SET seller_payment_status='paid' WHERE id=$1",
      [paid.deal],
    );
    await assert.rejects(cancel(paid), /付款/);
    await assert.rejects(cancel(await makeCase()), /确认/);
    await assert.rejects(vote(c, "outside", "false_info"), /自己/);
    await assert.rejects(
      act("buyer", "cancelCommitment", { caseId: c.id, version: 2, confirmed: true }),
      /状态/,
    );
    await assert.rejects(vote(c, "seller", "regret"), /进度/);
    const one = await cancel(c);
    await assert.rejects(vote(c, "seller", "regret"), /进度/);
    assert.equal(one.summary.regret_count_month, 1);
    assert.equal(one.summary.score, 80);
    assert.equal((await cancel(c)).summary.regret_count_month, 1);
    const next = await confirmed();
    const two = await cancel(next);
    assert.equal(two.summary.regret_count_month, 2);
    assert.equal(two.summary.score, 80);
    const event = regret(next, "2025-01-01T00:00:00Z");
    await assert.rejects(decide(event), /投票/);
    await vote(next, "seller", "regret");
    assert.equal((await profile()).summary.score, 80);
    assert.equal((await decide(event)).delta, -1);
    await decide(event);
    assert.equal((await profile()).summary.score, 79);
    const first = one.ledger.find((e) => e.case_id === c.id);
    await appeal(first.id);
    await review(first.id);
    assert.equal((await profile()).summary.score, 80);
    const boundary = await query(
      "SELECT soulmate_web.credit_month('2026-01-31T15:59:59Z')<>soulmate_web.credit_month('2026-01-31T16:00:00Z') ok",
    );
    assert.equal(boundary.ok, true);
  });
  await t.test(
    "verified misinformation, anonymized majority jury and appeal correction",
    async () => {
      const c = await makeCase();
      const event = { eventCode: "false_info", caseId: c.id, evidenceRef: c.id };
      await assert.rejects(decide(event), /投票/);
      await vote(c, "seller", "false_info");
      await vote(c, "seller", "false_info");
      const result = await decide(event);
      assert.equal(result.delta, -1);
      const ledgerId = result.ledger_id;
      await assert.rejects(act("buyer", "requestJury", { ledgerId }), /初审/);
      await db.query(
        "INSERT INTO anjia_workbench.journey_message(case_id,actor_id,kind,body) VALUES($1,$2,'buyer','私密交易对话')",
        [c.id, c.buyer],
      );
      await appeal(ledgerId);
      const pending = (await rpc("credit-reviewer", "opsHome")).appeals.find(
        (a) => a.id === ledgerId,
      );
      assert.deepEqual(pending.dialogue, [{ role: "buyer", text: "私密交易对话" }]);
      await review(ledgerId, "reviewer", false);
      assert.equal(
        (await act("buyer", "requestJury", { ledgerId })).appealStages[ledgerId],
        "waiting",
      );
      await assert.rejects(appeal(ledgerId, "再次提交证据", true), /初审/);
      assert.deepEqual((await profile("juror4")).jury, []);
      const jurors = await Promise.all([1, 2, 3].map((i) => profile("juror" + i)));
      assert.match(jurors[0].jury[0].facts, /初审维持原处理/);
      const seats = jurors.map((p) => p.jury[0].seatId);
      assert.equal(new Set(seats).size, 3);
      assert.doesNotMatch(
        JSON.stringify(jurors[0].jury),
        /私密交易对话|核查说明|核对事实|示例房屋|credit-buyer|account_id|case_id/,
      );
      const ballot = (i, approve) =>
        act("juror" + i, "juryVote", { seatId: seats[i - 1], approve });
      await assert.rejects(act("outside", "juryVote", { seatId: seats[0], approve: true }));
      await ballot(1, true);
      await assert.rejects(ballot(1, true), /重复/);
      await ballot(2, false);
      assert.equal((await profile()).appealStages[ledgerId], "waiting");
      await ballot(3, true);
      assert.equal((await profile()).summary.score, 80);
      assert.equal(
        (await profile()).ledger.find((l) => l.id === ledgerId).appeal_status,
        "approved",
      );
    },
  );
  await t.test(
    "two votes to uphold are final and the 14 day window cannot be reopened",
    async () => {
      const c = await makeCase();
      await vote(c, "seller", "false_info");
      const { ledger_id: ledgerId } = await decide({
        eventCode: "false_info",
        caseId: c.id,
        evidenceRef: c.id,
      });
      await appeal(ledgerId);
      await review(ledgerId, "reviewer", false);
      await act("buyer", "requestJury", { ledgerId });
      for (const who of ["juror1", "juror2"]) {
        const [{ seatId }] = (await profile(who)).jury;
        await act(who, "juryVote", { seatId, approve: false });
      }
      assert.equal((await profile()).appealStages[ledgerId], "offline");
      assert.deepEqual((await profile("juror3")).jury, []);
      await assert.rejects(appeal(ledgerId, "补交一次", true), /初审/);
      const old = await makeCase();
      await vote(old, "seller", "false_info");
      const { ledger_id: expired } = await decide({
        eventCode: "false_info",
        caseId: old.id,
        evidenceRef: old.id,
      });
      await db.query(
        "UPDATE anjia_workbench.credit_ledger SET notified_at=now()-interval '14 days' WHERE id=$1",
        [expired],
      );
      await assert.rejects(appeal(expired, "逾期证据", true), /14 天/);
      assert.equal((await profile()).ledger.find((l) => l.id === expired).can_supplement, false);
    },
  );
  await t.test("mutual approval required and duplicate votes grant no extra credit", async () => {
    const c = await confirmed();
    await assert.rejects(vote(c, "seller", "approve"));
    await db.query(
      `UPDATE anjia_workbench.journey SET status='completed',
     data=data||'{"result_buyer":true,"result_seller":true}' WHERE id=$1`,
      [c.id],
    );
    await db.query(
      `INSERT INTO anjia_workbench.journey_evidence(case_id,kind,reference,verified_by,test_mode)
   SELECT $1,kind,'test',$2,true FROM unnest(ARRAY['contract','registration','funds','handover']) kind`,
      [c.id, ids.ops],
    );
    const before = (await profile()).summary.score;
    await vote(c, "buyer", "approve");
    assert.equal((await profile()).summary.score, before);
    await vote(c, "seller", "approve");
    await vote(c, "seller", "approve");
    assert.equal((await profile()).summary.score, before + 1);
    assert.equal((await profile("seller")).summary.score, 81);
  });
  await t.test("3 independent requests, reply resets the count", async () => {
    const c = await makeCase();
    const ask = async (hours) =>
      query(
        `INSERT INTO anjia_workbench.inquiry(listing_id,listing_revision,demand_id,demand_revision,asker,question,asked_at)
    VALUES($1,1,$2,1,$3,'示例',now()-$4*interval '1 hour') RETURNING id`,
        [c.listing, c.demand, c.buyer, hours],
      );
    const read = async () => {
      await rpc("credit-seller", "bootstrap");
      return (await query("SELECT status FROM anjia_workbench.listing WHERE id=$1", [c.listing]))
        .status;
    };
    await ask(51);
    await ask(50);
    const third = await ask(3);
    assert.equal(await read(), "published");
    await db.query(
      "UPDATE anjia_workbench.inquiry SET answer='已回复',answered_at=now() WHERE id=$1",
      [third.id],
    );
    await db.query(
      "UPDATE soulmate_web.contact_deadline SET answered_at=now()-interval '1 hour' WHERE request_id=$1",
      [third.id],
    );
    await ask(48.5);
    await ask(48.4);
    assert.equal(await read(), "published");
    await ask(48.3);
    await rpc("internal-worker", "cloudReadyOwners", {});
    assert.equal(
      (await query("SELECT status FROM anjia_workbench.listing WHERE id=$1", [c.listing])).status,
      "withdrawn",
    );
    assert.equal(await read(), "withdrawn");
  });
  await t.test("60 is active, 59 displays 60 but is disabled until correction", async () => {
    const person = ids.juror4;
    await db.query("UPDATE anjia_workbench.account_credit SET score=60 WHERE account_id=$1", [
      person,
    ]);
    const c = await makeCase(false, person);
    assert.equal((await profile("juror4")).summary.status, "active");
    await vote(c, "seller", "false_info");
    const r = await decide({
      accountId: person,
      caseId: c.id,
      evidenceRef: c.id,
      eventCode: "false_info",
    });
    const raw = await query(
      "SELECT score FROM anjia_workbench.account_credit WHERE account_id=$1",
      [person],
    );
    assert.equal(Number(raw.score), 59);
    const { summary } = await profile("juror4");
    assert.equal(summary.status, "expelled");
    assert.equal(summary.score, 60);
    assert.equal(summary.score_text, "60分");
    await assert.rejects(vote(c, "juror4", "false_info"), /停用/);
    await act("juror4", "submitCreditAppeal", { ledgerId: r.ledger_id, reason: "申请复核" });
    await review(r.ledger_id);
    assert.equal((await profile("juror4")).summary.status, "active");
    assert.equal((await profile("juror4")).summary.score, 60);
  });
  await t.test(
    "an overdue bill alone never disables a user, settlement clears verified refusal",
    async () => {
      const c = await confirmed();
      const data = {
        eventCode: "payment_overdue",
        caseId: c.id,
        dealId: c.deal,
        evidenceRef: c.id,
        receiptChecked: true,
        objectionChecked: true,
        intentional: true,
        writtenNotice: "已书面告知",
      };
      await db.query(
        "UPDATE soulmate_web.deal_commission SET status='confirmed_unpaid',buyer_payment_status='unpaid',buyer_applies=true,commission_cents=500000 WHERE id=$1",
        [c.deal],
      );
      await db.query(
        "INSERT INTO soulmate_web.deal_bill(deal_id,version,side,owner_id,amount_cents,status,available_at,due_at) VALUES($1,1,'buyer','credit-buyer',500000,'unpaid',now()-interval '8 days',now()-interval '1 day')",
        [c.deal],
      );
      await assert.rejects(decide({ ...data, intentional: false }), /回执/);
      assert.equal((await profile()).summary.status, "active");
      await decide(data);
      assert.equal((await profile()).summary.status, "expelled");
      await db.query(
        "UPDATE soulmate_web.deal_bill SET status='paid',paid_cents=amount_cents WHERE deal_id=$1",
        [c.deal],
      );
      assert.equal((await profile()).summary.status, "active");
    },
  );
  await t.test("a suspended user can appeal and correction restores access", async () => {
    const c = await makeCase();
    const r = await decide({
      caseId: c.id,
      evidenceRef: c.id,
      eventCode: "concealed_deal",
      receiptChecked: true,
      objectionChecked: true,
      intentional: true,
      writtenNotice: "已通知",
    });
    assert.equal((await profile()).summary.status, "expelled");
    await assert.rejects(rpc("credit-buyer", "discoverySearch", {}), /停用/);
    await appeal(r.ledger_id);
    await review(r.ledger_id);
    assert.equal((await profile()).summary.status, "active");
  });
});
