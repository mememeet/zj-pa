import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { database } from "./fixture.mjs";

const require = createRequire(import.meta.url);
const { createService } = require("../functions/soulmate/service.js");
const { secretBox } = require("../functions/soulmate/provider.js");

test("seller turns keep one private home through corrections, retries and an explicit reviewed submission", async (t) => {
  const { db, rpc } = await database();
  t.after(() => db.close());
  const owner = "seller-fixture";
  await rpc(owner, "bootstrap");
  const create = async () => (await rpc(owner, "createAssistant", { role: "seller" })).assistant.id;
  const assistantId = await create(),
    other = await create();
  await rpc(owner, "registerRunner", { publicKey: "fixture", label: "fixture" });
  const service = createService({
    rpc,
    box: secretBox(Buffer.alloc(32, 7).toString("base64")),
    runtime: () => import("../.build/function/agent-runtime.mjs"),
  });
  await service.dispatch(owner, {
    op: "saveConnection",
    input: {
      label: "fixture",
      settings: { execution: "local", model: "fixture" },
      assistantIds: [assistantId, other],
    },
  });
  const read = async (id = assistantId) => rpc(owner, "state", { assistantId: id });
  async function start(text, id = assistantId, jobId) {
    if (!jobId) jobId = (await rpc(owner, "send", { assistantId: id, text, assets: [] })).runId;
    const scope = { assistantId: id, jobId, attemptId: randomUUID() };
    assert.ok((await rpc(owner, "jobClaim", { ...scope, mode: "local" })).claimed);
    const result = await service.agent.tool(owner, scope, "inspect_anjia", {}, randomUUID());
    assert.equal(result.role, "seller");
    return scope;
  }
  const finish = (scope, home) =>
    service.agent.finish(owner, scope, JSON.stringify({ reply: "收到。", title: "卖房", home }));
  assert.deepEqual((await read()).journeys.drafts, []);
  const first = await start("上海奉贤的三房，450万");
  const request = await service.agent.request(owner, first);
  assert.ok(
    !request.request.tools
      .find((t) => t.name === "propose_action")
      .inputSchema.properties.action.enum.includes("draftCreate"),
  );
  const record = await finish(first, {
    city: "上海",
    area: "奉贤",
    rooms: "三房",
    amount: "450万",
    priceKind: "挂牌价",
    features: "江景",
    identity_confirmed: true,
  });
  const [home] = record.journeys.drafts;
  assert.equal(home.body.unclassifiedWan, 450);
  assert.equal(home.body.askingWan, undefined);
  assert.equal(home.body.features, undefined);
  assert.equal(home.body.identity_confirmed, undefined);
  assert.equal(record.proposals.length, 0);
  assert.deepEqual((await read(other)).journeys.drafts, []);
  const second = await start("南桥、100平、三房2厅2卫，到手价");
  await service.agent.fail(owner, second, Error("timeout"));
  assert.equal((await read()).journeys.drafts[0].revision, 1);
  await rpc(owner, "retryRun", { assistantId, runId: second.jobId });
  const retry = await start("", assistantId, second.jobId);
  const changes = {
    block: "南桥",
    size: "100平",
    rooms: "三房2厅2卫",
    priceKind: "到手价",
    amount: "450万",
  };
  await assert.rejects(finish(second, changes));
  await finish(retry, changes);
  const saved = await read();
  assert.equal(saved.journeys.drafts.length, 1);
  const [d] = saved.journeys.drafts;
  assert.equal(d.id, home.id);
  assert.equal(d.revision, 2);
  assert.equal(d.body.netWan, 450);
  assert.equal(d.body.unclassifiedWan, null);
  assert.equal(d.body.price, undefined);
  assert.equal(d.body.rooms, changes.rooms);
  assert.equal(d.body.block, "南桥");
  assert.equal(d.body.size, "100平");
  const edited = await finish(await start("面积说错了，是103平，南北通透"), {
    size: "103平",
    features: "南北通透",
  });
  const [latest] = edited.journeys.drafts;
  assert.equal(latest.body.size, "103平");
  assert.equal(latest.body.rooms, changes.rooms);
  assert.equal(latest.body.netWan, 450);
  assert.equal(latest.body.features, "南北通透");
  assert.equal(edited.business.list.length, 0);
  const submit = (input, requestId = randomUUID(), id = assistantId) =>
    service.dispatch(owner, {
      op: "business",
      requestId,
      input: {
        assistantId: id,
        channel: "journey",
        action: "draftSubmit",
        input,
        label: "提交房屋审核",
      },
    });
  const review = {
    title: "测试房屋",
    city: "上海",
    area: "奉贤",
    rooms: changes.rooms,
    facts: "103平 南北通透",
    price: 470,
    evidence_ref: "fixture",
  };
  const input = {
    draft: d.id,
    revision: latest.revision,
    review,
    data: { identity_confirmed: true, rights_confirmed: true, share_confirmed: true },
  };
  await assert.rejects(submit({ ...input, data: {} }));
  await assert.rejects(submit({ ...input, review: { ...review, price: 0 } }));
  await assert.rejects(submit({ ...input, revision: 1 }));
  await assert.rejects(submit(input, randomUUID(), other));
  assert.equal((await read()).business.list.length, 0);
  const key = randomUUID();
  await submit(input, key);
  await submit(input, key);
  const result = await read();
  assert.equal(result.business.list.length, 1);
  assert.equal(result.business.list[0].status, "published");
  assert.equal(result.business.list[0].deedVerified, true);
  assert.equal(Number(result.business.list[0].price_wan), 470);
  assert.equal(result.journeys.drafts[0].listing_id, result.business.list[0].id);
  assert.equal(result.business.list[0].facts, review.facts);
  await finish(await start("应该是104平"), { size: "104平" });
  assert.equal((await read()).journeys.drafts[0].body.size, "103平");
});

test("an isolated seller's first partial answer survives re-entry and an unrelated query", async (t) => {
  const { db, rpc } = await database();
  t.after(() => db.close());
  const owner = "review-intake-fixture";
  await rpc(owner, "bootstrap");
  await db.query(
    "INSERT INTO soulmate_web.review_member(owner_id,seat,group_key) VALUES($1,'seller','intake-test')",
    [owner],
  );
  const assistantId = (await rpc(owner, "createAssistant", { role: "seller" })).assistant.id;
  const box = secretBox(Buffer.alloc(32, 3).toString("base64"));
  await rpc(owner, "saveConnection", {
    label: "fixture",
    settings: { execution: "cloud", baseUrl: "https://models.example.com/v1", model: "fixture" },
    secret: box.seal("fixture"),
    assistantIds: [assistantId],
  });
  const lib = await import("../.build/function/agent-runtime.mjs");
  const turns = [
    { city: "杭州" },
    { area: "西湖区", rooms: "两房", amount: "50万" },
    { amount: "450万", priceKind: "挂牌价" },
    {},
  ];
  const service = createService({
    rpc,
    box,
    runtime: async () => ({
      ...lib,
      PiCloudRuntime: class {
        async *run(request) {
          await request.executeTool("inspect_anjia", { home: turns.shift() }, "read");
          yield { type: "done", text: JSON.stringify({ reply: "收到。" }) };
        }
      },
    }),
  });
  const send = (text) =>
    service.dispatch(owner, { op: "send", input: { assistantId, text, assets: [] } });
  const first = await send("杭州");
  const home = first.journeys.drafts[0];
  assert.equal(home.body.city, "杭州");
  assert.equal(home.body.price, undefined);
  assert.equal((await rpc(owner, "state", { assistantId })).journeys.drafts[0].id, home.id);
  const second = await send("西湖区的两房，450万");
  assert.equal(second.journeys.drafts[0].body.unclassifiedWan, undefined);
  await send("挂牌价是450万");
  const after = await send("顺便问下别的小区是什么行情？");
  assert.equal(after.journeys.drafts.length, 1);
  assert.equal(after.journeys.drafts[0].body.askingWan, 450);
  assert.equal(after.journeys.drafts[0].revision, 3);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM anjia.journey_draft")).rows[0].n, 0);
});
