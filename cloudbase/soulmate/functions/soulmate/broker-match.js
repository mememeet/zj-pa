const { PublicError } = require("./business");
const wechatPay = require("./wechat-pay");

const uuid = (v) =>
  typeof v === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(v);
const version = (v) => Number.isSafeInteger(v) && v > 0 && v < 2147483647;
const cleanCity = (v) =>
  String(v || "")
    .trim()
    .replace(/市$/, "");
const cleanArea = (v) =>
  String(v || "")
    .trim()
    .replace(/区$/, "");

function parseBedrooms(text) {
  const s = String(text || "");
  const m = s.match(/([一二两三四五六七八九\d])\s*(?:房|室|居)/);
  if (!m) return null;
  const map = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  return map[m[1]] ?? Number(m[1]);
}

function parsePriceRangeWan(text) {
  const s = String(text || "");
  const range = s.match(/(\d+(?:\.\d+)?)\s*[-~至到–—]\s*(\d+(?:\.\d+)?)\s*万/);
  if (range) return { min: Number(range[1]), max: Number(range[2]) };
  const single = s.match(/(\d+(?:\.\d+)?)\s*万/);
  if (single) {
    const val = Number(single[1]);
    if (/以上|起/.test(s)) return { min: val, max: null };
    if (/左右|上下|约/.test(s)) return { min: Math.round(val * 0.85), max: Math.round(val * 1.15) };
    return { min: null, max: val };
  }
  return null;
}

function parseSqm(text) {
  const m = String(text || "").match(/(\d+(?:\.\d+)?)\s*(?:平|㎡|m2|平米|平方米)/i);
  return m ? Number(m[1]) : null;
}

// Fuzzy matching engine for the broker's Agent: same city is required,
// while district, budget, layout and size use realistic deal-probability scoring.
function scoreCandidate(listing, demand) {
  const lCity = cleanCity(listing.city);
  const dCity = cleanCity(demand.city || demand.summary?.city);
  if (!lCity || !dCity || lCity !== dCity) return null;

  const summary = demand.summary || {};
  let score = 0;
  const reasons = [];

  // 1. Area / district (up to 30)
  const lArea = cleanArea(listing.area);
  const dArea = cleanArea(summary.area);
  if (dArea && lArea && (lArea.includes(dArea) || dArea.includes(lArea))) {
    score += 30;
    reasons.push(`同在${dArea}片区`);
  } else if (!dArea) {
    score += 18;
    reasons.push(`同城${lCity}，买家未限具体区域`);
  } else {
    score += 10;
    reasons.push(`同城${lCity}（卖家在${lArea || lCity}，买家意向${dArea}，可弹性沟通）`);
  }

  // 2. Price vs budget (up to 30)
  const price = Number(listing.price);
  const budget = parsePriceRangeWan(summary.budget);
  if (Number.isFinite(price) && price > 0 && budget) {
    const ceiling = budget.max ?? budget.min;
    if (budget.max && price <= budget.max && (!budget.min || price >= budget.min * 0.75)) {
      score += 30;
      reasons.push(`挂牌${price}万，在买家${summary.budget}预算内`);
    } else if (ceiling && price <= ceiling * 1.12) {
      score += 22;
      reasons.push(`挂牌${price}万接近买家${summary.budget}，具备谈价成交空间`);
    } else if (ceiling && price <= ceiling * 1.25) {
      score += 12;
      reasons.push(`挂牌${price}万略高于买家预算，可沟通议价或备选`);
    } else {
      score += 4;
    }
  } else {
    score += 18;
    if (Number.isFinite(price) && price > 0) reasons.push(`挂牌${price}万，待与买家核对预算上限`);
  }

  // 3. Rooms / layout (up to 25)
  const lRooms = parseBedrooms(listing.rooms);
  const dRooms = parseBedrooms(summary.rooms);
  if (lRooms && dRooms) {
    if (lRooms === dRooms) {
      score += 25;
      reasons.push(`户型吻合（${listing.rooms}）`);
    } else if (Math.abs(lRooms - dRooms) === 1) {
      score += 12;
      reasons.push(`户型相近（卖家${listing.rooms} / 买家${summary.rooms}）`);
    }
  } else {
    score += 15;
  }

  // 4. Size & features (up to 15)
  const lSqm = parseSqm(`${listing.title || ""} ${listing.facts || ""}`);
  const dSqm = parseSqm(summary.size);
  if (lSqm && dSqm) {
    const ratio = Math.abs(lSqm - dSqm) / dSqm;
    if (ratio <= 0.15) {
      score += 12;
      reasons.push(`面积接近（约${lSqm}平）`);
    } else if (ratio <= 0.25) {
      score += 7;
    }
  } else {
    score += 8;
  }

  if (listing.photoCount > 0 || listing.videoCount > 0) {
    score += 3;
    const media = [
      listing.photoCount ? `${listing.photoCount}张实拍图` : "",
      listing.videoCount ? `${listing.videoCount}段看房视频` : "",
    ]
      .filter(Boolean)
      .join("、");
    reasons.push(`房源资料完整（含${media}）`);
  }

  score = Math.min(100, Math.max(0, Math.round(score)));
  const agentNote =
    score >= 80
      ? `核心条件高度贴合，成交概率高，建议尽快发起三方对接。`
      : score >= 55
        ? `同城核心诉求相近，有一定议价或选区弹性，建议拉三方核实细节。`
        : `同城备选线索，可先了解双方弹性空间。`;
  return { score, reasons, agentNote };
}

function buildSuggestions(listings = [], demands = [], existingMatches = []) {
  const activePairs = new Set(
    existingMatches
      .filter((m) => m.status === "invited" || m.status === "open")
      .map((m) => `${m.listing?.id}:${m.demand?.id}`),
  );
  const suggestions = [];
  for (const listing of listings) {
    for (const demand of demands) {
      const key = `${listing.id}:${demand.demandId}`;
      if (activePairs.has(key)) continue;
      const scored = scoreCandidate(listing, demand);
      if (!scored || scored.score < 50) continue;
      suggestions.push({
        key,
        listing,
        demand,
        score: scored.score,
        reasons: scored.reasons,
        agentNote: scored.agentNote,
      });
    }
  }
  suggestions.sort((a, b) => b.score - a.score);
  return suggestions.slice(0, 12);
}

function validateText(value, max, required = false, label = "内容") {
  if (value === undefined || value === null) {
    if (required) throw new PublicError(`请填写${label}。`);
    return "";
  }
  if (typeof value !== "string") throw new PublicError(`${label}格式无效。`);
  const trimmed = value.trim();
  if (required && !trimmed) throw new PublicError(`请填写${label}。`);
  if (trimmed.length > max) throw new PublicError(`${label}不能超过 ${max} 字。`);
  return trimmed;
}

async function dispatch(
  owner,
  op,
  arg,
  requestId,
  rpc,
  { platform = {}, env = process.env, wxRequest = wechatPay.request } = {},
) {
  if (
    op !== "brokerMatch" ||
    typeof owner !== "string" ||
    !owner.trim() ||
    !arg ||
    typeof arg !== "object" ||
    Array.isArray(arg) ||
    !uuid(arg.assistantId)
  ) {
    throw new PublicError("撮合参数无效。");
  }
  const action = arg.action;
  switch (action) {
    case "overview": {
      const data = await rpc(owner, op, { assistantId: arg.assistantId, action: "overview" });
      if (data?.approved && Array.isArray(data.listings) && Array.isArray(data.demands)) {
        data.suggestions = buildSuggestions(data.listings, data.demands, data.matches || []);
      }
      const subRes = await rpc(owner, "billing", {
        assistantId: arg.assistantId,
        action: "status",
      }).catch(() => ({ subscription: null }));
      data.subscription = subRes?.subscription || null;
      data.subscriptionFeeCents = wechatPay.subscriptionFeeCents(env);
      data.commissionRateBps = 10;
      data.feeCents = wechatPay.feeCents(env);
      data.payMode = wechatPay.isLiveEnabled(env)
        ? "wechat_jsapi"
        : wechatPay.isSandboxEnabled(env)
          ? "local_sandbox"
          : "unavailable";
      return data;
    }
    case "invite": {
      if (
        !uuid(arg.listingId) ||
        !version(arg.listingRevision) ||
        !uuid(arg.demandId) ||
        !version(arg.demandRevision)
      ) {
        throw new PublicError("请核对房源与买家需求信息。");
      }
      const overview = await rpc(owner, op, { assistantId: arg.assistantId, action: "overview" });
      const listing = (overview.listings || []).find(
        (l) => l.id === arg.listingId && l.revision === arg.listingRevision,
      );
      const demand = (overview.demands || []).find(
        (d) => d.demandId === arg.demandId && d.revision === arg.demandRevision,
      );
      const scored =
        listing && demand
          ? scoreCandidate(listing, demand)
          : {
              score: Number.isInteger(arg.score) ? arg.score : 75,
              reasons: Array.isArray(arg.reasons) ? arg.reasons.slice(0, 6).map(String) : [],
              agentNote: validateText(arg.agentNote, 240, false, "匹配说明"),
            };
      const brokerNote = validateText(arg.brokerNote, 300, false, "撮合介绍");
      return rpc(
        owner,
        op,
        {
          assistantId: arg.assistantId,
          action: "invite",
          listingId: arg.listingId,
          listingRevision: arg.listingRevision,
          demandId: arg.demandId,
          demandRevision: arg.demandRevision,
          score: scored?.score ?? 75,
          reasons: scored?.reasons ?? [],
          agentNote: scored?.agentNote ?? "",
          brokerNote,
          feeCents: wechatPay.feeCents(env),
        },
        requestId,
      );
    }
    case "decline": {
      if (!uuid(arg.matchId)) throw new PublicError("撮合单编号无效。");
      return rpc(
        owner,
        op,
        { assistantId: arg.assistantId, action: "decline", matchId: arg.matchId },
        requestId,
      );
    }
    case "payCheckout": {
      if (!uuid(arg.matchId)) throw new PublicError("撮合单编号无效。");
      if (arg.orderId !== undefined && !uuid(arg.orderId))
        throw new PublicError("支付订单编号无效。");
      return wechatPay.checkout({
        owner,
        assistantId: arg.assistantId,
        matchId: arg.matchId,
        orderId: arg.orderId,
        platform,
        rpc,
        env,
        wxRequest,
      });
    }
    case "payVerify": {
      if (!uuid(arg.orderId)) throw new PublicError("支付订单编号无效。");
      return wechatPay.verifyOrder({
        owner,
        orderId: arg.orderId,
        rpc,
        env,
        wxRequest,
        sandboxConfirm: arg.sandboxConfirm === true,
      });
    }
    case "groupState": {
      if (!uuid(arg.matchId)) throw new PublicError("三方群编号无效。");
      return rpc(owner, op, {
        assistantId: arg.assistantId,
        action: "groupState",
        matchId: arg.matchId,
      });
    }
    case "sendMessage": {
      if (!uuid(arg.matchId)) throw new PublicError("三方群编号无效。");
      const text = validateText(arg.text, 1000, true, "消息内容");
      return rpc(
        owner,
        op,
        { assistantId: arg.assistantId, action: "sendMessage", matchId: arg.matchId, text },
        requestId,
      );
    }
    case "createMeetup": {
      if (!uuid(arg.matchId)) throw new PublicError("三方群编号无效。");
      const combination = arg.combination || "all_three";
      if (!["all_three", "broker_buyer", "broker_seller", "buyer_seller"].includes(combination)) {
        throw new PublicError("请选择有效的见面组合。");
      }
      if (
        typeof arg.scheduledAt !== "string" ||
        !/(?:Z|[+-][0-9]{2}:[0-9]{2})$/.test(arg.scheduledAt) ||
        !Number.isFinite(Date.parse(arg.scheduledAt)) ||
        Date.parse(arg.scheduledAt) <= Date.now()
      ) {
        throw new PublicError("请选择未来的见面时间。");
      }
      const place = validateText(arg.place, 80, true, "见面地点");
      const address = validateText(arg.address, 160, false, "详细地址");
      const title = validateText(arg.title, 60, false, "见面主题");
      const note = validateText(arg.note, 240, false, "备注");
      const payload = {
        assistantId: arg.assistantId,
        action: "createMeetup",
        matchId: arg.matchId,
        combination,
        scheduledAt: arg.scheduledAt,
        place,
        address,
        title,
        note,
      };
      if (arg.latitude !== undefined && arg.latitude !== null && arg.latitude !== "") {
        const lat = Number(arg.latitude);
        const lng = Number(arg.longitude);
        if (
          !Number.isFinite(lat) ||
          !Number.isFinite(lng) ||
          Math.abs(lat) > 90 ||
          Math.abs(lng) > 180
        ) {
          throw new PublicError("地图坐标无效。");
        }
        payload.latitude = lat;
        payload.longitude = lng;
      }
      return rpc(owner, op, payload, requestId);
    }
    case "replyMeetup": {
      if (!uuid(arg.matchId) || !uuid(arg.meetupId)) throw new PublicError("见面确认单编号无效。");
      if (!["confirm", "counter", "decline", "cancel"].includes(arg.decision)) {
        throw new PublicError("请选择有效的见面回复。");
      }
      const payload = {
        assistantId: arg.assistantId,
        action: "replyMeetup",
        matchId: arg.matchId,
        meetupId: arg.meetupId,
        decision: arg.decision,
      };
      if (arg.revision !== undefined) {
        if (!version(arg.revision)) throw new PublicError("见面单版本无效。");
        payload.revision = arg.revision;
      }
      if (arg.decision === "counter") {
        if (
          typeof arg.scheduledAt !== "string" ||
          !/(?:Z|[+-][0-9]{2}:[0-9]{2})$/.test(arg.scheduledAt) ||
          !Number.isFinite(Date.parse(arg.scheduledAt)) ||
          Date.parse(arg.scheduledAt) <= Date.now()
        ) {
          throw new PublicError("请选择未来的改期时间。");
        }
        payload.scheduledAt = arg.scheduledAt;
        if (arg.place) payload.place = validateText(arg.place, 80, false, "见面地点");
        if (arg.address !== undefined)
          payload.address = validateText(arg.address, 160, false, "详细地址");
        if (arg.latitude !== undefined && arg.latitude !== null && arg.latitude !== "") {
          payload.latitude = Number(arg.latitude);
          payload.longitude = Number(arg.longitude);
        }
      }
      return rpc(owner, op, payload, requestId);
    }
    default:
      throw new PublicError("未知撮合操作。");
  }
}

module.exports = { scoreCandidate, buildSuggestions, dispatch };
