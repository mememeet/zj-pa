import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { database } from "./fixture.mjs";

const require = createRequire(import.meta.url);
const { createService } = require("../functions/soulmate/service.js");
const { secretBox } = require("../functions/soulmate/provider.js");

test("property profile persists sanitized fields on submit, exposes completeness/gaps, and keeps seller answers private unless separately published", async (t) => {
  const { db, rpc } = await database();
  t.after(() => db.close());

  const seller = "prop-seller";
  const buyer = "prop-buyer";
  const ops = "prop-ops";
  for (const owner of [seller, buyer, ops]) await rpc(owner, "bootstrap");

  const sellerBot = (await rpc(seller, "createAssistant", { role: "seller" })).assistant.id;
  const buyerBot = (await rpc(buyer, "createAssistant", { role: "buyer" })).assistant.id;

  // Register ops operator in anjia schema
  await db.query(
    `INSERT INTO anjia.account(app_id,open_id) VALUES('soulmate-web','user:'||$1) ON CONFLICT DO NOTHING`,
    [ops],
  );
  await db.query(
    `INSERT INTO anjia.operator(account_id) SELECT id FROM anjia.account WHERE app_id='soulmate-web' AND open_id='user:'||$1 ON CONFLICT DO NOTHING`,
    [ops],
  );

  await rpc(seller, "registerRunner", { publicKey: "fixture", label: "fixture" });
  const box = secretBox(Buffer.alloc(32, 9).toString("base64"));
  const service = createService({
    rpc,
    box,
    runtime: () => import("../.build/function/agent-runtime.mjs"),
  });
  await service.dispatch(seller, {
    op: "saveConnection",
    input: {
      label: "fixture",
      settings: { execution: "local", model: "fixture" },
      assistantIds: [sellerBot],
    },
  });

  // 1. Seller intake creates draft; inspect_anjia returns propertyCompleteness
  const runId = (
    await rpc(seller, "send", {
      assistantId: sellerBot,
      text: "上海宝山示范花苑103平三房，520万",
      assets: [],
    })
  ).runId;
  const scope = { assistantId: sellerBot, jobId: runId, attemptId: randomUUID() };
  assert.ok((await rpc(seller, "jobClaim", { ...scope, mode: "local" })).claimed);
  await service.agent.tool(seller, scope, "inspect_anjia", {}, randomUUID());
  await service.agent.finish(
    seller,
    scope,
    JSON.stringify({
      reply: "收到。",
      title: "卖房",
      home: {
        city: "上海",
        area: "宝山",
        community: "示范花苑",
        size: "103平",
        rooms: "三房",
        amount: "520万",
      },
    }),
  );

  const run2 = (await rpc(seller, "send", { assistantId: sellerBot, text: "继续完善", assets: [] }))
    .runId;
  const scope2 = { assistantId: sellerBot, jobId: run2, attemptId: randomUUID() };
  assert.ok((await rpc(seller, "jobClaim", { ...scope2, mode: "local" })).claimed);
  const inspected = await service.agent.tool(seller, scope2, "inspect_anjia", {}, randomUUID());
  assert.equal(inspected.propertyCompleteness.r0Ready, true);
  assert.equal(inspected.propertyCompleteness.r1PublishReady, false);
  assert.ok(
    inspected.propertyCompleteness.nextRecommendedSellerQuestions[0].question.includes("520万"),
  );
  await service.agent.finish(
    seller,
    scope2,
    JSON.stringify({ reply: "好的。", title: "卖房", home: {} }),
  );

  // 2. Seller submits draft with structured profile (including private keys that MUST be stripped)
  const sellerState = await rpc(seller, "state", { assistantId: sellerBot });
  const draft = sellerState.journeys.drafts[0];
  await service.dispatch(seller, {
    op: "business",
    input: {
      assistantId: sellerBot,
      channel: "journey",
      action: "draftSubmit",
      label: "提交房屋审核",
      input: {
        draft: draft.id,
        revision: draft.revision,
        review: {
          title: "示范花苑三房",
          city: "上海",
          area: "宝山",
          rooms: "三房",
          facts: "103平 南北通透",
          price: 550,
          evidence_ref: "CERT-PRIVATE-001",
          profile: {
            floorplan: {
              overallTraits: { primaryOrientation: "south_north", southNorthThrough: true },
              rooms: { kitchen: { hasWindow: true } },
            },
            unit: { exactDoorNumber: "902室" },
            transaction: {
              pricing: { askingPriceWan: 550, sellerNetTargetWan: 520 },
              ownershipAndLegal: {
                evidenceRef: "CERT-PRIVATE-001",
                deedHoldingPeriod: "over_5_years",
              },
              transactionTermsAndShowing: { sellingReason: "急售置换" },
            },
          },
          fieldMeta: {
            "unit.exactDoorNumber": { status: "known", visibility: "private" },
            "floorplan.rooms.kitchen.hasWindow": { status: "known", visibility: "public" },
          },
        },
        data: { identity_confirmed: true, rights_confirmed: true, share_confirmed: true },
      },
    },
  });

  // Publish the listing as ops
  const listingRow = (await db.query("SELECT id, revision, profile, field_meta FROM anjia.listing"))
    .rows[0];
  assert.equal(listingRow.profile.unit?.exactDoorNumber, undefined);
  assert.equal(listingRow.profile.transaction?.pricing?.sellerNetTargetWan, undefined);
  assert.equal(listingRow.profile.transaction?.ownershipAndLegal?.evidenceRef, undefined);
  assert.equal(
    listingRow.profile.transaction?.transactionTermsAndShowing?.sellingReason,
    undefined,
  );
  assert.equal(listingRow.profile.floorplan.rooms.kitchen.hasWindow, true);
  assert.equal(listingRow.field_meta["unit.exactDoorNumber"], undefined);
  assert.equal(listingRow.field_meta["floorplan.rooms.kitchen.hasWindow"].status, "known");

  await db.query("UPDATE anjia.listing SET status='published' WHERE id=$1", [listingRow.id]);

  // 3. Buyer creates demand, reads listings (with sanitized profile), and opens consultation
  await service.dispatch(buyer, {
    op: "business",
    input: {
      assistantId: buyerBot,
      channel: "business",
      action: "create",
      label: "保存找房条件",
      input: {
        text: "上海宝山600万以内三房，要明厨",
        fields: { city: "上海", area: "宝山", rooms: "三房", budget: "600万以内" },
      },
    },
  });
  const buyerState = await rpc(buyer, "state", { assistantId: buyerBot });
  const demand = buyerState.business.demand;

  const listingsRes = await service.dispatch(buyer, {
    op: "businessRead",
    input: {
      assistantId: buyerBot,
      channel: "business",
      action: "listings",
      input: { city: "上海", district: "宝山", demand: demand.id },
    },
  });
  assert.equal(listingsRes.result.list.length, 1);
  assert.equal(listingsRes.result.list[0].profile.floorplan.rooms.kitchen.hasWindow, true);
  assert.equal(
    listingsRes.result.list[0].profile.transaction?.pricing?.sellerNetTargetWan,
    undefined,
  );

  const opened = await service.dispatch(buyer, {
    op: "business",
    input: {
      assistantId: buyerBot,
      channel: "journey",
      action: "open",
      label: "发起房源咨询",
      input: {
        listing: listingRow.id,
        demand: demand.id,
        demand_revision: demand.revision,
        data: { consult_consent: true, question: "请问厨房是什么布局？" },
      },
    },
  });
  const caseId = opened.result.id;
  const taskCtx = (
    await db.query(
      "SELECT context FROM anjia.journey_task WHERE case_id=$1 AND kind='buyer_consult'",
      [caseId],
    )
  ).rows[0].context;
  assert.equal(taskCtx.source.profile.floorplan.rooms.kitchen.hasWindow, true);

  // 4. Answering a consultation never updates the public listing, even with a legacy field path.
  const sellerAfterOpen = await rpc(seller, "state", { assistantId: sellerBot });
  const sellerCase = sellerAfterOpen.journeys.cases.find((c) => c.id === caseId);
  await service.dispatch(seller, {
    op: "business",
    input: {
      assistantId: sellerBot,
      channel: "journey",
      action: "humanAnswer",
      label: "提交本人核实答复",
      input: {
        case: caseId,
        revision: sellerCase.revision,
        data: {
          text: "厨房是U型明厨，洗切炒动线宽敞。",
          field_path: "floorplan.rooms.kitchen.layoutType",
          structured_value: "u_shaped",
        },
      },
    },
  });

  const afterSync = (
    await db.query("SELECT revision, profile, field_meta FROM anjia.listing WHERE id=$1", [
      listingRow.id,
    ])
  ).rows[0];
  assert.equal(afterSync.revision, listingRow.revision);
  assert.equal(afterSync.profile.floorplan.rooms.kitchen.layoutType, undefined);
  assert.equal(afterSync.profile.floorplan.rooms.kitchen.hasWindow, true);
  assert.equal(afterSync.profile.transaction.verifiedQaHistory, undefined);
  assert.equal(afterSync.field_meta["floorplan.rooms.kitchen.layoutType"], undefined);
  assert.equal((await db.query("SELECT * FROM soulmate_web.private_answer")).rows.length, 0);

  // 5. An explicit private copy is versioned and visible only to the seller.
  const sellerCase2 = (await rpc(seller, "state", { assistantId: sellerBot })).journeys.cases.find(
    (c) => c.id === caseId,
  );
  await service.dispatch(seller, {
    op: "business",
    input: {
      assistantId: sellerBot,
      channel: "journey",
      action: "humanAnswer",
      label: "提交仅本次咨询答复",
      input: {
        case: caseId,
        revision: sellerCase2.revision,
        data: {
          text: "这周六下午两点方便看房。",
          field_path: "transaction.transactionTermsAndShowing.showingAvailability",
          archive: "private",
          profile_patch: { transaction: { leaked: true } },
        },
      },
    },
  });

  const afterOptOut = (
    await db.query("SELECT profile FROM anjia.listing WHERE id=$1", [listingRow.id])
  ).rows[0];
  assert.deepEqual(afterOptOut.profile, afterSync.profile);
  const saved = (await rpc(seller, "state", { assistantId: sellerBot })).journeys.cases[0].data
    .private_answers;
  assert.deepEqual(saved, [
    {
      question: "请问厨房是什么布局？",
      answer: "这周六下午两点方便看房。",
      revision: listingRow.revision,
    },
  ]);
  assert.equal(
    (await rpc(buyer, "state", { assistantId: buyerBot })).journeys.cases[0].data.private_answers,
    undefined,
  );
  assert.equal(
    afterOptOut.profile.transaction.transactionTermsAndShowing?.showingAvailability,
    undefined,
  );
});

test("seller chat extraction deep-merges verified R1/R2 room and community details while rejecting fabricated quotes", async (t) => {
  const { db, rpc } = await database();
  t.after(() => db.close());

  const seller = "prop-seller-intake";
  await rpc(seller, "bootstrap");
  const sellerBot = (await rpc(seller, "createAssistant", { role: "seller" })).assistant.id;
  await rpc(seller, "registerRunner", { publicKey: "fixture", label: "fixture" });
  const box = secretBox(Buffer.alloc(32, 5).toString("base64"));
  const service = createService({
    rpc,
    box,
    runtime: () => import("../.build/function/agent-runtime.mjs"),
  });
  await service.dispatch(seller, {
    op: "saveConnection",
    input: {
      label: "fixture",
      settings: { execution: "local", model: "fixture" },
      assistantIds: [sellerBot],
    },
  });

  const turn = async (text, home) => {
    const runId = (await rpc(seller, "send", { assistantId: sellerBot, text, assets: [] })).runId;
    const scope = { assistantId: sellerBot, jobId: runId, attemptId: randomUUID() };
    assert.ok((await rpc(seller, "jobClaim", { ...scope, mode: "local" })).claimed);
    await service.agent.tool(seller, scope, "inspect_anjia", {}, randomUUID());
    return service.agent.finish(
      seller,
      scope,
      JSON.stringify({ reply: "记下了。", title: "卖房", home }),
    );
  };

  await turn("上海嘉定示例花园105平三房，480万挂牌价", {
    city: "上海",
    area: "嘉定",
    community: "示例花园",
    size: "105平",
    rooms: "三房",
    amount: "480万",
    priceKind: "挂牌价",
  });

  const updated = await turn(
    "厨房是U型明厨通天然气，南北通透，中楼层共16层，两梯两户，满五唯一，小区人车分流",
    {
      kitchen: "厨房是U型明厨通天然气",
      orientation: "南北通透",
      floor: "中楼层共16层",
      elevator: "两梯两户",
      ownership: "满五唯一",
      communityEnv: "小区人车分流",
      // Fabricated quote not present in user's message MUST be ignored
      leakage: "无渗漏记录",
    },
  );

  const draft = updated.journeys.drafts[0];
  assert.equal(draft.body.profile.floorplan.rooms.kitchen.layoutType, "u_shaped");
  assert.equal(draft.body.profile.floorplan.rooms.kitchen.hasWindow, true);
  assert.equal(draft.body.profile.floorplan.rooms.kitchen.gasConnected, true);
  assert.equal(draft.body.profile.floorplan.overallTraits.primaryOrientation, "south_north");
  assert.equal(draft.body.profile.unit.floor.floorZone, "middle");
  assert.equal(draft.body.profile.unit.floor.totalFloors, 16);
  assert.equal(draft.body.profile.building.elevatorToHouseholdRatio, "两梯两户");
  assert.equal(draft.body.profile.transaction.ownershipAndLegal.deedHoldingPeriod, "over_5_years");
  assert.equal(draft.body.profile.transaction.ownershipAndLegal.isSoleFamilyHousing, true);
  assert.equal(draft.body.profile.community.environmentAndSite.pedestrianVehicleSeparation, "full");
  assert.equal(draft.body.profile.unit.livingConditionAndRisks, undefined);
});
