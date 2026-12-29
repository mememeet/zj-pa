const { PublicError } = require("./business");
const wechatPay = require("./wechat-pay");
const { criteria, recommendationRules } = require("./buyer-search");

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
    .replace(/(?<!新)区$/, "");

function parseBedrooms(text) {
  const s = String(text || "");
  const m = s.match(/([一二两三四五六七八九\d])\s*(?:房|室|居)/);
  if (!m) return null;
  const map = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  return map[m[1]] ?? Number(m[1]);
}

function parseSqm(text) {
  const m = String(text || "").match(/(\d+(?:\.\d+)?)\s*(?:平|㎡|m2|平米|平方米)/i);
  return m ? Number(m[1]) : null;
}

function listingArea(listing) {
  return (
    Number(listing.profile?.unit?.grossAreaSqm) ||
    parseSqm(listing.facts) ||
    parseSqm(listing.title)
  );
}

// An explicit ceiling, minimum, district or list of allowed layouts is binding
// across broker invitations and direct suggestions. Missing hard facts are not leads.
function scoreCandidate(listing, demand) {
  const city = cleanCity(listing.city);
  const summary = demand.summary || {};
  if (summary.kind === "新房") return null;
  if (!city || city !== cleanCity(demand.city || summary.city)) return null;
  const q = { ...criteria(summary), ...recommendationRules(summary) };
  const reasons = [];
  let score = 0;
  const changes = [];
  const area = cleanArea(listing.area);
  if (q.district) {
    const allowed = summary.area
      .split(/[，,、]/)
      .map((name) => cleanArea(name.replace(/附近$/, "")))
      .filter(Boolean);
    if (!area || !allowed.some((district) => area.startsWith(district))) return null;
    score += 30;
    reasons.push("位于" + area);
  } else score += 18;

  const price = Number(listing.price);
  if (q.min_price_wan || q.max_price_wan || q.target_price_wan) {
    if (!Number.isFinite(price) || price <= 0 || price < q.min_price_wan || price > q.max_price_wan)
      return null;
    if (q.target_price_wan && price !== q.target_price_wan) {
      if (Math.abs(price - q.target_price_wan) > Math.min(100, q.target_price_wan * 0.2))
        return null;
      changes.push("挂牌" + price + "万，目标" + q.target_price_wan + "万");
    } else reasons.push("挂牌" + price + "万，在预算内");
    score += 30;
  } else score += 18;

  const rooms = parseBedrooms(listing.rooms);
  if (q.bedrooms || q.room_options) {
    if (!rooms || (q.room_options && !q.room_options.includes(rooms))) return null;
    if (q.bedrooms && rooms !== q.bedrooms && !(q.min_rooms && rooms > q.bedrooms)) {
      if (q.fixed_rooms || rooms !== q.bedrooms + 1) return null;
      changes.push(rooms + "房，比需求多1间");
    } else reasons.push("户型符合（" + listing.rooms + "）");
    score += 25;
  } else score += 15;

  const size = listingArea(listing);
  if (q.min_area_sqm || q.max_area_sqm || q.target_area_sqm) {
    if (!size || size < q.min_area_sqm || size > q.max_area_sqm) return null;
    if (q.approx_area && size !== q.target_area_sqm) {
      if (Math.abs(size - q.target_area_sqm) > q.target_area_sqm * 0.2) return null;
      changes.push("面积" + size + "㎡，目标" + q.target_area_sqm + "㎡");
    } else reasons.push("面积" + size + "㎡");
    score += 12;
  } else score += 8;
  if (changes.length > 1) return null;
  for (const mode of ["metro", "bus"]) {
    const limit = q[mode + "_max_m"];
    if (limit == null) continue;
    const metres = listing.attributes?.[mode + "_distance_m"];
    if (metres == null || !Number.isFinite(Number(metres)) || Number(metres) > limit) return null;
  }
  reasons.push(...changes);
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

  const agentNote = changes.length
    ? "请先确认这项差异是否可以接受。"
    : "请核对房源近况和双方意向。";
  return { score: score - changes.length * 8, reasons, agentNote, changes };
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
    case "leadDecision": {
      const { assistantId, choice, leadId, version: revision } = arg;
      if (
        !uuid(leadId) ||
        !version(revision) ||
        !["dismiss", "recommend", "decline", "allow", "introduce"].includes(choice)
      )
        throw new PublicError("请核对匹配和意向。");
      return rpc(owner, op, { assistantId, action, choice, leadId, version: revision }, requestId);
    }
    case "overview": {
      const data = await rpc(owner, op, { assistantId: arg.assistantId, action: "overview" });
      if (data?.approved && Array.isArray(data.listings) && Array.isArray(data.demands)) {
        data.suggestions = buildSuggestions(data.listings, data.demands, data.matches || []);
        if (
          !data.suggestions.length &&
          data.listings.length &&
          data.demands.length &&
          !data.matches?.some((m) => m.status !== "closed")
        ) {
          const areaRequired = data.demands.some((d) => {
            const q = criteria(d.summary || {});
            return q.min_area_sqm || q.max_area_sqm || q.target_area_sqm;
          });
          data.matchNotice =
            areaRequired && data.listings.some((l) => !listingArea(l))
              ? "有买家要求面积，但部分房源的公开摘要缺少面积，暂时无法核对。请先核实挂牌资料。"
              : "目前没有符合双方条件的组合，请核对区域、预算和户型。";
        }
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
      if (
        !overview.approved ||
        !listing ||
        !demand ||
        (arg.consentVersion !== undefined && arg.consentVersion !== listing.consentVersion) ||
        (arg.handoffId !== undefined && arg.handoffId !== demand.handoffId)
      )
        throw new PublicError("房源或需求的推荐授权已变化，请重新查看。");
      const scored = scoreCandidate(listing, demand);
      if (!scored) throw new PublicError("房源或需求已变化，请重新匹配。");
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
          consentVersion: listing.consentVersion,
          handoffId: demand.handoffId,
          score: scored.score,
          reasons: scored.reasons,
          agentNote: scored.agentNote,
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
    case "viewingFeedback": {
      if (
        !uuid(arg.matchId) ||
        !uuid(arg.meetupId) ||
        !version(arg.revision) ||
        !["discuss", "skip", "pause", "report", "finish", "resume"].includes(arg.choice) ||
        (arg.choice === "finish" && arg.confirmed !== true)
      )
        throw new PublicError("请确认本次看房进展。");
      return rpc(
        owner,
        op,
        {
          assistantId: arg.assistantId,
          action: "viewingFeedback",
          matchId: arg.matchId,
          meetupId: arg.meetupId,
          revision: arg.revision,
          choice: arg.choice,
          confirmed: arg.confirmed === true,
        },
        requestId,
      );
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
