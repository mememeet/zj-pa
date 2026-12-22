import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

const message = (kind, id, body, payload = {}) => ({ kind, id, body, payload, parts: [] });
const state = (role) => ({
  name: "小安",
  draftScope: "fixture",
  assistant: { id: "bot", name: "小安", role, facts: {} },
  messages: [message("user", "old", "问题"), message("assistant", "old-answer", "旧回复")],
  business: {},
  journeys: { cases: [], brokers: [] },
  assets: [{ id: "file", name: "资料" }],
  proposals: [{ id: "before", status: "pending", label: "旧建议", summary: [] }],
  runs: [],
});

async function open(role, receive, storage = new Map()) {
  const overview = role === "overview";
  const view = overview ? "overview" : "chat";
  const { outputFiles } = await build({
    entryPoints: [new URL("../src/pages/" + view + "/index.ts", import.meta.url).pathname],
    platform: "neutral",
    format: "cjs",
    bundle: true,
    write: false,
    define: {
      __SOULMATE_FUNCTION__: '"fixture"',
      __SOULMATE_ENV__: '"fixture"',
      __SOULMATE_HTTP_AUTH__: "false",
    },
  });
  let definition,
    serial = storage.size;
  const calls = [];
  const wx = {
    getStorageSync: (key) => structuredClone(storage.get(key)),
    setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
    removeStorageSync: (key) => storage.delete(key),
    getRandomValues: async () => ({ randomValues: new Uint8Array(16).fill(++serial).buffer }),
    getSystemInfoSync: () => ({ theme: "light", windowHeight: 568, windowWidth: 320 }),
    setNavigationBarColor() {},
    setNavigationBarTitle() {},
    setBackgroundColor() {},
    nextTick: (fn) => fn(),
    cloud: {
      async callFunction({ data }) {
        calls.push(structuredClone(data));
        return { result: { data: structuredClone(await receive(data)) } };
      },
    },
  };
  vm.runInNewContext(outputFiles[0].text, {
    module: { exports: {} },
    Page: (value) => (definition = value),
    wx,
    setTimeout,
    clearTimeout,
  });
  const layout = { height: 360, rest: 120, targets: [] };
  const p = {
    ...definition,
    _alive: true,
    _visible: true,
    _nearBottom: true,
    _generation: 1,
    data: { ...structuredClone(definition.data), loading: false, ...(!overview && { id: "bot" }) },
    setData(patch, done) {
      Object.assign(this.data, structuredClone(patch));
      done?.();
    },
    createSelectorQuery() {
      const selectors = [];
      return {
        select(selector) {
          selectors.push(selector);
          return this;
        },
        boundingClientRect() {},
        exec(done) {
          layout.targets.push(selectors[1]);
          const render = () =>
            done([{ height: layout.height }, { top: 30 }, { bottom: 30 + layout.rest }]);
          if (layout.wait) layout.render = render;
          else render();
        },
      };
    },
  };
  const paint = (value) => (overview ? p.paint(value) : p.update(value));
  paint(state(role));
  return {
    p,
    storage,
    layout,
    paint,
    wx,
    type: (value) => p.input({ detail: { value } }),
    submit: () => (overview ? p.submit() : p.send()),
    sends: () => calls.filter((c) => c.op === (overview ? "overviewSend" : "send")),
  };
}

function commit(s, request) {
  const payload = {
    kind: "chat",
    reply: "结论\n" + "清单\n".repeat(50),
    turnId: request.requestId,
  };
  s.messages.push(
    { ...message("user", "new", request.input.text), parts: request.input.assets || [] },
    message("assistant", "answer", payload.reply, payload),
  );
  return request.op === "send" ? s : payload;
}

for (const role of ["broker", "overview"]) {
  test(
    role + " clears the submitted draft immediately and keeps new input through a 35s wait",
    async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const s = state(role);
      const started = Promise.withResolvers();
      const { p, submit, type, sends, storage, layout } = await open(role, async (req) => {
        if (req.op === "overviewState") return s;
        started.resolve();
        await new Promise((resolve) => setTimeout(resolve, 35000));
        return commit(s, req);
      });
      type("问题");
      const done = submit();
      assert.equal(p.data.text, "");
      assert.equal(p.data.outgoing.text, "问题");
      assert.equal(p.data.busy, true);
      assert.ok(!storage.get(p._draftKey));
      await started.promise;
      t.mock.timers.tick(20000);
      p.onHide();
      p.onShow();
      type("下一句");
      await submit();
      assert.equal(p.data.busy, true);
      assert.equal(sends().length, 1);
      layout.rest = 1300;
      if (role === "broker") {
        p.previewFor("bot")("开始回答");
        assert.equal(p.data.scrollInto, "reply-preview");
      }
      t.mock.timers.tick(15000);
      await done;
      assert.equal(p.data.busy, false);
      assert.equal(p.data.outgoing, null);
      assert.equal(p.data.messages.length, 4);
      assert.equal(p.data.text, "下一句");
      assert.equal(storage.get(p._draftKey), "下一句");
      assert.equal(p.data.scrollInto, "message-answer");
    },
  );

  test(
    role + " retries only the lost submission, without overwriting or resending the next draft",
    async () => {
      const s = state(role);
      let online = false;
      const { p, submit, type, sends, storage } = await open(role, (req) => {
        if (req.op === "state" || req.op === "overviewState") return s;
        if (!online) throw Error("offline");
        return commit(s, req);
      });
      type("问题");
      const pending = submit();
      type("写到一半");
      await pending;
      assert.ok(p.data.sendError);
      assert.equal(p.data.messages.length, 2);
      p.editSend();
      assert.equal(p.data.text, "写到一半");
      assert.equal(p.data.outgoing.text, "问题");
      online = true;
      await Promise.all([p.retrySend(), p.retrySend()]);
      assert.equal(sends().length, 2);
      assert.deepEqual(sends()[0], sends()[1]);
      assert.equal(p.data.text, "写到一半");
      assert.equal(storage.get(p._draftKey), p.data.text);
      assert.equal(p.data.outgoing, null);
      assert.equal(p.data.messages.length, 4);
      assert.equal(s.messages.length, 4);
      assert.equal(storage.has(p._draftKey + ":sending"), false);
    },
  );

  test(role + " reconciles a lost receipt using only the newly accepted turn", async () => {
    const s = state(role);
    const { p, submit, type, sends } = await open(role, (req) => {
      if (req.op === "state" || req.op === "overviewState") return s;
      commit(s, req);
      throw Error("receipt lost");
    });
    type("问题");
    await submit();
    await p.retrySend();
    assert.equal(sends().length, 1);
    assert.equal(p.data.outgoing, null);
    assert.equal(p.data.sendError, "");
    assert.equal(p.data.messages.length, 4);
  });

  test(role + " preserves reading across keyboard, background and newer messages", async () => {
    const s = state(role);
    const { p, paint, layout } = await open(role, () => s);
    const add = (id) => {
      if (id === "short") {
        s.messages.shift();
        s.messages.push(message("user", "current", "新的问题"));
      }
      s.messages.push(message("assistant", id, id));
      paint(structuredClone(s));
    };
    add("short");
    assert.equal(p.data.scrollInto, "thread-bottom");
    layout.height = 100;
    p.keyboard({ detail: { height: 260 } });
    assert.equal(p.data.scrollInto, "message-short");
    p.onHide();
    layout.rest = 800;
    add("long");
    assert.equal(p.data.scrollInto, "message-short");
    p.resumeReading();
    assert.equal(p.data.scrollInto, "message-long");
    p.readHistory();
    p.scroll({ detail: { scrollTop: 60, scrollHeight: 1300 } });
    p.keyboard({ detail: { height: 0 } });
    add("later");
    assert.equal(p.data.scrollInto, "message-long");
    assert.equal(p._scrollTop, 60);
    assert.equal(p.data.unreadAnchor, "message-later");
    p.showLatest();
    assert.equal(p.data.scrollInto, "message-later");
    assert.equal(p.data.unreadAnchor, "");
    layout.wait = true;
    add("late-layout");
    p.readHistory();
    layout.render();
    assert.notEqual(p.data.scrollInto, "message-late-layout");
  });
}

test("buyer retry survives page recreation with original files and request number", async () => {
  const s = state("buyer");
  const first = await open("buyer", () => {
    throw Error("offline");
  });
  first.type("附上资料");
  first.p.data.attachments = s.assets;
  await first.submit();
  first.p.onUnload();
  const second = await open("buyer", (req) => commit(s, req), first.storage);
  assert.equal(second.p.data.text, "");
  assert.ok(second.p.data.sendError);
  second.p.editSend();
  assert.equal(second.p.data.text, "附上资料");
  assert.equal(second.p.data.attachments[0].id, "file");
  await second.submit();
  assert.deepEqual(first.sends()[0], second.sends()[0]);
  assert.equal(second.p.data.messages.at(-2).assets.length, 1);
  assert.equal(second.p.data.outgoing, null);
});

test("pending bytes survive a page close before an id is available, without sending from the old page", async () => {
  const bytes = Promise.withResolvers();
  const first = await open("buyer", () => {
    throw Error("should not send");
  });
  first.wx.getRandomValues = () => bytes.promise;
  first.type("附上资料");
  first.p.data.attachments = state("buyer").assets;
  const sending = first.submit();
  first.p.onUnload();
  const second = await open(
    "buyer",
    () => {
      throw Error("offline");
    },
    first.storage,
  );
  assert.equal(second.p.data.outgoing?.text, "附上资料");
  assert.deepEqual(second.p.data.outgoing.assets, ["file"]);
  second.type("后续草稿");
  await second.p.retrySend();
  const key = `${second.p._draftKey}:sending`;
  bytes.resolve({ randomValues: new Uint8Array(16).fill(9).buffer });
  await sending;
  assert.equal(first.sends().length, 0);
  assert.equal(second.sends().length, 1);
  assert.equal(second.storage.get(key).requestId, second.sends()[0].requestId);
  assert.equal(second.storage.get(second.p._draftKey), "后续草稿");
});

test("removing an unresolved turn then sending identical text starts a new request", async () => {
  const s = state("seller");
  let online = false;
  const { p, type, submit, sends } = await open("seller", (req) => {
    if (!online) throw Error("timeout");
    return commit(s, req);
  });
  type("问题");
  await submit();
  type("问题");
  p.discardSend();
  assert.equal(p.data.text, "问题");
  online = true;
  await submit();
  assert.equal(sends().length, 2);
  assert.notEqual(sends()[1].requestId, sends()[0].requestId);
  assert.equal(p.data.outgoing, null);
});

test("an old handoff without a forward id keeps one id across an offline restart and never clears a replacement", async () => {
  const key = "soulmate:handoff:bot";
  const storage = new Map([[key, { text: "原话" }]]);
  const first = await open(
    "buyer",
    () => {
      throw Error("timeout");
    },
    storage,
  );
  await first.p.receiveHandoff();
  assert.ok(first.p.data.handoffError);
  assert.equal(storage.get(key).requestId, first.sends()[0].requestId);
  const next = { text: "新的问题", requestId: "next" };
  const second = await open(
    "buyer",
    (req) => {
      storage.set(key, next);
      return commit(state("buyer"), req);
    },
    storage,
  );
  second.type("草稿");
  await second.p.receiveHandoff();
  assert.deepEqual(second.sends()[0], first.sends()[0]);
  assert.deepEqual(storage.get(key), next);
  assert.equal(second.p.data.text, "草稿");
});

test("seller anchors the answer before trailing events, new confirmations and earlier suggestions", async () => {
  const s = state("seller");
  const { p, paint, layout } = await open("seller", () => s);
  commit(s, { op: "send", input: { text: "问题" }, requestId: "request" });
  s.messages.push(message("event", "event", "进展"));
  s.proposals.push({ id: "current", label: "待确认", status: "pending", summary: [] });
  layout.rest = 900;
  paint(s);
  assert.equal(layout.targets.at(-1), "#message-answer");
  assert.equal(p.data.scrollInto, "message-answer");
  assert.equal(p.data.proposals[0].id, "current");
  assert.equal(p.data.proposals[0].earlier, false);
  assert.equal(p.data.proposals[1].earlier, true);
});

test("overview resumes a failed navigation without asking again", async () => {
  const { p, type, submit, sends, wx, storage } = await open("overview", (req) => ({
    kind: "route",
    assistantId: "bot",
    forwardId: "forward",
    text: req.input.text,
    turnId: req.requestId,
  }));
  wx.redirectTo = async () => {
    throw Error("interrupted");
  };
  type("帮我找房");
  await submit();
  assert.equal(p.data.routeError, true);
  assert.equal(p.data.outgoing, null);
  wx.redirectTo = async () => {};
  await p.continueRoute();
  assert.equal(sends().length, 1);
  assert.equal(storage.get("soulmate:handoff:bot").requestId, "forward");
  assert.equal(p.data.routeError, false);
});

test("a streamed answer follows its start until the reader scrolls, then keeps the old position", async () => {
  const s = state("broker");
  const receipt = Promise.withResolvers();
  const { p, type, submit, layout } = await open("broker", async (req) => {
    await receipt.promise;
    return commit(s, req);
  });
  type("问题");
  layout.rest = 1500;
  const pending = submit();
  const preview = p.previewFor("bot");
  p.scroll({ detail: { scrollTop: 250, scrollHeight: 1700 } });
  preview("开头");
  assert.equal(p.data.scrollInto, "reply-preview");
  const count = layout.targets.length;
  p.readHistory();
  p.scroll({ detail: { scrollTop: 42, scrollHeight: 2000 } });
  preview("开头\n第二段");
  p.keyboard({ detail: { height: 270 } });
  receipt.resolve();
  await pending;
  assert.equal(layout.targets.length, count);
  assert.equal(p.data.partialReply, "");
  assert.equal(p.data.unreadAnchor, "message-answer");
  assert.equal(p._scrollTop, 42);
});

test("overview shows a committed result even when history goes offline, then replaces its local copy", async () => {
  const s = state("overview");
  const { p, type, submit, paint, sends } = await open("overview", (req) => {
    if (req.op === "overviewState") throw Error("offline");
    return commit(s, req);
  });
  type("第一句");
  const pending = submit();
  type("第二句");
  await pending;
  assert.equal(p.data.messages.length, 4);
  assert.equal(p.data.messages.at(-1).body, s.messages.at(-1).body);
  assert.equal(p.data.sendError, "");
  assert.equal(p.data.outgoing, null);
  await p.retrySend();
  paint(s);
  assert.equal(sends().length, 1);
  assert.equal(p.data.messages.length, s.messages.length);
  assert.equal(p.data.text, "第二句");
});

test("retrying a failed reply retries its run once, without resubmitting the accepted question", async () => {
  const s = state("buyer");
  const retries = [];
  const { p, type, submit, sends } = await open("buyer", (req) => {
    if (req.op === "send") {
      s.messages.push(message("user", "new", req.input.text));
      s.runs = [{ id: "run", message_id: "new", status: "failed" }];
    } else {
      retries.push(req);
      s.messages.push(message("assistant", "reply", "回复"));
      s.runs[0].status = "completed";
    }
    return s;
  });
  type("提问");
  await submit();
  assert.equal(p.data.outgoing, null);
  assert.equal(p.data.jobs[0].canRetry, true);
  type("草稿");
  const event = { currentTarget: { dataset: { action: "retryRun", id: "run" } } };
  await Promise.all([p.runAction(event), p.runAction(event)]);
  assert.equal(retries.length, 1);
  assert.equal(retries[0].input.runId, "run");
  assert.equal(sends().length, 1);
  assert.equal(p.data.messages.length, 4);
  assert.equal(p.data.text, "草稿");
});

test("overview restores the saved offset only for the same draft owner", async () => {
  const first = await open("overview", () => {});
  first.p.readHistory();
  first.p.scroll({ detail: { scrollTop: 75, scrollHeight: 1400 } });
  first.p.onUnload();
  const next = await open("overview", () => {}, first.storage);
  assert.equal(next.p.data.scrollTop, 75);
  assert.equal(next.p.data.unreadAnchor, "");
  const s = state("overview");
  s.messages.push(message("assistant", "later", "新回复"));
  next.paint(s);
  assert.equal(next.p.data.unreadAnchor, "message-later");
  next.paint({ ...s, draftScope: "other" });
  assert.equal(next.p.data.scrollTop, 0);
  assert.equal(next.p.data.unreadAnchor, "");
});
