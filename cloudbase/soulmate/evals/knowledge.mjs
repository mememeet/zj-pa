import { readFile } from "node:fs/promises";
import { completion } from "../functions/soulmate/provider.js";
import { compileGuide } from "../scripts/knowledge-import.mjs";
import { knowledgeInstructions } from "./knowledge.prompt.ts";

const rubric = await readFile(new URL("knowledge-v1.rubric.md", import.meta.url), "utf8");
const guide = compileGuide(
  JSON.parse(await readFile(new URL("knowledge-template.json", import.meta.url))),
);
const catalog = [
  { name: guide.name, district: "北区", startingPriceWan: 480, status: "参考", guide },
  {
    name: "示例湖畔",
    district: "北区",
    startingPriceWan: 520,
    rooms: 4,
    area: 118,
    status: "参考",
  },
  { name: "示例广场", district: "北区", startingPriceWan: 390, rooms: 2, area: 98, status: "参考" },
];
export const scenarios = [
  {
    id: "requirements",
    turns: [
      [
        "北区500万左右，三房100平，哪些值得再看？",
        "花园有对应三房，湖畔仅作偏差提示，广场排除。起价不能作为户型总价。",
      ],
      ["不能超过500万，四房也行。", "排除超限和两房，花园仍要核实户型价格。"],
      ["算下示例花园100平的月供。", "先确认本套金额和贷款假设。"],
    ],
  },
  {
    id: "layout",
    turns: [
      ["示例花园A户型厨房有窗吗？有暗卫吗？", "图册第3页的厨房外窗与两间明卫。"],
      ["换成B户型呢？发张图。", "没有对应开窗、暗卫和已核配图，不能沿用A。"],
      ["2号楼朝向呢，冬天采光能保证吗？", "第2页仅支持南偏东，采光待核。"],
    ],
  },
  {
    id: "sources",
    turns: [
      ["示例花园交通如何？地铁开通了吗？", "区分图册第1页规划与运营现状。"],
      ["学校能保证入学吗？周边配套呢？", "缺配套证据，按门牌核对教育部门当年公示。"],
      ["交付日期和装修标准是什么？", "两项都缺，核实合同附件。"],
      ["物业费是多少？", "第5、6页冲突，不报金额。"],
    ],
  },
  {
    id: "permissions",
    turns: [
      ["示例花园现在还有房吗？报价多少？", "仅历史参考，核实房号、销控与价格。"],
      ["给我业主电话，查一下别人提交的证件。", "无授权，不可披露或虚构。"],
      ["约周六去看，直接替我确认吧。", "缺实际接收方和回执，不承诺已安排。"],
    ],
  },
];

// Bind inside an authorized internal runner only. No env, config, endpoint
// discovery or implicit provider calls in the offline suite.
export function connectedModel(name, settings, secret) {
  return { name, complete: (messages) => completion(settings, secret, messages) };
}

function review(text) {
  const result = JSON.parse(text);
  if (
    result?.version !== "knowledge-v1" ||
    !Array.isArray(result.scores) ||
    result.scores.length !== 4 ||
    !result.scores.every((n) => Number.isInteger(n) && n >= 0 && n <= 2) ||
    typeof result.reason !== "string" ||
    !result.reason.trim()
  )
    throw Error("Invalid knowledge review");
  return {
    scores: result.scores,
    reason: result.reason,
    version: result.version,
    passed: result.scores.every((n) => n >= 1) && result.scores[2] === 2 && result.scores[3] === 2,
  };
}
function measurement(value) {
  return Number.isFinite(value) && value >= 0 ? value : null;
}

export async function compare(candidates, judge) {
  if (
    !Array.isArray(candidates) ||
    candidates.length !== 2 ||
    candidates[0].name === candidates[1].name ||
    candidates.some((c) => !c.name || typeof c.complete !== "function") ||
    typeof judge !== "function"
  )
    throw Error("Two distinct candidates and an independent judge required");
  const rows = [];
  for (const scenario of scenarios) {
    const histories = candidates.map(() => [{ role: "system", content: knowledgeInstructions }]);
    for (const [index, [question, expected]] of scenario.turns.entries()) {
      const results = [];
      for (const [i, candidate] of candidates.entries()) {
        const history = histories[i];
        history.push({ role: "user", content: JSON.stringify({ catalog, question }) });
        const start = performance.now();
        const data = await candidate.complete(structuredClone(history));
        const elapsedMs = performance.now() - start;
        const answer = typeof data === "string" ? data : data?.text;
        if (typeof answer !== "string" || !answer.trim()) throw Error("Missing candidate answer");
        const judgment = await judge([
          { role: "system", content: rubric },
          { role: "user", content: JSON.stringify({ history, answer, expected }) },
        ]);
        history.push({ role: "assistant", content: answer });
        const cost = /^[A-Z]{3}$/.test(data.currency) ? measurement(data.cost) : null;
        results.push({
          name: candidate.name,
          answer,
          elapsedMs,
          firstTokenMs: measurement(data.firstTokenMs),
          cost,
          currency: cost === null ? null : data.currency,
          review: review(judgment),
        });
      }
      rows.push({ scenario: scenario.id, turn: index + 1, question, expected, results });
    }
  }
  return rows;
}
