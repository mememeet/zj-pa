import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

const compiled = await build({
  entryPoints: [new URL("../src/lib/cloud-session.ts", import.meta.url).pathname],
  bundle: true,
  write: false,
  format: "cjs",
  platform: "neutral",
});
const context = { module: { exports: {} } };
vm.runInNewContext(compiled.outputFiles[0].text, context);
const { wechatSession } = context.module.exports;

test("concurrent cloud operations share one WeChat HTTP login attempt", async () => {
  let release;
  const calls = [];
  const ensure = wechatSession({
    onAuthStateChange() {},
    signInWithOpenId(options) {
      calls.push(options);
      return new Promise((resolve) => {
        release = resolve;
      });
    },
  });
  const first = ensure();
  assert.equal(first, ensure());
  assert.equal(calls.length, 1);
  assert.equal(calls[0].useWxCloud, false);
  release({ error: null });
  await first;
  await ensure();
  assert.equal(calls.length, 1);
});

test("a rejected login can be retried and a signed-out session requires fresh WeChat proof", async () => {
  let notify;
  let count = 0;
  const ensure = wechatSession({
    onAuthStateChange(callback) {
      notify = callback;
    },
    async signInWithOpenId() {
      count++;
      return { error: count === 1 ? { message: "upstream private configuration" } : null };
    },
  });
  await assert.rejects(ensure(), /暂时无法登录/);
  await ensure();
  assert.equal(count, 2);
  notify("SIGNED_OUT");
  await ensure();
  assert.equal(count, 3);
});
