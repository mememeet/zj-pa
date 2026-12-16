const { PublicError } = require("./business");
const { scoreCandidate } = require("./broker-match");
const wechatPay = require("./wechat-pay");

const uuid = (v) =>
  typeof v === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(v);
const version = (v) => Number.isSafeInteger(v) && v > 0 && v < 2147483647;

function parseWan(text) {
  const s = String(text || "");
  const m = s.match(/(\d+(?:\.\d+)?)\s*万/);
  return m ? Number(m[1]) : null;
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

// Buyer's own Agent inspects a published listing (replacing traditional broker due diligence)
// strictly using public listing facts, same-city comparables, and the buyer's own saved criteria.
function inspectListingForBuyer({
  listing,
  demandSummary = {},
  buyerPrivate = {},
  comparables = {},
}) {
  const scored = scoreCandidate(listing, {
    city: demandSummary.city || listing.city,
    summary: demandSummary,
  }) || { score: 65, reasons: [], agentNote: "" };

  const facts = String(listing.facts || "");
  const profile = listing.profile && typeof listing.profile === "object" ? listing.profile : {};
  const verified = [];
  const gaps = [];

  if (listing.area) verified.push(`位于${listing.city || ""}${listing.area}`);
  if (listing.rooms) verified.push(`户型为${listing.rooms}`);
  if (listing.price) verified.push(`对外挂牌价 ${listing.price} 万元`);
  if (listing.photoCount > 0) verified.push(`已公开 ${listing.photoCount} 张实拍照片`);
  else gaps.push("暂未公开室内实拍图，建议直连后向卖家核实真实房况");
  if (listing.videoCount > 0) verified.push(`已公开 ${listing.videoCount} 段看房视频`);

  const building = profile.building || {};
  const interior = profile.interior || {};
  const community = profile.community || {};
  const tx = profile.transaction || {};
  const loc = profile.location || {};

  if (building.orientation || building.floorTier || building.elevator !== undefined) {
    const bits = [
      building.orientation,
      building.floorTier
        ? `${building.floorTier}${building.totalFloors ? `（共${building.totalFloors}层）` : ""}`
        : "",
      building.elevator === true ? "带电梯" : building.elevator === false ? "步梯" : "",
      building.elevatorRatio,
    ].filter(Boolean);
    if (bits.length) verified.push(`楼栋房况：${bits.join(" · ")}`);
  }
  if (interior.decorationLevel || interior.sunlightNote || interior.noiseNote) {
    const bits = [
      interior.decorationLevel,
      interior.renovationYear ? `${interior.renovationYear}年翻新` : "",
      interior.sunlightNote,
      interior.noiseNote,
    ].filter(Boolean);
    if (bits.length) verified.push(`室内居住体验：${bits.join(" · ")}`);
  }

  const taxSummary = [
    tx.ownershipYears,
    tx.isSoleResidence === true ? "唯一住房" : tx.isSoleResidence === false ? "非唯一住房" : "",
  ]
    .filter(Boolean)
    .join("");
  if (taxSummary) {
    verified.push(`产证税费档案已登记：${taxSummary}（签前仍需核验产证原件）`);
  } else if (/满五|满二|唯一/.test(facts)) {
    verified.push("房源说明已提及税费/年限特征，签前仍需核验产证日期");
  } else {
    gaps.push("是否满五唯一及税费承担方式尚未写明");
  }

  const commuteSource = [
    buyerPrivate?.fields?.workArea,
    buyerPrivate?.fields?.commuteTime,
    demandSummary.commute,
  ]
    .filter(Boolean)
    .join(" · ");
  if (loc.nearestMetro || loc.metroWalkMinutes) {
    verified.push(
      `轨交档案：${[loc.nearestMetro, loc.metroWalkMinutes ? `步行约${loc.metroWalkMinutes}分钟` : ""].filter(Boolean).join("，")}`,
    );
  } else if (/地铁|号线|轨交/.test(facts)) {
    verified.push("房源说明包含轨交信息，建议实地测算步行时间");
  } else if (commuteSource) {
    gaps.push(`尚未说明到${commuteSource}的通勤路线，需确认步行至地铁站时间`);
  }

  if (tx.mortgageStatus || tx.occupancyStatus) {
    verified.push(
      `产权与占有：${[tx.mortgageStatus, tx.occupancyStatus, tx.handoverNote].filter(Boolean).join(" · ")}`,
    );
  } else if (!/抵押|贷款|解押/.test(facts)) {
    gaps.push("产权是否有抵押/查封及预计腾房交房时间待核实");
  }

  if (community.propertyFee || community.parkingRatio || community.evCharging) {
    verified.push(
      `物业车位：${[
        community.propertyCompany,
        community.propertyFee ? `物业费 ${community.propertyFee}` : "",
        community.parkingRatio ? `车位 ${community.parkingRatio}` : "",
        community.evCharging ? `充电桩：${community.evCharging}` : "",
      ]
        .filter(Boolean)
        .join(" · ")}`,
    );
  } else if (!/物业|车位/.test(facts)) {
    gaps.push("物业费标准、车位配比与费用待确认");
  }

  if (tx.schoolSeatStatus || tx.hukouStatus) {
    verified.push(`户口学位：${[tx.hukouStatus, tx.schoolSeatStatus].filter(Boolean).join(" · ")}`);
  }
  if (Array.isArray(profile.verifiedQaHistory) && profile.verifiedQaHistory.length) {
    verified.push(`已沉淀 ${profile.verifiedQaHistory.length} 条卖家本人核实答复`);
  }

  const peerPrices = (comparables.list || [])
    .map((x) => Number(x.price_wan))
    .filter((n) => Number.isFinite(n) && n > 0);
  const catalogPrices = (comparables.catalog || [])
    .map((x) => Number(x.price_min_wan))
    .filter((n) => Number.isFinite(n) && n > 0);
  const allRefs = [...peerPrices, ...catalogPrices];
  let priceAssessment = `挂牌 ${listing.price} 万，暂无足够同城同类挂牌样本对比，建议实地看房议价。`;
  if (allRefs.length) {
    const avg = Math.round(allRefs.reduce((a, b) => a + b, 0) / allRefs.length);
    const diff = listing.price - avg;
    priceAssessment =
      diff <= 0
        ? `挂牌 ${listing.price} 万，低于或持平同城同类参考均价（约 ${avg} 万），性价比具备优势。`
        : `挂牌 ${listing.price} 万，略高于同城同类参考均价（约 ${avg} 万），建议结合装修和满五情况谈价。`;
  }

  const budgetWan = parseWan(demandSummary.budget);
  const commuteNote = commuteSource
    ? `结合你的通勤要求（${commuteSource}），建议确认小区门口到地铁站的真实步行耗时。`
    : "";

  const suggestedQuestion = [
    `你好，我对「${listing.title}」很感兴趣`,
    budgetWan && listing.price > budgetWan
      ? `，我的预算在${demandSummary.budget}，想了解价格是否还有协商空间`
      : "",
    `，请问是否满五唯一、产权无抵押，以及周末方便看房吗？`,
  ].join("");

  return {
    score: scored.score,
    conclusion:
      scored.score >= 80
        ? "核心条件高度吻合，值得直接联系卖家核实细节并约看。"
        : scored.score >= 60
          ? "整体条件较贴合，存在部分待核实或可议价空间，建议先问清关键项再决定。"
          : "与当前严苛条件有一定偏差，可作为放宽条件后的备选了解。",
    matchPoints: scored.reasons,
    verified,
    gaps,
    priceAssessment,
    commuteNote,
    suggestedQuestion,
    privacyNotice: "本核查仅基于房源公开资料、同城公开参考价及你自己的找房条件，不含未公开隐私。",
  };
}

// Seller's own Agent evaluates a buyer strictly from their PUBLIC demand summary & question.
// Never reads private chat, private notes, or transaction history.
function inspectBuyerForSeller({ demandSummary = {}, listing, question = "" }) {
  const scored = scoreCandidate(listing, {
    city: demandSummary.city || listing.city,
    summary: demandSummary,
  }) || { score: 65, reasons: [], agentNote: "" };

  const budgetWan = parseWan(demandSummary.budget);
  let budgetFit = "买家暂未标注明确预算上限，建议直连后核实首付与贷款准备情况。";
  if (budgetWan && listing.price) {
    const gap = listing.price - budgetWan;
    if (gap <= 0) {
      budgetFit = `买家公开预算（${demandSummary.budget}）完全覆盖你的 ${listing.price} 万挂牌价，成交意愿度高。`;
    } else if (gap / listing.price <= 0.12) {
      budgetFit = `买家公开预算（${demandSummary.budget}）距你的 ${listing.price} 万挂牌价相差约 ${gap} 万，处于常见可谈价区间。`;
    } else {
      budgetFit = `买家公开预算（${demandSummary.budget}）与你的 ${listing.price} 万挂牌价差距较大（差约 ${gap} 万），建议评估是否接受议价。`;
    }
  }

  const focusPoints = [];
  if (/满五|满二|税/.test(question)) focusPoints.push("关注产证年限与税费成本");
  if (/抵押|产证|贷款/.test(question)) focusPoints.push("关注产权清晰度与交易安全");
  if (/价格|协商|优惠|空间/.test(question)) focusPoints.push("有明确议价预期，可提前守好心理底价");
  if (/看房|周末|时间/.test(question)) focusPoints.push("有近期实地看房意向");
  if (!focusPoints.length && question) focusPoints.push(`买家提问重点：${question.slice(0, 60)}`);

  const replyTips = [
    "回复公开房况与可看房时段，勿在沟通中提前泄露底价或个人证件信息。",
    "若确认对方条件合适，可点击同意并通过微信支付开通直聊，后续在直聊中约定线下看房。",
  ];

  return {
    score: scored.score,
    recommendation:
      scored.score >= 75
        ? "高匹配意向买家，建议同意直连并约定看房。"
        : scored.score >= 55
          ? "中度匹配买家，有一定预算或片区弹性，可沟通确认诚意。"
          : "条件偏差较大，可根据近期看房热度决定是否婉拒。",
    matchPoints: scored.reasons,
    budgetFit,
    focusPoints,
    replyTips,
    privacyNotice: "本评估仅依据买家公开的购房需求摘要与本次提问，未查阅任何私人聊天或交易记录。",
  };
}

// Compute strict vs relaxed listing recommendations so buyers hitting 0 exact matches
// get clear relaxation options (budget +15% or citywide district) and relevant listings.
function classifyDirectListings(listings = [], demandSummary = {}) {
  const exact = [];
  const relaxed = [];
  const budgetWan = parseWan(demandSummary.budget);
  const wantArea = String(demandSummary.area || "")
    .trim()
    .replace(/区$/, "");

  for (const item of listings) {
    const scored = scoreCandidate(item, {
      city: demandSummary.city || item.city,
      summary: demandSummary,
    });
    if (!scored) continue;
    const itemArea = String(item.area || "")
      .trim()
      .replace(/区$/, "");
    const areaOk = !wantArea || itemArea.includes(wantArea) || wantArea.includes(itemArea);
    const budgetOk = !budgetWan || Number(item.price) <= budgetWan;
    const enriched = {
      ...item,
      score: scored.score,
      reasons: scored.reasons,
      relaxHints: [
        !areaOk ? `扩大片区至${item.area || item.city}` : "",
        !budgetOk && budgetWan ? `预算放宽至 ${item.price} 万（可谈价）` : "",
      ].filter(Boolean),
    };
    if (areaOk && budgetOk) exact.push(enriched);
    else relaxed.push(enriched);
  }
  exact.sort((a, b) => b.score - a.score);
  relaxed.sort((a, b) => b.score - a.score);

  const relaxAdvice = [];
  if (!exact.length && relaxed.length) {
    if (budgetWan) {
      relaxAdvice.push(
        `预算适当放宽 10%–15%（如至 ${Math.round(budgetWan * 1.15)} 万）可覆盖更多可谈价房源`,
      );
    }
    if (wantArea) {
      relaxAdvice.push(`扩大至${demandSummary.city || "同城"}周边通勤可达板块`);
    }
  }
  return { exact, relaxed, relaxAdvice };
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
    op !== "directConnect" ||
    typeof owner !== "string" ||
    !owner.trim() ||
    !arg ||
    typeof arg !== "object" ||
    Array.isArray(arg) ||
    !uuid(arg.assistantId)
  ) {
    throw new PublicError("直连参数无效。");
  }

  switch (arg.action) {
    case "overview": {
      const data = await rpc(owner, op, { assistantId: arg.assistantId, action: "overview" });
      if (data.role === "buyer") {
        const classified = classifyDirectListings(
          data.directListings || [],
          data.demandSummary || {},
        );
        data.exactListings = classified.exact;
        data.relaxedListings = classified.relaxed;
        data.relaxAdvice = classified.relaxAdvice;
      } else if (data.role === "seller") {
        const primaryListing = (data.myListings || [])[0];
        data.buyerLeads = (data.buyerLeads || []).map((lead) => {
          const evaluation = primaryListing
            ? inspectBuyerForSeller({ demandSummary: lead.summary, listing: primaryListing })
            : null;
          return { ...lead, evaluation };
        });
        data.connects = (data.connects || []).map((c) => ({
          ...c,
          buyerEvaluation: inspectBuyerForSeller({
            demandSummary: c.demand?.summary,
            listing: c.listing,
            question: c.question,
          }),
        }));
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
    case "toggleSellerShare": {
      if (typeof arg.sellerVisible !== "boolean") throw new PublicError("请确认共享开关状态。");
      return rpc(
        owner,
        op,
        {
          assistantId: arg.assistantId,
          action: "toggleSellerShare",
          sellerVisible: arg.sellerVisible,
        },
        requestId,
      );
    }
    case "inspectListing": {
      if (!uuid(arg.listingId)) throw new PublicError("房源编号无效。");
      const raw = await rpc(owner, op, {
        assistantId: arg.assistantId,
        action: "inspectListingData",
        listingId: arg.listingId,
      });
      return {
        listing: raw.listing,
        report: inspectListingForBuyer(raw),
      };
    }
    case "requestFromBuyer": {
      if (!uuid(arg.listingId) || !version(arg.listingRevision)) {
        throw new PublicError("房源信息无效，请重新查看。");
      }
      const question = validateText(arg.question, 500, true, "直连说明或核实问题");
      return rpc(
        owner,
        op,
        {
          assistantId: arg.assistantId,
          action: "requestFromBuyer",
          listingId: arg.listingId,
          listingRevision: arg.listingRevision,
          question,
          feeCents: wechatPay.feeCents(env),
        },
        requestId,
      );
    }
    case "pitchFromSeller": {
      if (
        !uuid(arg.listingId) ||
        !version(arg.listingRevision) ||
        !uuid(arg.demandId) ||
        !version(arg.demandRevision)
      ) {
        throw new PublicError("请核对房源与买家需求信息。");
      }
      const pitch = validateText(arg.pitch, 400, true, "房源介绍");
      return rpc(
        owner,
        op,
        {
          assistantId: arg.assistantId,
          action: "pitchFromSeller",
          listingId: arg.listingId,
          listingRevision: arg.listingRevision,
          demandId: arg.demandId,
          demandRevision: arg.demandRevision,
          pitch,
          feeCents: wechatPay.feeCents(env),
        },
        requestId,
      );
    }
    case "decline": {
      if (!uuid(arg.connectId)) throw new PublicError("直连编号无效。");
      return rpc(
        owner,
        op,
        { assistantId: arg.assistantId, action: "decline", connectId: arg.connectId },
        requestId,
      );
    }
    case "payCheckout": {
      if (!uuid(arg.connectId)) throw new PublicError("直连编号无效。");
      if (arg.orderId !== undefined && !uuid(arg.orderId)) throw new PublicError("订单编号无效。");
      return wechatPay.checkoutDirect({
        owner,
        assistantId: arg.assistantId,
        connectId: arg.connectId,
        orderId: arg.orderId,
        platform,
        rpc,
        env,
        wxRequest,
      });
    }
    case "payVerify": {
      if (!uuid(arg.orderId)) throw new PublicError("订单编号无效。");
      return wechatPay.verifyDirectOrder({
        owner,
        orderId: arg.orderId,
        rpc,
        env,
        wxRequest,
        sandboxConfirm: arg.sandboxConfirm === true,
      });
    }
    case "chatState": {
      if (!uuid(arg.connectId)) throw new PublicError("直聊编号无效。");
      return rpc(owner, op, {
        assistantId: arg.assistantId,
        action: "chatState",
        connectId: arg.connectId,
      });
    }
    case "sendMessage": {
      if (!uuid(arg.connectId)) throw new PublicError("直聊编号无效。");
      const text = validateText(arg.text, 1000, true, "消息内容");
      return rpc(
        owner,
        op,
        { assistantId: arg.assistantId, action: "sendMessage", connectId: arg.connectId, text },
        requestId,
      );
    }
    case "createMeetup": {
      if (!uuid(arg.connectId)) throw new PublicError("直聊编号无效。");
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
        connectId: arg.connectId,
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
      if (!uuid(arg.connectId) || !uuid(arg.meetupId))
        throw new PublicError("见面确认单编号无效。");
      if (!["confirm", "counter", "decline", "cancel"].includes(arg.decision)) {
        throw new PublicError("请选择有效的见面回复。");
      }
      const payload = {
        assistantId: arg.assistantId,
        action: "replyMeetup",
        connectId: arg.connectId,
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
      throw new PublicError("未知直连操作。");
  }
}

module.exports = {
  inspectListingForBuyer,
  inspectBuyerForSeller,
  classifyDirectListings,
  dispatch,
};
