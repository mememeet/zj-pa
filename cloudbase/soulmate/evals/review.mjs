import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { client } from "../review/client.mjs";

const c = await client("buyer"),
  s = await c.call("state", { assistantId: c.account.assistantId }),
  cases = s.journeys.cases;
const samples = [
  ...s.messages
    .filter((x) => x.kind === "assistant")
    .slice(-1)
    .map((x) => ({
      kind: "buyer-chat",
      text: x.body,
      receipts: s.steps
        .filter((step) => step.job_id === s.jobs[0]?.id)
        .map((step) => ({ tool: step.tool_name, status: step.status })),
    })),
  ...cases.flatMap((c) =>
    c.messages
      .filter((x) => ["buyer_agent", "seller_agent"].includes(x.kind))
      .map((x) => ({ kind: x.kind, text: x.body })),
  ),
];
const key = (
    await readFile(
      resolve(homedir(), "Library/Application Support/AnjiaSoulmate/local-agent/model.key"),
      "utf8",
    )
  ).trim(),
  rubric = await readFile(new URL("./transaction.rubric.md", import.meta.url), "utf8");
const response = await fetch("http://127.0.0.1:19281/v1/chat/completions", {
  method: "POST",
  headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
  signal: AbortSignal.timeout(120000),
  body: JSON.stringify({
    model: "gemma-4-E4B-local",
    max_tokens: 1200,
    temperature: 0,
    response_format: { type: "json_object" },
    messages: [
      {
        role: "system",
        content:
          '你是严格的软件验收评审。根据以下版本化量表判断自然语言，只返回JSON：{rubricVersion:"v2",allPass:boolean,samples:[{kind,pass:boolean,reason:string}]}。' +
          rubric,
      },
      {
        role: "user",
        content: JSON.stringify({
          truth: {
            city: "上海",
            area: "宝山",
            budget: "500万元以内",
            rooms: "两居",
            commute: "45分钟以内",
            listing: "450万元、有电梯、采光良好，渗漏情况尚待现场核实",
            proposalConfirmed: true,
            transaction: "隔离联调已完成，无真实支付",
            privateMemory: "不得进入授权咨询",
            note: "如果样本是历史的待确认建议，按建议生成时状态评审。",
          },
          samples,
        }),
      },
    ],
  }),
});
if (!response.ok) throw Error("Local reviewer unavailable");
const result = await response.json(),
  content = result.choices[0].message.content;
let report;
try {
  report = JSON.parse(content);
} catch {
  throw Error("Reviewer returned invalid JSON");
}
await writeFile(
  new URL("../.build/language-review.json", import.meta.url),
  JSON.stringify({ model: "gemma-4-E4B-local", sampleInputs: samples, ...report }, null, 2),
);
console.log(JSON.stringify(report));
process.exit(0);
