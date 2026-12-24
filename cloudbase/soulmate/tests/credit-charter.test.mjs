import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { database } from "./fixture.mjs";

const { createService } = createRequire(import.meta.url)("../functions/soulmate/service.js");

test("legacy credit and charter v2 before the v3 migration", async (t) => {
  const { db, rpc } = await database({
    until: "070",
    async beforeMigration(connection, name) {
      if (!name.startsWith("047_")) return;
      await connection.exec(`INSERT INTO soulmate_web.account(owner_id) VALUES('credit-legacy');
        INSERT INTO soulmate_web.review_member(owner_id,seat,group_key) VALUES('credit-legacy','buyer','credit');
        SELECT anjia_workbench.record_deal_regret(soulmate_web.review_principal('credit-legacy'),null,
          'buyer','旧规则自动扣分',soulmate_web.review_principal('credit-legacy'),'legacy-case');`);
    },
  });
  t.after(() => db.close());
  const service = createService({ rpc });
  const query = async (sql, args = []) => (await db.query(sql, args)).rows[0];
  const ids = {};
  for (const seat of ["buyer", "seller", "broker", "ops", "reviewer", "third", "outside"]) {
    const owner = `credit-${seat}`;
    await rpc(owner, "bootstrap");
    await db.query(
      "INSERT INTO soulmate_web.review_member(owner_id,seat,group_key) VALUES($1,$2,$3)",
      [
        owner,
        ["buyer", "seller", "broker"].includes(seat) ? seat : "ops",
        seat === "outside" ? "other" : "credit",
      ],
    );
    ids[seat] = (await rpc(owner, "creditProfile")).summary.account_id;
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
  const makeCase = async (flip = false) => {
    const buyer = flip ? ids.seller : ids.buyer,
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
  const after = async (c, action) =>
    (
      await query(
        `SELECT soulmate_web.credit_after_journey('credit-buyer',$1,'{}',
    jsonb_build_object('id',$2::uuid,'data',data,'payment_due_at','stale'),$3) result FROM anjia_workbench.journey WHERE id=$2`,
        [action, c.id, randomUUID()],
      )
    ).result;
  const regret = (c, occurredAt) => ({
    eventCode: "deal_regret_repeat",
    evidenceRef: c.id,
    caseId: c.id,
    occurredAt,
    responsibility: "unilateral",
  });

  await t.test(
    "migration retains original first deduction until a per-record review, then appends one correction",
    async () => {
      const initial = await profile("legacy");
      assert.equal(initial.summary.score, 75);
      assert.equal(initial.summary.regret_count_12m, 0);
      assert.equal(initial.ledger.length, 1);
      const legacy = (await rpc("credit-ops", "opsHome")).credits.find(
        (c) => c.account_id === initial.summary.account_id,
      );
      assert.equal(legacy.legacy_reviews.length, 1);
      const { id } = legacy.legacy_reviews[0];
      assert.equal((await review(id)).summary.score, 80);
      await assert.rejects(review(id), /已处理/);
      const current = await profile("legacy");
      assert.equal(current.ledger.find((l) => l.id === id).delta, -5);
      assert.equal(current.ledger.find((l) => l.reversal_of === id).delta, 5);
      assert.equal(current.ledger.length, 2);
    },
  );

  await t.test("explicit versioned consent, shared account, no learning award", async () => {
    const initial = await profile();
    assert.equal(initial.summary.score, 80);
    assert.equal(initial.summary.fulfillment_count, 0);
    assert.equal(initial.summary.charter_accepted, false);
    await db.query(
      "UPDATE anjia_workbench.account_credit SET charter_version='v1',charter_accepted_at='2021-01-01' WHERE account_id=$1",
      [ids.buyer],
    );
    assert.equal((await profile()).summary.charter_accepted, false);
    for (const arg of [
      { version: "v1", agreed: true },
      { version: "v2", agreed: false },
    ]) {
      await assert.rejects(rpc("credit-buyer", "acceptCharter", arg), /公约/);
    }
    const accept = () =>
      service.dispatch("credit-buyer", {
        op: "acceptCharter",
        input: { version: "v2", agreed: true },
      });
    const { credit } = await accept();
    assert.equal(credit.charter_accepted, true);
    assert.equal(credit.charter_version, "v2");
    assert.equal((await accept()).credit.charter_accepted_at, credit.charter_accepted_at);
    assert.equal((await rpc("credit-buyer", "completeCharterQuiz")).quiz_eligible, false);
    const owner = "credit-shared";
    await rpc(owner, "bootstrap");
    await rpc(owner, "acceptCharter", { version: "v2", agreed: true });
    for (const role of ["buyer", "seller"]) {
      const { assistant } = await rpc(owner, "createAssistant", { role });
      const state = await rpc(owner, "state", { assistantId: assistant.id });
      assert.equal(state.credit.account_id, (await rpc(owner, "creditProfile")).summary.account_id);
      assert.equal(state.credit.charter_accepted, true);
    }
  });

  await t.test(
    "terms, visits, closing and unverified sold do not create a due date or credit event; audience is scoped",
    async () => {
      const c = await makeCase();
      for (const action of ["termsConfirm", "visit", "close", "sold"]) {
        const result = await after(c, action);
        assert.equal(result.payment_due_at, undefined);
        assert.equal(result.data.payment_due_at, undefined);
        const [me, other] = result.participant_credits;
        assert.equal(me.score, 80);
        assert.equal(other.tier_label, "信用良好");
        assert.equal(other.can_serve, true);
        for (const key of ["score", "score_text", "status", "account_id"])
          assert.equal(key in other, false);
      }
      assert.deepEqual(
        (
          await query("SELECT anjia_workbench.case_participant_credits($1,$2) items", [
            c.id,
            ids.outside,
          ])
        ).items,
        [],
      );
      await assert.rejects(decide(regret(c, "2025-01-01")), /确认/);
      assert.equal((await profile()).ledger.length, 0);
    },
  );

  await t.test(
    "zero-point appeal, cross-role rolling window, duplicate and independent review",
    async () => {
      const first = await confirmed(),
        next = await confirmed(true);
      const home = await service.dispatch("credit-ops", { op: "opsHome" });
      const account = home.credits.find((item) => item.account_id === ids.buyer);
      const subject = account.subjects.find((item) => item.deal_id === first.deal);
      assert.equal(subject.case_id, first.id);
      assert.ok(account.subjects.some((item) => item.case_id === next.id));
      const data = regret(first, "2025-01-01T00:00:00Z");
      await assert.rejects(decide(data, "outside"), /联调/);
      await assert.rejects(decide(data, "seller"), /运营/);
      await assert.rejects(decide({ ...data, responsibility: "mutual_release" }), /免责/);
      const request = {
        op: "opsOperation",
        requestId: randomUUID(),
        input: {
          action: "creditAdjust",
          input: { accountId: account.account_id, reason: "已核对双方凭证", ...data },
        },
      };
      const one = await service.dispatch("credit-ops", request);
      assert.equal(one.delta, 0);
      const replay = await service.dispatch("credit-ops", request);
      assert.equal(replay.ledger_id, one.ledger_id);
      assert.equal((await profile()).ledger.length, 1);
      assert.equal((await decide({ ...data, evidenceRef: "new-key" })).idempotent, true);
      const two = await decide(regret(next, "2025-06-01T00:00:00Z"));
      assert.equal(two.delta, -5);
      assert.equal(two.summary.status, "active");
      const inbox = await rpc("credit-buyer", "systemMessages");
      assert.equal(inbox.items.find((m) => m.ledger_id === one.ledger_id).meta.can_appeal, true);
      const entry = (await profile()).ledger.find((x) => x.id === one.ledger_id);
      assert.equal(entry.can_appeal, true);
      assert.equal(
        Date.parse(entry.appeal_deadline) - Date.parse(entry.notified_at),
        14 * 86400000,
      );
      await assert.rejects(
        rpc("credit-seller", "submitCreditAppeal", { ledgerId: one.ledger_id, reason: "other" }),
        /不可申诉/,
      );
      await appeal(one.ledger_id);
      await appeal(one.ledger_id);
      assert.equal((await rpc("credit-ops", "opsHome")).appeals.length, 1);
      await assert.rejects(review(one.ledger_id, "ops"), /其他工作人员/);
      const ok = await review(one.ledger_id);
      assert.equal(ok.summary.score, 80);
      await assert.rejects(review(one.ledger_id), /已处理/);
      const ledger = (await profile()).ledger;
      assert.equal(ledger.find((x) => x.id === two.ledger_id).effective_delta, 0);
      assert.equal(ledger.find((x) => x.id === two.ledger_id).delta, -5);
      assert.equal(ledger.filter((x) => x.reversal_of === one.ledger_id).length, 1);
      assert.equal((await decide(regret(await confirmed(), "2025-09-01T00:00:00Z"))).delta, -5);
      assert.equal((await decide(regret(await confirmed(), "2026-09-01T00:00:00Z"))).delta, 0);
    },
  );

  await t.test("notice availability, 14 days, supplementary evidence and review", async () => {
    const c = await confirmed();
    const event = await decide(regret(c, "2026-10-01T00:00:00Z"));
    await db.query(
      "UPDATE anjia_workbench.credit_ledger SET notified_at=now()-interval '13 days 23 hours' WHERE id=$1",
      [event.ledger_id],
    );
    assert.equal((await profile()).ledger.find((l) => l.id === event.ledger_id).can_appeal, true);
    await db.query(
      "UPDATE anjia_workbench.credit_ledger SET notified_at=now()-interval '14 days' WHERE id=$1",
      [event.ledger_id],
    );
    await assert.rejects(appeal(event.ledger_id), /14 天/);
    assert.equal(
      (await profile()).ledger.find((l) => l.id === event.ledger_id).can_supplement,
      true,
    );
    await appeal(event.ledger_id, "新增交割文件", true);
    await review(event.ledger_id, "reviewer", false);
    await appeal(event.ledger_id, "另一份新证据", true);
    await review(event.ledger_id, "third");
    assert.equal(
      (await profile()).ledger.find((l) => l.id === event.ledger_id).appeal_status,
      "approved",
    );
  });

  await t.test(
    "complete handover with both payments cleared earns +1 once, cap still counts",
    async () => {
      await db.query(
        "INSERT INTO anjia_workbench.broker(account_id,name,city,status) VALUES($1,'测试经纪人','测试城','approved')",
        [ids.broker],
      );
      const completed = async () => {
        const c = await confirmed();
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
        await db.query(
          `INSERT INTO anjia_workbench.journey_grant(case_id,side,client_id,broker_id,fields,ended_at,end_reason)
        VALUES($1,'buyer',$2,$3,'{}',now(),'completed'),($1,'seller',$4,$3,'{}',now(),'completed')`,
          [c.id, c.buyer, ids.broker, c.seller],
        );
        return c;
      };
      const c = await completed();
      await db.query(
        "UPDATE soulmate_web.deal_commission SET status='confirmed_unpaid',buyer_payment_status='unpaid' WHERE id=$1",
        [c.deal],
      );
      await after(c, "sold");
      assert.equal((await profile("seller")).summary.score, 80);
      await db.query(
        "UPDATE soulmate_web.deal_commission SET status='paid',buyer_payment_status='paid' WHERE id=$1",
        [c.deal],
      );
      await after(c, "sold");
      assert.equal((await profile("seller")).summary.score, 81);
      const broker = await profile("broker");
      assert.equal(broker.summary.score, 81);
      assert.ok(broker.feedback_cases.some((item) => item.case_id === c.id));
      const result = await service.dispatch("credit-broker", {
        op: "creditFeedback",
        input: { kind: "fulfillment", caseId: c.id, reason: "已完成交割" },
      });
      assert.equal(result.recorded, true);
      assert.deepEqual(result.profile.summary, broker.summary);
      for (let i = 1; i < 21; i++) await after(await completed(), "sold");
      for (const who of ["broker", "seller"]) {
        const { summary, ledger } = await profile(who);
        assert.equal(summary.score, 100);
        assert.equal(summary.fulfillment_count, 21);
        assert.equal(ledger.filter((l) => l.delta === 1).length, 20);
        assert.equal(ledger.filter((l) => l.delta === 0).length, 1);
      }
    },
  );

  await t.test(
    "only confirmed appointments with both accounts heard can count; stale info is a reminder",
    async () => {
      for (let i = 0; i < 2; i++) {
        const c = await makeCase();
        const data = {
          eventCode: "chat_misconduct",
          caseId: c.id,
          evidenceRef: c.id,
          unexcused: true,
          buyerStatement: "已经说明",
          sellerStatement: "已听取说明",
        };
        await assert.rejects(decide(data), /预约/);
        await db.query(
          `UPDATE anjia_workbench.journey SET data=jsonb_build_object('appointment',
        jsonb_build_object('status','confirmed','time',now()-interval '1 day')) WHERE id=$1`,
          [c.id],
        );
        await assert.rejects(decide({ ...data, buyerStatement: "" }), /双方说明/);
        const outcome = await decide(data);
        assert.equal(outcome.delta, i === 0 ? 0 : -3);
        assert.equal((await decide({ ...data, evidenceRef: randomUUID() })).idempotent, true);
      }
      const c = await makeCase(true);
      assert.equal(
        (
          await decide({
            eventCode: "info_inaccurate",
            listingId: c.listing,
            evidenceRef: c.listing,
          })
        ).delta,
        0,
      );
      await assert.rejects(
        decide({ eventCode: "info_inaccurate", listingId: c.listing, evidenceRef: "   " }),
        /凭证编号/,
      );
    },
  );

  await t.test(
    "service blocks rewards, generated events and invalid adjudications before SQL",
    async () => {
      const strict = createService({
        rpc: async () => assert.fail("invalid credit decision reached SQL"),
      });
      const input = {
        accountId: ids.buyer,
        reason: "已核实",
        evidenceRef: "凭证",
        listingId: randomUUID(),
      };
      const submit = (data) =>
        strict.dispatch("credit-ops", {
          op: "opsOperation",
          input: { action: "creditAdjust", input: data },
        });
      for (const eventCode of [
        "verified_listing_contribution",
        "valid_report_contribution",
        "broker_dual_praise",
        "deal_completed",
        "deal_regret_first",
        "appeal_reversal",
        "constructor",
      ])
        await assert.rejects(submit({ ...input, eventCode }), /信用事件类型/);
      await assert.rejects(
        submit({ ...input, eventCode: "info_inaccurate", delta: 5 }),
        /信用事件/,
      );
      await assert.rejects(
        submit({ ...input, eventCode: "info_inaccurate", listingId: "bad" }),
        /编号/,
      );
      await assert.rejects(
        submit({ ...input, eventCode: "info_inaccurate", evidenceRef: "字".repeat(201) }),
        /长度/,
      );
      const event = {
        accountId: ids.buyer,
        reason: "已核实",
        ...regret({ id: randomUUID() }, "invalid"),
      };
      await assert.rejects(submit(event), /反悔时间/);
      await assert.rejects(submit({ ...event, occurredAt: "2026-01-01", exemption: true }), /免责/);
    },
  );

  await t.test(
    "verified deliberate nonpayment restricts new charge agreements only and clears by bill",
    async () => {
      const baseline = (await profile()).summary.score;
      const bills = [];
      for (let i = 0; i < 2; i++) {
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
          `UPDATE soulmate_web.deal_commission SET status='confirmed_unpaid',buyer_payment_status='unpaid',
        buyer_applies=true,commission_cents=500000 WHERE id=$1`,
          [c.deal],
        );
        await db.query(
          `INSERT INTO soulmate_web.deal_bill(deal_id,version,side,owner_id,amount_cents,status,available_at,due_at)
        VALUES($1,1,'buyer','credit-buyer',500000,'unpaid',now()-interval '8 days',now()-interval '1 day')`,
          [c.deal],
        );
        await assert.rejects(decide({ ...data, intentional: false }), /回执/);
        assert.equal((await decide(data)).delta, 0);
        bills.push(c.deal);
      }
      const open = (mode) =>
        db.query(
          `INSERT INTO soulmate_web.billing_matter(
      case_id,room,listing_id,demand_id,buyer_owner,seller_owner,target_kind,target_id,buyer_mode,seller_mode,buyer_rate_bps,seller_rate_bps)
      VALUES(gen_random_uuid(),'review:credit',gen_random_uuid(),gen_random_uuid(),'credit-buyer','credit-seller',
      'direct_connect',gen_random_uuid(),$1,'subscription',10,0)`,
          [mode],
        );
      await open("subscription");
      await assert.rejects(open("commission_1pm"), /新收费对接/);
      await query("SELECT soulmate_web.credit_guard('credit-buyer','journey','book')");
      for (const deal of bills) {
        assert.equal((await profile()).summary.status, "restricted");
        await db.query(
          "UPDATE soulmate_web.deal_bill SET status='paid',paid_cents=amount_cents WHERE deal_id=$1",
          [deal],
        );
      }
      assert.equal((await profile()).summary.status, "active");
      const settled = await profile();
      assert.equal(settled.summary.score, baseline);
      const receipts = settled.ledger.filter((item) => item.event_code === "payment_overdue");
      assert.equal(receipts.length, 2);
      for (const item of receipts) {
        assert.match(item.label, /本笔限制已解除/);
        assert.equal(item.restriction_scope, null);
      }
      await open("commission_1pm");
    },
  );

  await t.test(
    "two independent severe fraud findings; neither decides appeal, no auto republication",
    async () => {
      const { listing } = await makeCase(true),
        untouched = await makeCase(true);
      const data = {
        eventCode: "fake_info_expel",
        listingId: listing,
        evidenceRef: listing,
        intentional: true,
        severe: true,
      };
      const baseline = (await profile()).summary.score;
      const state = async (id) =>
        (await query("SELECT status FROM anjia_workbench.listing WHERE id=$1", [id])).status;
      await assert.rejects(decide({ ...data, severe: false }), /严重/);
      assert.equal((await decide(data)).pendingSecondReview, true);
      assert.equal((await profile()).summary.status, "active");
      await assert.rejects(decide(data), /另一名/);
      const result = await decide(data, "reviewer");
      assert.equal(result.summary.status, "expelled");
      assert.equal(result.summary.score, baseline);
      await appeal(result.ledger_id);
      for (const seat of ["ops", "reviewer"])
        await assert.rejects(review(result.ledger_id, seat), /独立复核/);
      assert.equal((await review(result.ledger_id, "third")).summary.status, "active");
      assert.equal(
        (await profile()).ledger.find((item) => item.id === result.ledger_id).label,
        "清退处理已撤销",
      );
      assert.equal(await state(listing), "withdrawn");
      assert.equal(await state(untouched.listing), "published");
    },
  );

  await t.test(
    "only participants can submit optional fulfillment facts, without scoring or duplicate writes",
    async () => {
      const first = await confirmed();
      const unconfirmed = await makeCase();
      const read = (seat = "buyer") => service.dispatch(`credit-${seat}`, { op: "creditProfile" });
      const item = (result, id = first.id) => result.feedback_cases.find((c) => c.case_id === id);
      const feedback = { kind: "fulfillment", caseId: first.id, reason: "  已按约交割  " };
      const submit = (extra = {}, seat = "buyer", requestId = randomUUID()) =>
        service.dispatch(`credit-${seat}`, {
          op: "creditFeedback",
          input: { ...feedback, ...extra },
          requestId,
        });
      assert.equal((await after(first, "detail")).data.can_feedback, true);
      assert.equal((await after(unconfirmed, "detail")).data.can_feedback, undefined);
      const before = await read();
      assert.equal(item(before).submitted_at, null);
      assert.equal(item(before, unconfirmed.id), undefined);
      assert.equal(item(await read("outside")), undefined);
      assert.equal(item(await read("broker")), undefined);
      const messages = () => query("SELECT count(*) n FROM anjia_workbench.system_message");
      const initialMessages = await messages();
      await assert.rejects(submit({}, "outside"), /本人/);
      await assert.rejects(submit({}, "broker"), /本人/);
      await assert.rejects(submit({ caseId: unconfirmed.id }), /已成交/);
      for (const invalid of [{ kind: "score" }, { score: 5 }, { accountId: ids.seller }])
        await assert.rejects(submit(invalid), /评分/);
      await assert.rejects(submit({ caseId: "invalid" }), /编号/);
      await assert.rejects(submit({ reason: "   " }), /履约事实/);
      await assert.rejects(submit({ reason: "字".repeat(501) }), /长度/);

      const request = randomUUID();
      const result = await submit({}, "buyer", request);
      assert.equal(result.recorded, true);
      assert.ok(item(result.profile).submitted_at);
      assert.deepEqual(result.profile, await read());
      assert.equal((await submit({}, "buyer", request)).recorded, false);
      assert.equal((await submit({ reason: "已按约交割" })).recorded, false);
      await assert.rejects(submit({ reason: "不同内容" }, "buyer", request), /请求内容已变化/);
      assert.deepEqual(
        (
          await db.query("SELECT reason FROM soulmate_web.credit_feedback WHERE case_id=$1", [
            first.id,
          ])
        ).rows,
        [{ reason: "已按约交割" }],
      );
      const seller = await read("seller");
      assert.equal(item(seller).submitted_at, null);
      assert.doesNotMatch(JSON.stringify(seller), /已按约交割/);
      assert.equal((await submit({}, "seller")).recorded, true);
      assert.equal((await submit({ reason: "补充水电交接情况" })).recorded, true);
      const updated = await read();
      assert.deepEqual(updated.summary, before.summary);
      assert.deepEqual(updated.ledger, before.ledger);
      assert.deepEqual(await messages(), initialMessages);
    },
  );

  await t.test(
    "046 coordination only and privileged credit internals remain protected",
    async () => {
      await assert.rejects(
        rpc("credit-ops", "opsOperation", {
          action: "resolveDeal",
          input: { decision: "confirm_price", reason: "old" },
        }),
        /不能代确认/,
      );
      const { exposed } =
        await query(`SELECT has_function_privilege('service_role','public.soulmate_web_call_before_credit_feedback(text,text,jsonb,uuid)','EXECUTE')
      OR has_function_privilege('anon','anjia_workbench.credit_review(uuid,uuid,jsonb)','EXECUTE') exposed`);
      assert.equal(exposed, false);
    },
  );

  await t.test(
    "late facts, a score below 60 and corrections replay by occurrence rather than by role",
    async () => {
      const events = [];
      for (let i = 0; i < 11; i++) {
        const c = await confirmed();
        const when = new Date(Date.UTC(2024, 0, 1, 0, 0, i));
        events.push(regret(c, when.toISOString()));
      }
      // The notice for the second fact is delivered before the first is adjudicated.
      const second = await decide(events[1]);
      const first = await decide(events[0]);
      assert.equal(first.delta, 0);
      assert.equal(
        (await profile()).ledger.find((l) => l.id === first.ledger_id).effective_delta,
        0,
      );
      assert.equal(
        (await profile()).ledger.find((l) => l.id === second.ledger_id).effective_delta,
        -5,
      );
      for (const data of events.slice(2)) await decide(data);
      const { summary } = await profile();
      assert.ok(summary.score < 60);
      assert.equal(summary.status, "active");
      await appeal(first.ledger_id);
      await review(first.ledger_id);
      const updated = await profile();
      assert.equal(updated.ledger.find((l) => l.id === second.ledger_id).effective_delta, 0);
      assert.equal(updated.summary.status, "active");
    },
  );
});
