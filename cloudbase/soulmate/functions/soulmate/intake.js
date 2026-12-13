const { sellerReply } = require("./seller-home");

function turnText(state, runId) {
  const sourceId = state.runs.find((r) => r.id === runId)?.message_id;
  return state.messages.find((m) => m.id === sourceId && m.kind === "user")?.body || "";
}
function lookupReady(state, runId, profile, requestQuote) {
  const source = turnText(state, runId);
  const patch = profilePatch(state, runId, profile);
  const demand = state.business?.demand;
  const changes = state.assistant.buyer_changes;
  const existing = {
    ...demand?.fields,
    ...(demand?.id && changes?.id === demand.id ? changes.fields : {}),
  };
  const fields = { ...existing, ...patch };
  if (profile?.deferSearch === true) return false;
  if (
    typeof requestQuote === "string" &&
    requestQuote.trim() &&
    source.includes(requestQuote.trim())
  ) {
    const rest = Object.values(patch).reduce(
      (text, field) => text.replace(field, ""),
      requestQuote,
    );
    if (rest.replace(/[\s\p{P}]/gu, "")) return true;
  }
  return Boolean(
    fields.city &&
      fields.budget &&
      (fields.rooms || fields.size) &&
      Object.keys(patch).some((key) => patch[key] !== existing[key]),
  );
}
function profilePatch(state, runId, input) {
  const { role } = state.assistant;
  if (!input || !["buyer", "broker"].includes(role)) return {};
  const source = turnText(state, runId);
  if (!source || input.temporary === true) return {};
  const out = {};
  const keys =
    role === "buyer"
      ? ["city", "area", "rooms", "size", "budget", "commute", "preferences"]
      : ["city", "area", "name", "organization"];
  for (const k of keys) {
    const value = input[k];
    if (
      typeof value !== "string" ||
      !value.trim() ||
      value.length > (["city", "name", "area"].includes(k) ? 30 : 80) ||
      !source.includes(value.trim())
    )
      continue;
    if (role === "broker" && /\d{7,}/.test(value)) continue;
    out[k] = value.trim();
  }
  return out;
}
function intakeReply(raw, state, runId) {
  const { profile, ...reply } = raw;
  if (state.assistant.role === "seller") return sellerReply(reply, state, runId);
  const patch = profilePatch(state, runId, profile);
  delete reply.home;
  if (Object.keys(patch).length) reply.profilePatch = patch;
  return reply;
}
function criteria(fields) {
  const budget = fields.budget?.match(/([0-9]+(?:[.][0-9]+)?)\s*万/);
  const size = fields.size?.match(/([0-9]+(?:[.][0-9]+)?)\s*(?:平|㎡|m²)/i);
  const rooms = fields.rooms?.match(/^([一二两三四五六七八九1-9])/);
  const result = {};
  if (rooms)
    result.bedrooms =
      Number(rooms[1]) || "一二三四五六七八九".indexOf(rooms[1].replace("两", "二")) + 1;
  if (budget && /左右|大约|约/.test(fields.budget)) result.target_price_wan = Number(budget[1]);
  else if (budget && !/左右|以上|起步|至少|到|至|[-~]/.test(fields.budget))
    result.max_price_wan = Number(budget[1]);
  if (size)
    result[
      /至少|起步|以上|不小于/.test(fields.size)
        ? "min_area_sqm"
        : /以内|以下|不超过/.test(fields.size)
          ? "max_area_sqm"
          : "target_area_sqm"
    ] = Number(size[1]);
  if (fields.area && fields.area !== "不限") result.district = fields.area.replace(/区$/, "");
  return result;
}
module.exports = { intakeReply, profilePatch, criteria, lookupReady };
