import assert from "node:assert/strict";
import http from "node:http";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { createService } = require("../functions/soulmate/service.js");
const { createAgentHost } = require("../functions/soulmate/agent-host.js");
const { quickIntake } = require("../functions/soulmate/quick-intake.js");
const { secretBox } = require("../functions/soulmate/provider.js");

test("quickIntake yields compound first-turn external building/policy queries when webSearch is enabled", () => {
  const makeLoaded = (text, webSearch) => ({
    job: { id: "j1", assistant_id: "a1", source: "chat" },
    context: {
      connection: {
        settings: {
          execution: "cloud",
          baseUrl: "https://api.moonshot.cn/v1",
          model: "kimi-k3.2-flash",
          webSearch,
        },
      },
      state: {
        assistant: { id: "a1", role: "buyer", facts: {} },
        messages: [{ id: "m1", kind: "user", body: text }],
        runs: [{ id: "j1", message_id: "m1" }],
        proposals: [],
        assets: [],
        business: {},
        journeys: { drafts: [], cases: [] },
        steps: [],
      },
    },
  });
  const compound =
    "我预算450万左右，先帮我联网查一下上海前滩百合园的开发商、物业公司和周边地铁配套。";
  assert.ok(
    quickIntake(makeLoaded(compound, false)),
    "Without webSearch, quickIntake keeps legacy behavior",
  );
  assert.equal(
    quickIntake(makeLoaded(compound, true)),
    null,
    "With webSearch, compound external building query yields to agent",
  );
  assert.ok(
    quickIntake(makeLoaded("上海宝山，两房，预算450万", true)),
    "Pure buyer search still uses quickIntake",
  );
});

test("saveConnection validates and preserves webSearch boolean setting", async () => {
  let saved = null;
  const service = createService({
    box: secretBox(Buffer.alloc(32, 7).toString("base64")),
    rpc: async (_owner, op, arg) => {
      if (op === "saveConnection") {
        saved = arg;
        return {};
      }
      if (op === "bootstrap")
        return { assistants: [], connections: [], memories: [], preferences: {} };
      return {};
    },
  });

  await service.dispatch("owner", {
    op: "saveConnection",
    input: {
      label: "Kimi Flash",
      settings: {
        execution: "cloud",
        baseUrl: "https://api.moonshot.cn/v1",
        model: "kimi-k3.2-flash",
        contextWindow: 1048576,
        webSearch: true,
      },
      secret: "test-key",
      assistantIds: [],
    },
  });
  assert.equal(saved.settings.model, "kimi-k3.2-flash");
  assert.equal(saved.settings.webSearch, true);

  await assert.rejects(
    () =>
      service.dispatch("owner", {
        op: "saveConnection",
        input: {
          label: "Bad",
          settings: {
            execution: "cloud",
            baseUrl: "https://api.moonshot.cn/v1",
            model: "kimi-k3.2-flash",
            webSearch: "yes",
          },
          secret: "test-key",
          assistantIds: [],
        },
      }),
    /联网搜索设置无效/,
  );
});

test("PiCloudRuntime + agent-host support Kimi Formula web_search on chat turns and disable it on journey tasks", async (t) => {
  const runtimeMod = await import("../.build/function/agent-runtime.mjs");
  const { PiCloudRuntime } = runtimeMod;
  const payloads = [];
  const searchCalls = [];
  let turn = 0;

  // Fake OpenAI-compatible SSE endpoint simulating Kimi Formula web_search 2-round tool loop.
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw);
      payloads.push(body);
      turn += 1;
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
      if (turn === 1) {
        const chunk1 = {
          id: "cmpl-1",
          object: "chat.completion.chunk",
          created: 1,
          model: body.model,
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: "call_ws_1",
                    type: "function",
                    function: { name: "web_search", arguments: '{"query":"上海示例楼盘开发商"}' },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        };
        const chunk2 = {
          id: "cmpl-1",
          object: "chat.completion.chunk",
          created: 1,
          model: body.model,
          choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
        };
        res.write(`data: ${JSON.stringify(chunk1)}\n\n`);
        res.write(`data: ${JSON.stringify(chunk2)}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
      } else {
        const chunk1 = {
          id: "cmpl-2",
          object: "chat.completion.chunk",
          created: 2,
          model: body.model,
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                content:
                  '{"reply":"联网公开资料（仅供参考）：示例楼盘由公开开发商开发。","title":"示例楼盘查询"}',
              },
              finish_reason: null,
            },
          ],
        };
        const chunk2 = {
          id: "cmpl-2",
          object: "chat.completion.chunk",
          created: 2,
          model: body.model,
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        };
        res.write(`data: ${JSON.stringify(chunk1)}\n\n`);
        res.write(`data: ${JSON.stringify(chunk2)}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
      }
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { port } = server.address();

  const steps = [];
  const box = secretBox(Buffer.alloc(32, 9).toString("base64"));
  const state = {
    assistant: { id: "a1", role: "buyer", facts: {} },
    messages: [{ id: "m1", kind: "user", body: "帮我查一下上海示例楼盘的开发商和物业" }],
    runs: [{ id: "j1", message_id: "m1" }],
    proposals: [],
    assets: [],
    business: {},
    journeys: { drafts: [], cases: [] },
    steps,
  };
  const makeContext = (source, webSearch) => ({
    job: { id: "j1", assistant_id: "a1", source },
    context: {
      connection: {
        settings: {
          execution: "cloud",
          baseUrl: `http://127.0.0.1:${port}/v1`,
          model: "kimi-k3.2-flash",
          webSearch,
        },
        secret: box.seal("fake-key"),
      },
      memories: [],
      state,
    },
  });

  const host = createAgentHost({
    rpc: async (_owner, op, arg) => {
      if (op === "jobContext") return makeContext(arg.source || "chat", true);
      if (op === "stepStart") return { cached: false };
      if (op === "stepFinish") {
        steps.push({ job_id: arg.jobId, name: "web_search", result: arg.result });
        return {};
      }
      return {};
    },
    box,
    runtime: async () => runtimeMod,
    search: async (settings, token, input) => {
      searchCalls.push({ model: settings.model, hasToken: Boolean(token), query: input.query });
      return {
        ok: true,
        query: input.query,
        source: "联网公开资料",
        results: "公开资料：示例楼盘由公开开发商开发，物业为公开物业。",
      };
    },
  });

  // Journey tasks must never enable webSearch even when the connection supports it.
  const journeyPrepared = await host.request(
    "owner",
    { assistantId: "a1", jobId: "j1" },
    {
      loaded: makeContext("journey", true),
    },
  );
  assert.equal(journeyPrepared.runtimeOptions.webSearch, false);

  // Chat turns enable webSearch and complete the 2-round Kimi $web_search loop.
  const chatPrepared = await host.request(
    "owner",
    { assistantId: "a1", jobId: "j1" },
    {
      includeSecret: true,
      loaded: makeContext("chat", true),
    },
  );
  assert.equal(chatPrepared.runtimeOptions.webSearch, true);

  const engine = new PiCloudRuntime({
    ...chatPrepared.runtimeOptions,
    allowPrivate: true,
  });
  chatPrepared.request.executeTool = (name, input, id) =>
    host.tool("owner", { assistantId: "a1", jobId: "j1", attemptId: "att1" }, name, input, id);

  let finalAnswer = "";
  for await (const ev of engine.run(chatPrepared.request)) {
    if (ev.type === "done") finalAnswer = ev.text;
  }

  assert.equal(payloads.length, 2);
  assert.ok(
    payloads[0].tools.some((x) => x.type === "function" && x.function?.name === "web_search"),
  );
  assert.equal(searchCalls.length, 1);
  assert.equal(searchCalls[0].query, "上海示例楼盘开发商");
  assert.equal(searchCalls[0].hasToken, true);
  const toolReply = payloads[1].messages.find((m) => m.role === "tool");
  assert.ok(toolReply, "Expected role: tool search results for web_search");
  assert.match(toolReply.content, /公开开发商/);
  assert.match(finalAnswer, /联网公开资料/);
  assert.equal(steps.length, 1);
});
