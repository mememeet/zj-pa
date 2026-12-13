// Read private questions on stdin. Only aggregate counts are written to stdout.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { quickIntake } from "../functions/soulmate/quick-intake.js";
import { roles } from "./conversation-cases.mjs";

const rows = JSON.parse(readFileSync(0, "utf8"));
assert.ok(rows.length);
const topics = new Set();
const counts = {};
const job = { id: "r", source: "chat" };
const guides = [
  {
    name: "甲园",
    item_key: "a",
    aliases: ["甲园"],
    facts: {
      物业费: "以公示为准",
      车位: "示例车位资料",
      交付: "以合同为准",
      交通: "示例站",
      户型: "三房",
      装修: "以清单为准",
      楼栋: "示例楼栋",
      电梯: "两梯四户",
      学区: "以当年公示为准",
    },
    units: [],
    citation: "示例资料",
  },
];
for (const row of rows) {
  assert.ok(row.topic && row.question);
  topics.add(row.topic);
  for (const role of roles) {
    counts[role] ??= {
      turns: 0,
      agent: 0,
      directReadOnly: 0,
      unexpectedIntake: 0,
    };
    const totals = counts[role];
    for (const body of [row.question, row[role]]) {
      assert.ok(body?.trim());
      for (const history of [
        [],
        [
          { kind: "user", body: "刚才提到的甲园呢" },
          { kind: "assistant", body: "甲园还有一些信息待核实。" },
        ],
      ]) {
        const state = {
          assistant: { role },
          business: {},
          journeys: {},
          runs: [{ id: "r", message_id: "m" }],
          messages: [...history, { kind: "user", id: "m", body }],
        };
        const plan = quickIntake({ job, context: { connection: true, state, guides } });
        totals.turns++;
        if (!plan) totals.agent++;
        else if (plan.search || Object.keys(plan.payload).length) totals.unexpectedIntake++;
        else totals.directReadOnly++;
      }
    }
  }
}
console.log(JSON.stringify({ rows: rows.length, topics: topics.size, counts }));
for (const role of roles) assert.equal(counts[role].unexpectedIntake, 0);
