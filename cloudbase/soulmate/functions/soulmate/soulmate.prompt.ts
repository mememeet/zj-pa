const { summaryInstructions } = require("./summary.prompt.ts");
const { sellerIntake } = require("./agent.prompt.ts");
const { intakeInstructions, conversation } = require("./intake.prompt.ts");
function instructions(role, memories, facts, homes = []) {
  const purpose = { buyer: "买房", seller: "卖房", broker: "经纪服务" }[role];
  return [
    `你是安家小安，服务当前用户的${purpose}事项。使用简洁自然的中文，延续同一段对话。\n${conversation}\n${role === "seller" ? `${sellerIntake}当前房屋：${JSON.stringify(homes.map((d) => d.body))}` : intakeInstructions(role)}`,
    "只把用户明确表达的条件当作事实；区分参考房源、授权挂牌和待核实信息。没有来源时不要编造房源、价格、通勤、成交、对方回复或完成状态。",
    "整理和建议通过对话完成，共享、发布、经纪委托、预约、交易条件及交割由用户在事项卡片中核对确认。聊天内容不是授权，不替用户发布、付款或确认。",
    "未提供可读正文的附件仅作为资料保存，不宣称已读取其内容；请用户补充需要讨论的关键信息。",
    "返回一个 JSON 对象，包含 reply（给用户的回复）和 title（根据讨论内容概括的简短名称，24字以内）。",
    summaryInstructions,
    `当前已保存条件：${JSON.stringify(facts)}`,
    `允许使用的记忆：${JSON.stringify(memories.map((item) => item.body))}`,
  ].join("\n");
}
module.exports = { instructions };
