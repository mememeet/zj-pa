import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { database } from "./fixture.mjs";

const require = createRequire(import.meta.url);
const owner = `wechat:${"a".repeat(64)}`;
const op = "brokerIntake";
const sample = { kind: "personal", name: "示例甲", city: "上海", area: "宝山、静安", agreed: true };
const intent = { action: "intent", slot: "idFront", mime: "image/jpeg", size: 42 };
const fakeNumber = `${"0".repeat(17)}X`;

test("service signs only verified storage paths, never using client credentials", async () => {
  const { dispatch } = require("../functions/soulmate/broker-intake.js");
  const assistantId = randomUUID(),
    id = randomUUID(),
    request = randomUUID();
  const path = `${randomUUID()}/${id}.jpg`;
  const calls = [];
  const storage = () => ({
    createSignedUploadUrl: async (...args) => {
      calls.push(args);
      return { data: { fullSignedURL: "https://example.invalid/upload" } };
    },
    createSignedUrl: async (...args) => {
      calls.push(args);
      return { data: { signedUrl: "https://example.invalid/preview" } };
    },
  });
  const rpc = async (...args) => {
    calls.push(args);
    return { id, path };
  };
  const arg = { ...intent, assistantId };
  const invoke = (input, key = request) => dispatch(owner, op, input, key, rpc, storage);
  for (const bad of [
    { owner },
    { path },
    { credentials: {} },
    { mime: "text/plain" },
    { size: -1 },
    { slot: "other" },
    { assistantId: null },
  ])
    await assert.rejects(invoke({ ...arg, ...bad }));
  await assert.rejects(invoke(arg, null));
  assert.equal(calls.length, 0);
  assert.deepEqual(await invoke(arg), { id, url: "https://example.invalid/upload" });
  assert.deepEqual(calls[0], [owner, op, arg, request]);
  assert.deepEqual(calls[1], [path, { upsert: false }]);
  assert.deepEqual(
    await invoke({ action: "preview", applicationId: randomUUID(), slot: "idBack" }),
    { url: "https://example.invalid/preview" },
  );
  assert.deepEqual(calls[3], [path, 60]);
  await assert.rejects(
    dispatch(owner, op, arg, request, async () => ({ id, path: "../assets/foo.jpg" }), storage),
  );
});

test("private application lifecycle, owner and role boundaries, audited decisions and retry", async (t) => {
  const { db, rpc } = await database();
  t.after(() => db.close());
  const call = (who, arg, key) => rpc(who, op, arg, key);
  const assistantId = (await rpc(owner, "createAssistant", { role: "broker" })).assistant.id;
  const buyer = (await rpc(owner, "createAssistant", { role: "buyer" })).assistant.id;
  const other = "other-owner";
  const otherId = (await rpc(other, "createAssistant", { role: "broker" })).assistant.id;
  const reviewer = "fixture-reviewer";
  await rpc(reviewer, "bootstrap");
  await db.query("INSERT INTO anjia.operator VALUES(soulmate_web.principal($1))", [reviewer]);
  const queue = { action: "queue" };
  const { createService } = require("../functions/soulmate/service.js");
  const service = createService({ rpc });
  const asReviewer = (who) => service.dispatch(who, { op, input: queue, requestId: randomUUID() });
  assert.deepEqual(await asReviewer(reviewer), []);
  await assert.rejects(asReviewer(other));
  await assert.rejects(
    service.dispatch(owner, {
      op,
      input: { ...intent, assistantId: otherId },
      requestId: randomUUID(),
    }),
  );
  await assert.rejects(
    rpc(owner, "business", {
      assistantId,
      channel: "business",
      action: "applyBroker",
      input: { ...sample, verificationRef: "test" },
    }),
  );
  await assert.rejects(
    rpc(owner, "draft", { assistantId: assistantId.toUpperCase(), text: fakeNumber }),
    /证件/,
  );
  const board = () =>
    rpc(owner, "businessRead", { assistantId, channel: "business", action: "board", input: {} });
  const storage = await db.query(
    "SELECT public,file_size_limit::int AS max FROM storage.buckets WHERE id='soulmate-broker-private'",
  );
  assert.deepEqual(storage.rows, [{ public: false, max: 10485760 }]);
  assert.equal((await rpc(reviewer, "bootstrap")).brokerReviewer, true);
  for (const bad of [
    { assistantId: buyer },
    { assistantId: otherId },
    { owner: other },
    { size: 10485761 },
    { mime: "text/plain" },
    { slot: "wrong" },
  ])
    await assert.rejects(call(owner, { assistantId, ...intent, ...bad }));
  await assert.rejects(call(owner, { assistantId, ...intent }, null));
  await assert.rejects(call(owner, queue));
  for (const action of ["send", "draft"])
    await assert.rejects(rpc(owner, action, { assistantId, text: fakeNumber, assets: [] }), /证件/);
  const upload = async (who, bot, slot, key = randomUUID()) => {
    const arg = { ...intent, assistantId: bot, slot };
    const result = await call(who, arg, key);
    assert.deepEqual(await call(who, arg, key), result);
    await assert.rejects(call(who, { ...arg, size: 41 }, key));
    await db.query(
      "INSERT INTO storage.objects(bucket_id,name,metadata) VALUES('soulmate-broker-private',$1,$2)",
      [result.path, JSON.stringify({ size: 42, mimetype: "image/jpeg" })],
    );
    return result.id;
  };
  async function materials(who, bot) {
    const ids = {};
    for (const slot of ["idFront", "idBack", "qualification"])
      ids[slot] = await upload(who, bot, slot);
    return ids;
  }
  const docs = await materials(owner, assistantId);
  const submit = { action: "submit", assistantId, ...sample, documents: docs };
  const foreign = await upload(other, otherId, "idFront");
  for (const bad of [
    { agreed: false },
    { area: " " },
    { name: fakeNumber },
    { kind: "organization", organization: "测试机构" },
    { documents: { ...docs, idFront: foreign } },
    { documents: { ...docs, idFront: docs.idBack } },
    { documents: { ...docs, license: foreign } },
  ])
    await assert.rejects(call(owner, { ...submit, ...bad }));
  for (const patch of [
    "owner_id='other-owner'",
    'owner_id=NULL, metadata=\'{"size":1,"mimetype":"image/jpeg"}\'',
    'metadata=\'{"size":42,"mimetype":"image/png"}\'',
  ]) {
    await db.exec(`UPDATE storage.objects SET ${patch}`);
    await assert.rejects(call(owner, submit));
  }
  await db.exec(`UPDATE storage.objects SET metadata='{"size":42,"mimetype":"image/jpeg"}'`);
  await db.query(
    "UPDATE soulmate_web.broker_document SET expires_at=now()-interval '1 minute' WHERE id=$1",
    [docs.idBack],
  );
  await assert.rejects(call(owner, submit));
  await db.query(
    "UPDATE soulmate_web.broker_document SET expires_at=now()+interval '30 minutes' WHERE id=$1",
    [docs.idBack],
  );
  const key = randomUUID();
  assert.deepEqual(await call(owner, submit, key), { status: "pending" });
  assert.deepEqual(await call(owner, submit, key), { status: "pending" });
  await assert.rejects(call(owner, submit));
  await assert.rejects(call(owner, { assistantId, ...intent }));
  const state = () => rpc(owner, "state", { assistantId });
  const pending = await state();
  assert.equal(pending.business.broker.status, "pending");
  assert.equal(pending.business.brokerDraft.area, sample.area);
  assert.equal(pending.assets.length, 0);
  assert.equal(pending.messages.length, 1);
  await assert.rejects(board());
  const rows = await asReviewer(reviewer);
  assert.equal(rows.length, 1);
  for (const id of Object.values(docs)) assert.ok(!JSON.stringify([rows, pending]).includes(id));
  const applicationId = rows[0].applicationId;
  const preview = { action: "preview", applicationId, slot: "idFront" };
  const decide = { action: "decide", applicationId, approve: false, reason: "请补充清晰照片" };
  for (const who of [owner, other]) {
    await assert.rejects(call(who, preview));
    await assert.rejects(call(who, decide));
  }
  await db.query("DELETE FROM anjia.operator WHERE account_id=soulmate_web.principal($1)", [
    reviewer,
  ]);
  await assert.rejects(call(reviewer, preview));
  await assert.rejects(call(reviewer, decide));
  await db.query(
    "INSERT INTO anjia.operator VALUES(soulmate_web.principal($1)),(soulmate_web.principal($2))",
    [reviewer, owner],
  );
  await assert.rejects(call(owner, preview));
  await assert.rejects(call(owner, decide));
  assert.deepEqual(await call(owner, queue), []);
  assert.ok((await call(reviewer, preview)).path.includes(docs.idFront));
  await assert.rejects(call(reviewer, { ...decide, reason: " " }));
  await assert.rejects(call(reviewer, { ...decide, reason: fakeNumber }));
  const decisionId = randomUUID();
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await call(reviewer, decide, decisionId), { status: "returned" });
  assert.equal((await state()).business.broker.review_note, decide.reason);
  await assert.rejects(call(reviewer, preview));
  await assert.rejects(board());
  await assert.rejects(call(owner, submit));
  const organization = {
    ...submit,
    kind: "organization",
    organization: "示例机构",
    documents: {
      ...(await materials(owner, assistantId)),
      license: await upload(owner, assistantId, "license"),
    },
  };
  await assert.rejects(call(owner, organization));
  organization.documents.authorization = await upload(owner, assistantId, "authorization");
  await call(owner, organization);
  await assert.rejects(call(reviewer, { ...decide, approve: true, reason: "" }));
  const [next] = await call(reviewer, queue);
  assert.equal(next.kind, "organization");
  assert.equal(next.organization, organization.organization);
  assert.notEqual(next.applicationId, applicationId);
  const approve = { ...decide, applicationId: next.applicationId, approve: true, reason: "" };
  const license = { ...preview, applicationId: next.applicationId, slot: "license" };
  const { path } = await call(reviewer, license);
  const original = (await db.query("SELECT id FROM storage.objects WHERE name=$1", [path])).rows[0]
    .id;
  await db.query("UPDATE storage.objects SET id=gen_random_uuid() WHERE name=$1", [path]);
  await assert.rejects(call(reviewer, license));
  await assert.rejects(call(reviewer, approve));
  await db.query("UPDATE storage.objects SET id=$1 WHERE name=$2", [original, path]);
  await call(reviewer, approve);
  assert.equal((await state()).business.broker.status, "approved");
  await assert.rejects(call(owner, { assistantId, ...intent }));
  assert.deepEqual(
    (await db.query("SELECT decision,reason FROM anjia.review_event ORDER BY id")).rows,
    [
      { decision: "returned", reason: decide.reason },
      { decision: "approved", reason: "" },
    ],
  );
  assert.deepEqual((await board()).result, []);
  assert.equal(
    (
      await db.query(
        "SELECT count(*)::int n FROM soulmate_web.broker_application WHERE reviewer=soulmate_web.principal($1) AND reviewed_at IS NOT NULL AND decision IS NOT NULL",
        [reviewer],
      )
    ).rows[0].n,
    2,
  );
  await db.query(
    "UPDATE anjia.broker SET status='suspended' WHERE account_id=soulmate_web.principal($1)",
    [owner],
  );
  await assert.rejects(board());
  await assert.rejects(call(owner, { assistantId, ...intent }));
  await assert.rejects(call(owner, organization));
  await db.query(
    "INSERT INTO anjia.broker(account_id,name,city,status,verification_ref) VALUES(soulmate_web.principal($1),'示例乙','上海','approved','fixture')",
    [other],
  );
  const legacy = await rpc(other, "state", { assistantId: otherId });
  assert.equal(legacy.business.broker.status, "approved");
  await assert.rejects(call(other, { assistantId: otherId, ...intent }));
  for (const role of ["authenticated", "anon"]) {
    await db.exec(`SET ROLE ${role}`);
    assert.equal((await db.query("SELECT * FROM storage.objects")).rows.length, 0);
    await assert.rejects(db.query("SELECT * FROM soulmate_web.broker_document"));
    await assert.rejects(
      db.query("SELECT public.soulmate_web_call('fixture-reviewer','brokerIntake','{}',NULL)"),
    );
    await db.exec("RESET ROLE");
  }

  const broker = "group-broker";
  for (const [who, seat, group] of [
    [broker, "broker", "one"],
    ["one-ops", "ops", "one"],
    ["two-ops", "ops", "two"],
  ]) {
    await rpc(who, "bootstrap");
    await db.query(
      "INSERT INTO soulmate_web.review_member(owner_id,seat,group_key) VALUES($1,$2,$3)",
      [who, seat, group],
    );
  }
  const bot = (await rpc(broker, "createAssistant", { role: "broker" })).assistant.id;
  await call(broker, { ...submit, assistantId: bot, documents: await materials(broker, bot) });
  const [item] = await call("one-ops", queue);
  for (const who of [reviewer, "two-ops"]) {
    assert.deepEqual(await call(who, queue), []);
    await assert.rejects(call(who, { ...preview, applicationId: item.applicationId }));
    await assert.rejects(call(who, { ...decide, applicationId: item.applicationId }));
  }
  await db.query("UPDATE soulmate_web.review_member SET group_key='two' WHERE owner_id=$1", [
    broker,
  ]);
  for (const who of ["one-ops", "two-ops"]) {
    assert.deepEqual(await call(who, queue), []);
    await assert.rejects(call(who, { ...preview, applicationId: item.applicationId }));
  }
  await db.query("UPDATE soulmate_web.review_member SET group_key='one' WHERE owner_id=$1", [
    broker,
  ]);
  const legacyId = (await rpc("one-ops", "reviewOpsHome")).brokers[0].account_id;
  await assert.rejects(
    rpc("one-ops", "reviewOperation", {
      action: "reviewBroker",
      input: { id: legacyId, approve: true, reason: "" },
    }),
  );
  await call("one-ops", {
    ...decide,
    applicationId: item.applicationId,
    approve: true,
    reason: "",
  });
  assert.equal(
    (await rpc(broker, "state", { assistantId: bot })).business.broker.status,
    "approved",
  );
  assert.equal(
    (await db.query("SELECT count(*)::int n FROM anjia_workbench.review_event")).rows[0].n,
    1,
  );
});
