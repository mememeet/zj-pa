const { PublicError } = require("./business");
const { districts } = require("./intake-location");

function homes(state) {
  return (state.journeys?.drafts || []).filter((d) => !d.listing_id);
}

// Model output is untrusted. Copy only quoted values from the current user's message.
// The private proceeds target and the public asking price never share a field.
function sellerReply(reply, state, runId, lib) {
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
  for (const key of [
    "city",
    "area",
    "block",
    "community",
    "size",
    "rooms",
    "features",
    "plan",
    "orientation",
    "floor",
    "decoration",
    "transport",
    "surroundings",
    "viewingTime",
  ]) {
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
  if (
    lib &&
    Array.isArray(lib.SELLER_DETAIL_KEYS) &&
    typeof lib.extractSellerStructuredPatch === "function"
  ) {
    const quotes = {};
    for (const key of lib.SELLER_DETAIL_KEYS) {
      const value = home[key];
      if (
        typeof value !== "string" ||
        !value.trim() ||
        value.length > 120 ||
        /\d{7,}/.test(value) ||
        !source.includes(value.trim())
      )
        continue;
      quotes[key] = value.trim();
    }
    if (Object.keys(quotes).length) {
      const merged = lib.extractSellerStructuredPatch(quotes, old.profile, old.fieldMeta);
      if (merged.changedPaths.length) {
        data.profile = merged.profile;
        data.fieldMeta = merged.fieldMeta;
      }
    }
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
  const change = homeChange(draft, data);
  if (change) answer.sellerHome = change;
  return answer;
}

function homeChange(draft, data) {
  if (!Object.keys(data).length) return;
  const next = { ...draft?.body, ...data };
  if (!draft || next.intake) {
    data.intake = true;
    data.title =
      [next.city, next.area, next.block, next.community].filter(Boolean).join(" · ") || "我的房屋";
  }
  return { ...(draft ? { draft: draft.id, revision: draft.revision } : {}), data };
}

const labels = {
  小区或地址: "community",
  城市: "city",
  区域: "area",
  面积: "size",
  户型: "rooms",
  朝向: "orientation",
  楼层: "floor",
  装修: "decoration",
  挂牌价: "askingWan",
  对外挂牌价: "askingWan",
  到手价: "netWan",
  期望到手价: "netWan",
  交通: "transport",
  周边: "surroundings",
  可看时间: "viewingTime",
};

const attachmentKeys = {
  "image/jpeg": "photoAssetIds",
  "image/png": "photoAssetIds",
  "image/webp": "photoAssetIds",
  "video/mp4": "videoAssetIds",
  "application/pdf": "documentAssetIds",
  "text/plain": "documentAssetIds",
};

// Only the current message can supply form values and attachment references. Rebuild
// this patch at finish time, independent of any tool arguments or model output.
function sellerForm(state, message) {
  if (state.assistant.role !== "seller" || message?.kind !== "user") return;
  const lines = message.body
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (lines.shift() !== "房屋信息" || lines.pop() !== "保存到我的房屋") return;
  const drafts = homes(state);
  const draft = drafts[0];
  if (drafts.length > 1 || draft?.body?.source === "broker")
    return { text: "请在「我的房屋」里选择要修改的房屋。" };
  if (!draft && (state.business.list?.length || state.journeys?.drafts?.length))
    return { text: "这套房屋已经提交。要登记另一套，请新建卖房知己。" };
  const old = draft?.body || {};
  const data = {};
  const seen = new Set();
  for (const line of lines) {
    const match = line.match(/^([^：:]+)[：:](.*)$/u);
    if (!match || !Object.hasOwn(labels, match[1]) || seen.has(match[1]))
      return { text: "房屋信息中有重复或无法识别的项目，请核对后再保存。" };
    const [, label, raw] = match;
    seen.add(label);
    const key = labels[label];
    let value = raw.trim();
    if (!value) continue;
    if (key === "askingWan" || key === "netWan") {
      const amount = value.match(/^(\d{1,6}(?:\.\d+)?)\s*(?:万元?)?$/u);
      if (!amount || !(Number(amount[1]) > 0))
        return { text: label + "请按万元填写正数，核对后再保存。" };
      value = Number(amount[1]);
      if (old.unclassifiedWan === value) data.unclassifiedWan = null;
    } else if (value.length > 400 || /\d{7}/u.test(value)) {
      return { text: "请精简" + label + "，不要填写联系方式或证件号码。" };
    }
    if (value !== old[key]) data[key] = value;
  }
  // A city name alone can be part of a community name. Only use an
  // explicit administrative prefix and never override the supplied fields.
  if (data.community && !old.city && !data.city) {
    const city = Object.keys(districts).find((name) => data.community.startsWith(name + "市"));
    if (city) {
      data.city = city;
      const street = data.community.slice(city.length + 1);
      const area = districts[city].split(" ").find((name) => street.startsWith(name + "区"));
      if (area && !old.area && !data.area) data.area = area;
    }
  }
  for (const id of message.parts || []) {
    const asset = state.assets?.find((item) => item.id === id && item.file_id);
    if (!asset || !Object.hasOwn(attachmentKeys, asset.mime))
      return { text: "请核对房屋附件是否上传成功，再保存房屋信息。" };
    const key = attachmentKeys[asset.mime];
    const ids = data[key] || old[key] || [];
    if (!ids.includes(id)) data[key] = [...ids, id];
  }
  const sellerHome = homeChange(draft, data);
  if (!sellerHome)
    return {
      text: draft ? "房屋信息没有变化，仍仅自己可见。" : "请填写一项房屋信息或添加房屋附件。",
    };
  const merged = { ...old, ...data };
  const missing = [];
  if (!merged.community) missing.push("小区/地址");
  if (!merged.size) missing.push("面积");
  if (!merged.rooms) missing.push("户型");
  if (!merged.floor) missing.push("楼层");
  if (!merged.askingWan && !merged.netWan) missing.push("挂牌或到手价");
  if (!merged.photoAssetIds?.length) missing.push("实拍照片");
  const tip =
    missing.length >= 2
      ? `\n如果方便补充${missing.slice(0, 3).join("、")}等更多卖房信息给到小安（直接语音说也可以），小安可以帮你更快找到合适的买家哦。`
      : "";
  return {
    text:
      "已保存到「我的房屋」（仅自己可见）。\n下一步可点下方卡片或顶部「卖房知己 → 我的房屋」查看站内参考价并立即上架（产权证可在双方对接或交易前再补充核验）。" +
      tip,
    sellerHome,
  };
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
  if (input.approvedPhotos !== undefined) {
    const photos = input.approvedPhotos;
    if (
      !Array.isArray(photos) ||
      photos.length > 8 ||
      new Set(photos).size !== photos.length ||
      photos.some(
        (id) =>
          typeof id !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id),
      ) ||
      Object.keys(data).some(
        (key) =>
          ![
            "identity_confirmed",
            "rights_confirmed",
            "share_confirmed",
            "buyer_agent_confirmed",
          ].includes(key),
      )
    )
      throw new PublicError("请重新选择要随挂牌公开的房屋照片。");
  }
  const fields = {};
  for (const key of ["title", "city", "area", "rooms", "facts"]) {
    const v = review[key];
    if (typeof v !== "string" || !v.trim() || v.length > (key === "facts" ? 1000 : 100))
      throw new PublicError("请补全基本挂牌信息。");
    fields[key] = v.trim();
  }
  if (
    review.evidence_ref !== undefined &&
    review.evidence_ref !== null &&
    String(review.evidence_ref).trim()
  ) {
    const ev = String(review.evidence_ref).trim();
    if (ev.length > 200) throw new PublicError("核验资料长度超出限制。");
    fields.evidence_ref = ev;
  }
  if (!Number.isFinite(review.price) || review.price <= 0 || review.price >= 100000000)
    throw new PublicError("请填写对外挂牌价。");
  const extra = {};
  if (review.profile && typeof review.profile === "object" && !Array.isArray(review.profile))
    extra.profile = review.profile;
  const meta = review.fieldMeta ?? review.field_meta;
  if (meta && typeof meta === "object" && !Array.isArray(meta)) extra.fieldMeta = meta;
  return { ...fields, ...extra, price: review.price };
}
module.exports = { sellerForm, sellerReply, reviewedHome, homes };
