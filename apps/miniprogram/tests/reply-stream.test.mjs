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

test("a large escaped answer and receipt survive fragmented CRLF and a late disconnect", async () => {
  const body = "明细🌱\n".repeat(12000);
  const wire = (frame("reply", body) + frame("done", { data: { body } })).replaceAll("\n", "\r\n");
  const received = [];
  let options, chunk;
  wx.request = (request) => {
    options = request;
    return { onChunkReceived: (fn) => (chunk = fn) };
  };
  const request = streamSend("https://example.com", "test", {}, (s) => received.push(s));
  for (let i = 0; i < wire.length; i += 127) chunk({ data: bytes(wire.slice(i, i + 127)) });
  options.fail({ errMsg: "request:fail timeout" });
  assert.ok((await request).result.data.body === body);
  assert.equal(received.length, 1);
  assert.ok(received[0] === body);
});

test("a buffered full response after a partial done frame does not replay the preview or resend", async () => {
  const preview = frame("reply", "开始");
  const done = frame("done", { data: { answer: "结束" } });
  const received = [];
  wx.request = (options) => ({
    onChunkReceived(fn) {
      fn({ data: bytes(preview + done.slice(0, -5)) });
      options.success({ statusCode: 200, data: bytes(preview + done) });
    },
  });
  const request = streamSend("https://example.com", "test", {}, (s) => received.push(s));
  assert.equal((await request).result.data.answer, "结束");
  assert.deepEqual(received, ["开始"]);
});

const buildOptions = {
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
    __SOULMATE_HTTP_AUTH__: "true",
  },
};
const http = await build({
  ...buildOptions,
  entryPoints: [new URL("../src/lib/cloud-http.ts", import.meta.url).pathname],
});
const chat = await build({
  ...buildOptions,
  stdin: {
    contents: 'import "./pages/chat/index"; export { call, reset } from "./lib/api";',
    resolveDir: new URL("../src/", import.meta.url).pathname,
  },
});

// Exercise both bundles through the same require.async boundary as the mini program.
function connect() {
  const cloud = { exports: {} },
    client = { exports: {} };
  const events = [],
    storage = new Map();
  const authEvents = new Set();
  const started = Promise.withResolvers();
  let now = 0,
    serial = 0,
    page;
  const app = {
    auth: {
      signInWithOpenId: async () => ({}),
      onAuthStateChange(fn) {
        authEvents.add(fn);
      },
      getAccessToken: async () => ({ accessToken: "test" }),
    },
    async callFunction({ data }, _, { timeout }) {
      events.push({ path: "regular", data: structuredClone(data), timeout });
      return { result: { data: await app.receive(data) } };
    },
    receive: () => "done",
  };
  const wx = {
    getStorageSync: (key) => structuredClone(storage.get(key)),
    setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
    removeStorageSync: (key) => storage.delete(key),
    getRandomValues: async () => ({ randomValues: new Uint8Array(16).fill(++serial).buffer }),
    setNavigationBarTitle() {},
    canIUse: () => true,
    request({ data, fail, timeout }) {
      events.push({ path: "stream", data: structuredClone(data), timeout });
      return {
        onChunkReceived(fn) {
          started.resolve({
            push: (event, value) => fn({ data: bytes(frame(event, value)) }),
            disconnect(elapsed) {
              now += elapsed;
              fail({ errMsg: "request:fail timeout" });
            },
          });
        },
      };
    },
  };
  vm.runInNewContext(http.outputFiles[0].text, {
    module: cloud,
    wx,
    ArrayBuffer,
    Date: { now: () => now },
    require: () => ({ init: () => app }),
  });
  vm.runInNewContext(chat.outputFiles[0].text, {
    module: client,
    wx,
    require: Object.assign(() => {}, { async: async () => cloud.exports }),
    Page(definition) {
      page = definition;
    },
  });
  page._alive = true;
  page._draftKey = "soulmate:draft:assistant";
  page.data.id = "assistant";
  page.setData = (patch) => Object.assign(page.data, structuredClone(patch));
  page.reveal = () => {};
  return {
    app,
    events,
    page,
    storage,
    started: started.promise,
    signOut: () => {
      for (const notify of authEvents) notify("SIGNED_OUT");
    },
    ...client.exports,
  };
}

const input = { text: "正文", assistantId: "assistant", assets: [] };
const acceptedThread = () => ({
  assistant: { id: "assistant", name: "助手", role: "buyer", facts: {} },
  messages: [{ kind: "user", id: "accepted", body: input.text, parts: [] }],
  assets: [],
  runs: [],
  business: {},
  journeys: { cases: [] },
});

test("a dropped HTTP connection reuses the exact send over the normal channel", async () => {
  const { call, events, started } = connect();
  const shown = [],
    alsoShown = [];
  const send = (out) => call("send", input, "same", (t) => out.push(t));
  const result = Promise.all([send(shown), send(alsoShown)]);
  const stream = await started;
  stream.push("reply", "片段");
  stream.disconnect(40000);
  stream.push("reply", "迟到的正文");
  assert.deepEqual(await result, ["done", "done"]);
  assert.deepEqual(shown, ["片段", ""]);
  assert.deepEqual(alsoShown, shown);
  const data = { op: "send", requestId: "same", input };
  assert.deepEqual(events, [
    { path: "stream", data, timeout: 180000 },
    { path: "regular", data, timeout: 140000 },
  ]);
});

test("a stream timeout reads fresh state without a second write and preserves the next draft", async () => {
  const { page, events, storage, app, started } = connect();
  app.receive = acceptedThread;
  page.editDraft(input.text);
  const pending = page.send();
  const stream = await started;
  stream.push("reply", "长回复");
  page.editDraft("下一条");
  stream.disconnect(180000);
  await pending;
  assert.deepEqual(
    events.map((e) => [e.path, e.data.op]),
    [
      ["stream", "send"],
      ["regular", "state"],
    ],
  );
  assert.equal(page.data.outgoing, null);
  assert.equal(page.data.sendError, "");
  assert.equal(page.data.text, "下一条");
  assert.equal(storage.get(page._draftKey), "下一条");
  assert.equal(storage.has(`${page._draftKey}:sending`), false);
});

test("stream loss, failed fallback and offline readback leave only the original request to retry", async () => {
  const { page, events, storage, app, started } = connect();
  app.receive = () => {
    throw Error("offline");
  };
  page.editDraft(input.text);
  const pending = page.send();
  const stream = await started;
  stream.push("reply", "开头");
  page.editDraft("下一条");
  stream.disconnect(12000);
  await pending;
  assert.equal(page.data.partialReply, "");
  assert.ok(page.data.sendError);
  assert.equal(storage.get(`${page._draftKey}:sending`).requestId, events[0].data.requestId);
  app.auth.getAccessToken = async () => ({});
  app.receive = acceptedThread;
  await Promise.all([page.retrySend(), page.retrySend()]);
  assert.deepEqual(
    events.map((e) => [e.path, e.data.op]),
    [
      ["stream", "send"],
      ["regular", "send"],
      ["regular", "state"],
      ["regular", "send"],
    ],
  );
  assert.deepEqual(events[0].data, events[1].data);
  assert.deepEqual(events[0].data, events[3].data);
  assert.equal(page.data.outgoing, null);
  assert.equal(page.data.text, "下一条");
  assert.equal(storage.get(page._draftKey), "下一条");
});

for (const action of ["reset", "signOut"])
  test(`${action} while streaming prevents old previews, fallback, and reconciliation`, async () => {
    const client = connect();
    const { page, events, started } = client;
    page.editDraft(input.text);
    const pending = page.send();
    const stream = await started;
    client[action]();
    stream.push("reply", "旧账号");
    assert.equal(page.data.partialReply, "");
    stream.disconnect(1000);
    await pending;
    assert.equal(page.data.busy, false);
    assert.equal(page.data.outgoing, null);
    assert.deepEqual(
      events.map((e) => e.path),
      ["stream"],
    );
  });

test("logout while waiting for an access token never dispatches the old message", async () => {
  const { call, app, events, reset } = connect();
  app.auth.getAccessToken = async () => {
    reset();
    return { accessToken: "test" };
  };
  await assert.rejects(
    call("send", input, "same", () => {}),
    /登录状态已变化/,
  );
  assert.deepEqual(events, []);
});
