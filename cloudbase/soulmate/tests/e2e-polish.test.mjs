import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { database } from "./fixture.mjs";

const { createService } = createRequire(import.meta.url)("../functions/soulmate/service.js");

test("043 polish: buyer_fit_published uses profile area/transit, listing change notifies broker match, and ops can only request reconfirmation", async () => {
  const { db, rpc } = await database();
  try {
    const service = createService({ rpc });

    // 1. buyer_fit_published uses known area but a station alone does not verify the commute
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
    assert.ok(fit.checks.includes("通勤"), `missing 通勤 in ${JSON.stringify(fit.checks)}`);
    assert.ok(fit.checks.includes("配套"));

    // 2. Listing price change triggers system_message on active broker_match + operators cannot settle a deal
    const opsOwner = "polish-ops";
    const sellerOwner = "polish-seller";
    const buyerOwner = "polish-buyer";
    const brokerOwner = "polish-broker";
    for (const o of [opsOwner, sellerOwner, buyerOwner, brokerOwner]) {
      await service.dispatch(o, { op: "bootstrap" });
    }
    const { rows: opsAcct } = await db.query("SELECT soulmate_web.principal($1) AS id", [opsOwner]);
    await db.query("INSERT INTO anjia.operator(account_id) VALUES($1) ON CONFLICT DO NOTHING", [
      opsAcct[0].id,
    ]);

    const sellerBot = (
      await service.dispatch(sellerOwner, { op: "createAssistant", input: { role: "seller" } })
    ).assistant.id;
    const buyerBot = (
      await service.dispatch(buyerOwner, { op: "createAssistant", input: { role: "buyer" } })
    ).assistant.id;
    const brokerBot = (
      await service.dispatch(brokerOwner, { op: "createAssistant", input: { role: "broker" } })
    ).assistant.id;

    // Seed published listing with broker_visible=true
    const { rows: sAcct } = await db.query("SELECT soulmate_web.principal($1) AS id", [
      sellerOwner,
    ]);
    const { rows: brAcct } = await db.query("SELECT soulmate_web.principal($1) AS id", [
      brokerOwner,
    ]);

    const { rows: listRows } = await db.query(
      `INSERT INTO anjia.listing(seller_id, title, city, area, rooms, price_wan, facts, status, publication_consent_at)
       VALUES($1, '招商时代乐章108平', '上海', '宝山', '3室2厅2卫', 520, '精装', 'published', now())
       RETURNING id, revision`,
      [sAcct[0].id],
    );
    const listingId = listRows[0].id;
    // Exercise the deployed listing projection as well as the scorer above.
    const lookup = async () => {
      const { rows } = await db.query(
        `select anjia.read_business(soulmate_web.principal($1),'listings',$2::jsonb) as items`,
        [
          buyerOwner,
          JSON.stringify({
            city: "上海",
            _match: { _tiered: true, target_area_sqm: 100, approx_area: true },
          }),
        ],
      );
      return rows[0].items.list.find((l) => l.id === listingId)?.fit;
    };
    assert.equal((await lookup()).tier, "pending");
    await db.query(`update anjia.listing set profile='{"unit":{"grossAreaSqm":108}}' where id=$1`, [
      listingId,
    ]);
    const measured = await lookup();
    assert.equal(measured.area, 108);
    assert.equal(measured.tier, "similar");
    const demRes = await rpc(buyerOwner, "business", {
      assistantId: buyerBot,
      channel: "business",
      action: "create",
      label: "保存找房条件",
      input: {
        text: "上海宝山三房520万以内",
        fields: { city: "上海", area: "宝山", rooms: "三房", budget: "520万以内" },
        _fingerprint: "deal-create",
      },
    });
    const demandId = demRes.result.demand;

    // Create an authorized invitation so deal review uses a real, visible target.
    await db.query(
      "INSERT INTO anjia.broker(account_id,name,city,organization,status,verification_ref) VALUES($1,'测试经纪','上海','测试机构','approved','sample')",
      [brAcct[0].id],
    );
    await db.query("INSERT INTO soulmate_web.workspace_record VALUES($1,'listing',$2,$3)", [
      sellerOwner,
      listingId,
      sellerBot,
    ]);
    await rpc(sellerOwner, "sellerMarket", {
      assistantId: sellerBot,
      action: "visibility",
      listing: listingId,
      revision: 1,
      brokerVisible: true,
      consentVersion: 0,
    });
    await rpc(buyerOwner, "business", {
      assistantId: buyerBot,
      channel: "business",
      action: "confirm",
      label: "共享需求",
      input: {
        demand: demandId,
        revision: 1,
        city: "上海",
        audience: "approved_city_brokers",
        _fingerprint: "deal-share",
      },
    });
    for (const [owner, assistantId, source] of [
      [sellerOwner, sellerBot, listingId],
      [buyerOwner, buyerBot, demandId],
    ]) {
      await rpc(owner, "mandates", {
        action: "recommendations",
        assistantId,
        source,
        revision: 1,
        recommendationVersion: 1,
        enabled: true,
        agreed: true,
      });
    }
    const { match } = await rpc(brokerOwner, "brokerMatch", {
      action: "invite",
      assistantId: brokerBot,
      listingId,
      demandId,
      listingRevision: 1,
      demandRevision: 1,
    });
    const matchId = match.id;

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

    // The original price and opinions must survive coordination unchanged.
    const { rows: dealRows } = await db.query(
      `INSERT INTO soulmate_web.deal_commission(
        room, target_kind, target_id, buyer_bot, buyer_owner, seller_bot, seller_owner,
        buyer_applies, seller_applies, deal_price_wan, rate_bps, commission_cents,
        proposed_by, buyer_confirmed, seller_confirmed, status, buyer_payment_status, seller_payment_status
       ) VALUES(
        'live', 'broker_match', $1, $2, $3, $4, $5,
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

    const request = { dealId, decision: "request_reconfirm", reason: "请双方重新核对签约情况。" };
    const operation = (input) => ({ action: "resolveDeal", input: { ...input } });
    const coordinate = (owner, input) =>
      service.dispatch(owner, { op: "opsOperation", input: operation(input) });
    await assert.rejects(coordinate(buyerOwner, request), /仅运营/);
    await assert.rejects(
      service.dispatch(opsOwner, { op: "reviewOperation", input: operation(request) }),
      /运营仅可/,
    );
    for (const patch of [
      { decision: "confirm_price" },
      { decision: "mark_no_deal" },
      { dealPriceWan: 500 },
    ]) {
      const input = { ...request, ...patch };
      await assert.rejects(coordinate(opsOwner, input), /运营仅可请求/);
      await assert.rejects(rpc(opsOwner, "opsOperation", operation(input)), /运营仅可协调/);
    }
    const response = await coordinate(opsOwner, request);
    assert.equal(response.requested, true);
    assert.equal(response.status, "proposed");
    await coordinate(opsOwner, request);
    const after = await rpc(opsOwner, "opsHome");
    assert.deepEqual(after.deals, opsHome.deals);
    assert.equal((await db.query("SELECT * FROM soulmate_web.deal_bill")).rows.length, 0);
    for (const owner of [buyerOwner, sellerOwner]) {
      const inbox = await service.dispatch(owner, { op: "systemMessages" });
      assert.equal(inbox.items.filter((item) => item.event_code === "deal_reconfirm").length, 1);
    }
  } finally {
    await db.close();
  }
});
