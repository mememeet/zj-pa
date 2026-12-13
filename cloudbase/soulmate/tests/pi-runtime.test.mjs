import assert from "node:assert/strict";
import { test } from "node:test";
import { PiCloudRuntime } from "../.build/function/agent-runtime.mjs";

const base = {
  runId: "offline-run",
  botId: "assistant",
  threadId: "assistant",
  instructions: "Use the tool then answer.",
  prompt: "calculate",
  history: [],
  model: {
    provider: "openai-compatible",
    id: "fixture",
    baseUrl: "http://127.0.0.1:9999/v1",
    apiKey: "fixture",
    contextWindow: 8192,
    maxTokens: 600,
  },
  tools: [
    {
      name: "calculate",
      label: "calculate",
      description: "Calculate",
      inputSchema: {
        type: "object",
        properties: { a: { type: "number" } },
        required: ["a"],
        additionalProperties: false,
      },
    },
  ],
};
test("configured compatible thinking mode preserves native tools and model selection", async () => {
  let payload;
  const runtime = new PiCloudRuntime({
    allowPrivate: true,
    thinkingMode: "disabled",
    modelFetch: async (url, options) => {
      payload = options?.body ? JSON.parse(options.body) : await url.clone().json();
      return response({ content: "Complete answer" });
    },
  });
  for await (const _event of runtime.run({ ...base, executeTool: async () => ({}) })) {
  }
  assert.deepEqual(payload.thinking, { type: "disabled" });
  assert.equal(payload.model, "fixture");
  assert.equal(payload.tools[0].function.name, "calculate");
});
test("reasoning effort keeps provider defaults and round-trips reasoning before native tools", async () => {
  const payloads = [];
  let executions = 0;
  const runtime = new PiCloudRuntime({
    allowPrivate: true,
    reasoningEffort: "low",
    modelFetch: async (url, options) => {
      const payload = options?.body ? JSON.parse(options.body) : await url.clone().json();
      payloads.push(payload);
      return payloads.length === 1
        ? response(
            {
              reasoning_content: "private provider continuation",
              tool_calls: [
                {
                  index: 0,
                  id: "reasoning-tool",
                  type: "function",
                  function: { name: "calculate", arguments: '{"a":42}' },
                },
              ],
            },
            "tool_calls",
          )
        : response({ content: "42" });
    },
  });
  for await (const event of runtime.run({
    ...base,
    executeTool: async () => {
      executions++;
      return { answer: 42 };
    },
  }))
    if (event.type === "done") assert.equal(event.text, "42");
  assert.equal(executions, 1);
  assert.equal(payloads[0].reasoning_effort, "low");
  assert.equal(payloads[0].thinking, undefined);
  assert.equal(payloads[0].temperature, undefined);
  const assistant = payloads[1].messages.find((m) => m.role === "assistant");
  assert.equal(assistant.reasoning_content, "private provider continuation");
  assert.equal(assistant.tool_calls[0].id, "reasoning-tool");
});
function response(delta, finish = "stop") {
  const lines = [
    {
      id: "fixture",
      object: "chat.completion.chunk",
      created: 1,
      model: "fixture",
      choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }],
    },
    {
      id: "fixture",
      object: "chat.completion.chunk",
      created: 1,
      model: "fixture",
      choices: [{ index: 0, delta: {}, finish_reason: finish }],
      usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
    },
  ];
  return new Response(
    `${lines.map((x) => `data: ${JSON.stringify(x)}\n\n`).join("")}data: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );
}
test("a required tool turn regenerates a cached answer that never executed a tool", async () => {
  let checkpoint;
  const original = new PiCloudRuntime({
    allowPrivate: true,
    modelFetch: async () => response({ content: "Unverified answer" }),
  });
  for await (const _event of original.run({
    ...base,
    executeTool: async () => ({}),
    onCheckpoint: async (capture) => {
      checkpoint = capture();
    },
  })) {
  }
  const payloads = [];
  let executions = 0;
  const resumed = new PiCloudRuntime({
    allowPrivate: true,
    requireToolUse: true,
    modelFetch: async (url, options) => {
      payloads.push(options?.body ? JSON.parse(options.body) : await url.clone().json());
      return payloads.length === 1
        ? response(
            {
              tool_calls: [
                {
                  index: 0,
                  id: "verified-call",
                  type: "function",
                  function: { name: "calculate", arguments: '{"a":42}' },
                },
              ],
            },
            "tool_calls",
          )
        : response({ content: "Verified answer" });
    },
  });
  const events = [];
  for await (const event of resumed.run({
    ...base,
    turnCheckpoint: checkpoint,
    executeTool: async () => {
      executions++;
      return { answer: 42 };
    },
  }))
    events.push(event);
  assert.equal(payloads[0].tool_choice, "required");
  assert.equal(payloads[1].tool_choice, undefined);
  assert.equal(executions, 1);
  assert.equal(events.at(-1).text, "Verified answer");
});
test("a truncated model answer never becomes a completed result", async () => {
  let checkpoint;
  const runtime = new PiCloudRuntime({
    allowPrivate: true,
    modelFetch: async () => response({ content: "Incomplete answer" }, "length"),
  });
  const events = [];
  await assert.rejects(async () => {
    for await (const event of runtime.run({
      ...base,
      executeTool: async () => ({}),
      onCheckpoint: async (capture) => {
        checkpoint = capture();
      },
    }))
      events.push(event);
  }, /budget exhausted/);
  assert.equal(
    events.some((event) => event.type === "done"),
    false,
  );
  const recovered = new PiCloudRuntime({
    allowPrivate: true,
    modelFetch: async () => response({ content: "Complete recovered answer" }),
  });
  const resumed = [];
  for await (const event of recovered.run({
    ...base,
    turnCheckpoint: checkpoint,
    executeTool: async () => ({}),
  }))
    resumed.push(event);
  assert.equal(resumed.at(-1).text, "Complete recovered answer");
});
test("Pi cloud runtime executes tools, awaits durable checkpoints and uses the original replay call id", async () => {
  let calls = 0,
    executions = 0,
    checkpoint;
  const runtime = new PiCloudRuntime({
    allowPrivate: true,
    modelFetch: async () =>
      ++calls === 1
        ? response(
            {
              tool_calls: [
                {
                  index: 0,
                  id: "stable-tool-id",
                  type: "function",
                  function: { name: "calculate", arguments: '{"a":42}' },
                },
              ],
            },
            "tool_calls",
          )
        : response({ content: "42" }),
  });
  const request = {
    ...base,
    executeTool: async (name, input, id) => {
      assert.equal(name, "calculate");
      assert.equal(input.a, 42);
      assert.equal(id, "stable-tool-id");
      assert.ok(checkpoint.includes(id));
      executions++;
      return { answer: 42 };
    },
    onCheckpoint: async (capture, pending) => {
      const value = capture();
      if (pending) checkpoint = value;
    },
    onUsage: async () => {},
  };
  const events = [];
  for await (const event of runtime.run(request)) events.push(event);
  assert.equal(events.at(-1).text, "42");
  assert.equal(executions, 1);
  assert.equal(calls, 2);
  const resumed = new PiCloudRuntime({
    allowPrivate: true,
    modelFetch: async () => response({ content: "Recovered answer" }),
  });
  for await (const event of resumed.run({
    ...request,
    turnCheckpoint: checkpoint,
    executeTool: async (_name, _input, id) => {
      assert.equal(id, "stable-tool-id");
      executions++;
      return { answer: 42 };
    },
  }))
    if (event.type === "done") assert.equal(event.text, "Recovered answer");
  assert.equal(
    executions,
    2,
    "replay uses same id so the durable host can return its cached receipt",
  );
});
test("a rejected durable checkpoint prevents a tool side effect and rejects cleanly", async () => {
  let executed = false;
  const runtime = new PiCloudRuntime({
    allowPrivate: true,
    modelFetch: async () =>
      response(
        {
          tool_calls: [
            {
              index: 0,
              id: "fenced-tool",
              type: "function",
              function: { name: "calculate", arguments: '{"a":42}' },
            },
          ],
        },
        "tool_calls",
      ),
  });
  await assert.rejects(async () => {
    for await (const _event of runtime.run({
      ...base,
      onCheckpoint: async () => {
        throw Error("lease fenced");
      },
      executeTool: async () => {
        executed = true;
        return {};
      },
    })) {
    }
  }, /lease fenced|final answer|interrupted/);
  assert.equal(executed, false);
});
