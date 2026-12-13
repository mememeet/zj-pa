const { PublicError } = require("./business");

function homes(state) {
  return (state.journeys?.drafts || []).filter((d) => !d.listing_id);
}

// Model output is untrusted. Copy only quoted values from the current user's message.
// The private proceeds target and the public asking price never share a field.
function sellerReply(reply, state, runId) {
  const { home, ...answer } = reply;
  if (state.assistant.role !== "seller" || !home || typeof home !== "object") return answer;
  const drafts = homes(state);
  if (drafts.length > 1 || (!drafts.length && state.business.list?.length)) return answer;
  const run = state.runs.find((r) => r.id === runId);
  const source = state.messages.find((m) => m.kind === "user" && m.id === run?.message_id)?.body;
  if (!source) return answer;
  const draft = drafts[0],
    old = draft?.body || {},
    data = {};
  for (const key of ["city", "area", "block", "community", "size", "rooms", "features", "plan"]) {
    const value = home[key];
    if (
      typeof value !== "string" ||
      !value.trim() ||
      /\d{7,}/.test(value) ||
      value.length > (key === "features" ? 400 : 80) ||
      !source.includes(value.trim())
    )
      continue;
    if (key === "features" && old.features && !home.replaceFeatures) {
      if (!old.features.includes(value.trim())) data.features = `${old.features}、${value.trim()}`;
    } else if (old[key] !== value.trim()) data[key] = value.trim();
  }
  // Match the entire quoted number, so "50万" cannot be sourced from "450万".
  const amount = [...source.matchAll(/(?:^|[^0-9.])([0-9]+(?:[.][0-9]+)?)\s*万(?:元)?/gu)].find(
    ([, number]) => String(home.amount ?? "").replace(/\s*万(?:元)?$/u, "") === number,
  );
  const kind = home.priceKind;
  const priceKey =
    kind === "到手价" && source.includes(kind)
      ? "netWan"
      : kind === "挂牌价" && source.includes(kind)
        ? "askingWan"
        : "unclassifiedWan";
  const wan = amount
    ? Number(amount[1])
    : priceKey !== "unclassifiedWan" &&
        !/[0-9]\s*万/u.test(source) &&
        (!home.amount ||
          Number(String(home.amount).replace(/\s*万(?:元)?$/u, "")) === old.unclassifiedWan)
      ? old.unclassifiedWan
      : null;
  if (Number.isFinite(wan) && wan > 0 && wan < 100000000 && old[priceKey] !== wan) {
    data[priceKey] = wan;
    if (priceKey !== "unclassifiedWan") data.unclassifiedWan = null;
  }
  if (!Object.keys(data).length) return answer;
  const next = { ...old, ...data };
  if (!draft || old.intake) {
    data.intake = true;
    data.title =
      [next.city, next.area, next.block, next.community].filter(Boolean).join(" · ") || "我的房屋";
  }
  answer.sellerHome = { ...(draft ? { draft: draft.id, revision: draft.revision } : {}), data };
  return answer;
}

function reviewedHome(input) {
  const { review, data } = input;
  if (
    !review ||
    data?.identity_confirmed !== true ||
    data.rights_confirmed !== true ||
    data.share_confirmed !== true
  )
    throw new PublicError("请本人核对身份、发布权和展示范围。");
  const fields = {};
  for (const key of ["title", "city", "area", "rooms", "facts", "evidence_ref"]) {
    const v = review[key];
    if (typeof v !== "string" || !v.trim() || v.length > (key === "facts" ? 1000 : 100))
      throw new PublicError("请补全挂牌信息和核验资料。");
    fields[key] = v.trim();
  }
  if (!Number.isFinite(review.price) || review.price <= 0 || review.price >= 100000000)
    throw new PublicError("请填写对外挂牌价。");
  return { ...fields, price: review.price };
}
module.exports = { sellerReply, reviewedHome, homes };
