import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

async function loadModule(relPath) {
  const result = await build({
    entryPoints: [new URL(relPath, import.meta.url).pathname],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "neutral",
  });
  const scope = { module: { exports: {} }, wx: {} };
  vm.runInNewContext(result.outputFiles[0].text, scope);
  return scope.module.exports;
}

const { shareAppMessage } = await loadModule("../src/lib/space/share.ts");
const { formatReferencePrice } = await loadModule("../src/lib/seller-home.ts");
const { Details } = await loadModule("../src/lib/details.ts");

test("shareAppMessage always returns the unified cover image and home path", () => {
  const payload = shareAppMessage();
  assert.equal(payload.path, "/pages/home/index");
  assert.equal(payload.imageUrl, "/assets/share-cover.png");
  assert.ok(payload.title.length > 0);
});

test("formatReferencePrice formats internal samples and empty fallback cleanly", () => {
  assert.match(
    formatReferencePrice({
      city: "上海",
      list: [
        { title: "A", city: "上海", area: "浦东", rooms: "三房", price_wan: 480 },
        { title: "B", city: "上海", area: "浦东", rooms: "三房", price_wan: 540 },
      ],
      catalog: [],
    }),
    /仅 2 条.*480万、540万.*不足 3 条/,
  );
  assert.match(
    formatReferencePrice({
      city: "上海",
      list: [
        { title: "A", city: "上海", area: "浦东", rooms: "三房", price_wan: 450 },
        { title: "B", city: "上海", area: "浦东", rooms: "三房", price_wan: 465 },
        { title: "C", city: "上海", area: "浦东", rooms: "三房", price_wan: 475 },
      ],
      catalog: [
        { title: "新盘", city: "上海", area: "浦东", kind: "new_home_product", price_min_wan: 800 },
      ],
    }),
    /3 条中位数 465 万.*目录起价 1 条不混算/,
  );
  assert.match(
    formatReferencePrice({ city: "上海", list: [], catalog: [] }),
    /暂无同城同类挂牌参考样本/,
  );
});

test("Details renders True Self Space offers, needs, L2 matches, and open rooms", async () => {
  const calls = [];
  const client = {
    async call(op, arg) {
      calls.push([op, arg]);
      if (op === "space" && arg.action === "list") {
        return {
          items: [
            {
              id: "item-1",
              domain: "play",
              kind: "need",
              title: "周末想去莫干山住民宿",
              summary: "预算800左右",
              city: "湖州",
              tags: ["莫干山"],
              visibility: "published",
              status: "active",
              updatedAt: "2026-12-28T00:00:00Z",
            },
            {
              id: "item-2",
              domain: "work",
              kind: "offer",
              title: "提供前端架构咨询",
              summary: "10年经验",
              city: "杭州",
              tags: ["前端"],
              visibility: "private",
              status: "active",
              updatedAt: "2026-12-28T00:00:00Z",
            },
          ],
          matches: [
            {
              myItemId: "item-1",
              myTitle: "周末想去莫干山住民宿",
              myKind: "need",
              peerItemId: "peer-1",
              peerTitle: "莫干山竹林民宿",
              peerSummary: "780含早",
              peerCity: "湖州",
              peerTags: ["莫干山"],
              peerKind: "offer",
              domain: "play",
              updatedAt: "2026-12-28T00:00:00Z",
              score: 100,
              reason: "对方可提供互补服务/资源 · 同城（湖州）",
            },
          ],
          rooms: [],
          messages: [],
        };
      }
      return {};
    },
  };
  const view = new Details(
    client,
    { assistants: [], connections: [] },
    undefined,
    () => {},
    async () => {},
    () => {},
    () => {},
  );
  await view.load("trueSelfSpace");
  assert.equal(calls[0][0], "space");
  assert.ok(view.rows.some((r) => r.label === "莫干山竹林民宿" && r.badge === "匹配度 100"));
  assert.ok(view.rows.some((r) => r.label === "提供前端架构咨询" && r.badge === "仅自己可见"));
  assert.ok(view.rows.some((r) => r.label === "周末想去莫干山住民宿" && r.badge === "匹配中"));
});
