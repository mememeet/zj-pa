import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

const ROOT = path.resolve("apps/miniprogram/src");

async function loadModule(relPath, wxMock = {}) {
  const compiled = await build({
    entryPoints: [path.join(ROOT, relPath)],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "neutral",
    external: ["./cloud-http"],
  });
  const context = {
    module: { exports: {} },
    wx: wxMock,
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(compiled.outputFiles[0].text, context);
  return context.module.exports;
}

test("sanitizeMortgageInput strips non-numeric characters and enforces decimal limits", async () => {
  const { sanitizeMortgageInput } = await loadModule("components/detail-sheet/mortgage.ts");
  assert.equal(sanitizeMortgageInput("total", "dskj230.567"), "230.56");
  assert.equal(sanitizeMortgageInput("years", "30年abc"), "30");
  assert.equal(sanitizeMortgageInput("rate", "3.45.6%"), "3.45");
  assert.equal(sanitizeMortgageInput("amount", "abc"), "");
});

test("parseVoiceToIntake extracts buyer and seller fields from spoken transcripts", async () => {
  const { parseVoiceToIntake } = await loadModule("lib/intake/voice-form.ts");
  const buyer = parseVoiceToIntake(
    "buyer",
    "我想在上海奉贤买一套100平左右的三房新房，预算300万以内，离5号线地铁近一点",
  );
  assert.equal(buyer.fields.city, "上海");
  assert.equal(buyer.fields.area, "奉贤区");
  assert.equal(buyer.fields.size, "100平左右");
  assert.equal(buyer.fields.rooms, "三房");
  assert.equal(buyer.fields.kind, "新房");
  assert.equal(buyer.fields.budget, "300万以内");
  assert.ok(buyer.fields.commute?.includes("5号线"));

  const seller = parseVoiceToIntake(
    "seller",
    "我在上海浦东张江汤臣豪园有一套89平两房两厅，8楼共18层，南北通透精装，挂牌520万，到手500万",
  );
  assert.equal(seller.fields.city, "上海");
  assert.equal(seller.fields.area, "浦东新区");
  assert.equal(seller.fields.size, "89平");
  assert.equal(seller.fields.rooms, "两房两厅");
  assert.equal(seller.fields.askingWan, "520");
  assert.equal(seller.fields.netWan, "500");
  assert.equal(seller.fields.orientation, "南北通透");
  assert.equal(seller.fields.decoration, "精装");
  assert.equal(seller.hasOptional, true);
});

test("sellerCompletenessHint gently nudges when key seller fields are missing", async () => {
  const { sellerCompletenessHint } = await loadModule("lib/intake-form.ts");
  assert.equal(sellerCompletenessHint({}, 0), "");
  const partial = sellerCompletenessHint({ city: "上海", rooms: "一房一厅" }, 0);
  assert.match(partial, /更快找到合适的买家/);
  const full = sellerCompletenessHint(
    {
      city: "上海",
      community: "锦绣花园",
      size: "100平",
      rooms: "三房两厅",
      askingWan: "500",
    },
    2,
  );
  assert.equal(full, "");
});

test("nativeRecognition cancel before onStart releases lock so next tap works", async () => {
  let startCount = 0;
  const device = {
    onStart() {},
    onStop() {},
    onError() {},
    onInterruptionBegin() {},
    start() {
      startCount++;
    },
    stop() {},
  };
  const { nativeRecognition } = await loadModule("lib/voice.ts", {
    getRecorderManager: () => device,
    getFileSystemManager: () => ({ readFileSync: () => "", unlink: () => {} }),
  });
  const errors = [];
  const m1 = nativeRecognition(async () => "ok");
  m1.onError = (e) => errors.push(e);
  m1.start({ duration: 30000 });
  // Cancel before onStart ever fires (simulates permission prompt interruption)
  m1.cancel();

  const m2 = nativeRecognition(async () => "ok");
  m2.onError = (e) => errors.push(e);
  m2.start({ duration: 30000 });
  m2.cancel();
  assert.equal(startCount, 2);
  assert.deepEqual(errors, []);
});

test("searchPresentation places image-bearing properties ahead of imageless properties", async () => {
  const { searchPresentation } = await loadModule("lib/property-cards.ts");
  const thread = {
    assistant: { id: "a1", role: "buyer", facts: {} },
    messages: [
      { id: "u1", kind: "user", body: "找房", parts: [] },
      { id: "m1", kind: "assistant", body: "结果", parts: [] },
    ],
    propertyCards: {
      messageId: "u1",
      items: [
        { key: "no-img", ord: 1, title: "无图项目", fit: { tier: "pending" } },
        {
          key: "has-img",
          ord: 2,
          title: "有图项目",
          cover_url: "https://example.com/a.jpg",
          fit: { tier: "pending" },
        },
      ],
    },
  };
  const pres = searchPresentation(thread);
  assert.equal(pres.items[0].key, "has-img");
  assert.equal(pres.items[0].tier, "供参考");
  assert.equal(pres.items[1].key, "no-img");
});
