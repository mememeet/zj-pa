import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { database } from "./fixture.mjs";

const summary = { city: "上海", area: "宝山", rooms: "三居", budget: "500万以内" };

async function setup(t, group = null) {
  const { db, rpc } = await database();
  t.after(() => db.close());
  const ns = group ? "anjia_workbench" : "anjia";
  const person = async (owner, role, room = group) => {
    await rpc(owner, "bootstrap");
    if (room)
      await db.query(
        "INSERT INTO soulmate_web.review_member(owner_id,seat,group_key) VALUES($1,$2,$3)",
        [owner, role, room],
      );
    const bot = (await rpc(owner, "createAssistant", { role })).assistant.id;
    const actor = (
      await db.query(`SELECT soulmate_web.${room ? "review_principal" : "principal"}($1) AS id`, [
        owner,
      ])
    ).rows[0].id;
    const call = (action = "list", data = {}, request = randomUUID()) =>
      rpc(
        owner,
        "mandates",
        { assistantId: bot, action, ...(action === "list" ? {} : { agreed: true }), ...data },
        request,
      );
    return { owner, bot, actor, call };
  };
  const buyer = await person("test-buyer", "buyer"),
    seller = await person("test-seller", "seller");
  const addBroker = async (name, city = "上海", status = "approved", room = group) => {
    const p = await person(name, "broker", room);
    await db.query(
      "INSERT INTO " +
        (room ? "anjia_workbench" : "anjia") +
        ".broker(account_id,name,city,status,verification_ref) VALUES($1,$2,$3,$4,'PRIVATE-PROOF')",
      [p.actor, name, city, status],
    );
    return p;
  };
  const broker = await addBroker("test-broker");
  const source = randomUUID(),
    listing = randomUUID();
  await db.query(`INSERT INTO ${ns}.demand(id,owner_id) VALUES($1,$2)`, [source, buyer.actor]);
  await db.query(`INSERT INTO ${ns}.demand_version VALUES($1,1,$2,now())`, [
    source,
    JSON.stringify({
      ...summary,
      preferences: "PRIVATE-FAMILY",
      commute: "PRIVATE-WORK",
      size: "13900000000",
    }),
  ]);
  await db.query(
    "INSERT INTO " +
      ns +
      ".listing(id,seller_id,city,area,title,rooms,price_wan,facts,publication_consent_at,status) VALUES($1,$2,'上海','宝山','测试小区','三居',490,'PRIVATE-FACTS',now(),'published')",
    [listing, seller.actor],
  );
  await db.query(
    "INSERT INTO soulmate_web.workspace_record VALUES($1,'demand',$2,$3),($4,'listing',$5,$6)",
    [buyer.owner, source, buyer.bot, seller.owner, listing, seller.bot],
  );
  const grant = { source, revision: 1, consentVersion: 0, broker: broker.actor, scope: "post" };
  return { db, rpc, buyer, seller, broker, addBroker, grant, listing };
}

test("direct mandate is versioned and distinct from city sharing; a seller can offer only their own live listing", async (t) => {
  const { db, rpc, buyer, seller, broker, addBroker, grant, listing } = await setup(t);
  const other = await addBroker("other"),
    foreign = await addBroker("foreign", "杭州"),
    pending = await addBroker("pending", "上海", "pending");
  for (const p of [foreign, pending])
    await assert.rejects(buyer.call("grant", { ...grant, broker: p.actor }));
  await assert.rejects(pending.call());
  await assert.rejects(broker.call("list", { assistantId: buyer.bot }));
  await assert.rejects(buyer.call("grant", grant, null));
  await assert.rejects(buyer.call("grant", { ...grant, agreed: false }));
  await assert.rejects(buyer.call("grant", { ...grant, owner: broker.owner }));
  const sibling = (await rpc(buyer.owner, "createAssistant", { role: "buyer" })).assistant.id;
  await assert.rejects(buyer.call("grant", { ...grant, assistantId: sibling }));
  const [source] = (await buyer.call()).sources;
  assert.deepEqual(source.summary, summary);
  assert.deepEqual(source.brokers.map((b) => b.id).sort(), [broker.actor, other.actor].sort());
  const key = randomUUID(),
    receipt = await buyer.call("grant", grant, key);
  assert.deepEqual(await buyer.call("grant", grant, key), receipt);
  await assert.rejects(buyer.call("grant", { ...grant, broker: other.actor }, key));
  await assert.rejects(buyer.call("grant", { ...grant, broker: other.actor }));
  const ref = { id: receipt.id, revision: 1 };
  assert.equal((await other.call()).work.length, 0);
  assert.equal((await db.query("SELECT * FROM anjia.handoff")).rows.length, 0);
  const legacy = (
    await db.query(
      "INSERT INTO soulmate_web.assistant(owner_id,name,role,created_at) VALUES($1,'旧入口','broker',now()+interval '1 second') RETURNING id",
      [broker.owner],
    )
  ).rows[0].id;
  await assert.rejects(broker.call("list", { assistantId: legacy }));
  const panel = await broker.call();
  assert.equal(panel.work[0].id, ref.id);
  assert.doesNotMatch(JSON.stringify(panel), /PRIVATE|13900000000|test-buyer/);
  await assert.rejects(other.call("prepare", { ...ref, focus: "rooms" }));
  await assert.rejects(broker.call("post", ref));
  await assert.rejects(broker.call("prepare", { ...ref, focus: "preferences" }));
  await broker.call("prepare", { ...ref, focus: "rooms" });
  assert.equal((await seller.call()).requests.length, 0);
  await assert.rejects(broker.call("post", { ...ref, revision: 2 }));
  await broker.call("post", ref);
  const requests = (await seller.call()).requests;
  assert.equal(requests.length, 1);
  assert.equal(requests[0].label, "经纪人代发");
  assert.doesNotMatch(JSON.stringify(requests), /PRIVATE|13900000000|test-buyer/);
  await assert.rejects(
    seller.call("respond", { ...ref, listing: randomUUID(), listingRevision: 1 }),
  );
  await seller.call("respond", { ...ref, listing, listingRevision: 1 });
  assert.equal((await buyer.call()).sources[0].responses[0].source, listing);
  await db.query("UPDATE anjia.listing SET status='withdrawn' WHERE id=$1", [listing]);
  assert.deepEqual((await buyer.call()).sources[0].responses, []);
  await assert.rejects(other.call("revoke", ref));
  await buyer.call("revoke", ref);
  assert.equal((await broker.call()).work.length, 0);
  await assert.rejects(broker.call("post", ref));
  assert.equal((await db.query("SELECT * FROM anjia.demand")).rows.length, 1);
});

test("review isolation, owner approval and stale broker or demand invalidate access", async (t) => {
  const { db, buyer, seller, broker, addBroker, grant } = await setup(t, "group-a");
  for (const room of ["group-b", null]) {
    const outsider = await addBroker(`other-${room}`, "上海", "approved", room);
    await assert.rejects(buyer.call("grant", { ...grant, broker: outsider.actor }));
  }
  const { id } = await buyer.call("grant", { ...grant, scope: "prepare" });
  const ref = { id, revision: 1 };
  await broker.call("prepare", { ...ref, focus: "area" });
  await assert.rejects(broker.call("post", ref));
  await buyer.call("confirm", ref);
  assert.equal((await seller.call()).requests.length, 1);
  await db.query("UPDATE anjia_workbench.broker SET status='suspended' WHERE account_id=$1", [
    broker.actor,
  ]);
  await assert.rejects(broker.call());
  assert.equal((await seller.call()).requests.length, 0);
  assert.equal((await buyer.call()).sources[0].inactiveId, id);
  await db.query(
    "UPDATE anjia_workbench.broker SET status='approved',city='北京' WHERE account_id=$1",
    [broker.actor],
  );
  assert.equal((await broker.call()).work.length, 0);
  await db.query("UPDATE anjia_workbench.broker SET city='上海' WHERE account_id=$1", [
    broker.actor,
  ]);
  await db.query("INSERT INTO anjia_workbench.demand_version VALUES($1,2,$2,now())", [
    grant.source,
    JSON.stringify(summary),
  ]);
  await db.query("UPDATE anjia_workbench.demand SET revision=2 WHERE id=$1", [grant.source]);
  assert.deepEqual((await broker.call()).work, []);
  await assert.rejects(buyer.call("grant", grant));
  await assert.rejects(broker.call("prepare", { ...ref, focus: "area" }));
  await buyer.call("grant", { ...grant, revision: 2 });
  assert.equal((await broker.call()).work[0].revision, 2);
  assert.equal((await db.query("SELECT * FROM anjia.demand")).rows.length, 0);
});

test("seller broker consent is required, cycled visibility cannot revive old posts, and no duplicate listing is created", async (t) => {
  const { db, rpc, seller, buyer, broker, grant, listing, addBroker } = await setup(
    t,
    "seller-group",
  );
  const visibility = (consentVersion, brokerVisible) =>
    rpc(seller.owner, "sellerMarket", {
      assistantId: seller.bot,
      action: "visibility",
      listing,
      revision: 1,
      consentVersion,
      brokerVisible,
    });
  const posted = async () =>
    (
      await db.query("SELECT soulmate_web.seller_broker_posted($1,$2) AS ok", [
        buyer.owner,
        listing,
      ])
    ).rows[0].ok;
  const input = { ...grant, source: listing, consentVersion: 1 };
  await assert.rejects(seller.call("grant", input));
  await db.query("UPDATE anjia_workbench.listing SET title='小区 13900000000' WHERE id=$1", [
    listing,
  ]);
  const foreign = await addBroker("another-city", "北京");
  const peer = await addBroker("local-peer");
  assert.deepEqual((await peer.call()).market, []);
  await visibility(0, true);
  assert.deepEqual((await foreign.call()).market, []);
  assert.deepEqual((await peer.call()).market, [
    { title: "在售房源", city: "上海", area: "宝山", price: 490, rooms: "三居" },
  ]);
  const { id } = await seller.call("grant", input);
  const ref = { id, revision: 1 };
  await broker.call("prepare", { ...ref, focus: "price" });
  assert.equal(await posted(), false);
  await broker.call("post", ref);
  assert.equal(await posted(), true);
  assert.doesNotMatch(JSON.stringify(await broker.call()), /PRIVATE-FACTS|13900000000/);
  const found = await rpc(buyer.owner, "businessRead", {
    assistantId: buyer.bot,
    channel: "business",
    action: "listings",
    input: { city: "上海" },
  });
  assert.equal(found.result.list.find((row) => row.id === listing).brokerPosted, true);
  assert.deepEqual((await broker.call()).market, []);
  await visibility(1, false);
  assert.deepEqual((await peer.call()).market, []);
  assert.equal(await posted(), false);
  await visibility(2, true);
  assert.deepEqual((await broker.call()).work, []);
  await assert.rejects(seller.call("grant", input));
  const fresh = await seller.call("grant", { ...input, consentVersion: 3 });
  await broker.call("prepare", { id: fresh.id, revision: 1, focus: "rooms" });
  await db.query("UPDATE anjia_workbench.listing SET status='withdrawn' WHERE id=$1", [listing]);
  await assert.rejects(broker.call("post", { id: fresh.id, revision: 1 }));
  assert.deepEqual((await broker.call()).work, []);
  assert.equal((await db.query("SELECT * FROM anjia_workbench.listing")).rows.length, 1);
});

test("dispatch rejects injected identity, credential, arbitrary draft and invalid request IDs", async () => {
  const { dispatch } = await import("../functions/soulmate/mandates.js");
  const arg = {
    assistantId: randomUUID(),
    action: "prepare",
    revision: 1,
    id: randomUUID(),
    agreed: true,
    focus: "area",
  };
  const req = randomUUID();
  const rpc = async (...args) => args;
  for (const extra of [
    { owner: "other" },
    { credentials: "x" },
    { summary: {} },
    { revision: "1" },
    { agreed: 1 },
    { focus: "text" },
  ])
    await assert.rejects(dispatch("mine", "mandates", { ...arg, ...extra }, req, rpc));
  await assert.rejects(dispatch("mine", "mandates", arg, "bad", rpc));
  assert.deepEqual(await dispatch("mine", "mandates", arg, req, rpc), [
    "mine",
    "mandates",
    arg,
    req,
  ]);
});

test("a seller reply leads into a normal buyer consultation without delegating its case", async (t) => {
  const { createService } = await import("../functions/soulmate/service.js");
  const { rpc, buyer, seller, broker, grant, listing } = await setup(t, "contact");
  const service = createService({ rpc });
  const call = (person, op, input) =>
    service.dispatch(person.owner, {
      op,
      input: { assistantId: person.bot, ...input },
      requestId: randomUUID(),
    });
  const write = (p, action, body) => call(p, "mandates", { action, ...body, agreed: true });
  const { id } = await write(buyer, "grant", grant);
  const ref = { id, revision: 1 };
  await write(broker, "prepare", { ...ref, focus: "budget" });
  await write(broker, "post", ref);
  const [request] = (await call(seller, "mandates", { action: "list" })).requests;
  assert.equal(request.id, id);
  const [choice] = request.choices;
  await write(seller, "respond", {
    ...ref,
    listing: choice.source,
    listingRevision: choice.revision,
  });
  const [response] = (await call(buyer, "mandates", { action: "list" })).sources[0].responses;
  assert.equal(response.source, listing);
  const opened = await call(buyer, "business", {
    channel: "journey",
    action: "open",
    input: {
      listing: response.source,
      listing_revision: response.revision,
      demand: grant.source,
      demand_revision: grant.revision,
      data: { consult_consent: true, question: "请核实看房时间。" },
    },
    label: "发起咨询",
  });
  assert.ok(opened.result.id);
  assert.equal((await call(seller, "state", {})).journeys.cases[0].id, opened.result.id);
  assert.deepEqual((await call(broker, "state", {})).journeys.cases, []);
  await write(buyer, "revoke", ref);
  assert.equal((await call(seller, "state", {})).journeys.cases[0].id, opened.result.id);
});

test("withdrawing one kind of consent keeps the other independent, and revoked receipts grant nothing", async (t) => {
  const { buyer, broker, grant, db, rpc } = await setup(t);
  const { createService } = await import("../functions/soulmate/service.js");
  const service = createService({ rpc });
  const run = (action, input) =>
    service.dispatch(buyer.owner, {
      op: "business",
      requestId: randomUUID(),
      input: { assistantId: buyer.bot, channel: "business", action, input, label: "测试授权" },
    });
  const version = { demand: grant.source, revision: 1 };
  const share = () =>
    run("confirm", { ...version, city: "上海", audience: "approved_city_brokers" });
  const shared = await share();
  const req = randomUUID();
  const { id } = await buyer.call("grant", grant, req);
  const handoff = shared.state.business.demand.handoff.id;
  await run("withdraw", { ...version, handoff });
  assert.equal((await broker.call()).work[0].id, id);
  await share();
  const ref = { id, revision: 1 };
  const undo = randomUUID();
  const receipt = await buyer.call("revoke", ref, undo);
  assert.deepEqual(await buyer.call("revoke", ref, undo), receipt);
  await assert.rejects(buyer.call("grant", grant, req));
  assert.equal((await broker.call()).work.length, 0);
  assert.equal(
    (await db.query("SELECT * FROM anjia.handoff WHERE closed_at IS NULL")).rows.length,
    1,
  );
  assert.deepEqual(
    (
      await db.query(
        "SELECT has_table_privilege('authenticated','soulmate_web.mandate_active','SELECT') AS see,has_table_privilege('service_role','soulmate_web.mandate','UPDATE') AS edit,has_function_privilege('anon','public.soulmate_web_call(text,text,jsonb,uuid)','EXECUTE') AS execute",
      )
    ).rows,
    [{ see: false, edit: false, execute: false }],
  );
});

test("legacy free text buyer creation keeps an explicit city for the same-city mandate list", async () => {
  const { normalize } = await import("../functions/soulmate/business.js");
  const fields = (text) => normalize("create", { text }).fields;
  assert.equal(fields("上海宝山三房，预算500万以内").city, "上海");
  assert.equal(fields("上海宝山三房").area, "宝山");
  assert.equal(fields("北京市朝阳区两居").area, "朝阳");
  assert.equal(fields("不考虑上海宝山三房").city, undefined);
  assert.equal(fields("上海，杭州").city, undefined);
});
