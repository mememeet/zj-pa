import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { build } from "esbuild";

const ROOT = fileURLToPath(new URL("../src", import.meta.url));

async function loadModule(relPath) {
  const out = await build({
    entryPoints: [path.join(ROOT, relPath)],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "neutral",
  });
  const scope = { module: { exports: {} } };
  vm.runInNewContext(out.outputFiles[0].text, scope);
  return scope.module.exports;
}

test("seller-home isolates multi-home targets, removes mixed averaging, and passes exact row target", async () => {
  const { sellerCompareTarget, sellerCompareTargets, formatReferencePrice, renderSeller } =
    await loadModule("lib/seller-home.ts");

  const multiThread = {
    assistant: { id: "s1", role: "seller" },
    business: {
      list: [
        {
          id: "l-2",
          revision: 4,
          title: "第二套挂牌",
          city: "上海",
          area: "浦东",
          rooms: "三房",
          price_wan: 480,
          facts: "朝南",
          status: "published",
        },
      ],
    },
    journeys: {
      drafts: [
        {
          id: "d-1",
          revision: 2,
          body: {
            intake: true,
            title: "第一套草稿",
            city: "上海",
            area: "浦东",
            rooms: "两房",
            askingWan: 350,
          },
        },
      ],
    },
    assets: [],
  };

  // Multi-home thread must NOT guess the first home.
  assert.equal(sellerCompareTargets(multiThread).length, 2);
  assert.equal(sellerCompareTarget(multiThread), null);

  // Row-level compare actions must pass their own exact target.
  const passed = [];
  const actions = new Map();
  const view = {
    thread: multiThread,
    actions,
    rows: [],
    kind: "seller",
    sellerComparison: null,
    sellerCompare: (t) => passed.push(t),
    text(label) {
      this.rows.push({ kind: "text", label });
    },
    heading(label) {
      this.rows.push({ kind: "heading", label });
    },
    row(kind, label, value) {
      this.rows.push({ kind, label, value });
    },
    command(label, run, fields = [], consent) {
      const key = `a${actions.size}`;
      actions.set(key, { label, run, fields, consent });
      return key;
    },
    action(...args) {
      return this.command(...args);
    },
    button(...args) {
      return this.command(...args);
    },
  };
  renderSeller(view, multiThread);
  const compareBtns = [...actions.values()].filter((a) => a.label === "查同城参考");
  assert.equal(compareBtns.length, 2);
  await compareBtns[1].run({});
  assert.equal(passed[0].listing, "l-2");
  assert.equal(passed[0].revision, 4);

  // formatReferencePrice separates same-cohort median from other districts and catalog starting prices.
  const ref = formatReferencePrice(
    {
      city: "上海",
      list: [
        { title: "A", city: "上海", area: "浦东", rooms: "三房", price_wan: 450 },
        { title: "B", city: "上海", area: "浦东", rooms: "三房", price_wan: 465 },
        { title: "C", city: "上海", area: "浦东", rooms: "三房", price_wan: 475 },
        { title: "D", city: "上海", area: "闵行", rooms: "三房", price_wan: 410 },
      ],
      catalog: [
        { title: "新盘", city: "上海", area: "浦东", kind: "new_home_product", price_min_wan: 380 },
        {
          title: "高价新盘",
          city: "上海",
          area: "浦东",
          kind: "new_home_product",
          price_min_wan: 800,
        },
      ],
    },
    { city: "上海", area: "浦东", rooms: "三房", askingWan: 480 },
  );
  assert.match(ref, /中位数 465 万/);
  assert.match(ref, /高 15 万/);
  assert.doesNotMatch(ref, /436|548/);
});

test("voice-form keeps bare seller price unclassified and summarizeComparison separates starting prices", async () => {
  const { parseVoiceToIntake } = await loadModule("lib/intake/voice-form.ts");
  const bare = parseVoiceToIntake("seller", "上海浦东三房，我想卖450万");
  assert.equal(bare.fields.askingWan, undefined);
  assert.equal(bare.fields.unclassifiedWan, "450");

  const { summarizeComparison, simulateSellerPrice, analyzeSellerComparison } = await loadModule(
    "lib/details/market-evidence.ts",
  );
  const summary = summarizeComparison(
    [
      {
        key: "published:1",
        title: "甲御景园",
        kind: "resale_listing",
        city: "上海",
        district: "浦东",
        price_min_wan: 492,
        price_max_wan: 492,
        rooms: "3室2厅",
      },
      {
        key: "catalog:2",
        title: "乙锦绣新筑",
        kind: "new_home_product",
        city: "上海",
        district: "浦东",
        price_min_wan: 480,
        rooms: "3室2厅",
      },
      {
        key: "published:3",
        title: "丙星河湾",
        kind: "resale_listing",
        city: "上海",
        district: "浦东",
        price_min_wan: 510,
        price_max_wan: 510,
        rooms: "3室2厅",
      },
      {
        key: "published:4",
        title: "丁滨江苑",
        kind: "resale_listing",
        city: "上海",
        district: "浦东",
        price_min_wan: 500,
        price_max_wan: 500,
        rooms: "4室2厅",
      },
    ],
    "500万以内",
    "至少三房",
  );
  assert.match(summary.headline, /甲御景园/);
  assert.match(summary.headline, /丁滨江苑/);
  assert.match(summary.headline, /丙星河湾/);
  assert.match(summary.pending, /乙锦绣新筑/);
  assert.match(summary.pending, /不判更便宜/);

  const analysis = analyzeSellerComparison(
    {
      city: "上海",
      list: [
        { title: "A", city: "上海", area: "浦东", rooms: "三房", price_wan: 450 },
        { title: "B", city: "上海", area: "浦东", rooms: "三房", price_wan: 465 },
        { title: "C", city: "上海", area: "浦东", rooms: "三房", price_wan: 475 },
      ],
      catalog: [],
    },
    { city: "上海", area: "浦东", rooms: "三房", askingWan: 480 },
  );
  const sim = simulateSellerPrice(analysis, 470);
  assert.equal(sim.ok, true);
  assert.equal(sim.rank, 3);
  assert.match(sim.summary, /仅预览，未修改挂牌/);
});
