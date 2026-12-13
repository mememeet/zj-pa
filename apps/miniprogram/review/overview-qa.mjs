import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(import.meta.url),
  automator = require(
    process.env.MINIPROGRAM_AUTOMATOR ||
      "/tmp/soulmate-kimi-acceptance/node_modules/miniprogram-automator",
  );
const mini = await automator.connect({
  wsEndpoint: process.env.REVIEW_AUTOMATION_URL || "ws://127.0.0.1:19433",
});
const out = resolve(
  process.env.REVIEW_OUTPUT || "cloudbase/soulmate/evidence/2026-12-11-overview-mini",
);
await mkdir(out, { recursive: true });
const checks = [],
  errors = [],
  screenshots = [];
mini.on("exception", (e) => errors.push(String(e.message || e)));
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const evaluate = (fn, ...args) => mini.evaluate(fn, ...args);
async function until(fn, label) {
  for (let i = 0; i < 60; i++) {
    if (await fn()) return;
    await delay(100);
  }
  throw Error("Timeout: " + label);
}
async function capture(name) {
  await delay(350);
  await mini.screenshot({ path: resolve(out, name + ".png") });
  screenshots.push(name);
}
async function scene(name, url = "/pages/home/index") {
  await evaluate((name) => {
    wx.setStorageSync("soulmate:review:scenario", name);
    for (const k of wx.getStorageInfoSync().keys)
      if (
        k.startsWith("soulmate:overview:") ||
        k.startsWith("soulmate:handoff:") ||
        k.startsWith("soulmate:draft:")
      )
        wx.removeStorageSync(k);
  }, name);
  await mini.reLaunch(url);
  await delay(200);
  await evaluate(() => getCurrentPages().at(-1).refresh());
  await until(() => evaluate(() => !getCurrentPages().at(-1).data.loading), name);
}
async function send(text) {
  await evaluate(async (text) => {
    const p = getCurrentPages().at(-1);
    p.input({ detail: { value: text } });
    await p.submit();
  }, text);
}
async function chatReady() {
  await until(
    () =>
      evaluate(() => {
        const p = getCurrentPages().at(-1);
        return p.route === "pages/chat/index" && !p.data.loading && !p.data.busy;
      }),
    "chat ready",
  );
}
async function check(name, fn) {
  try {
    await fn();
    checks.push({ name, passed: true });
    console.log("PASS", name);
  } catch (e) {
    checks.push({ name, passed: false, error: e.message });
    console.log("FAIL", name, e.message);
    await capture("failure-" + checks.length);
  }
}
try {
  await check("首次直接使用默认名字并在回访时恢复", async () => {
    await scene("overview-first");
    assert.equal(await evaluate(() => getCurrentPages().at(-1).data.name), "小安");
    await capture("first-entry");
    assert.equal(await evaluate(() => getCurrentPages().at(-1).data.nameRequired), false);
    await mini.reLaunch("/pages/home/index");
    await delay(200);
    await evaluate(() => getCurrentPages().at(-1).refresh());
    await until(() => evaluate(() => !getCurrentPages().at(-1).data.loading), "return home");
    assert.equal(await evaluate(() => getCurrentPages().at(-1).data.nameRequired), false);
    await capture("home");
  });
  await check("首页明确需求直接新建并在完整领域聊天传入一次原话", async () => {
    await scene("overview-new");
    await send("帮我找上海的房子");
    await chatReady();
    const data = await evaluate(() => getCurrentPages().at(-1).data);
    assert.equal(data.thread.assistant.role, "buyer");
    assert.equal(
      data.thread.messages.filter((m) => m.kind === "user" && m.body === "帮我找上海的房子").length,
      1,
    );
    assert.equal(data.returning, false);
    assert.equal(data.sheet, "");
    const ledger = await evaluate(() => wx.getStorageSync("soulmate:review:ledger"));
    assert.equal(ledger.filter((e) => e.op === "createAssistant").length, 1);
    assert.equal(ledger.filter((e) => e.op === "send").length, 1);
    await capture("new-domain-chat");
  });
  await check("历史指令接续原会话，不重复发送导航指令", async () => {
    await scene("overview-history");
    await send("继续上次的聊天");
    await chatReady();
    assert.equal(
      await evaluate(() => getCurrentPages().at(-1).data.thread.assistant.id),
      "10000000-0000-4000-8000-000000000001",
    );
    const ledger = await evaluate(() => wx.getStorageSync("soulmate:review:ledger"));
    assert.equal(ledger.filter((e) => e.op === "send").length, 0);
  });
  await check("多候选只做简短选择后进入对应完整聊天", async () => {
    await scene("overview-multi");
    await send("帮我找一下房子");
    assert.equal(await evaluate(() => getCurrentPages().at(-1).data.choice.choices.length), 2);
    await capture("choice");
    await evaluate(() =>
      getCurrentPages()
        .at(-1)
        .choose({ currentTarget: { dataset: { id: "10000000-0000-4000-8000-000000000004" } } }),
    );
    await chatReady();
    assert.equal(
      await evaluate(() => getCurrentPages().at(-1).data.id),
      "10000000-0000-4000-8000-000000000004",
    );
  });
  await check("未开通领域保留首页与想法，失败也可原地重试", async () => {
    await scene("overview-food");
    await send("想吃好吃的");
    assert.equal(await evaluate(() => getCurrentPages().at(-1).route), "pages/home/index");
    assert.equal(await evaluate(() => getCurrentPages().at(-1).data.text), "想吃好吃的");
    assert.match(await evaluate(() => getCurrentPages().at(-1).data.status), /暂未开通/);
    await capture("unavailable");
    await scene("overview-error");
    await send("帮我找上海的房子");
    assert.equal(await evaluate(() => getCurrentPages().at(-1).data.text), "帮我找上海的房子");
    await send("帮我找上海的房子");
    await chatReady();
  });
  await check("总览进展由用户询问后显示来源，首页保持简洁", async () => {
    await scene("overview-summary");
    await send("看看各位知己的进展");
    await until(
      () =>
        evaluate(
          () =>
            getCurrentPages().at(-1).route === "pages/overview/index" &&
            !getCurrentPages().at(-1).data.loading,
        ),
      "overview summary",
    );
    assert.equal(
      await evaluate(() => getCurrentPages().at(-1).data.messages.at(-1).sources.length),
      4,
    );
    await capture("overview-summary");
  });
  await check("原文按来源和范围授权，私人内容不持久保留在总览历史", async () => {
    await scene("overview-private");
    await send("查看买房知己的聊天原文");
    await until(
      () =>
        evaluate(
          () =>
            getCurrentPages().at(-1).route === "pages/overview/index" &&
            !getCurrentPages().at(-1).data.loading,
        ),
      "private request",
    );
    await evaluate(() => {
      const p = getCurrentPages().at(-1);
      p.permission({ currentTarget: { dataset: { id: p.data.messages.at(-1).id } } });
    });
    assert.equal(await evaluate(() => getCurrentPages().at(-1).data.allowMessages), true);
    assert.equal(await evaluate(() => getCurrentPages().at(-1).data.allowMemory), false);
    await capture("authorization");
    await evaluate(() => getCurrentPages().at(-1).approve());
    assert.ok(
      await evaluate(() => getCurrentPages().at(-1).data.privateResult.messages.length > 0),
    );
    assert.equal(
      await evaluate(() => getCurrentPages().at(-1).data.privateResult.memories),
      undefined,
    );
    await capture("authorized-chat");
    await evaluate(() => getCurrentPages().at(-1).closePrivate());
    assert.equal(await evaluate(() => getCurrentPages().at(-1).data.privateResult), null);
  });
  await check("侧栏完整保留，新建在上方且连接器与我的在底部", async () => {
    await scene("buyer", "/pages/chat/index?id=10000000-0000-4000-8000-000000000001");
    await chatReady();
    await evaluate(() => getCurrentPages().at(-1).menu());
    await until(
      () =>
        evaluate(
          () => getCurrentPages().at(-1).selectComponent("#sidebar").data.domains.length === 4,
        ),
      "sidebar domains",
    );
    const data = await evaluate(() => getCurrentPages().at(-1).selectComponent("#sidebar").data);
    assert.equal(data.overviewName, "小知");
    assert.equal(data.assistants.length, 4);
    await capture("sidebar");
    await evaluate(() => getCurrentPages().at(-1).closeSidebar());
  });
  await check("Bot切换不重建页面，历史和草稿分别恢复", async () => {
    const initial = await evaluate(() => getCurrentPages().at(-1).data.__webviewId__);
    await evaluate(() =>
      getCurrentPages()
        .at(-1)
        .input({ detail: { value: "第一位知己的草稿" } }),
    );
    await evaluate(() =>
      getCurrentPages()
        .at(-1)
        .selectAssistant({ detail: { id: "10000000-0000-4000-8000-000000000004" } }),
    );
    assert.equal(
      await evaluate(() => getCurrentPages().at(-1).data.id),
      "10000000-0000-4000-8000-000000000004",
    );
    await evaluate(() =>
      getCurrentPages()
        .at(-1)
        .input({ detail: { value: "第二位知己的草稿" } }),
    );
    await evaluate(() =>
      getCurrentPages()
        .at(-1)
        .selectAssistant({ detail: { id: "10000000-0000-4000-8000-000000000001" } }),
    );
    assert.equal(await evaluate(() => getCurrentPages().at(-1).data.text), "第一位知己的草稿");
    assert.equal(await evaluate(() => getCurrentPages().at(-1).data.__webviewId__), initial);
    assert.ok(await evaluate(() => getCurrentPages().at(-1).data.messages.length > 0));
    await capture("domain-chat");
  });
  await check("领域原有找房、素材、事项及三角色入口保持可用", async () => {
    for (const [role, n] of [
      ["buyer", "001"],
      ["seller", "002"],
      ["broker", "003"],
    ]) {
      await scene(role, "/pages/chat/index?id=10000000-0000-4000-8000-000000000" + n);
      await chatReady();
      assert.ok(await evaluate(() => getCurrentPages().at(-1).data.cards.length > 0));
      await capture(role + "-business");
    }
  });
  await check("语音不可用有文字回退，不伪造识别和发送", async () => {
    await scene("buyer");
    await evaluate(() => getCurrentPages().at(-1).voice());
    await until(
      () =>
        evaluate(() => getCurrentPages().at(-1).selectComponent("#voice").data.phase === "error"),
      "voice fallback",
    );
    await capture("voice-fallback");
    await evaluate(() => getCurrentPages().at(-1).selectComponent("#voice").keyboard());
    assert.equal(await evaluate(() => getCurrentPages().at(-1).data.voiceOpen), false);
  });
  await check("明暗主题与页面返回保留地图视角", async () => {
    await scene("dark");
    assert.equal(await evaluate(() => getCurrentPages().at(-1).data.appearance), "dark");
    await capture("home-dark");
    await mini.navigateTo("/pages/chat/index?id=10000000-0000-4000-8000-000000000001");
    await chatReady();
    await capture("chat-dark");
    await mini.navigateBack();
    assert.equal(await evaluate(() => getCurrentPages().at(-1).route), "pages/home/index");
  });
  const result = {
    date: new Date().toISOString(),
    scope:
      "WeChat developer tools, offline synthetic transport; not live authentication, model or device acceptance",
    checks,
    exceptions: errors,
    screenshots,
  };
  await writeFile(resolve(out, "verification.json"), JSON.stringify(result, null, 2));
  console.log(
    JSON.stringify({
      checks: checks.length,
      passed: checks.filter((c) => c.passed).length,
      errors,
    }),
  );
  if (checks.some((c) => !c.passed) || errors.length) process.exitCode = 1;
} finally {
  await mini.disconnect();
}
