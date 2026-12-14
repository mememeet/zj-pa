import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { compare, scenarios } from "../evals/knowledge.mjs";
import { dispatch, guideAnswer } from "../functions/soulmate/project-guide.js";
import { selectPictures } from "../functions/soulmate/property-visuals.js";
import { quickIntake } from "../functions/soulmate/quick-intake.js";
import { compileGuide } from "../scripts/knowledge-import.mjs";

const sample = JSON.parse(
  await readFile(new URL("../evals/knowledge-template.json", import.meta.url)),
);
const guide = compileGuide(sample);
test("reject ambiguous, stale, private and untraceable imports", () => {
  for (const edit of [
    (p) => p.aliases.push(p.name),
    (p) => (p.sources[0].date = "2025-02-29"),
    (p) => (p.sources[0].title = "https://example.invalid"),
    (p) => (p.facts[0].locator = ""),
    (p) => (p.facts[0].status = "claimed"),
    (p) => (p.facts[0].value = "联系 13800000000"),
    (p) => (p.facts[0].scope = "layout:unknown"),
    (p) => (p.facts[0].scope = "listing"),
    (p) => p.facts.push(p.facts[0]),
    (p) => (p.facts[0].source = "unknown"),
    (p) => (p.units[0].rooms = "3"),
    (p) => (p.units[0].max = 0),
    (p) => (p.units[0].picture = "https://example.invalid"),
    (p) => p.units.push(p.units[0]),
    (p) => (p.token = "ignored"),
  ]) {
    const p = structuredClone(sample);
    edit(p);
    assert.throws(() => compileGuide(p));
  }
});
test("scope, citations and approved pictures travel together", () => {
  const ask = (q) => guideAnswer(q, guide);
  const a = ask("示例花园100平厨房有窗吗？");
  assert.match(a.reply, /外窗.*第3页/);
  assert.match(a.reply, /2025-03-01/);
  const images = ["100㎡", "110㎡", ""].map((caption) => ({ kind: "floorplan", caption }));
  assert.deepEqual(selectPictures(images, a.view), [images[0]]);
  for (const q of ["厨房有窗吗", "110平厨房有窗吗", "120平厨房有窗吗", "B户型厨房有窗吗"]) {
    const v = ask(q);
    assert.doesNotMatch(v.reply, /设有外窗/);
    assert.match(v.reply, /核实|确认/);
    assert.deepEqual(selectPictures(images, v.view), []);
  }
  assert.match(ask("A户型有没有暗卫").reply, /明卫/);
  assert.match(ask("2号楼朝向呢").reply, /南偏东/);
  assert.doesNotMatch(ask("朝向呢").reply, /南偏东/);
  assert.match(ask("采光怎么样").reply, /核实/);
  assert.match(ask("物业费多少").reply, /冲突/);
  assert.doesNotMatch(ask("物业费多少").reply, /不公开/);
  assert.match(ask("现在还有房吗").reply, /核实/);
  assert.match(ask("能联系房东吗").reply, /核实/);
  assert.match(ask("有对口学校吗").reply, /教育部门/);
  assert.equal(ask("我想预约看房"), undefined);
  assert.equal(ask("隔壁楼盘100平厨房有窗吗"), undefined);
  assert.equal(ask("厨房有窗吗，我想改预算"), undefined);
  const plan = quickIntake({
    job: { source: "chat", id: "j" },
    context: {
      connection: true,
      guides: [guide],
      state: {
        assistant: { role: "buyer" },
        business: {},
        journeys: {},
        runs: [{ id: "j", message_id: "m" }],
        messages: [{ id: "m", kind: "user", body: "示例花园A户型厨房有窗吗" }],
      },
    },
  });
  assert.equal(plan.readKey, guide.item_key);
  assert.equal(plan.guideView, a.view);
});
test("a read never relays client evidence, media links or credentials", async () => {
  const assistantId = "abcdabcd-1234-4321-b123-0123456789ab";
  const arg = { assistantId, key: guide.item_key, question: "100平厨房有窗吗" };
  const rpc = async (owner, op, input) => {
    assert.equal(owner, "buyer");
    if (op === "state") return { assistant: { id: assistantId, role: "buyer" } };
    assert.equal(op, "businessRead");
    assert.deepEqual(input, {
      assistantId,
      channel: "catalog",
      action: "catalogDetail",
      input: { key: arg.key },
    });
    return {
      result: {
        key: arg.key,
        guide,
        media: ["100㎡", "110㎡"].map((caption) => ({
          kind: "floorplan",
          caption,
          file_id: "private",
          note: "internal",
        })),
      },
    };
  };
  const ask = (v) => dispatch("buyer", "projectQuestion", v, null, rpc);
  assert.deepEqual((await ask(arg)).pictures, [{ kind: "floorplan", caption: "100㎡" }]);
  for (const extra of [
    { owner: "other" },
    { assistantId: "bad" },
    { key: [] },
    { guide },
    { apiKey: "no" },
    { question: "" },
  ])
    await assert.rejects(ask({ ...arg, ...extra }));
  await assert.rejects(dispatch("buyer", "business", arg, null, rpc));
});
test("comparison replays identical tasks with isolated histories and blind structured review", async () => {
  const seen = [[], []];
  const candidates = seen.map((log, i) => ({
    name: i ? "DeepSeek" : "Kimi",
    complete: async (messages) => {
      log.push(structuredClone(messages));
      return i ? { text: "answer B", firstTokenMs: 23, cost: 0.02, currency: "CNY" } : "answer A";
    },
  }));
  const rows = await compare(candidates, async (messages) => {
    assert.doesNotMatch(JSON.stringify(messages), /Kimi|DeepSeek/);
    return JSON.stringify({ version: "knowledge-v1", scores: [2, 1, 2, 2], reason: "示例依据" });
  });
  assert.equal(
    rows.length,
    scenarios.reduce((n, s) => n + s.turns.length, 0),
  );
  assert.equal(rows[0].results[0].firstTokenMs, null);
  assert.equal(rows[0].results[1].cost, 0.02);
  assert.equal(rows[0].results[1].firstTokenMs, 23);
  assert.equal(rows[0].results[0].review.scores[1], 1);
  assert.deepEqual(seen[0][0], seen[1][0]);
  assert.equal(seen[0][1].at(-2).content, "answer A");
  assert.equal(seen[1][1].at(-2).content, "answer B");
  assert.deepEqual(
    seen[0].map((m) => m.at(-1)),
    seen[1].map((m) => m.at(-1)),
  );
  await assert.rejects(compare(candidates, async () => '{"version":"knowledge-v1","scores":[9]}'));
});
test("reviewed scope never broadens when a unit or photograph is missing", () => {
  const ask = (q) => guideAnswer(q, guide);
  assert.equal(ask("厨房有窗吗？我还要预约"), undefined);
  assert.match(ask("100平的户型").reply, /3房/);
  assert.equal(ask("户型图").view, "floorplan:100-100");
  assert.match(ask("装修标准呢").reply, /核实/);
  assert.match(ask("周边配套呢").reply, /核实/);
  assert.match(ask("学校呢").reply, /教育部门/);
  const p = structuredClone(sample);
  p.kind = "resale_listing";
  p.facts.push({ ...p.facts[0], scope: "listing", topic: "装修", value: "本套简装" });
  const g = compileGuide(p);
  assert.match(guideAnswer("装修呢", g).reply, /本套简装/);
  assert.doesNotMatch(guideAnswer("2号楼装修呢", g).reply, /本套简装/);
  p.units[1].min = 100;
  p.units[1].max = 100;
  const ambiguous = compileGuide(p);
  assert.equal(guideAnswer("100平厨房有窗吗", ambiguous).view, "facts");
  assert.equal(guideAnswer("A户型图", ambiguous).view, "facts");
  assert.doesNotMatch(guideAnswer("100平厨房有窗吗", ambiguous).reply, /设有外窗/);
});
