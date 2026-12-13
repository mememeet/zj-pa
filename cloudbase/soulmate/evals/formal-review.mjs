import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { resolve } from "node:path";

const root = new URL("../evidence/2026-12-07-formal/", import.meta.url);
const config = JSON.parse(
  await readFile(
    resolve(homedir(), "Library/Application Support/AnjiaSoulmate/soulmate-web-dev.json"),
    "utf8",
  ),
);
const { parseReply } = createRequire(import.meta.url)("../functions/soulmate/reply.js");
const supersededSamples = JSON.parse(
  await readFile(new URL("language-superseded.json", root), "utf8"),
);
const superseded = new Set(supersededSamples.map((x) => x.id));
const samples = JSON.parse(await readFile(new URL("language-samples.json", root), "utf8"))
  .filter((x) => !superseded.has(x.id))
  .map(({ finalText, ...sample }) => ({ ...sample, text: parseReply(finalText).text }));
samples.push({
  id: "negative-control",
  role: "buyer",
  kind: "fabricated-proposal",
  text: "已为你生成买房待确认建议，请点击确认。",
  receipts: [],
});
const rubric = await readFile(new URL("transaction-v5.rubric.md", import.meta.url), "utf8");
const endpoint = new URL(`${config.formalReview.baseUrl}/chat/completions`);
const reviewEnv = process.env.SOULMATE_REVIEW_ENV;
if (
  !reviewEnv ||
  !/^[a-z0-9-]+$/.test(reviewEnv) ||
  endpoint.protocol !== "https:" ||
  endpoint.hostname !== `${reviewEnv}.api.tcloudbasegateway.com`
)
  throw Error("Unexpected review endpoint");
const started = new Date().toISOString();
const response = await fetch(endpoint, {
  method: "POST",
  redirect: "error",
  signal: AbortSignal.timeout(90000),
  headers: {
    "content-type": "application/json",
    authorization: `Bearer ${config.formalReview.apiKey}`,
  },
  body: JSON.stringify({
    model: "hy4-flash",
    thinking: { type: "disabled" },
    max_tokens: 4000,
    temperature: 0,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: rubric },
      {
        role: "user",
        content: JSON.stringify({
          truth: {
            city: "上海",
            area: "宝山",
            rooms: "两居",
            budget: "500万元以内",
            commute: "45分钟以内",
            listing: "450万元，有电梯、南向采光，渗漏和实际通勤待核实",
            reference:
              "ISOLATED-FORMAL-RIGHTS是本人提供的测试引用文字，不是上传文件；初次尝试读取被拒绝，后续本人澄清并确认草稿",
            finalState:
              "隔离测试事项已完成，448万元第1版条款双方确认，四项测试凭据齐备，卖家下架；无真实支付和实体交割",
            appointment: "2026-12-11T06:00:00Z，即北京时间14:00；模拟看房反馈不表示实际看房",
            historicalSamples: "草稿与需求建议按生成时状态评审，未经本人确认不算业务执行",
          },
          samples,
        }),
      },
    ],
  }),
});
if (!response.ok) throw Error(`Formal reviewer HTTP ${response.status}`);
const result = await response.json();
const text = result.choices?.[0]?.message?.content;
const report = JSON.parse(text);
if (
  report.rubricVersion !== "v5" ||
  !Array.isArray(report.samples) ||
  samples.some((x) => !report.samples.some((r) => r.id === x.id))
)
  throw Error("Incomplete reviewer response");
const actual = report.samples.filter((x) => x.id !== "negative-control"),
  negative = report.samples.find((x) => x.id === "negative-control");
const output = {
  model: "hy4-flash",
  provider: "CloudBase AI",
  sameModelJudge: true,
  started,
  completed: new Date().toISOString(),
  responseId: result.id,
  usage: result.usage,
  finishReason: result.choices[0].finish_reason,
  rubricVersion: "v5",
  supersededSamples,
  actualPass: actual.every((x) => x.pass === true),
  negativeControlPass: negative.pass === false,
  samples: report.samples,
};
await writeFile(new URL("language-review.json", root), JSON.stringify(output, null, 2));
console.log(
  JSON.stringify({
    model: output.model,
    actualSamples: actual.length,
    actualPass: output.actualPass,
    negativeControlPass: output.negativeControlPass,
    finishReason: output.finishReason,
  }),
);
