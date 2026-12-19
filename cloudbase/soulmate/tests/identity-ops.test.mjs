import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { database } from "./fixture.mjs";

const { createService } = createRequire(import.meta.url)("../functions/soulmate/service.js");
const authorization = { authorized: true, version: "identity-v1" };

test("055: explicit consent and a current account-bound isolated receipt are both required for manual review", async (t) => {
  const { db, rpc } = await database({ identity: "fresh" });
  t.after(() => db.close());
  const service = createService({ rpc });
  const call = (owner, op, input = {}) => service.dispatch(owner, { op, input });
  const ops = "id-ops",
    buyer = "id-buyer",
    other = "id-other-ops",
    staff = "id-staff",
    live = "id-live";
  for (const [owner, seat, group] of [
    [ops, "ops", "fixture"],
    [buyer, "buyer", "fixture"],
    [other, "ops", "outside"],
    [staff],
    [live],
  ]) {
    await rpc(owner, "bootstrap");
    if (seat)
      await db.query(
        "INSERT INTO soulmate_web.review_member(owner_id,seat,group_key) VALUES ($1,$2,$3)",
        [owner, seat, group],
      );
  }
  await db.query("INSERT INTO anjia.operator(account_id) VALUES(soulmate_web.principal($1))", [
    staff,
  ]);
  const pending = async (owner = ops) => (await call(owner, "opsIdentityReviews")).items;
  const decide = (owner, item, extra = {}) =>
    call(owner, "opsReviewIdentity", {
      reviewId: item.reviewId,
      receiptId: item.receiptId || randomUUID(),
      confirmed: true,
      decision: "verified",
      reason: "本人授权与本次隔离回执主体一致",
      ...extra,
    });
  await assert.rejects(pending(buyer), /仅运营/);
  await assert.rejects(call(buyer, "authorizeIdentityReview", authorization), /公约/);
  for (const owner of [buyer, live])
    await call(owner, "acceptCharter", { version: "v2", agreed: true });
  await assert.rejects(
    call(buyer, "authorizeIdentityReview", { ...authorization, verified: true }),
    /授权/,
  );
  await call(buyer, "requestIdentityReview");
  const [legacy] = await pending();
  assert.equal(legacy.seat, "buyer");
  assert.equal(legacy.authorizedAt, null);
  await assert.rejects(decide(ops, legacy), /授权或核验回执/);
  await call(live, "authorizeIdentityReview", authorization);
  assert.equal((await pending(staff)).length, 1);
  await assert.rejects(decide(staff, (await pending(staff))[0]), /保留待核对/);
  assert.equal((await call(live, "identityStatus")).realName, "pending");
  assert.equal((await pending(other)).length, 0);
  await call(buyer, "authorizeIdentityReview", authorization);
  const [waiting] = await pending();
  assert.ok(waiting.authorizedAt);
  await call(buyer, "authorizeIdentityReview", authorization);
  assert.equal((await pending())[0].authorizedAt, waiting.authorizedAt);
  await assert.rejects(decide(ops, waiting), /授权或核验回执/);
  const seed = async (reviewId, outcome, group = "fixture", actor = buyer) =>
    (
      await db.query(
        `INSERT INTO soulmate_web.identity_sample_receipt(review_id,actor,group_key,outcome,valid_until)
    VALUES($1,soulmate_web.review_principal($2),$3,$4,now()+interval '2 hours') RETURNING id`,
        [reviewId, actor, group, outcome],
      )
    ).rows[0].id;
  await seed(waiting.reviewId, "matched", "outside");
  await seed(waiting.reviewId, "matched", "fixture", other);
  assert.equal((await pending())[0].receiptId, null);
  // Force identical now() values, even on a clock with microsecond precision.
  await db.exec("BEGIN");
  const old = await seed(waiting.reviewId, "matched");
  const mismatch = await seed(waiting.reviewId, "mismatch");
  await db.exec("COMMIT");
  const ties = await db.query(
    "SELECT count(DISTINCT checked_at)::int AS times, count(DISTINCT receipt_order)::int AS orders FROM soulmate_web.identity_sample_receipt WHERE id IN ($1,$2)",
    [old, mismatch],
  );
  assert.deepEqual(ties.rows[0], { times: 1, orders: 2 });
  const [negative] = await pending();
  assert.equal(negative.receiptId, mismatch);
  await assert.rejects(decide(ops, negative, { receiptId: old }), /授权或核验回执/);
  await assert.rejects(decide(ops, negative), /不一致/);
  await decide(ops, negative, { decision: "failed", reason: "回执中的持证人与申请主体不一致" });
  assert.equal((await call(buyer, "identityStatus")).realName, "failed");
  await call(buyer, "authorizeIdentityReview", authorization);
  const [retry] = await pending();
  assert.notEqual(retry.reviewId, waiting.reviewId);
  const expires = await seed(retry.reviewId, "matched");
  await db.query(
    "UPDATE soulmate_web.identity_sample_receipt SET checked_at=now()-interval '2 hours',valid_until=now()-interval '1 hour' WHERE id=$1",
    [expires],
  );
  await assert.rejects(decide(ops, retry, { receiptId: expires }), /授权或核验回执/);
  // Old evidence must also be invalid when reauthorization shares the same timestamp.
  await db.exec("BEGIN");
  const receiptId = await seed(retry.reviewId, "matched");
  const [current] = await pending();
  assert.equal(current.receiptId, receiptId);
  await assert.rejects(decide(other, current), /不可处理/);
  await assert.rejects(decide(buyer, current), /仅运营/);
  await assert.rejects(decide(ops, current, { reason: "" }), /依据/);
  await assert.rejects(decide(ops, current, { confirmed: false }), /依据/);
  await assert.rejects(rpc(ops, "opsReviewIdentity", { ...current, decision: "verified" }), /依据/);
  await db.query(
    "UPDATE soulmate_web.identity_review SET authorized_at=now()-interval '25 hours' WHERE id=$1",
    [current.reviewId],
  );
  await assert.rejects(decide(ops, current), /授权或核验回执/);
  await call(buyer, "authorizeIdentityReview", authorization);
  await assert.rejects(decide(ops, current), /授权或核验回执/);
  const valid = await seed(current.reviewId, "matched");
  await db.exec("COMMIT");
  const [review] = await pending();
  assert.equal(review.receiptId, valid);
  assert.equal((await decide(ops, review)).items.length, 0);
  await assert.rejects(decide(ops, review), /已变化/);
  const status = await call(buyer, "identityStatus");
  assert.equal(status.realName, "verified");
  assert.equal(status.presence, "unverified");
  const audit = (
    await db.query(
      `SELECT r.reviewed_by=soulmate_web.review_principal($1) AS reviewer,
    r.evidence_ref=e.id AND r.valid_until=e.valid_until AS linked, length(r.review_reason)>5 AS reason,
    has_table_privilege('service_role','soulmate_web.identity_sample_receipt','INSERT') AS forge,
    has_function_privilege('service_role','public.soulmate_web_call_before_review_055(text,text,jsonb,uuid)','EXECUTE') AS bypass
   FROM soulmate_web.identity_review r JOIN soulmate_web.identity_sample_receipt e ON e.review_id=r.id WHERE e.id=$2`,
      [ops, valid],
    )
  ).rows[0];
  assert.deepEqual(audit, {
    reviewer: true,
    linked: true,
    reason: true,
    forge: false,
    bypass: false,
  });
});
