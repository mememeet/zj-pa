import assert from "node:assert/strict";
import { randomFillSync } from "node:crypto";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

async function load(file, globals = {}) {
  const result = await build({
    entryPoints: [new URL(`../src/${file}`, import.meta.url).pathname],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "neutral",
    define: {
      __SOULMATE_ENV__: '"fixture"',
      __SOULMATE_FUNCTION__: '"fixture-function"',
      __SOULMATE_HTTP_AUTH__: "false",
    },
  });
  const exports = {};
  const context = { module: { exports }, exports, ...globals };
  vm.runInNewContext(result.outputFiles[0].text, context);
  return context.module.exports;
}
test("transport retries retain an operation id until a result arrives", async () => {
  const requests = [];
  let fail = true;
  const api = await load("lib/api.ts", {
    wx: {
      getRandomValues: async ({ length }) => ({
        randomValues: randomFillSync(new Uint8Array(length)).buffer,
      }),
      cloud: {
        callFunction: async (request) => {
          requests.push(request);
          if (fail) {
            fail = false;
            throw Error("network disconnected");
          }
          return { result: { data: { ok: true } } };
        },
      },
    },
  });
  await assert.rejects(api.call("send", { assistantId: "fixture", text: "hello" }));
  await api.call("send", { assistantId: "fixture", text: "hello" });
  assert.equal(requests[0].data.requestId, requests[1].data.requestId);
  assert.match(requests[0].data.requestId, /^[0-9a-f-]{36}$/);
  await api.call("send", { assistantId: "fixture", text: "hello" });
  assert.notEqual(requests[1].data.requestId, requests[2].data.requestId);
});

test("simultaneous sends share the pending id, transport failure and retry, even before random bytes arrive", async () => {
  const first = Promise.withResolvers();
  const requests = [];
  let serial = 0;
  const api = await load("lib/api.ts", {
    wx: {
      async getRandomValues() {
        const bytes = new Uint8Array(16).fill(++serial);
        await first.promise;
        return { randomValues: bytes.buffer };
      },
      cloud: {
        async callFunction({ data }) {
          requests.push(structuredClone(data));
          if (requests.length === 1) throw Error("timeout");
          return { result: { data: { ok: true } } };
        },
      },
    },
  });
  const input = { assistantId: "bot", text: "正文", assets: ["file"] };
  const both = Promise.allSettled([
    api.call("send", input),
    api.call("send", { assets: ["file"], text: "正文", assistantId: "bot" }),
  ]);
  const original = structuredClone(input);
  input.assets.push("next");
  first.resolve();
  assert.deepEqual(
    (await both).map((item) => item.status),
    ["rejected", "rejected"],
  );
  assert.equal(serial, 1);
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].input, original);
  await Promise.all([api.call("send", original), api.call("send", original)]);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1], requests[0]);
  await Promise.all([
    api.call("send", original),
    api.call("send", { ...original, assistantId: "other" }),
    api.call("send", { ...original, assets: [] }),
  ]);
  assert.equal(new Set(requests.map((r) => r.requestId)).size, 4);
});

test("the same persisted request is sent once, independent explicit submissions stay separate", async () => {
  const requests = [];
  const api = await load("lib/api.ts", {
    wx: {
      cloud: {
        async callFunction({ data }) {
          requests.push(data.requestId);
          return { result: { data: data.requestId } };
        },
      },
    },
  });
  const input = { assistantId: "bot", text: "正文", assets: [] };
  const send = (id) => api.call("send", input, id);
  assert.deepEqual(await Promise.all([send("a"), send("b"), send("a")]), ["a", "b", "a"]);
  assert.deepEqual(requests, ["a", "b"]);
});

test("reset during request id allocation prevents dispatch and cannot evict a new session's retry", async () => {
  const random = Promise.withResolvers();
  const calls = [];
  let serial = 0;
  const api = await load("lib/api.ts", {
    wx: {
      async getRandomValues() {
        const bytes = new Uint8Array(16).fill(++serial);
        if (serial === 1) await random.promise;
        return { randomValues: bytes.buffer };
      },
      cloud: {
        async callFunction({ data }) {
          calls.push(data.requestId);
          if (calls.length === 1) throw Error("offline");
          return { result: { data: {} } };
        },
      },
    },
  });
  const send = () => api.call("overviewSend", { text: "问题" });
  const old = send();
  api.reset();
  await assert.rejects(send());
  random.resolve();
  await assert.rejects(old, /登录状态已变化/);
  await send();
  assert.equal(calls.length, 2);
  assert.equal(calls[1], calls[0]);
});

test("an acknowledged cancellation ends only that run's uncertain retry", async () => {
  const calls = [];
  let serial = 0;
  const api = await load("lib/api.ts", {
    wx: {
      getRandomValues: async () => ({ randomValues: new Uint8Array(16).fill(++serial).buffer }),
      cloud: {
        async callFunction({ data }) {
          calls.push(data);
          if (calls.length < 3) throw Error("timeout");
          const status = data.op === "cancelRun" ? "cancelled" : "running";
          return { result: { data: { runs: [{ id: data.input.runId, status }] } } };
        },
      },
    },
  });
  const a = { assistantId: "bot", runId: "a" };
  const b = { ...a, runId: "b" };
  await assert.rejects(api.call("retryRun", a));
  await assert.rejects(api.call("retryRun", b));
  await api.call("cancelRun", a);
  await api.call("retryRun", a);
  await api.call("retryRun", b);
  assert.notEqual(calls[0].requestId, calls[3].requestId);
  assert.equal(calls[1].requestId, calls[4].requestId);
});
test("property pagination retains filters and a failed page can be retried without skipping", async () => {
  const { Details } = await load("lib/details.ts");
  const calls = [];
  let fail = false;
  const thread = {
    assistant: { id: "bot", role: "buyer", facts: { city: "上海" } },
    business: {},
    journeys: { cases: [], brokers: [] },
    assets: [],
  };
  const view = new Details(
    {
      call: async (_op, input) => {
        if (input.action === "catalogSearch") {
          calls.push(input.input);
          if (fail) {
            fail = false;
            throw Error("offline");
          }
          return { result: { list: [{ key: `item-${input.input.offset}` }], total: 100 } };
        }
        return { result: { list: [] } };
      },
    },
    { assistants: [], connections: [], preferences: {}, memories: [] },
    thread,
    () => {},
    async () => {},
    () => {},
    () => {},
  );
  await view.load("properties");
  await view.search({ city: "上海", district: "宝山", query: "花园" });
  view.render();
  const more = [...view.actions.values()].find((a) => a.label === "加载更多房源");
  fail = true;
  await assert.rejects(more.run({}), /offline/);
  await more.run({});
  assert.equal(calls.at(-1).offset, 30);
  assert.equal(calls.at(-1).district, "宝山");
  assert.equal(calls.at(-1).query, "花园");
  await view.load("properties");
  assert.equal(view.catalog.length, 2);
});
test("reset rejects a late bootstrap without repopulating the previous session", async () => {
  let release;
  const api = await load("lib/api.ts", {
    wx: {
      getRandomValues: async ({ length }) => ({
        randomValues: randomFillSync(new Uint8Array(length)).buffer,
      }),
      cloud: {
        callFunction: () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      },
    },
  });
  const pending = api.bootstrap();
  await new Promise((resolve) => setImmediate(resolve));
  api.reset();
  release({ result: { data: { assistants: [{ id: "old" }], preferences: {} } } });
  await assert.rejects(pending, /登录状态已变化/);
  assert.equal(api.boot(), undefined);
});
test("transaction forms pin the displayed version and keep consent separate from model suggestions", async () => {
  const { Details } = await load("lib/details.ts");
  const writes = [];
  const thread = {
    assistant: { id: "bot", role: "buyer", facts: {} },
    business: {},
    journeys: {
      brokers: [],
      cases: [
        {
          id: "case",
          title: "Fixture",
          revision: 7,
          side: "buyer",
          status: "active",
          price_wan: 400,
          data: { terms: { version: 3, price: 400, conditions: "fixture" } },
          messages: [],
          evidence: [],
        },
      ],
    },
    assets: [],
  };
  const boot = { assistants: [], connections: [], memories: [], preferences: {} };
  const view = new Details(
    {
      call: async (op, input) => {
        writes.push({ op, input });
        return { state: thread, result: {} };
      },
    },
    boot,
    thread,
    () => {},
    async () => {},
    () => {},
    () => {},
  );
  await view.load("case", "case");
  const action = [...view.actions.values()].find((a) => a.label === "确认当前版本");
  assert.ok(action.consent);
  assert.equal(writes.length, 0);
  await action.run({});
  assert.equal(writes[0].input.input.revision, 7);
  assert.equal(writes[0].input.input.data.version, 3);
  assert.equal(writes[0].input.action, "termsConfirm");
  assert.doesNotMatch(view.shareText(), /fixture|terms|私人/);
});
test("completed transactions hide write actions and assistant memories retain scope", async () => {
  const { Details } = await load("lib/details.ts");
  const thread = {
    assistant: { id: "bot", role: "buyer", facts: {} },
    business: {},
    journeys: {
      brokers: [],
      cases: [
        {
          id: "case",
          title: "Fixture",
          revision: 7,
          side: "buyer",
          status: "completed",
          price_wan: 400,
          data: {},
          messages: [],
          evidence: [],
        },
      ],
    },
    assets: [],
  };
  const writes = [];
  const boot = {
    assistants: [{ id: "bot", name: "Private bot" }],
    connections: [],
    memories: [{ id: "memory", assistant_id: "bot", body: "Private text" }],
    preferences: {},
  };
  const view = new Details(
    {
      call: async (op, input) => {
        writes.push({ op, input });
        return boot;
      },
    },
    boot,
    thread,
    () => {},
    async () => {},
    () => {},
    () => {},
  );
  await view.load("case", "case");
  assert.equal(view.actions.size, 0);
  await view.load("memories");
  const edit = [...view.actions.values()].find((a) => a.label === "编辑记忆");
  await edit.run({ text: "edited" });
  assert.equal(writes[0].input.assistantId, "bot");
  assert.equal(writes[0].input.id, "memory");
});
