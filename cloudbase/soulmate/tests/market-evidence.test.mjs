import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const {
  buildComparableEvidence,
  simulateAsking,
  parseBudgetBounds,
  chooseBuyerNextQuestion,
} = require("../functions/soulmate/market-data/market-evidence");
const {
  inspectListingForBuyer,
  inspectBuyerForSeller,
} = require("../functions/soulmate/direct-connect");
const {
  computeMaxDrawdown,
  createMarketDataRegistry,
} = require("../functions/soulmate/market-data");

test("buildComparableEvidence separates same-cohort listings, other districts, and catalog starting prices", () => {
  const same3 = [
    { title: "甲苑", city: "上海", area: "浦东新区", rooms: "3室2厅", price_wan: 450 },
    { title: "乙苑", city: "上海", area: "浦东", rooms: "三房", price_wan: 465 },
    { title: "丙苑", city: "上海", area: "浦东新区", rooms: "3房", price_wan: 475 },
  ];
  const otherDistrict = {
    title: "异区房",
    city: "上海",
    area: "闵行区",
    rooms: "三房",
    price_wan: 410,
  };
  const catalogLow = {
    title: "新盘低起价",
    city: "上海",
    area: "浦东",
    kind: "new_home_product",
    price_min_wan: 380,
  };
  const catalogHigh = {
    title: "新盘高起价",
    city: "上海",
    area: "浦东",
    kind: "new_home_product",
    price_min_wan: 800,
  };

  const sellerBase = buildComparableEvidence({
    target: { city: "上海", area: "浦东", rooms: "三房", askingWan: 480 },
    list: [...same3, otherDistrict],
    catalog: [catalogLow],
    excludedSelf: true,
    role: "seller",
  });
  assert.equal(sellerBase.state, "ready");
  assert.equal(sellerBase.matchedRows, 3);
  assert.equal(sellerBase.medianWan, 465);
  assert.equal(sellerBase.deltaWan, 15);
  assert.equal(sellerBase.deltaPct, 3.2);
  assert.equal(sellerBase.excluded.otherListings, 1);
  assert.equal(sellerBase.excluded.catalog, 1);

  // Inserting an 800w catalog starting price must never change listing cohort stats.
  const withHighCatalog = buildComparableEvidence({
    target: { city: "上海", area: "浦东", rooms: "三房", askingWan: 480 },
    list: [...same3, otherDistrict],
    catalog: [catalogLow, catalogHigh],
    excludedSelf: true,
    role: "seller",
  });
  assert.equal(withHighCatalog.medianWan, 465);
  assert.equal(withHighCatalog.deltaWan, 15);

  // Fewer than 3 same-cohort listings must not compute a median.
  const few = buildComparableEvidence({
    target: { city: "上海", area: "浦东", rooms: "三房", askingWan: 480 },
    list: same3.slice(0, 2),
    catalog: [catalogHigh],
    excludedSelf: true,
    role: "seller",
  });
  assert.equal(few.state, "few_samples");
  assert.equal(few.medianWan, null);

  // Buyer side without exclusion proof must not judge high/low.
  const buyerUnexcluded = buildComparableEvidence({
    target: { city: "上海", area: "浦东", rooms: "三房", askingWan: 480 },
    list: same3,
    catalog: [catalogHigh],
    excludedSelf: false,
    role: "buyer",
  });
  assert.equal(buyerUnexcluded.state, "self_unexcluded");
  assert.equal(buyerUnexcluded.medianWan, null);
  assert.match(buyerUnexcluded.summaryText, /暂不判断高低/);
});

test("inspectListingForBuyer prevents catalog price flip and never leaks private budget into outbound draft", () => {
  const listing = {
    title: "御景园三房",
    city: "上海",
    area: "浦东",
    rooms: "三房",
    price: 480,
    facts: "南北通透",
    photoCount: 4,
    videoCount: 0,
  };
  const baseComps = {
    list: [
      { title: "甲苑", city: "上海", area: "浦东", rooms: "三房", price_wan: 450 },
      { title: "乙苑", city: "上海", area: "浦东", rooms: "三房", price_wan: 465 },
      { title: "丙苑", city: "上海", area: "浦东", rooms: "三房", price_wan: 475 },
    ],
    catalog: [],
  };
  const with800 = {
    ...baseComps,
    catalog: [
      {
        title: "高价新盘",
        city: "上海",
        area: "浦东",
        kind: "new_home_product",
        price_min_wan: 800,
      },
    ],
  };

  const r1 = inspectListingForBuyer({
    listing,
    demandSummary: { city: "上海", area: "浦东", rooms: "三房", budget: "450万到500万" },
    comparables: baseComps,
  });
  const r2 = inspectListingForBuyer({
    listing,
    demandSummary: { city: "上海", area: "浦东", rooms: "三房", budget: "450到500万" },
    comparables: with800,
  });
  const r3 = inspectListingForBuyer({
    listing,
    demandSummary: { city: "上海", area: "浦东", rooms: "三房", budget: "最多470万" },
    comparables: with800,
  });

  // Equivalent budget forms parse identically, and NO form leaks budget into suggestedQuestion.
  assert.deepEqual(parseBudgetBounds("450万到500万"), { minWan: 450, maxWan: 500 });
  assert.deepEqual(parseBudgetBounds("450到500万"), { minWan: 450, maxWan: 500 });
  assert.equal(r1.suggestedQuestion, r2.suggestedQuestion);
  assert.equal(r2.suggestedQuestion, r3.suggestedQuestion);
  for (const r of [r1, r2, r3]) {
    assert.doesNotMatch(r.suggestedQuestion, /450|470|500|预算/);
    assert.doesNotMatch(r.priceAssessment, /性价比具备优势|548/);
    assert.ok(r.criteriaScope.includes("已保存需求"));
    assert.ok(r.preViewingChecklist.length > 0 && r.preViewingChecklist.length <= 3);
  }
  // Over-budget warning stays strictly in buyer's private hint.
  assert.match(r3.budgetPrivateHint, /470/);

  // Seller evaluation also parses equivalent budget forms identically.
  const evA = inspectBuyerForSeller({
    demandSummary: { city: "上海", area: "浦东", rooms: "三房", budget: "450万到500万" },
    listing,
  });
  const evB = inspectBuyerForSeller({
    demandSummary: { city: "上海", area: "浦东", rooms: "三房", budget: "450到500万" },
    listing,
  });
  assert.match(evA.budgetFit, /完全覆盖/);
  assert.match(evB.budgetFit, /完全覆盖/);
});

test("simulateAsking, chooseBuyerNextQuestion, and external market-data registry honor boundaries", async () => {
  const ev = buildComparableEvidence({
    target: { city: "上海", area: "浦东", rooms: "三房", askingWan: 480 },
    list: [
      { title: "A", city: "上海", area: "浦东", rooms: "三房", price_wan: 450 },
      { title: "B", city: "上海", area: "浦东", rooms: "三房", price_wan: 465 },
      { title: "C", city: "上海", area: "浦东", rooms: "三房", price_wan: 475 },
    ],
    excludedSelf: true,
    role: "seller",
  });
  const sim = simulateAsking(ev, 470);
  assert.equal(sim.ok, true);
  assert.equal(sim.deltaWan, 5);
  assert.equal(sim.rank, 3);
  assert.equal(sim.total, 4);

  assert.equal(chooseBuyerNextQuestion({ fields: {} }).field, "city");
  assert.equal(
    chooseBuyerNextQuestion({
      fields: { city: "上海", rooms: "三房" },
      candidatePrices: [390, 620],
    }).field,
    "budget",
  );
  assert.equal(
    chooseBuyerNextQuestion({
      fields: { city: "上海", rooms: "三房" },
      skippedBudget: true,
      candidatePrices: [390, 620],
    }).field,
    "area",
  );

  // Max drawdown: 100 -> 110 -> 88 -> 99 => 20.0%
  const dd = computeMaxDrawdown([
    { month: "2026-01", index: 100, methodology: "nbs" },
    { month: "2026-02", index: 110, methodology: "nbs" },
    { month: "2026-03", index: 88, methodology: "nbs" },
    { month: "2026-04", index: 99, methodology: "nbs" },
  ]);
  assert.equal(dd.ok, true);
  assert.equal(dd.maxDrawdownPct, 20);
  assert.equal(dd.recovered, false);

  // Missing month stops comparison.
  const gap = computeMaxDrawdown([
    { month: "2026-01", index: 100 },
    { month: "2026-03", index: 95 },
    { month: "2026-04", index: 96 },
    { month: "2026-05", index: 97 },
  ]);
  assert.equal(gap.ok, false);
  assert.equal(gap.reason, "missing_months");

  // Default offline registry degrades safely without external keys.
  const registry = createMarketDataRegistry();
  assert.equal((await registry.getTransactionBenchmark({ city: "上海" })).available, false);
  assert.equal((await registry.getDistrictHistory({ city: "上海" })).available, false);
  assert.equal((await registry.getCommuteEstimate({})).fallback, "osm_metro_network");
  assert.equal(registry.getTaxAndRateRules("上海").configured, true);
});
