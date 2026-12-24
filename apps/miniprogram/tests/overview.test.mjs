import assert from "node:assert/strict";
import { randomFillSync } from "node:crypto";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

async function load(file, handler, extra = {}) {
  let definition, app;
  const storage = new Map(),
    calls = [],
    navigation = [];
  const wx = {
    getStorageSync: (key) => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: (key) => storage.delete(key),
    getStorageInfoSync: () => ({ keys: [...storage.keys()] }),
    getRandomValues: async ({ length }) => ({
      randomValues: randomFillSync(new Uint8Array(length)).buffer,
    }),
    getSystemInfoSync: () => ({
      windowHeight: 844,
      windowWidth: 390,
      statusBarHeight: 54,
      theme: "light",
    }),
    setNavigationBarTitle: () => {},
    setNavigationBarColor: () => {},
    setBackgroundColor: () => {},
    nextTick: (fn) => fn(),
    navigateTo: async (opts) => navigation.push(opts),
    redirectTo: async (opts) => navigation.push(opts),
    cloud: {
      callFunction: async ({ data }) => {
        calls.push(data);
        return { result: { data: await handler(data) } };
      },
    },
  };
  const compiled = await build({
    stdin: {
      contents: `import "./app"; import "./${file}";`,
      resolveDir: new URL("../src/", import.meta.url).pathname,
    },
    bundle: true,
    write: false,
    platform: "neutral",
    format: "cjs",
    define: {
      __SOULMATE_ENV__: '"fixture"',
      __SOULMATE_FUNCTION__: '"fixture"',
      __SOULMATE_HTTP_AUTH__: "false",
      __SPEECH_FUNCTION__: '""',
    },
  });
  vm.runInNewContext(compiled.outputFiles[0].text, {
    module: { exports: {} },
    wx,
    App: (d) => (app = d),
    Page: (d) => (definition = d),
    Component: (d) => (definition = d),
    setTimeout,
    clearTimeout,
    ...extra,
  });
  const instance = {
    ...(definition.methods || definition),
    data: structuredClone(definition.data),
    _alive: true,
    _visible: true,
    _generation: 0,
    properties: { open: true },
    triggerEvent: () => {},
  };
  instance._draftKey =
    "soulmate:overview:" + (file.includes("/home/") ? "homeDraft" : "draft") + ":demo";
  instance.setData = (patch, done) => {
    Object.assign(instance.data, patch);
    done?.();
  };
  return { instance, app, wx, calls, storage, navigation };
}
const thread = (id) => ({
  assistant: { id, name: id, role: "buyer", facts: {}, draft: "" },
  messages: [{ id: id + "-message", kind: "assistant", body: "原来的对话", parts: [] }],
  business: {},
  assets: [],
  journeys: { cases: [], brokers: [] },
  runs: [],
});
test("Anjia opens the last accessible chat, then the newest, or the role picker when empty", async () => {
  const state = {
    assistants: [thread("new").assistant, thread("recent").assistant],
    preferences: { lastAssistant: "recent" },
  };
  const { instance, navigation } = await load("pages/home/index.ts", async ({ op }) =>
    op === "bootstrap" ? state : { name: "小安" },
  );
  for (const url of [
    "/pages/chat/index?id=recent",
    "/pages/chat/index?id=new",
    "/pages/create/index",
  ]) {
    await instance.refresh();
    instance.start();
    assert.equal(instance.data.choice, null);
    assert.equal(navigation.pop().url, url);
    state.assistants.pop();
  }
});
test("opening a chat directly remembers it only after its messages load", async () => {
  const { instance, calls } = await load("pages/chat/index.ts", async ({ op }) => {
    if (op === "bootstrap") return { assistants: [], preferences: { lastAssistant: "old" } };
    if (op === "state") return thread("next");
    return {};
  });
  instance.data.id = "next";
  await instance.refresh();
  assert.equal(instance.data.thread.assistant.id, "next");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.find((c) => c.op === "preferences")?.input.lastAssistant, "next");
});
test("a failed overview request keeps the original draft and retries the same request identity", async () => {
  let failed = true;
  const { instance, calls, storage, navigation } = await load(
    "pages/home/index.ts",
    async (data) => {
      if (data.op === "overviewSend") {
        if (failed) {
          failed = false;
          throw Error("disconnected");
        }
        return { kind: "notice", reply: "暂未开通", turnId: "turn" };
      }
      return {};
    },
  );
  instance.data.name = "小知";
  instance.data.text = "想找好吃的";
  await instance.submit();
  assert.equal(instance.data.text, "想找好吃的");
  assert.equal(storage.get("soulmate:overview:homeDraft:demo"), "想找好吃的");
  assert.equal(navigation.length, 0);
  await instance.submit();
  assert.equal(calls[0].requestId, calls[1].requestId);
});
test("a home result received in the background is deferred instead of navigating", async () => {
  const { instance, navigation } = await load("pages/home/index.ts", async () => ({
    kind: "route",
    assistantId: "bot",
    text: "找房",
    forwardId: "forward",
    turnId: "turn",
  }));
  instance.data.name = "小知";
  instance.data.text = "找房";
  instance._visible = false;
  await instance.submit();
  assert.equal(navigation.length, 0);
  assert.equal(instance._deferredResult.result.assistantId, "bot");
  assert.equal(instance.data.text, "找房");
});
test("a failed route restores the draft while retaining a stable outbox receipt", async () => {
  const { instance, wx, storage, calls } = await load("pages/home/index.ts", async (data) =>
    data.op === "overviewSend"
      ? {
          kind: "route",
          assistantId: "bot",
          text: "帮我找房",
          forwardId: "forward",
          turnId: "turn",
        }
      : { assistants: [], preferences: {} },
  );
  wx.navigateTo = async () => {
    throw Error("navigation interrupted");
  };
  instance.data.name = "小知";
  instance.data.text = "帮我找房";
  await instance.submit();
  assert.equal(instance.data.text, "帮我找房");
  assert.equal(storage.get("soulmate:handoff:bot").requestId, "forward");
  wx.navigateTo = async () => {};
  await instance.submit();
  const sent = calls.filter((c) => c.op === "overviewSend");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].input.entry, "home");
});
test("handoff retry sends the original text with one stable request id and clears only on receipt", async () => {
  let fail = true;
  const { instance, storage, calls } = await load("pages/chat/index.ts", async (data) => {
    if (fail) {
      fail = false;
      throw Error("lost receipt");
    }
    return thread(data.input.assistantId);
  });
  instance.data.id = "bot";
  instance.data.thread = thread("bot");
  storage.set("soulmate:handoff:bot", { text: "原始找房想法", requestId: "fixed-id" });
  await instance.receiveHandoff();
  assert.ok(storage.has("soulmate:handoff:bot"));
  await instance.receiveHandoff();
  assert.equal(calls[0].requestId, "fixed-id");
  assert.equal(calls[1].requestId, "fixed-id");
  assert.equal(calls[0].input.text, "原始找房想法");
  assert.equal(storage.has("soulmate:handoff:bot"), false);
});
test("failed Bot switch retains the existing page, history and draft", async () => {
  const { instance, storage } = await load("pages/chat/index.ts", async (data) => {
    if (data.op === "state") throw Error("offline");
    return {};
  });
  instance.data.id = "old";
  instance.data.thread = thread("old");
  instance.data.text = "原知己草稿";
  instance._savedDraft = instance.data.text;
  instance.update(instance.data.thread);
  await instance.selectAssistant({ detail: { id: "next" } });
  assert.equal(instance.data.id, "old");
  assert.equal(instance.data.messages[0].body, "原来的对话");
  assert.equal(storage.get("soulmate:draft:old"), "原知己草稿");
  assert.equal(instance.data.switching, false);
});
test("leaving while private content is loading prevents a late response from reappearing", async () => {
  let release;
  const { instance } = await load("pages/overview/index.ts", async (data) => {
    if (data.op === "overviewGrant") return { grantId: "grant" };
    if (data.op === "overviewRead")
      return new Promise((resolve) => {
        release = resolve;
      });
    return {};
  });
  instance.data.permission = { assistantId: "bot" };
  instance.data.scopes = ["messages"];
  const pending = instance.approve();
  while (!release) await new Promise((r) => setImmediate(r));
  instance.onHide();
  release({ source: { name: "bot" }, messages: [{ body: "private" }] });
  await pending;
  assert.equal(instance.data.privateResult, null);
});

test("missing recognition uses keyboard fallback without entering the listening state", async () => {
  const { instance } = await load("components/sm-voice/index.ts", async () => ({}));
  const events = [];
  instance.triggerEvent = (name, detail) => events.push([name, detail]);
  instance.start();
  assert.equal(events.length, 1);
  assert.equal(events[0][0], "result");
  assert.equal(events[0][1].keyboard, true);
  assert.equal(events[0][1].text, "");
});
test("voice cancellation ignores late transcripts and finishing consumes a final result once", async () => {
  const events = [];
  let stops = 0;
  const manager = {
    start() {},
    stop() {
      stops++;
    },
  };
  const { instance } = await load("components/sm-voice/index.ts", async () => ({}), {
    requirePlugin: () => ({ getRecordRecognitionManager: () => manager }),
  });
  instance.triggerEvent = (name, detail) => events.push([name, detail?.text]);
  instance.start();
  const stale = manager.onStop;
  instance.close();
  instance.start();
  stale({ result: "late" });
  manager.onRecognize({ result: "partial" });
  assert.equal(instance.data.text, "partial");
  instance.finish();
  instance.finish();
  const finish = manager.onStop;
  finish({ result: "final" });
  finish({ result: "duplicate" });
  assert.equal(stops, 2);
  assert.deepEqual(
    events.map((e) => e[0]),
    ["listening", "close", "listening", "result"],
  );
  assert.equal(events.at(-1)[1], "final");
});
for (const [page, key] of [
  ["home", "homeDraft"],
  ["overview", "draft"],
]) {
  test(page + " voice appends to an editable draft and never sends on completion", async () => {
    const { instance, storage, calls } = await load(`pages/${page}/index.ts`, async () => ({}));
    instance.data.text = "已有草稿";
    instance.listening();
    instance.voiceResult({ detail: { text: "补充条件" } });
    assert.equal(instance.data.voiceOpen, false);
    assert.equal(instance.data.text, "已有草稿补充条件");
    assert.equal(storage.get(`soulmate:overview:${key}:demo`), instance.data.text);
    instance.voiceResult({ detail: { text: "", keyboard: true } });
    assert.equal(instance.data.focusInput, true);
    assert.equal(instance.data.text, "已有草稿补充条件");
    instance._visible = false;
    instance.voiceResult({ detail: { text: "失效的录音" } });
    assert.equal(instance.data.text, "已有草稿补充条件");
    assert.equal(calls.length, 0);
  });
}

test("native voice cleans recordings, skips cancelled audio and ignores late recognition", async () => {
  const files = [],
    requests = [],
    events = [],
    handlers = {};
  const device = {
    start(opts) {
      assert.equal(opts.format, "mp3");
      assert.equal(opts.sampleRate, 16000);
      handlers.start();
    },
    stop() {},
    onStop(f) {
      handlers.stop = f;
    },
    onStart(f) {
      handlers.start = f;
    },
    onError(f) {
      handlers.error = f;
    },
    onInterruptionBegin(f) {
      handlers.interrupt = f;
    },
  };
  const recording = { duration: 900, fileSize: 4000, tempFilePath: "local" };
  const fs = { readFileSync: () => "demo", unlink: ({ filePath }) => files.push(filePath) };
  let respond;
  const compiled = await build({
    entryPoints: [new URL("../src/lib/voice.ts", import.meta.url).pathname],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "neutral",
    external: ["./cloud-http"],
  });
  const context = {
    module: { exports: {} },
    wx: { getRecorderManager: () => device, getFileSystemManager: () => fs },
  };
  vm.runInNewContext(compiled.outputFiles[0].text, context);
  const start = () => {
    const m = context.module.exports.nativeRecognition(async (data) => {
      requests.push(data);
      return new Promise((resolve) => {
        respond = resolve;
      });
    });
    m.onStop = (r) => events.push(r.result);
    m.onError = () => events.push("error");
    m.start({ duration: 30000 });
    return m;
  };
  start().cancel();
  await handlers.stop(recording);
  start();
  handlers.interrupt();
  await handlers.stop(recording);
  assert.equal(requests.length, 0);
  const late = start();
  late.stop();
  const pending = handlers.stop(recording);
  late.cancel();
  respond("stale");
  await pending;
  start().stop();
  const last = handlers.stop(recording);
  respond("杭州滨江");
  await last;
  assert.deepEqual(requests, ["demo", "demo"]);
  assert.deepEqual(events, ["error", "杭州滨江"]);
  assert.equal(files.length, 4);
});

test("home restores a draft only after the server identifies its owner", async () => {
  let scope = "first";
  const { instance, storage } = await load("pages/home/index.ts", async (data) =>
    data.op === "bootstrap"
      ? { assistants: [], preferences: {} }
      : { name: "小安", draftScope: scope },
  );
  storage.set("soulmate:overview:homeDraft", "unverified");
  await instance.refresh();
  assert.equal(instance.data.text, "");
  instance.input({ detail: { value: "private" } });
  scope = "second";
  await instance.refresh();
  assert.equal(instance.data.text, "");
  scope = "first";
  await instance.refresh();
  assert.equal(instance.data.text, "private");
});

test("home starts the overview during the same foreground bootstrap and waits for both", async () => {
  const user = Promise.withResolvers();
  const overview = Promise.withResolvers();
  const { app, instance, storage, calls } = await load("pages/home/index.ts", ({ op }) =>
    op === "bootstrap" ? user.promise : overview.promise,
  );
  storage.set("soulmate:entered", true);
  app.onShow();
  const reading = instance.refresh();
  await new Promise(setImmediate);
  assert.deepEqual(
    calls.map(({ op }) => op),
    ["bootstrap", "overviewState"],
  );
  overview.resolve({ name: "小安", draftScope: "demo" });
  await new Promise(setImmediate);
  assert.equal(instance.data.loading, true);
  user.resolve({ assistants: [], preferences: {} });
  await reading;
  assert.equal(instance.data.loading, false);
  assert.equal(instance.data.name, "小安");
  await instance.refresh();
  assert.equal(calls.filter(({ op }) => op === "bootstrap").length, 2);
});

test("the map greets once after landing and stays quiet when returning from a chat", async () => {
  const { instance } = await load("pages/home/index.ts", async ({ op }) =>
    op === "bootstrap" ? { assistants: [], preferences: {} } : { name: "小知" },
  );
  instance.openingVisibility({ detail: { visible: true } });
  await instance.refresh();
  assert.equal(instance.data.greetHome, false);
  instance.openingVisibility({ detail: { visible: false } });
  assert.equal(instance.data.greetHome, true);
  instance.endGreeting();
  await instance.refresh();
  assert.equal(instance.data.greetHome, false);
  instance.openingVisibility({ detail: { visible: true } });
  instance.onHide();
  instance.openingVisibility({ detail: { visible: false } });
  assert.equal(instance.data.greetHome, false);
});

test("a failed home read releases the opening with a retryable error", async () => {
  const { instance } = await load("pages/home/index.ts", async ({ op }) => {
    if (op === "overviewState") throw Error("offline");
    return { assistants: [], preferences: {} };
  });
  await instance.refresh();
  assert.equal(instance.data.loading, false);
  assert.ok(instance.data.error);
  instance.openingVisibility({ detail: { visible: false } });
  assert.equal(instance.data.greetHome, false);
});

test("a fast foreground read can finish before the page mounts without a second account request", async () => {
  const { app, instance, storage, calls } = await load("pages/home/index.ts", async ({ op }) =>
    op === "bootstrap" ? { assistants: [], preferences: {} } : { name: "小安" },
  );
  storage.set("soulmate:entered", true);
  app.onShow();
  await new Promise(setImmediate);
  await instance.refresh();
  assert.deepEqual(
    calls.map(({ op }) => op),
    ["bootstrap", "overviewState"],
  );
  assert.equal(instance.data.loading, false);
});
