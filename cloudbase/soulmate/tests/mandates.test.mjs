import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { scoreCandidate } from "../functions/soulmate/broker-match.js";
import { prepareMigration } from "../scripts/prepare-migration.mjs";
import { database } from "./fixture.mjs";

const summary = { city: "上海", area: "宝山", rooms: "三居", budget: "500万以内" };

async function setup(t, group = null, { rooms = summary.rooms, until } = {}) {
  const { db, rpc } = await database({ until });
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
      rooms,
      preferences: "PRIVATE-FAMILY",
      commute: "PRIVATE-WORK",
      dealBreakers: "PRIVATE-REQUIREMENT",
      kitchenPref: "PRIVATE-KITCHEN",
      orientationPref: "PRIVATE-ORIENTATION",
      communityPref: "PRIVATE-COMMUNITY",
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
  await write(buyer, "confirmExclusive", { ...ref, exclusiveVersion: 1 });
  await write(broker, "accept", { ...ref, exclusiveVersion: 1 });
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

async function recommendationFixture(t, group = null, options) {
  const f = await setup(t, group, options);
  const { db, rpc, buyer, seller, addBroker, grant, listing } = f;
  const peer = await addBroker("second-broker");
  const business = (p, action, input = {}) =>
    rpc(p.owner, action === "board" ? "businessRead" : "business", {
      assistantId: p.bot,
      channel: "business",
      action,
      input: { ...input, _fingerprint: action },
      label: "测试授权",
    });
  const shared = await business(buyer, "confirm", {
    demand: grant.source,
    revision: 1,
    city: "上海",
    audience: "approved_city_brokers",
  });
  const handoff = shared.state.business.demand.handoff.id;
  const visibility = (brokerVisible, consentVersion) =>
    rpc(seller.owner, "sellerMarket", {
      assistantId: seller.bot,
      action: "visibility",
      listing,
      revision: 1,
      brokerVisible,
      consentVersion,
    });
  const opt = (p, enabled, recommendationVersion = 1) =>
    p.call("recommendations", {
      source: p === seller ? listing : grant.source,
      revision: 1,
      enabled,
      recommendationVersion,
    });
  const matches = (p, arg = { action: "overview" }) =>
    rpc(p.owner, "brokerMatch", { assistantId: p.bot, ...arg });
  const invite = {
    action: "invite",
    listingId: listing,
    listingRevision: 1,
    demandId: grant.source,
    demandRevision: 1,
    consentVersion: 1,
    handoffId: handoff,
  };
  const direct = () =>
    rpc(buyer.owner, "directConnect", { action: "overview", assistantId: buyer.bot });
  const board = async (p) => (await business(p, "board")).result;
  const offer = (p) => business(p, "offer", { handoff });
  const assign = async (p) => {
    const data = p === buyer ? grant : { ...grant, source: listing, consentVersion: 1 };
    const { id } = await p.call("grant", data);
    return { id, revision: 1, exclusiveVersion: 1 };
  };
  const atBoundary = async (offset) => {
    // One simple query uses the same statement_timestamp for the clock shift and permission check.
    const results = await db.exec(`
      UPDATE soulmate_web.mandate_exclusive SET
        accepted_at=statement_timestamp()-interval '72 hours'+interval '${offset} seconds',
        confirmed_at=statement_timestamp()-interval '72 hours'+interval '${offset} seconds',
        started_at=statement_timestamp()-interval '72 hours'+interval '${offset} seconds',
        expires_at=statement_timestamp()+interval '${offset} seconds'
      WHERE ended_at IS NULL;
      SELECT extract(epoch FROM e.expires_at-statement_timestamp())::numeric AS seconds,
        soulmate_web.mandate_contact_allowed(m.room,m.kind,m.source_id,b.actor) AS allowed
      FROM soulmate_web.mandate m JOIN soulmate_web.mandate_exclusive e ON e.mandate_id=m.id
      JOIN soulmate_web.mandate_broker b ON b.room=m.room AND b.actor<>m.broker_id;
    `);
    const [row] = results[1].rows;
    assert.equal(Number(row.seconds), offset);
    return row.allowed;
  };
  return {
    ...f,
    peer,
    opt,
    visibility,
    matches,
    invite,
    board,
    offer,
    assign,
    atBoundary,
    direct,
    business,
  };
}

for (const rooms of ["至少三房", "只要三房", "不限"]) {
  test(`buyer room constraint ${rooms}: preview, recommendations, draft and post share only the approved summary`, async (t) => {
    const { buyer, broker, peer, seller, opt, matches, board, grant, visibility, invite, rpc } =
      await recommendationFixture(t, rooms === "只要三房" ? "rooms-review" : null, { rooms });
    const expected = { ...summary, rooms };
    if (rooms === "不限") delete expected.rooms;
    const [source] = (await buyer.call()).sources;
    assert.deepEqual(source.summary, expected);
    const overview = await rpc(buyer.owner, "directConnect", {
      assistantId: buyer.bot,
      action: "overview",
    });
    assert.deepEqual(overview.demandSummary, expected);
    const inspection = await rpc(buyer.owner, "directConnect", {
      assistantId: buyer.bot,
      action: "inspectListingData",
      listingId: invite.listingId,
    });
    assert.deepEqual(inspection.demandSummary, expected);
    assert.deepEqual((await matches(broker)).demands, []);
    assert.deepEqual(await board(broker), []);
    await opt(buyer, true, source.recommendationVersion);
    assert.deepEqual((await broker.call()).work, []);
    assert.deepEqual((await board(broker))[0].summary, expected);
    const [demand] = (await matches(broker)).demands;
    assert.deepEqual(demand.summary, expected);
    const fits = (layout) =>
      !!scoreCandidate({ city: "上海", area: "宝山", price: 490, rooms: layout }, demand);
    assert.equal(fits("两房"), rooms === "不限");
    assert.equal(fits("三房"), true);
    assert.equal(fits("四房"), rooms !== "只要三房");
    await visibility(true, 0);
    await opt(seller, true);
    assert.deepEqual((await matches(broker, invite)).match.demand.summary, expected);
    assert.equal((await matches(seller)).matches[0].demand.summary.rooms, undefined);
    await opt(buyer, false, 2);
    assert.deepEqual(await board(broker), []);
    const withdrawn = await matches(broker);
    assert.deepEqual(withdrawn.demands, []);
    assert.deepEqual(withdrawn.matches[0].demand.summary, {});

    for (const scope of ["prepare", "post"]) {
      const { id } = await buyer.call("grant", { ...grant, scope });
      const ref = { id, revision: source.revision };
      assert.deepEqual((await broker.call()).work[0].summary, expected);
      assert.deepEqual((await peer.call()).work, []);
      assert.deepEqual((await matches(peer)).demands, []);
      if (!expected.rooms) await assert.rejects(broker.call("prepare", { ...ref, focus: "rooms" }));
      await broker.call("prepare", { ...ref, focus: expected.rooms ? "rooms" : "city" });
      assert.deepEqual((await buyer.call()).sources[0].summary, expected);
      assert.deepEqual((await seller.call()).requests, []);
      if (scope === "prepare") {
        await assert.rejects(broker.call("post", ref));
        await buyer.call("confirm", ref);
      } else await broker.call("post", ref);
      assert.deepEqual((await seller.call()).requests[0].summary, expected);
      await buyer.call("revoke", ref);
      assert.deepEqual((await broker.call()).work, []);
      assert.deepEqual((await seller.call()).requests, []);
    }
  });
}

test("only a complete layout can extend a broker preview", async (t) => {
  const { db, buyer, grant } = await setup(t);
  for (const [value, expected] of [
    ["至少 4 室 2 厅", "至少4室2厅"],
    ["不少于两居", "不少于两居"],
    ["四房起步", "四房起步"],
    ["两房及以上", "两房及以上"],
    ["必须是二居", "必须是二居"],
    ["只看四房", "只看四房"],
    ["户型不限", undefined],
    ["待确认", undefined],
    ["至少三房，PRIVATE-FAMILY", undefined],
    ["只要三房带书房", undefined],
    ["至少12345678房", undefined],
  ]) {
    await db.query(
      "UPDATE anjia.demand_version SET fields=jsonb_set(fields,'{rooms}',to_jsonb($2::text)) WHERE demand_id=$1",
      [grant.source, value],
    );
    assert.equal((await buyer.call()).sources[0].summary.rooms, expected, value);
  }
});

test("a new demand revision needs fresh room consent, even when the old handoff is replaced", async (t) => {
  const { buyer, broker, grant, business, invite, opt, matches, board } =
    await recommendationFixture(t, null, { rooms: "至少三房" });
  const { id } = await buyer.call("grant", grant);
  await opt(buyer, true);
  const ref = { demand: grant.source, revision: 1 };
  await business(buyer, "withdraw", { ...ref, handoff: invite.handoffId });
  assert.deepEqual((await matches(broker)).demands, []);
  await business(buyer, "save", { ...ref, fields: { ...summary, rooms: "只要四房" } });
  await business(buyer, "confirm", {
    ...ref,
    revision: 2,
    city: "上海",
    audience: "approved_city_brokers",
  });
  const [next] = (await buyer.call()).sources;
  assert.equal(next.summary.rooms, "只要四房");
  assert.equal(next.recommendations, false);
  assert.deepEqual((await broker.call()).work, []);
  assert.deepEqual((await matches(broker)).demands, []);
  assert.deepEqual(await board(broker), []);
  await assert.rejects(buyer.call("grant", grant));
  await assert.rejects(opt(buyer, true, 2));
  await assert.rejects(broker.call("prepare", { id, revision: 1, focus: "rooms" }));
});

test("056 leaves previous grants, recommendations and independent direct visibility at their original scope", async (t) => {
  const { db, rpc, broker, buyer, seller, opt, matches, board, grant } =
    await recommendationFixture(t, null, { rooms: "至少三房", until: "055" });
  const [prior] = (await buyer.call()).sources;
  assert.equal(prior.summary.rooms, undefined);
  await opt(buyer, true);
  const { id } = await buyer.call("grant", grant);
  await rpc(buyer.owner, "directConnect", {
    assistantId: buyer.bot,
    action: "toggleSellerShare",
    sellerVisible: true,
  });
  await db.exec(
    await prepareMigration(
      fileURLToPath(new URL("../migrations/056_mandate_rooms.sql", import.meta.url)),
    ),
  );
  assert.deepEqual((await broker.call()).work[0].summary, prior.summary);
  assert.deepEqual((await board(broker))[0].summary, prior.summary);
  assert.deepEqual((await matches(broker)).demands[0].summary, prior.summary);
  assert.deepEqual((await buyer.call()).sources[0].recommendationSummary, prior.summary);
  await opt(buyer, false, 2);
  const [mixed] = (await buyer.call()).sources;
  assert.deepEqual(mixed.summary, prior.summary);
  assert.equal(mixed.recommendationSummary.rooms, "至少三房");
  await opt(buyer, true, 3);
  assert.equal((await matches(broker)).demands[0].summary.rooms, "至少三房");
  assert.deepEqual((await broker.call()).work[0].summary, prior.summary);
  await buyer.call("revoke", { id, revision: 1 });
  assert.equal((await buyer.call()).sources[0].summary.rooms, "至少三房");
  const direct = await rpc(seller.owner, "directConnect", {
    assistantId: seller.bot,
    action: "overview",
  });
  assert.deepEqual(direct.buyerLeads[0].summary, prior.summary);
});

test("two signatures on one version, idempotent requests, broker-first and principal-first renewal", async (t) => {
  const { buyer, broker, addBroker, grant, db } = await setup(t);
  const peer = await addBroker("another");
  const {
    rows: [acl],
  } = await db.query(`
    SELECT has_function_privilege('service_role','soulmate_web.mandate_call_032(text,jsonb,uuid)','EXECUTE') AS old,
      has_table_privilege('authenticated','soulmate_web.mandate_exclusive','SELECT') AS inspect,
      has_table_privilege('service_role','soulmate_web.mandate_recommendation','UPDATE') AS override
  `);
  assert.deepEqual(acl, { old: false, inspect: false, override: false });
  if (
    (
      await db.query(
        "SELECT to_regprocedure('soulmate_web.identity_requirement(text,text,jsonb)') IS NOT NULL AS installed",
      )
    ).rows[0].installed
  ) {
    const { rows } = await db.query(
      `SELECT soulmate_web.identity_requirement($1,'mandates',
      jsonb_build_object('action',action)) AS needed FROM unnest(ARRAY['confirmExclusive','renewExclusive','releaseExclusive']) action`,
      [buyer.owner],
    );
    assert.deepEqual(
      rows.map((r) => r.needed),
      ["real_name", "real_name", null],
    );
  }
  const { id } = await buyer.call("grant", grant);
  const ref = { id, revision: 1, exclusiveVersion: 1 };
  const state = async () => (await buyer.call()).sources[0].assignment.exclusive;
  assert.equal((await state()).status, "none");
  for (const [p, act, delta] of [
    [buyer, "accept", {}],
    [broker, "confirmExclusive", {}],
    [peer, "accept", {}],
    [broker, "accept", { revision: 2 }],
    [buyer, "confirmExclusive", { exclusiveVersion: 2 }],
    [buyer, "confirmExclusive", { agreed: false }],
    [broker, "accept", { exclusiveVersion: undefined }],
    [buyer, "confirmExclusive", { expiresAt: "2099-01-01" }],
  ])
    await assert.rejects(p.call(act, { ...ref, ...delta }));
  const attempts = await Promise.allSettled([broker.call("accept", ref), peer.call("accept", ref)]);
  assert.deepEqual(
    attempts.map((a) => a.status),
    ["fulfilled", "rejected"],
  );
  assert.equal((await state()).status, "awaitingPrincipal");
  assert.equal((await state()).startedAt, null);
  const key = randomUUID();
  const result = await buyer.call("confirmExclusive", ref, key);
  assert.equal(result.exclusive.status, "active");
  assert.equal(result.exclusive.startedAt, result.exclusive.confirmedAt);
  assert.equal(
    Date.parse(result.exclusive.expiresAt) - Date.parse(result.exclusive.startedAt),
    72 * 3600000,
  );
  assert.deepEqual((await broker.call()).work[0].exclusive, result.exclusive);
  assert.deepEqual(await buyer.call("confirmExclusive", ref, key), result);
  assert.deepEqual(await broker.call("accept", ref), result);
  await assert.rejects(buyer.call("renewExclusive", ref));
  await assert.rejects(buyer.call("releaseExclusive", ref, key));
  await buyer.call("releaseExclusive", ref);
  assert.equal((await state()).status, "released");
  await assert.rejects(buyer.call("confirmExclusive", ref));
  await buyer.call("renewExclusive", ref);
  assert.equal((await state()).status, "awaitingBroker");
  assert.equal((await state()).expiresAt, null);
  await assert.rejects(broker.call("accept", ref));
  const next = { ...ref, exclusiveVersion: 2 };
  await broker.call("accept", next);
  assert.equal((await state()).startedAt, (await state()).acceptedAt);
  await assert.rejects(buyer.call("releaseExclusive", ref));
  await broker.call("resign", next);
  assert.deepEqual((await broker.call()).work, []);
  assert.equal((await buyer.call()).history[0].exclusive.endReason, "resigned");
  assert.deepEqual(
    (
      await db.query(
        "SELECT version,end_reason FROM soulmate_web.mandate_exclusive ORDER BY version",
      )
    ).rows,
    [
      { version: 1, end_reason: "released" },
      { version: 2, end_reason: "resigned" },
    ],
  );
});

test("buyer exclusivity blocks second broker from board, old offers, new and cached invitations, never direct", async (t) => {
  const f = await recommendationFixture(t);
  const {
    db,
    buyer,
    broker,
    peer,
    seller,
    board,
    offer,
    matches,
    invite,
    opt,
    visibility,
    direct,
    assign,
    atBoundary,
  } = f;
  await visibility(true, 0);
  assert.equal((await peer.call()).market.length, 1);
  assert.deepEqual((await matches(peer)).listings, []);
  await assert.rejects(matches(peer, invite));
  await opt(buyer, true);
  await opt(seller, true);
  await assert.rejects(opt(buyer, false));
  assert.equal((await board(peer)).length, 1);
  assert.doesNotMatch(JSON.stringify(await board(peer)), /PRIVATE|13900000000/);
  assert.doesNotMatch(JSON.stringify(await matches(peer)), /PRIVATE|13900000000/);
  const original = await matches(peer, invite);
  const ref = await assign(buyer);
  await buyer.call("confirmExclusive", ref);
  assert.equal((await matches(peer)).demands.length, 1);
  const before = await direct();
  await broker.call("accept", ref);
  assert.equal((await matches(broker)).demands.length, 1);
  const restricted = await matches(peer);
  assert.deepEqual(restricted.demands, []);
  assert.equal(restricted.matches[0].id, original.match.id);
  assert.equal(restricted.matches[0].contactAllowed, false);
  assert.deepEqual(restricted.matches[0].demand.summary, {});
  assert.deepEqual(await board(peer), []);
  await assert.rejects(offer(peer), /授权/);
  await assert.rejects(matches(peer, invite), /专属/);
  await assert.rejects(
    db.query("UPDATE soulmate_web.broker_match SET status='open' WHERE id=$1", [original.match.id]),
    /专属/,
  );
  assert.deepEqual(await direct(), before);
  assert.equal((await matches(broker, invite)).match.status, "invited");
  assert.equal(await atBoundary(1), false);
  assert.equal(await atBoundary(0), true);
  assert.equal((await buyer.call()).sources[0].assignment.exclusive.status, "expired");
  assert.equal((await matches(peer)).demands.length, 1);
  assert.equal((await board(peer)).length, 1);
  await offer(peer);
  await assert.rejects(broker.call("accept", ref));
  await buyer.call("renewExclusive", ref);
  await broker.call("accept", { ...ref, exclusiveVersion: 2 });
  await opt(buyer, false, 2);
  await buyer.call("revoke", { id: ref.id, revision: 1 });
  assert.deepEqual(await board(peer), []);
  assert.deepEqual((await matches(broker)).demands, []);
  await assert.rejects(matches(peer, invite));
});

test("seller protection covers old listing links, changes never extend the term and withdrawal never republishes", async (t) => {
  const {
    db,
    seller,
    broker,
    buyer,
    peer,
    listing,
    assign,
    matches,
    visibility,
    opt,
    invite,
    direct,
  } = await recommendationFixture(t, "review-room");
  await opt(seller, true);
  await opt(buyer, true);
  assert.deepEqual((await matches(peer)).listings, []);
  assert.deepEqual((await peer.call()).market, []);
  await visibility(true, 0);
  const ref = await assign(seller);
  await broker.call("accept", ref);
  assert.equal((await matches(peer)).listings.length, 1);
  const visible = async () => (await direct()).directListings.some((item) => item.id === listing);
  assert.equal(await visible(), true);
  const { exclusive } = await seller.call("confirmExclusive", ref);
  assert.equal(await visible(), false);
  assert.deepEqual((await matches(peer)).listings, []);
  assert.deepEqual((await peer.call()).market, []);
  await assert.rejects(matches(peer, invite));
  assert.equal((await matches(broker)).listings.length, 1);
  await db.query("UPDATE anjia_workbench.listing SET price_wan=488,revision=2 WHERE id=$1", [
    listing,
  ]);
  assert.equal((await seller.call()).history[0].exclusive.expiresAt, exclusive.expiresAt);
  assert.deepEqual((await broker.call()).work, []);
  await db.query("UPDATE anjia_workbench.listing SET status='withdrawn' WHERE id=$1", [listing]);
  assert.equal((await seller.call()).history[0].exclusive.endReason, "withdrawn");
  assert.deepEqual((await matches(peer)).listings, []);
  assert.deepEqual((await seller.call()).sources, []);
  await assert.rejects(seller.call("renewExclusive", ref));
});

test("suspension and revoked visibility never revive private grants after restoration", async (t) => {
  const { db, seller, broker, buyer, peer, assign, visibility, matches } =
    await recommendationFixture(t, "suspension");
  const ref = await assign(buyer);
  await broker.call("accept", ref);
  await buyer.call("confirmExclusive", ref);
  await db.query("UPDATE anjia_workbench.broker SET status='suspended' WHERE account_id=$1", [
    broker.actor,
  ]);
  assert.equal((await buyer.call()).history[0].exclusive.endReason, "suspended");
  await db.query("UPDATE anjia_workbench.broker SET status='approved' WHERE account_id=$1", [
    broker.actor,
  ]);
  assert.deepEqual((await broker.call()).work, []);
  assert.deepEqual((await matches(peer)).demands, []);
  await visibility(true, 0);
  const sellerRef = await assign(seller);
  await broker.call("accept", sellerRef);
  await seller.call("confirmExclusive", sellerRef);
  await visibility(false, 1);
  await visibility(true, 2);
  assert.equal((await seller.call()).history[0].exclusive.endReason, "visibility");
  assert.deepEqual((await broker.call()).work, []);
  await assert.rejects(broker.call("accept", sellerRef));
});

test("old invite dispatch cannot replace missing authorization with a client-provided score", async () => {
  const { dispatch } = await import("../functions/soulmate/broker-match.js");
  const arg = {
    assistantId: randomUUID(),
    action: "invite",
    listingId: randomUUID(),
    listingRevision: 1,
    demandId: randomUUID(),
    demandRevision: 1,
    score: 100,
    reasons: ["forged"],
  };
  const calls = [];
  await assert.rejects(
    dispatch("owner", "brokerMatch", arg, randomUUID(), async (_owner, _op, data) => {
      calls.push(data.action);
      return { approved: true, listings: [], demands: [] };
    }),
    /授权/,
  );
  assert.deepEqual(calls, ["overview"]);
});

test("the old case delegation cannot bypass exclusivity and a completed sale never reopens the mandate", async (t) => {
  const { db, rpc, buyer, seller, broker, peer, listing, grant, assign, matches, opt, visibility } =
    await recommendationFixture(t);
  await visibility(true, 0);
  await opt(buyer, true);
  await opt(seller, true);
  const ref = await assign(buyer);
  await buyer.call("confirmExclusive", ref);
  await broker.call("accept", ref);
  const {
    rows: [c],
  } = await db.query(
    `INSERT INTO anjia.journey(listing_id,demand_id,buyer_id,seller_id,demand_revision,listing_revision)
     VALUES($1,$2,$3,$4,1,1) RETURNING id`,
    [listing, grant.source, buyer.actor, seller.actor],
  );
  await assert.rejects(
    rpc(buyer.owner, "business", {
      assistantId: buyer.bot,
      channel: "journey",
      action: "delegate",
      label: "委托经纪人",
      input: {
        case: c.id,
        revision: 1,
        data: { broker: peer.actor, consent: true },
        _fingerprint: "delegate",
      },
    }),
    /专属/,
  );
  await db.query("UPDATE anjia.journey SET status='completed',updated_at=now() WHERE id=$1", [
    c.id,
  ]);
  assert.equal((await buyer.call()).history[0].exclusive.endReason, "completed");
  assert.deepEqual((await matches(peer)).demands, []);
  assert.deepEqual((await matches(peer)).listings, []);
  assert.deepEqual((await peer.call()).market, []);
  await assert.rejects(buyer.call("grant", grant));
  await assert.rejects(opt(buyer, true, 3));
});

test("an old broker link preserves an existing appointment but cannot start another contact", async (t) => {
  const { db, buyer, seller, peer, broker, opt, visibility, matches, invite, assign } =
    await recommendationFixture(t);
  await visibility(true, 0);
  await opt(buyer, true);
  await opt(seller, true);
  const { match } = await matches(peer, invite);
  const {
    rows: [prior],
  } = await db.query(
    `WITH opened AS (
       UPDATE soulmate_web.broker_match SET status='open',case_id=gen_random_uuid()
        WHERE id=$1 RETURNING id,room,case_id
     )
     INSERT INTO soulmate_web.group_meetup(match_id,case_id,room,combination,title,scheduled_at,place,proposed_by,status)
     SELECT id,case_id,room,'all_three','已约看',now()+interval '1 day','现场','buyer','confirmed'
       FROM opened RETURNING id`,
    [match.id],
  );
  const ref = await assign(seller);
  await seller.call("confirmExclusive", ref);
  await broker.call("accept", ref);
  const group = await matches(peer, { action: "groupState", matchId: match.id });
  assert.equal(group.meetups[0].id, prior.id);
  assert.equal(group.meetups[0].status, "confirmed");
  assert.equal(group.match.contactAllowed, false);
  for (const action of ["createMeetup", "sendMessage"]) {
    await assert.rejects(matches(peer, { action, matchId: match.id }), /不能新增联系/);
  }
});

test("069: grant with enableRecommendations atomically enables recommendations and buyer handoff, and ops can preview encrypted listing deeds", async (t) => {
  const { db, rpc, buyer, seller, broker, grant } = await setup(t);
  const granted = await buyer.call("grant", {
    ...grant,
    enableRecommendations: true,
    recommendationVersion: 1,
  });
  assert.equal(granted.recommendations, true);
  assert.equal(granted.recommendationVersion, 2);

  const buyerState = await rpc(buyer.owner, "state", { assistantId: buyer.bot });
  assert.ok(buyerState.business.demand.handoff?.id);
  const buyerPanel = await buyer.call();
  assert.equal(buyerPanel.sources[0].recommendations, true);
  const brokerOverview = await rpc(broker.owner, "brokerMatch", {
    assistantId: broker.bot,
    action: "overview",
  });
  assert.ok(brokerOverview.demands.some((d) => d.demandId === grant.source));

  // Verify opsHome exposes deed evidence metadata and opsListingEvidence resolves the asset for ops only.
  await db.query(
    "INSERT INTO soulmate_web.account(owner_id) VALUES('ops-user') ON CONFLICT DO NOTHING",
  );
  await db.query(
    "INSERT INTO anjia.operator(account_id) VALUES(soulmate_web.principal('ops-user')) ON CONFLICT DO NOTHING",
  );
  const {
    rows: [asset],
  } = await db.query(
    `INSERT INTO soulmate_web.asset(assistant_id,cloud_path,file_id,name,mime,size_bytes)
     VALUES($1,'soulmate-private/deed-069.png','soulmate-private/deed-069.png','deed-069.png','image/png',1024)
     RETURNING id`,
    [seller.bot],
  );
  const {
    rows: [pendingListing],
  } = await db.query(
    `INSERT INTO anjia.listing(seller_id,title,city,area,rooms,price_wan,facts,publication_consent_at,status,revision)
     VALUES($1,'核验测试房源','上海','静安','三室一厅',680,'近地铁',now(),'pending',1)
     RETURNING id`,
    [seller.actor],
  );
  await db.query(
    `INSERT INTO anjia.journey_draft(author_id,seller_id,listing_id,revision,body)
     VALUES($1,$1,$2,1,$3::jsonb)`,
    [seller.actor, pendingListing.id, JSON.stringify({ evidence_ref: `asset:${asset.id}` })],
  );

  const opsHome = await rpc("ops-user", "opsHome", {});
  const found = opsHome.listings.find((item) => item.id === pendingListing.id);
  assert.deepEqual(found?.evidence, {
    kind: "asset",
    assetId: asset.id,
    name: "deed-069.png",
    mime: "image/png",
    uploaded: true,
  });

  const signed = await rpc("ops-user", "opsListingEvidence", { id: pendingListing.id });
  assert.deepEqual(signed, {
    bucket: "soulmate-private",
    path: "deed-069.png",
    mime: "image/png",
    name: "deed-069.png",
  });
  await assert.rejects(
    rpc(buyer.owner, "opsListingEvidence", { id: pendingListing.id }),
    /仅运营人员/,
  );
});
