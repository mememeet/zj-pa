import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { database } from "./fixture.mjs";

const require = createRequire(import.meta.url);
const { createService } = require("../functions/soulmate/service.js");
const review = {
  title: "花园",
  city: "上海",
  area: "宝山",
  rooms: "三房",
  price: 470,
  facts: "通风",
  evidence_ref: "PRIVATE-EVIDENCE",
};
const data = { identity_confirmed: true, rights_confirmed: true, share_confirmed: true };

async function setup(t) {
  const { db, rpc } = await database();
  t.after(() => db.close());
  const service = createService({ rpc });
  async function bot(owner, role = "seller", group = "group") {
    await rpc(owner, "bootstrap");
    if (group)
      await db.query(
        "INSERT INTO soulmate_web.review_member(owner_id,seat,group_key) VALUES($1,$2,$3)",
        [owner, role, group],
      );
    if (role === "ops") return;
    const assistantId = (await rpc(owner, "createAssistant", { role })).assistant.id;
    const business = async (action, input, channel = "journey") =>
      (
        await service.dispatch(owner, {
          op: "business",
          input: { assistantId, channel, action, input, label: action },
        })
      ).result;
    const market = (arg, requestId = randomUUID()) =>
      service.dispatch(owner, { op: "sellerMarket", input: { assistantId, ...arg }, requestId });
    const state = () => rpc(owner, "state", { assistantId });
    const submit = (d, extra = {}) =>
      business("draftSubmit", {
        draft: d.id,
        revision: d.revision,
        data,
        review: { ...review },
        ...extra,
      });
    return { owner, assistantId, business, market, state, submit };
  }
  await bot("ops", "ops");
  const audit = (id, approve) =>
    service.dispatch("ops", {
      op: "reviewOperation",
      input: {
        action: "reviewListing",
        input: { id, revision: 1, approve, reason: approve ? "" : "需要补正面积" },
      },
    });
  const seller = await bot("seller");
  const draft = await seller.business("draftCreate", {
    data: { ...review, plan: "PRIVATE-plan", netWan: 401 },
  });
  return { db, rpc, bot, audit, seller, draft };
}

test("visibility is scoped, replay safe and invalidated by withdrawal and delisting", async (t) => {
  const { db, rpc, bot, audit, seller, draft } = await setup(t);
  const broker = await bot("broker", "broker");
  const outsider = await bot("outsider", "broker", "other");
  const other = await bot("other");
  const listing = (await seller.submit(draft)).listing_id;
  const visible = async (viewer) =>
    (
      await db.query(
        "SELECT soulmate_web.seller_broker_visible($1,$2) AS visible, soulmate_web.seller_consent_version($1,$2) AS v",
        [viewer.owner, listing],
      )
    ).rows[0];
  const on = { action: "visibility", listing, revision: 1, consentVersion: 0, brokerVisible: true };
  assert.equal((await seller.state()).business.list[0].brokerVisible, false);
  await assert.rejects(seller.market(on));
  await audit(listing, true);
  assert.deepEqual(await visible(broker), { visible: false, v: 0 });
  await assert.rejects(other.market(on));
  await assert.rejects(broker.market(on));
  await assert.rejects(
    rpc(other.owner, "sellerMarket", { assistantId: seller.assistantId, ...on }),
  );
  const sibling = (await rpc(seller.owner, "createAssistant", { role: "seller" })).assistant.id;
  await assert.rejects(rpc(seller.owner, "sellerMarket", { assistantId: sibling, ...on }));
  await assert.rejects(seller.market({ ...on, brokerVisible: "true" }));
  await assert.rejects(seller.market({ ...on, owner: "seller" }));
  await assert.rejects(seller.market(on, "invalid"));
  await assert.rejects(
    rpc(seller.owner, "sellerMarket", { assistantId: seller.assistantId, ...on }, null),
  );
  const key = randomUUID();
  const first = await seller.market(on, key);
  assert.deepEqual(first, { brokerVisible: true, consentVersion: 1 });
  assert.deepEqual(await visible(broker), { visible: true, v: 1 });
  assert.equal((await visible(outsider)).visible, false);
  assert.equal((await visible({ owner: "normal" })).visible, false);
  const off = { ...on, consentVersion: 1, brokerVisible: false };
  await assert.rejects(seller.market(off, key));
  await seller.market(off);
  assert.deepEqual(await seller.market(on, key), first);
  assert.equal((await visible(broker)).visible, false);
  await assert.rejects(seller.market(on));
  await seller.market({ ...on, consentVersion: 2 });
  assert.equal((await visible(broker)).v, 3);
  const current = (await seller.state()).business.list[0];
  assert.equal(current.revision, 1);
  assert.equal(current.consentVersion, 3);
  await seller.business("unlist", { listing, revision: 1 }, "business");
  assert.equal((await visible(broker)).visible, false);
  await assert.rejects(seller.market({ ...off, consentVersion: 3 }));
});

test("a rejection permits one private correction and another reviewed submission", async (t) => {
  const { seller, draft, audit } = await setup(t);
  const listing = (await seller.submit(draft)).listing_id;
  const correct = { action: "correct", listing, revision: 1 };
  await assert.rejects(seller.market(correct));
  await audit(listing, false);
  const rejected = (await seller.state()).business.list[0];
  assert.equal(rejected.review_note, "需要补正面积");
  assert.equal(rejected.canCorrect, true);
  const key = randomUUID();
  const fixed = await seller.market(correct, key);
  assert.deepEqual(await seller.market(correct, key), fixed);
  await assert.rejects(seller.market(correct));
  const state = await seller.state();
  assert.equal(state.business.list[0].canCorrect, false);
  assert.equal(state.business.list[0].corrected, true);
  const editable = state.journeys.drafts.find((d) => !d.listing_id);
  assert.equal(editable.body.evidence_ref, undefined);
  assert.equal(editable.body.price, 470);
  const next = await seller.submit(editable, { review: { ...review, facts: "面积100平" } });
  assert.notEqual(next.listing_id, listing);
  await audit(next.listing_id, true);
  assert.equal(
    (await seller.state()).business.list.find((l) => l.id === next.listing_id).facts,
    "面积100平",
  );
});

test("comparisons use the saved market, current publication and review group and expose only public summaries", async (t) => {
  const { db, bot, seller, draft, audit } = await setup(t);
  const peer = await bot("peer");
  const other = await peer.business("draftCreate", { data: review });
  const listing = (await peer.submit(other)).listing_id;
  const compare = { action: "compare", draft: draft.id, revision: draft.revision };
  await assert.rejects(peer.market(compare));
  await assert.rejects(seller.market({ ...compare, city: "杭州" }));
  assert.deepEqual((await seller.market(compare)).list, []);
  await audit(listing, true);
  await db.query("INSERT INTO anjia_catalog.batch(key,active) VALUES('ref',true)");
  await db.query(
    "INSERT INTO anjia_catalog.project(key,name,city,district,batch_key) VALUES('p','示例','上海','宝山','ref')",
  );
  await db.query(
    "INSERT INTO anjia_catalog.item(key,project_key,kind,title,city,district,bedrooms,price_min_wan,status,source_key,batch_key) VALUES('i','p','new_home_product','参考项目','上海','宝山',3,500,'reference','PRIVATE-source','ref'),('j','p','resale_listing','已下架','上海','宝山',3,470,'withdrawn','PRIVATE-source','ref'),('k','p','resale_listing','异城','杭州','宝山',3,470,'active','PRIVATE-source','ref')",
  );
  const results = await seller.market(compare);
  assert.equal(results.list.length, 1);
  assert.equal(results.list[0].title, "花园");
  assert.deepEqual(results.catalog, []);
  assert.doesNotMatch(
    JSON.stringify(results),
    /PRIVATE|seller_id|review_note|evidence|plan|netWan|file_id|assistant_id/,
  );
  const outside = await bot("other", "seller", "other");
  const external = await outside.business("draftCreate", { data: review });
  assert.deepEqual((await outside.market({ ...compare, draft: external.id })).list, []);
  const normal = await bot("normal", "seller", null);
  const own = await normal.business("draftCreate", { data: review });
  const live = await normal.market({ ...compare, draft: own.id });
  assert.deepEqual(live.list, []);
  assert.deepEqual(
    live.catalog.map((c) => c.title),
    ["参考项目"],
  );
  assert.doesNotMatch(JSON.stringify(live), /PRIVATE/);
  await peer.business("unlist", { listing, revision: 1 }, "business");
  assert.deepEqual((await seller.market(compare)).list, []);
});

test("photo review binds committed pictures to the home and never authorizes documents or stale cards", async (t) => {
  const { db, rpc, bot, seller, draft, audit } = await setup(t);
  const buyer = await bot("buyer", "buyer");
  const upload = async (mime) => {
    const asset = await rpc(seller.owner, "assetIntent", {
      assistantId: seller.assistantId,
      name: "PRIVATE-name",
      mime,
      size: 10,
    });
    await db.query(
      "INSERT INTO storage.objects(bucket_id,name,owner_id,metadata) VALUES('soulmate-web-assets',$1,$2,$3)",
      [asset.cloud_path.split("/").slice(1).join("/"), seller.owner, { size: 10, mimetype: mime }],
    );
    await rpc(seller.owner, "assetCommit", {
      assistantId: seller.assistantId,
      id: asset.id,
      fileId: asset.cloud_path,
    });
    return asset.id;
  };
  const photo = await upload("image/jpeg"),
    doc = await upload("application/pdf"),
    unrelated = await upload("image/png");
  const saved = await seller.business("draftSave", {
    draft: draft.id,
    revision: 1,
    data: { photoAssetIds: [photo, doc], documentAssetIds: [doc] },
  });
  for (const approvedPhotos of [[doc], [unrelated], [photo, photo]])
    await assert.rejects(seller.submit(saved, { approvedPhotos }));
  await assert.rejects(
    seller.submit(saved, {
      approvedPhotos: [unrelated],
      data: { ...data, photoAssetIds: [unrelated] },
    }),
  );
  const listing = (await seller.submit(saved, { approvedPhotos: [photo] })).listing_id;
  const read = { action: "photo", listing, revision: 1, index: 0 };
  await assert.rejects(buyer.market(read));
  await audit(listing, true);
  const result = await rpc(buyer.owner, "businessRead", {
    assistantId: buyer.assistantId,
    channel: "business",
    action: "listings",
    input: { city: "上海" },
  });
  assert.equal(result.result.list[0].photoCount, 1);
  assert.doesNotMatch(JSON.stringify(result.result), /PRIVATE|file_id|photoAssetIds/);
  assert.equal((await buyer.market(read)).bucket, "soulmate-web-assets");
  const stranger = await bot("stranger", "buyer", "another");
  await assert.rejects(stranger.market(read));
  await assert.rejects(buyer.market({ ...read, revision: 2 }));
  await assert.rejects(buyer.market({ ...read, index: 1 }));
  await assert.rejects(seller.market(read));
  await seller.business("unlist", { listing, revision: 1 }, "business");
  await assert.rejects(buyer.market(read));
  const correction = await seller.market({ action: "correct", listing, revision: 2 });
  const current = (await seller.state()).journeys.drafts.find((d) => d.id === correction.draft);
  assert.ok(current.body.photoAssetIds.includes(photo));
  assert.equal(current.body.evidence_ref, undefined);
  const second = (await seller.submit(current)).listing_id;
  await audit(second, true);
  await assert.rejects(buyer.market({ ...read, listing: second }));
});

test("primary workspace approval and visibility are per listing and cannot be read in the rehearsal", async (t) => {
  const { db, bot, seller } = await setup(t);
  const normal = await bot("primary-owner", "seller", null);
  const broker = await bot("primary-broker", "broker", null);
  await db.query(
    "INSERT INTO anjia.operator(account_id) VALUES(soulmate_web.principal('primary-reviewer'))",
  );
  const create = async (title) => {
    const house = await normal.business("draftCreate", { data: { ...review, title } });
    const { listing_id } = await normal.submit(house, { review: { ...review, title } });
    const response = await db.query(
      "SELECT public.anjia_business('soulmate-web','user:primary-reviewer','reviewListing',$1,gen_random_uuid()) AS value",
      [{ id: listing_id, revision: 1, approve: true, reason: "", _fingerprint: listing_id }],
    );
    assert.equal(response.rows[0].value?._business_error, undefined);
    return listing_id;
  };
  const first = await create("花园一");
  const second = await create("花园二");
  await normal.market({
    action: "visibility",
    listing: first,
    revision: 1,
    consentVersion: 0,
    brokerVisible: true,
  });
  const answer = await db.query(
    "SELECT soulmate_web.seller_broker_visible($1,$3) AS granted,soulmate_web.seller_broker_visible($1,$4) AS other,soulmate_web.seller_broker_visible($2,$3) AS isolated",
    [broker.owner, seller.owner, first, second],
  );
  assert.deepEqual(answer.rows[0], { granted: true, other: false, isolated: false });
  assert.deepEqual(
    (await normal.market({ action: "compare", listing: first, revision: 1 })).list,
    [],
  );
  assert.deepEqual(
    (
      await db.query(
        "SELECT has_function_privilege('service_role','public.soulmate_web_call_before_seller_market(text,text,jsonb,uuid)','execute') AS legacy,has_table_privilege('authenticated','soulmate_web.seller_access','select') AS direct",
      )
    ).rows[0],
    { legacy: false, direct: false },
  );
});

test("public fields reject pasted contacts on both paths, with private verification still allowed", async (t) => {
  const { seller, draft } = await setup(t);
  for (const facts of [
    "微信：sample_abc",
    "联系 １２３ ４５６７ ８９０１",
    "test@example.invalid",
    "https://example.invalid",
    "PRIVATE-EVIDENCE",
  ]) {
    await assert.rejects(seller.submit(draft, { review: { ...review, facts } }), /联系|核验/);
  }
  await assert.rejects(
    seller.business(
      "publish",
      { ...review, consent: true, facts: "test@example.invalid" },
      "business",
    ),
    /联系/,
  );
  assert.equal((await seller.state()).business.list.length, 0);
  await seller.submit(draft, {
    review: { ...review, facts: "手机信号好，2020 年装修，面积 102 平" },
  });
  assert.equal((await seller.state()).business.list[0].status, "pending");
});
