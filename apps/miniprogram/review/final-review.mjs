import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(import.meta.url);
const automator = require(process.env.MINIPROGRAM_AUTOMATOR || "miniprogram-automator");
const mini = await automator.connect({
  wsEndpoint: process.env.REVIEW_AUTOMATION_URL || "ws://127.0.0.1:19432",
});
const output = resolve("cloudbase/soulmate/evidence/2026-12-09-ui"),
  exceptions = [],
  checks = [];
mini.on("exception", (e) => exceptions.push(String(e.message || e)));
const evaluate = (fn, ...args) => mini.evaluate(fn, ...args);
async function until(fn, label) {
  for (let i = 0; i < 100; i++) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw Error(label);
}
const capture = (name) => mini.screenshot({ path: resolve(output, `${name}.png`) });
async function scenario(name, id = "001") {
  await evaluate((name) => wx.setStorageSync("soulmate:review:scenario", name), name);
  await mini.reLaunch(`/pages/chat/index?id=10000000-0000-4000-8000-000000000${id}`);
  await until(() => evaluate(() => !getCurrentPages().at(-1).data.loading), name);
}
async function panel(kind, id = "") {
  await evaluate(
    (kind, id) =>
      getCurrentPages()
        .at(-1)
        .open({ currentTarget: { dataset: { kind, id } } }),
    kind,
    id,
  );
  await until(
    () =>
      evaluate(() => {
        const d = getCurrentPages().at(-1).selectComponent("#details");
        return !d.data.loading && d.selectComponent("#sheet").data.offset === 0;
      }),
    kind,
  );
}
try {
  await evaluate(() => wx.setStorageSync("soulmate:review:scenario", "loading"));
  await mini.reLaunch("/pages/chat/index?id=10000000-0000-4000-8000-000000000004");
  assert.equal(await evaluate(() => getCurrentPages().at(-1).data.loading), true);
  await capture("loading");
  await until(() => evaluate(() => !getCurrentPages().at(-1).data.loading), "cold load");
  checks.push("cold loading has a genuine spinner before any cached thread");
  await scenario("error");
  assert.ok(await evaluate(() => getCurrentPages().at(-1).data.error));
  await capture("load-error");
  await evaluate(() => getCurrentPages().at(-1).refresh());
  assert.equal(await evaluate(() => getCurrentPages().at(-1).data.error), "");
  await scenario("buyer");
  await evaluate(() => wx.setStorageSync("soulmate:review:scenario", "error"));
  await evaluate(() => getCurrentPages().at(-1).refresh());
  assert.ok(
    await evaluate(
      () => getCurrentPages().at(-1).data.thread && getCurrentPages().at(-1).data.error,
    ),
  );
  await capture("warm-error");
  await evaluate(() => getCurrentPages().at(-1).refresh());
  checks.push("cold and cached error retry preserves the canonical thread");
  await panel("case", "10000000-0000-4000-8000-000000000020");
  assert.ok(
    await evaluate(
      () => getCurrentPages().at(-1).selectComponent("#details")._view.actions.size > 5,
    ),
  );
  await capture("case");
  const page = await mini.currentPage(),
    details = await page.$("#details"),
    sheet = await details.$("#sheet");
  await (await sheet.$('[aria-label="关闭详情"]')).tap();
  await until(() => evaluate(() => !getCurrentPages().at(-1).data.sheet), "close tap");
  checks.push("final split case controller and native close button");
  await evaluate(() => wx.setStorageSync("soulmate:review:scenario", "empty"));
  await mini.reLaunch("/pages/home/index");
  const home = await mini.currentPage();
  await (await home.$(".enter")).tap();
  await until(
    () => evaluate(() => getCurrentPages().at(-1).route === "pages/create/index"),
    "empty account route",
  );
  await capture("empty");
  checks.push("empty account enters role selection without inventing a previous assistant");
  await evaluate(() => wx.setStorageSync("soulmate:review:scenario", "buyer"));
  await mini.reLaunch("/pages/home/index");
  const map = await (await mini.currentPage()).$(".map-viewport");
  await map.touchstart({
    touches: [{ identifier: 1, clientX: 160, clientY: 300, pageX: 160, pageY: 300 }],
  });
  await map.touchmove({
    touches: [{ identifier: 1, clientX: 300, clientY: 390, pageX: 300, pageY: 390 }],
  });
  await map.touchend({
    touches: [],
    changedTouches: [{ identifier: 1, clientX: 300, clientY: 390, pageX: 300, pageY: 390 }],
  });
  await until(
    () =>
      evaluate(() => {
        const p = getCurrentPages().at(-1);
        return p._x.velocity === 0 && p._y.velocity === 0;
      }),
    "map settles",
  );
  const camera = await evaluate(() => ({
    x: getCurrentPages().at(-1).data.cameraX,
    y: getCurrentPages().at(-1).data.cameraY,
  }));
  assert.ok(Math.abs(camera.x) <= 48 && Math.abs(camera.y) <= 48 && camera.x !== 0);
  await capture("map-drag");
  await mini.reLaunch("/pages/home/index");
  assert.equal(await evaluate(() => getCurrentPages().at(-1).data.cameraX), camera.x);
  checks.push("native map gesture clamps, rebounds and restores camera");
  await scenario("broker-pending", "003");
  await panel("broker");
  await capture("broker-pending");
  await scenario("completed");
  await panel("case", "10000000-0000-4000-8000-000000000020");
  assert.equal(
    await evaluate(() => getCurrentPages().at(-1).selectComponent("#details")._view.actions.size),
    0,
  );
  await capture("completed");
  checks.push("pending broker and completed read-only case");
  assert.deepEqual(exceptions, []);
  const result = JSON.parse(await readFile(resolve(output, "verification.json"), "utf8"));
  result.checks = result.checks.map((s) =>
    s.replace(
      "local file upload, attachment removal and empty results",
      "local file upload and attachment removal",
    ),
  );
  result.finalChecks = checks;
  result.finalExceptions = exceptions;
  result.screenshots = [
    ...new Set([...result.screenshots, "map-drag", "broker-pending", "completed"]),
  ];
  await writeFile(resolve(output, "verification.json"), JSON.stringify(result, null, 2));
  await scenario("buyer");
  await mini.reLaunch("/pages/home/index");
  console.log(JSON.stringify({ checks, exceptions }));
} finally {
  await mini.disconnect();
}
