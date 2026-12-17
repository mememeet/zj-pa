import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { database } from "./fixture.mjs";

const { createService } = createRequire(import.meta.url)("../functions/soulmate/service.js");

test("043 polish: buyer_fit_published uses profile area/transit, listing change notifies broker match, and ops resolveDeal arbitrates 1‰ deals", async () => {
  const { db, rpc } = await database();
  try {
    const service = createService({ rpc });

    // 1. buyer_fit_published eliminates false 面积 / 通勤 checks when profile provides them
    const { rows: fitRows } = await db.query(
      `SELECT soulmate_web.buyer_fit_published(
        '{"bedrooms":3,"max_price_wan":520,"target_area_sqm":95,"checks":["通勤","配套"]}'::jsonb,
        '3室2厅2卫',
        480,
        '{"unit":{"grossAreaSqm":99.4},"community":{"surroundingsAndLocation":{"transitMetro":["7号线南陈路站步行6分钟"]}}}'::jsonb
      ) AS fit`,
    );
    const fit = fitRows[0].fit;
    assert.equal(fit.tier, "match");
    assert.equal(Number(fit.area), 99.4);
    assert.ok(!fit.checks.includes("面积"), `unexpected 面积 in ${JSON.stringify(fit.checks)}`);
    assert.ok(!fit.checks.includes("通勤"), `unexpected 通勤 in ${JSON.stringify(fit.checks)}`);
    assert.ok(fit.checks.includes("配套"));

    // 2. Listing price change triggers system_message on active broker_match + ops resolveDeal arbitrates 1‰ deal
    const opsOwner = "polish-ops";
    const sellerOwner = "polish-seller";
    const buyerOwner = "polish-buyer";
    const brokerOwner = "polish-broker";
    for (const o of [opsOwner, sellerOwner, buyerOwner, brokerOwner]) {
      await service.dispatch(o, { op: "bootstrap" });
    }
    const { rows: opsAcct } = await db.query("SELECT soulmate_web.principal($1) AS id", [opsOwner]);
    await db.query(
      "INSERT INTO anjia.operator(account_id) VALUES($1) ON CONFLICT DO NOTHING",
      [opsAcct[0].id],
    );

    const sellerBot = (await service.dispatch(sellerOwner, { op: "createAssistant", input: { role: "seller" } })).assistant.id;
    const buyerBot = (await service.dispatch(buyerOwner, { op: "createAssistant", input: { role: "buyer" } })).assistant.id;
    const brokerBot = (await service.dispatch(brokerOwner, { op: "createAssistant", input: { role: "broker" } })).assistant.id;

    // Seed published listing with broker_visible=true
    const { rows: sAcct } = await db.query("SELECT soulmate_web.principal($1) AS id", [sellerOwner]);
    const { rows: bAcct } = await db.query("SELECT soulmate_web.principal($1) AS id", [buyerOwner]);
    const { rows: brAcct } = await db.query("SELECT soulmate_web.principal($1) AS id", [brokerOwner]);

    const { rows: listRows } = await db.query(
      `INSERT INTO anjia.listing(seller_id, title, city, area, rooms, price_wan, facts, status, publication_consent_at)
       VALUES($1, '招商时代乐章108平', '上海', '宝山', '3室2厅2卫', 520, '精装', 'published', now())
       RETURNING id, revision`,
      [sAcct[0].id],
    );
    const listingId = listRows[0].id;
    const demRes = await service.dispatch(buyerOwner, {
      op: "business",
      input: {
        assistantId: buyerBot,
        channel: "business",
        action: "create",
        label: "保存找房条件",
        input: {
          text: "上海宝山三房520万以内",
          fields: { city: "上海", area: "宝山", rooms: "三房", budget: "520万以内" },
        },
      },
    });
    const demandId = demRes.state.business.demand.id;

    // Insert active invited broker_match
    const { rows: matchRows } = await db.query(
      `INSERT INTO soulmate_web.broker_match(
        room, broker_bot, broker_id, broker_owner,
        buyer_bot, buyer_id, buyer_owner,
        seller_bot, seller_id, seller_owner,
        listing_id, listing_revision, consent_version,
        demand_id, demand_revision, city, score, status
       ) VALUES(
        'live', $1, $2, $3,
        $4, $5, $6,
        $7, $8, $9,
        $10, 1, 1,
        $11, 1, '上海', 95, 'invited'
       ) RETURNING id`,
      [
        brokerBot,
        brAcct[0].id,
        brokerOwner,
        buyerBot,
        bAcct[0].id,
        buyerOwner,
        sellerBot,
        sAcct[0].id,
        sellerOwner,
        listingId,
        demandId,
      ],
    );
    const matchId = matchRows[0].id;

    // Seller changes price -> trigger notifies broker & buyer via system_message!
    await db.query("UPDATE anjia.listing SET price_wan = 505 WHERE id = $1", [listingId]);
    const brokerMsgs = await service.dispatch(brokerOwner, { op: "systemMessages" });
    assert.ok(
      brokerMsgs.items.some((m) => m.event_code === "listing_changed" && m.body.includes("505")),
      "broker should receive listing_changed notification",
    );
    const buyerMsgs = await service.dispatch(buyerOwner, { op: "systemMessages" });
    assert.ok(
      buyerMsgs.items.some((m) => m.event_code === "listing_changed" && m.body.includes("505")),
      "buyer should receive listing_changed notification",
    );

    // Seed proposed 1‰ deal_commission -> ops views in opsHome.deals & resolves via resolveDeal!
    const { rows: dealRows } = await db.query(
      `INSERT INTO soulmate_web.deal_commission(
        room, target_kind, target_id, buyer_bot, buyer_owner, seller_bot, seller_owner,
        buyer_applies, seller_applies, deal_price_wan, rate_bps, commission_cents,
        proposed_by, buyer_confirmed, seller_confirmed, status, buyer_payment_status, seller_payment_status
       ) VALUES(
        'prod', 'broker_match', $1, $2, $3, $4, $5,
        false, true, 510, 10, 510000,
        'buyer', true, false, 'proposed', 'not_applicable', 'unpaid'
       ) RETURNING id`,
      [matchId, buyerBot, buyerOwner, sellerBot, sellerOwner],
    );
    const dealId = dealRows[0].id;

    const opsHome = await service.dispatch(opsOwner, { op: "opsHome", input: {} });
    assert.equal(opsHome.stats.pendingDeals, 1);
    assert.equal(opsHome.deals.length, 1);
    assert.equal(opsHome.deals[0].listing_title, "招商时代乐章108平");

    const resolved = await service.dispatch(opsOwner, {
      op: "opsOperation",
      input: {
        action: "resolveDeal",
        input: {
          dealId,
          decision: "confirm_price",
          dealPriceWan: 500,
          reason: "核验网签合同总价为 500 万元",
        },
      },
    });
    assert.equal(resolved.status, "confirmed_unpaid");
    assert.equal(resolved.deal_price_wan, 500);
    assert.equal(resolved.commission_cents, 500000);
  } finally {
    await db.close();
  }
});
