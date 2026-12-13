import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

const { frame } = createRequire(import.meta.url)(
  "../../../cloudbase/soulmate/functions/soulmate/http-server.js",
);
const module = { exports: {} },
  wx = {};
const result = await build({
  entryPoints: [new URL("../src/lib/reply-stream.ts", import.meta.url).pathname],
  write: false,
  bundle: true,
  format: "cjs",
});
vm.runInNewContext(result.outputFiles[0].text, { module, wx, ArrayBuffer });
const { replyReader, streamSend } = module.exports;
const bytes = (s) => new TextEncoder().encode(s).buffer;
test("split frames, escaped multi-byte text, heartbeat and final receipt", () => {
  const got = [],
    reader = replyReader((s) => got.push(s));
  const body = '朝南🌱，换行\n"继续"';
  const wire = `: connected\n\n${frame("reply", body)}: keepalive\n\n${frame("done", { data: { body } })}${frame("reply", "stale")}`;
  assert.equal(wire.length, Buffer.byteLength(wire));
  for (const char of wire) reader.push(bytes(char));
  assert.deepEqual(got, [body]);
  assert.equal(reader.receipt().data.body, body);
});
test("an interrupted transfer never invents a success and ignores late frames", async () => {
  const preview = [];
  let fail, push;
  wx.request = (options) => {
    fail = options.fail;
    return {
      onChunkReceived: (fn) => {
        push = (s) => fn({ data: bytes(s) });
      },
    };
  };
  const request = streamSend("https://example.com", "fixture", {}, (s) => preview.push(s));
  push(frame("reply", "片段"));
  fail();
  push(frame("reply", "晚到的正文"));
  await assert.rejects(request);
  assert.deepEqual(preview, ["片段"]);
});
test("buffered responses can still deliver the committed receipt", async () => {
  let success;
  wx.request = (options) => {
    success = options.success;
    return { onChunkReceived: () => {} };
  };
  const request = streamSend("https://example.com", "fixture", {}, () => {});
  success({ statusCode: 200, data: bytes(frame("done", { data: { answer: "收到" } })) });
  assert.equal((await request).result.data.answer, "收到");
});

test("a dropped HTTP connection reuses the exact send over the normal channel", async () => {
  const compiled = await build({
    entryPoints: [new URL("../src/lib/cloud-http.ts", import.meta.url).pathname],
    write: false,
    bundle: true,
    format: "cjs",
    platform: "node",
    external: ["@cloudbase/js-sdk"],
    define: {
      __SOULMATE_ENV__: '"test"',
      __SOULMATE_REGION__: '"test"',
      __SOULMATE_ACCESS_KEY__: '"test"',
      __SOULMATE_FUNCTION__: '"regular"',
      __SOULMATE_REPLY_STREAM__: "true",
    },
  });
  const lab = { exports: {} },
    events = [],
    shown = [];
  const sdk = {
    init: () => ({
      auth: {
        signInWithOpenId: async () => ({}),
        onAuthStateChange() {},
        getAccessToken: async () => ({ accessToken: "test" }),
      },
      callFunction: async ({ data }) => {
        events.push(data);
        return { result: { data: "done" } };
      },
    }),
  };
  vm.runInNewContext(compiled.outputFiles[0].text, {
    module: lab,
    require: () => sdk,
    wx: {
      canIUse: () => true,
      request(options) {
        events.push(options.data);
        return {
          onChunkReceived(fn) {
            fn({ data: bytes(frame("reply", "片段")) });
            options.fail();
          },
        };
      },
    },
  });
  const data = {
    op: "send",
    requestId: "same",
    input: { text: "正文", assistantId: "assistant", assets: [] },
  };
  const result = await lab.exports.invoke(data, (t) => shown.push(t));
  assert.deepEqual(shown, ["片段", ""]);
  assert.deepEqual(events, [data, data]);
  assert.equal(result.result.data, "done");
});
