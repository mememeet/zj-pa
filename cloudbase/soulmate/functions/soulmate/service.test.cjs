const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createService, normalizeEvent, parseReply } = require("./service");
const { secretBox, endpoint, publicAddress } = require("./provider");
const crypto = require("node:crypto");
const bot = crypto.randomUUID(),
  run = crypto.randomUUID();
const box = secretBox(crypto.randomBytes(32).toString("base64"));
const state = {
  assistant: { id: bot, role: "buyer", facts: {} },
  messages: [{ kind: "user", body: "你好" }],
  assets: [],
};
test("client cannot invoke internal runtime operations or forge a request identifier", () => {
  for (const op of ["runtimeContext", "finishRun", "claimRun", "workerNext", "testReceipt"])
    assert.throws(() => normalizeEvent({ op, input: {} }), /当前不可用/);
  assert.throws(() => normalizeEvent({ op: "send", input: {}, requestId: "invalid" }), /编号/);
});
test("a model's prefaced structured reply is parsed without exposing protocol or executing fields", () => {
  const raw =
    '已整理，尚未保存。\n```json\n{"reply":"请核对待确认建议。","title":"宝山两居","execute":"ignored"}\n```';
  assert.deepEqual(parseReply(raw), { text: "请核对待确认建议。", title: "宝山两居" });
  assert.deepEqual(parseReply("普通澄清问题。"), { text: "普通澄清问题。", title: "" });
  assert.deepEqual(
    parseReply(JSON.stringify(JSON.stringify({ reply: "已核对完成状态。", title: "进展" }))),
    { text: "已核对完成状态。", title: "进展" },
  );
  const nested = JSON.stringify({
    reply: JSON.stringify({ reply: "已完成，无当前流程待办。", title: "内层" }),
    title: "进展",
  });
  assert.deepEqual(parseReply(nested), { text: "已完成，无当前流程待办。", title: "进展" });
  const readable = require("./reply").readableReplyState({
    context: {
      state: {
        assistant: {},
        messages: [
          { kind: "assistant", body: nested },
          { kind: "user", body: nested },
        ],
      },
    },
  });
  assert.equal(readable.context.state.messages[0].body, "已完成，无当前流程待办。");
  assert.equal(readable.context.state.messages[1].body, nested);
  assert.deepEqual(
    parseReply(`已核对。\n\n${JSON.stringify({ reply: "已完成，无当前待办。", title: "进度" })}`),
    { text: "已完成，无当前待办。", title: "进度" },
  );
  assert.deepEqual(
    parseReply(
      JSON.stringify({
        reply: `前言\n${JSON.stringify({ reply: "正文含{合法括号}。", title: "进度" })}`,
      }),
    ),
    { text: "正文含{合法括号}。", title: "进度" },
  );
});
test("connection encryption authenticates ciphertext and never returns plaintext as ciphertext", () => {
  const value = box.seal("test-key");
  assert.notEqual(value, "test-key");
  assert.equal(box.open(value), "test-key");
  const damaged = Buffer.from(value, "base64");
  damaged[15] ^= 1;
  assert.throws(() => box.open(damaged.toString("base64")));
});
test("connection-specific context and thinking settings are validated and preserve secret handling", async () => {
  let saved;
  const service = createService({
    box,
    rpc: async (_owner, op, input) => {
      if (op === "saveConnection") saved = input;
      return {};
    },
  });
  const input = {
    label: "fixture",
    settings: {
      baseUrl: "https://models.example.com/v1",
      model: "fixture",
      contextWindow: 128000,
      thinkingMode: "disabled",
    },
    secret: "test-key",
    assistantIds: [bot],
  };
  await service.dispatch("owner", { op: "saveConnection", input: structuredClone(input) });
  assert.equal(saved.settings.contextWindow, 128000);
  assert.equal(saved.settings.thinkingMode, "disabled");
  assert.notEqual(saved.secret, "test-key");
  for (const settings of [{ contextWindow: 1 }, { thinkingMode: "unsupported" }])
    await assert.rejects(
      service.dispatch("owner", {
        op: "saveConnection",
        input: { ...structuredClone(input), settings: { ...input.settings, ...settings } },
      }),
    );
});
test("local Codex selection stays local and does not require or store its login credential", async () => {
  let saved;
  const service = createService({
    box,
    rpc: async (_owner, op, input) => {
      if (op === "runnerInfo") return { public_key: "registered" };
      if (op === "saveConnection") saved = input;
      return {};
    },
  });
  const input = {
    label: "本机 Codex",
    settings: { execution: "local", localRuntime: "codex", model: "fixture" },
    assistantIds: [bot],
  };
  await service.dispatch("owner", { op: "saveConnection", input: structuredClone(input) });
  assert.deepEqual(saved.settings, {
    execution: "local",
    localRuntime: "codex",
    baseUrl: "local",
    model: "fixture",
  });
  assert.equal(box.open(saved.secret), "local-runner");
  await assert.rejects(
    service.dispatch("owner", {
      op: "saveConnection",
      input: { ...input, settings: { ...input.settings, localRuntime: "arbitrary-command" } },
    }),
    /本机执行方式无效/,
  );
});
test("model endpoints reject local networks and credential-bearing URLs", () => {
  for (const value of [
    "http://api.example.com/v1",
    "https://127.0.0.1",
    "https://10.1.2.3",
    "https://api.local",
    "https://user:password@api.example.com",
    "https://api.example.com:8443",
  ])
    assert.throws(() => endpoint(value));
  assert.equal(
    endpoint("https://api.example.com/v1/").href,
    "https://api.example.com/v1/chat/completions",
  );
  for (const value of [
    "127.0.0.1",
    "169.254.169.254",
    "10.2.3.4",
    "172.17.0.1",
    "192.168.1.1",
    "100.64.0.1",
    "::1",
    "fc00::1",
    "::ffff:127.0.0.1",
  ])
    assert.equal(publicAddress(value), false, value);
  assert.equal(publicAddress("8.8.8.8"), true);
});
test("turn execution carries a unique fencing token and stores the actual provider result", async () => {
  const calls = [];
  const service = createService({
    box,
    assetUrl: async () => "",
    complete: async () => '{"reply":"真实测试回复","title":"测试找房"}',
    rpc: async (owner, op, arg) => {
      calls.push({ owner, op, arg });
      if (op === "send") return { runId: run };
      if (op === "claimRun") return { claimed: true };
      if (op === "runtimeContext")
        return { state, memories: [], connection: { settings: {}, secret: box.seal("test-key") } };
      if (op === "finishRun") return state;
    },
  });
  assert.equal(
    await service.dispatch("test-owner", {
      op: "send",
      input: { assistantId: bot, text: "你好", assets: [] },
    }),
    state,
  );
  const claimed = calls.find((c) => c.op === "claimRun"),
    finished = calls.find((c) => c.op === "finishRun");
  assert.ok(claimed.arg.attemptId);
  assert.equal(claimed.arg.attemptId, finished.arg.attemptId);
  assert.equal(finished.arg.text, "真实测试回复");
  assert.ok(calls.every((c) => c.owner === "test-owner"));
});
test("missing model connection becomes a recoverable failed run without fabricating a reply", async () => {
  const calls = [];
  let called = false;
  const service = createService({
    box,
    complete: async () => {
      called = true;
    },
    rpc: async (_owner, op, arg) => {
      calls.push({ op, arg });
      if (op === "send") return { runId: run };
      if (op === "claimRun") return { claimed: true };
      if (op === "runtimeContext") return { state, memories: [], connection: null };
      if (op === "failRun") return state;
    },
  });
  await service.dispatch("test-owner", {
    op: "send",
    input: { assistantId: bot, text: "找房", assets: [] },
  });
  assert.equal(called, false);
  assert.equal(
    calls.some((c) => c.op === "finishRun"),
    false,
  );
  assert.match(calls.find((c) => c.op === "failRun").arg.error, /连接/);
});
test("buyer cannot submit operator or seller operations; journey writes require the current revision", async () => {
  const service = createService({ box, rpc: async () => state });
  for (const action of ["reviewListing", "publish"])
    await assert.rejects(
      service.dispatch("test-owner", {
        op: "business",
        input: { assistantId: bot, channel: "business", action, input: {}, label: "测试" },
      }),
      /身份/,
    );
  await assert.rejects(
    service.dispatch("test-owner", {
      op: "business",
      input: {
        assistantId: bot,
        channel: "journey",
        action: "termsConfirm",
        input: { case: crypto.randomUUID() },
        label: "确认",
      },
    }),
    /版本/,
  );
});
test("model output uses a validated reply shape without executing supplied fields", () => {
  assert.deepEqual(parseReply('{"reply":"你好","title":"标题","operation":"sold"}'), {
    text: "你好",
    title: "标题",
  });
  assert.deepEqual(parseReply("普通文本"), { text: "普通文本", title: "" });
});

test("explicit yuan wording preserves the upper budget bound", () => {
  const { normalize } = require("./business");
  assert.equal(
    normalize("create", { text: "上海宝山，预算500万元以内，两居" }).fields.budget,
    "房款500万以内",
  );
});
