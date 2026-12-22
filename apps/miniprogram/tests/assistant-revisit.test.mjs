import assert from "node:assert/strict";
import { randomFillSync } from "node:crypto";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

test("fresh titles update the right sidebar row and broker entry resumes the same workspace", async () => {
  const { outputFiles } = await build({
    stdin: {
      contents: 'import "./pages/create/index"; export * from "./lib/api";',
      resolveDir: new URL("../src/", import.meta.url).pathname,
    },
    platform: "neutral",
    format: "cjs",
    write: false,
    bundle: true,
    define: {
      __SOULMATE_HTTP_AUTH__: "false",
      __SPEECH_FUNCTION__: '""',
      __SOULMATE_FUNCTION__: '"local"',
      __SOULMATE_ENV__: '"local"',
    },
  });
  const agent = (id, name, day) => ({
    id,
    role: "broker",
    name,
    updated_at: "2026-01-0" + day + "T00:00:00Z",
    facts: {},
  });
  const module = { exports: {} },
    ops = [],
    nav = [];
  let page;
  const data = {
    bootstrap: {
      assistants: [agent("b", "旧事项", 1), { ...agent("x", "旧事项", 1), role: "seller" }],
      preferences: {},
    },
    state: { assistant: agent("b", "旧事项", 1) },
    send: { assistant: agent("b", "新话题", 2) },
  };
  const wx = {
    getRandomValues: async ({ length }) => ({
      randomValues: randomFillSync(new Uint8Array(length)).buffer,
    }),
    getSystemInfoSync: () => ({ theme: "light" }),
    setNavigationBarColor() {},
    setBackgroundColor() {},
    getStorageSync() {},
    setStorageSync() {},
    redirectTo: ({ url }) => nav.push(url),
    cloud: {
      callFunction: async ({ data: { op } }) => {
        ops.push(op);
        return { result: { data: data[op] || {} } };
      },
    },
  };
  vm.runInNewContext(outputFiles[0].text, {
    module,
    wx,
    Page: (def) => {
      page = {
        ...def,
        _alive: true,
        setData(v) {
          Object.assign(this.data, v);
        },
      };
    },
  });
  const { bootstrap, call, observe, boot, reset } = module.exports;
  await bootstrap();
  page.onShow();
  const names = [];
  observe(() => names.push(boot()?.assistants[0].name));
  await call("send");
  await call("state");
  assert.deepEqual(names, ["新话题"]);
  assert.equal(boot().assistants[1].name, "旧事项");
  assert.equal(page.data.roles.at(-1).name, "继续经纪服务");
  await page.select({ currentTarget: { dataset: { role: "broker" } } });
  assert.equal(ops.includes("createAssistant"), false);
  assert.equal(nav[0], "/pages/chat/index?id=b");
  reset();
  assert.equal(boot(), undefined);
});
