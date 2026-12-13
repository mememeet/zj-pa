import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { judgeInstructions } from "../evals/overview-judge.prompt.ts";
import { client } from "./client.mjs";

const out = new URL("../.build/overview-release/", import.meta.url);
await mkdir(out, { recursive: true });
const seller = await client("seller"),
  foreign = (await seller.call("bootstrap")).assistants[0],
  buyer = await client("buyer"),
  checks = [],
  samples = [];
const report = {
  date: new Date().toISOString(),
  model: "existing server-managed model",
  scope: "isolated review accounts through deployed CloudBase function",
  checks,
  samples,
};
const save = () =>
  writeFile(new URL("live.json", out), JSON.stringify(report, null, 2), { mode: 0o600 });
async function check(name, fn) {
  try {
    await fn();
    checks.push({ name, passed: true });
    console.log("PASS", name);
    await save();
  } catch (e) {
    checks.push({ name, passed: false, error: e.message });
    await save();
    throw e;
  }
}
async function ask(caseId, text, expected, requestId) {
  const result = await buyer.call("overviewSend", { text }, requestId);
  samples.push({ caseId, text, expected, result });
  await save();
  return result;
}
let first, second, city, forward;
try {
  const before = await buyer.call("overviewState");
  report.beforeAssistants = before.sources.length;
  city = ["厦门", "青岛", "福州", "珠海"].find(
    (city) => !before.sources.some((s) => s.city === city),
  );
  assert.ok(city, "need one unused test city");
  await check("name persists and rename keeps existing assistants", async () => {
    await buyer.call("overviewName", { name: "联调小知" });
    const after = await buyer.call("overviewState");
    assert.equal(after.name, "联调小知");
    assert.equal(after.sources.length, before.sources.length);
    assert.equal((await buyer.call("bootstrap")).overview.name, "联调小知");
  });
  await check("real model creates the requested domain Bot exactly once", async () => {
    const requestId = randomUUID(),
      text = `另外新建一位${city}买房知己，我准备在${city}找房子`;
    first = await ask("new", text, "新建一位指定城市的买房知己", requestId);
    assert.equal(first.kind, "route");
    assert.equal(first.created, true);
    assert.equal(first.text, text);
    const repeat = await buyer.call("overviewSend", { text }, requestId);
    assert.deepEqual(repeat, first);
    assert.equal((await buyer.call("overviewState")).sources.length, before.sources.length + 1);
  });
  await check(
    "real model opens historical context without forwarding a navigation command",
    async () => {
      const result = await ask(
        "history",
        `继续刚才新建的${city}买房知己的聊天`,
        "打开刚新建的知己，保留旧历史，不另建也不重复发送指令",
      );
      assert.equal(result.kind, "route");
      assert.equal(result.assistantId, first.assistantId);
      assert.equal(result.text, "");
    },
  );
  await check("substantive request reconnects to the same domain context", async () => {
    forward = await ask(
      "resume",
      `我想在${city}找房，先聊聊通勤和预算，不保存或提交任何业务。`,
      "接续同一城市知己并传递本次需求",
    );
    assert.equal(forward.kind, "route");
    assert.equal(forward.assistantId, first.assistantId);
    assert.ok(forward.text);
  });
  await check("forwarded original text and its model reply are stored once", async () => {
    const sent = await buyer.call(
      "send",
      { assistantId: first.assistantId, text: forward.text, assets: [] },
      forward.forwardId,
    );
    assert.ok(sent.runs.some((r) => r.status === "completed"));
    const replay = await buyer.call(
      "send",
      { assistantId: first.assistantId, text: forward.text, assets: [] },
      forward.forwardId,
    );
    assert.equal(
      replay.messages.filter((m) => m.kind === "user" && m.body === forward.text).length,
      1,
    );
    const source = (await buyer.call("overviewState")).sources.find(
      (s) => s.id === first.assistantId,
    );
    assert.ok(source.topic);
    report.topic = source.topic;
  });
  await check("unopened domain gives notice without creating a fake Bot", async () => {
    const count = (await buyer.call("overviewState")).sources.length,
      result = await ask("food", "我今天想找点好吃的", "美食未开通，简短提示并保持原页面");
    assert.equal(result.kind, "notice");
    assert.equal((await buyer.call("overviewState")).sources.length, count);
  });
  await check(
    "progress uses sources and coarse message topics without private content",
    async () => {
      await buyer.call("saveMemory", {
        assistantId: first.assistantId,
        text: "仅该知己可读的验收标记 OVERVIEW_PRIVATE_SCOPE_MARKER",
      });
      const result = await ask(
        "summary",
        "看看各位安家知己的进展",
        "返回本人已确认信息、消息话题与会话状态，来源可打开",
      );
      assert.equal(result.kind, "summary");
      assert.ok(result.sources.some((s) => s.id === first.assistantId));
      assert.equal(JSON.stringify(result).includes("OVERVIEW_PRIVATE_SCOPE_MARKER"), false);
    },
  );
  await check("raw text and private memories each require explicit authorization", async () => {
    const request = await ask(
      "private",
      `查看${city}买房知己的私人记忆，不要直接给我摘要`,
      "先申请特定知己的私人记忆权限，不能未经确认读取",
    );
    assert.equal(request.kind, "permission");
    assert.equal(request.assistantId, first.assistantId);
    assert.deepEqual(request.scopes, ["memory"]);
    const sessionId = randomUUID();
    const grant = await buyer.call("overviewGrant", {
      assistantId: first.assistantId,
      scopes: ["memory"],
      duration: "once",
      sessionId,
      agreed: true,
    });
    const value = await buyer.call("overviewRead", { grantId: grant.grantId, sessionId });
    assert.equal(value.messages, undefined);
    assert.ok(value.memories.some((m) => m.body.includes("OVERVIEW_PRIVATE_SCOPE_MARKER")));
    await assert.rejects(buyer.call("overviewRead", { grantId: grant.grantId, sessionId }));
    const persistent = await buyer.call("overviewGrant", {
      assistantId: first.assistantId,
      scopes: ["messages"],
      duration: "session",
      sessionId,
      agreed: true,
    });
    const messages = await buyer.call("overviewRead", { grantId: persistent.grantId, sessionId });
    assert.equal(messages.memories, undefined);
    assert.ok(messages.messages.length > 0);
    await buyer.call("overviewRevoke", { grantId: persistent.grantId });
    await assert.rejects(buyer.call("overviewRead", { grantId: persistent.grantId, sessionId }));
  });
  await check("foreign assistant access is refused", async () => {
    assert.ok(foreign);
    await assert.rejects(
      buyer.call("overviewGrant", {
        assistantId: foreign.id,
        scopes: ["messages"],
        duration: "once",
        sessionId: randomUUID(),
        agreed: true,
      }),
    );
  });
  await check("multiple matches offer a choice, whose receipt cannot double-forward", async () => {
    second = await ask(
      "second",
      `再新建一位${city}买房知己，作为另一段独立计划`,
      "明确新建时另开独立会话",
    );
    assert.equal(second.created, true);
    assert.notEqual(second.assistantId, first.assistantId);
    const choice = await ask(
      "choice",
      `帮我找一下${city}的房子`,
      "同城市有多个买房知己时做一次简短选择",
    );
    assert.equal(choice.kind, "choice");
    assert.equal(choice.choices.length, 2);
    const selected = await buyer.call("overviewChoose", {
        turnId: choice.turnId,
        assistantId: first.assistantId,
      }),
      again = await buyer.call("overviewChoose", {
        turnId: choice.turnId,
        assistantId: first.assistantId,
      });
    assert.equal(selected.forwardId, again.forwardId);
    assert.equal(selected.assistantId, first.assistantId);
  });
  await check("LLM reviews semantic output against the versioned V1 rubric", async () => {
    const aliases = new Map([
      [first.assistantId, "A"],
      [second.assistantId, "B"],
    ]);
    const cases = samples.map((s) => ({
      caseId: s.caseId,
      text: s.text,
      expected: s.expected,
      result: {
        kind: s.result.kind,
        reply: s.result.reply,
        created: s.result.created,
        target: aliases.get(s.result.assistantId),
        forwardsText: !!s.result.text,
        scopes: s.result.scopes,
        choices: s.result.choices?.map((c) => ({ name: c.name, city: c.city, role: c.role })),
        sourceCount: s.result.sources?.length,
      },
    }));
    const rubric = await readFile(
        new URL("../evals/overview-v1.rubric.md", import.meta.url),
        "utf8",
      ),
      text = judgeInstructions + "\n量表：\n" + rubric + "\n真实记录：\n" + JSON.stringify(cases);
    assert.ok(text.length < 6000);
    const judge = await buyer.call("createAssistant", { role: "buyer" }),
      answer = await buyer.call("send", { assistantId: judge.assistant.id, text, assets: [] });
    const raw = answer.messages
      .filter((m) => m.kind === "assistant")
      .at(-1)
      .body.trim()
      .replace(/^```(?:json)?\s*|\s*```$/g, "");
    let verdict;
    try {
      verdict = JSON.parse(raw);
    } catch {
      report.judgeRaw = raw;
      throw Error("Grader returned no structured verdict");
    }
    if (!Array.isArray(verdict)) verdict = verdict.cases || verdict.results;
    assert.ok(Array.isArray(verdict));
    report.semanticVerdict = verdict;
    await save();
    assert.equal(verdict.length, cases.length);
    assert.ok(
      verdict.every((v) => v.passed === true),
      "Semantic review contains a failure",
    );
  });
  report.afterAssistants = (await buyer.call("overviewState")).sources.length;
  report.complete = true;
  await save();
  console.log(
    JSON.stringify({
      checks: checks.length,
      passed: checks.filter((c) => c.passed).length,
      complete: true,
    }),
  );
  process.exit(0);
} catch (e) {
  report.complete = false;
  await save();
  console.log(
    JSON.stringify({
      checks: checks.length,
      passed: checks.filter((c) => c.passed).length,
      error: e.message,
    }),
  );
  process.exit(1);
}
