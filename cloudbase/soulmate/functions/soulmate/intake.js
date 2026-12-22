const { criteria, parseTurn, previousFields } = require("./buyer-search");
const { sellerForm, sellerReply } = require("./seller-home");
const { receiptTopic, isInquiry, viewingReceipt, contactGuidance } = require("./chat-receipts");

function turnMessage(state, runId) {
  const sourceId = state.runs?.find((r) => r.id === runId)?.message_id;
  if (sourceId) return state.messages?.find((m) => m.id === sourceId && m.kind === "user");
}
function turnText(state, runId) {
  return turnMessage(state, runId)?.body || "";
}
// Do not let a second model output reintroduce details that a user explicitly
// opted out of saving. Quoting a hypothetical or another person isn't consent.
function allowsIntake(text) {
  return !/(?:别|不(?:要|用|必|想|需要)?|禁止)(?:帮我|给我|替我|再)?(?:保存|记录|记下|记住|存档|登记|更新需求|改我的需求)|^(?:请问[，, ]*)?(?:假设|假如|如果|举例|比如|只(?:是)?问问|(?:帮|替)?(?:我(?:的)?)?(?:朋友|同事|客户|别人))/u.test(
    text.trim(),
  );
}
function cityOnly(text, city) {
  if (!city) return false;
  const place = text.trim().replace(/[。！]$/u, "");
  return place === city || place === city + "市";
}
function lookupReady(state, runId, profile, requestQuote) {
  const source = turnText(state, runId);
  const patch = profilePatch(state, runId, profile);
  const existing = previousFields(state);
  const fields = { ...existing, ...patch };
  const turn = parseTurn(state, runId);
  if (cityOnly(source, patch.city || turn?.search.fields.city || existing.city)) return false;
  if (turn) return true;
  if (
    profile?.deferSearch === true ||
    !(fields.city || state.lastSearch?.fields?.city || state.assistant.facts?.city)
  )
    return false;
  // Keep the current card order for scoped follow-ups, including when the
  // same message fills the last missing criterion.
  if (
    state.propertyCards?.items?.length &&
    /这里面|这几[个套项家处]|这些(?:房子|房源|楼盘|项目)|刚才(?:的)?那几[个套项]|上面(?:的)?[这那]几/.test(
      source,
    ) &&
    !/再找|另找|换一批|扩大|重新(?:找|查|搜)|重查|其它|其他|别的|范围外/.test(source)
  )
    return false;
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
  if (!source || !allowsIntake(source) || input.temporary === true) return {};
  const out = {};
  const keys =
    role === "buyer"
      ? [
          "city",
          "area",
          "rooms",
          "size",
          "budget",
          "commute",
          "preferences",
          "kind",
          "dealBreakers",
          "kitchenPref",
          "orientationPref",
          "communityPref",
        ]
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
    if (/\d{7,}/.test(value)) continue;
    out[k] = value.trim();
  }
  if (out.commute) {
    // A place mentioned only inside the commute quote is a destination.
    const other = source.replace(out.commute, "");
    for (const key of ["city", "area"]) {
      if (
        out[key] &&
        !other.includes(out[key]) &&
        out.commute.includes(out[key]) &&
        /(?:通勤|到|离|距|去|靠近|上班)/.test(out.commute)
      )
        delete out[key];
    }
  }
  return out;
}
const serviceKeys = { 服务城市: "city", 服务区域: "area", 姓名: "name", 所属机构: "organization" };
function privateForm(state, runId) {
  const message = turnMessage(state, runId);
  if (state.assistant.role === "seller") return sellerForm(state, message);
  if (state.assistant.role !== "broker" || !message) return;
  const lines = message.body
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (lines.shift() !== "服务资料" || lines.pop() !== "保存服务资料草稿") return;
  const status = state.business.broker?.status;
  if (status && status !== "returned") return { text: "当前服务资料无法修改，请查看审核状态。" };
  if (message.parts?.length) return { text: "请在服务资料中核对凭据，不要在聊天里发送证件。" };
  const values = {};
  for (const line of lines) {
    const parts = line.match(/^([^：:]+)[：:](.*)$/u);
    if (
      !parts ||
      !Object.hasOwn(serviceKeys, parts[1]) ||
      Object.hasOwn(values, serviceKeys[parts[1]])
    )
      return { text: "请核对服务资料中的项目，证件和核验凭据请勿发到聊天中。" };
    const value = parts[2].trim();
    if (value) values[serviceKeys[parts[1]]] = value;
  }
  const patch = profilePatch(state, runId, values);
  if (!Object.keys(patch).length || Object.keys(patch).length !== Object.keys(values).length)
    return { text: "请核对服务资料，填写至少一项，勿填写证件号码或联系方式。" };
  return { text: "服务资料草稿已保存，尚未提交审核。", profilePatch: patch };
}
function intakeReply(raw, state, runId, lib, direct = false) {
  const { profile, ...reply } = raw;
  const form = privateForm(state, runId);
  if (form)
    return {
      ...form,
      summaryTopic: state.assistant.role === "broker" ? "service" : "requirements",
    };
  const source = turnText(state, runId);
  const topic = receiptTopic(state.assistant.role, source);
  if (state.assistant.role === "seller") {
    if (!allowsIntake(source)) delete reply.home;
    const time = reply.home?.viewingTime || reply.home?.showingTime;
    if (time || topic === "availability") {
      // A question isn't permission to edit either representation of the time.
      if (isInquiry(source)) delete reply.home;
      else if (time) reply.home = { ...reply.home, showingTime: time, viewingTime: time };
      const result = sellerReply(reply, state, runId, lib);
      result.text = viewingReceipt(state, result.sellerHome);
      return result;
    }
    return sellerReply(reply, state, runId, lib);
  }
  if (topic === "contact") {
    // Only the server's structured lookup can be retained alongside capability status.
    reply.text = [direct && reply.text, contactGuidance(source)].filter(Boolean).join("\n");
  }
  const buyer = state.assistant.role === "buyer";
  const location = buyer && cityOnly(turnText(state, runId), profile?.city);
  const intent = buyer && !location && parseTurn(state, runId);
  const patch = profilePatch(
    state,
    runId,
    intent && !profile?.temporary ? intent.profile : profile,
  );
  if (location && patch.city) {
    const previous = previousFields(state);
    if (previous.city && previous.city !== patch.city && previous.area) patch.area = "";
  }
  delete reply.home;
  if (Object.keys(patch).length) reply.profilePatch = patch;
  return reply;
}
module.exports = { privateForm, intakeReply, profilePatch, criteria, lookupReady, turnText };
