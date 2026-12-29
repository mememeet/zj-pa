const { PublicError } = require("./business");
const { scoreCandidate } = require("./broker-match");
const {
  buildComparableEvidence,
  buildPreViewingChecklist,
  parseBudgetBounds,
} = require("./market-data/market-evidence");
const wechatPay = require("./wechat-pay");

const uuid = (v) =>
  typeof v === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(v);
const version = (v) => Number.isSafeInteger(v) && v > 0 && v < 2147483647;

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
  }) || { score: 0, reasons: ["当前条件不符或资料待核实"], agentNote: "" };

  const facts = String(listing.facts || "");
  const profile = listing.profile && typeof listing.profile === "object" ? listing.profile : {};
  const verified = [];
  const gaps = [];

  const deedVerified = Boolean(listing.deedVerified ?? listing.deed_verified);
  if (deedVerified) {
    verified.push("已补充不动产权证核验资料（交易签约前仍建议查验原件）");
  } else {
    gaps.push(
      "产权证尚未核验：双方正式沟通、线下约看或交易付款前，请务必要求对方出示并核验不动产权证原件与本人身份",
    );
  }
  if (listing.area) verified.push(`位于${listing.city || ""}${listing.area}`);
  if (listing.rooms) verified.push(`户型为${listing.rooms}`);
  if (listing.price) verified.push(`对外挂牌价 ${listing.price} 万元`);
  if (listing.photoCount > 0) verified.push(`已公开 ${listing.photoCount} 张实拍照片`);
  else gaps.push("暂未公开室内实拍图，建议直连后向卖家核实真实房况");
  if (listing.videoCount > 0) verified.push(`已公开 ${listing.videoCount} 段看房视频`);

  const building = profile.building || {};
  const floorplan = profile.floorplan || {};
  const traits = floorplan.overallTraits || {};
  const unit = profile.unit || {};
  const deco = unit.decorationAndSystems || {};
  const living = unit.livingConditionAndRisks || {};
  const community = profile.community || {};
  const tx = profile.transaction || {};
  const legal = tx.ownershipAndLegal || {};
  const metro = community.surroundingsAndLocation?.transitMetro || [];
  const pm = community.propertyManagementAndSecurity || {};
  const parking = community.parkingAndGarage || {};

  const orientationLabels = {
    south: "朝南",
    south_north: "南北通透",
    southeast: "东南",
    southwest: "西南",
    east_west: "东西通透",
  };
  const floorZoneLabels = {
    ground: "一楼/底层",
    low: "低楼层",
    middle: "中楼层",
    high: "高楼层",
    top: "顶楼",
  };
  const decoLabels = {
    rough: "毛坯",
    simple: "简装",
    refined: "精装",
    luxury: "豪装",
    needs_full_renovation: "老旧待重装",
  };
  const deedLabels = {
    over_5_years: "满五",
    over_2_years: "满二",
    under_2_years: "未满二",
  };
  const mortgageLabels = {
    none: "无抵押",
    has_mortgage_seller_clears: "有抵押（卖家自解押）",
    has_mortgage_needs_buyer_downpayment: "有抵押（需买家首付解押）",
  };
  const leaseLabels = {
    vacant: "空置随时交房",
    owner_occupied: "业主自住",
    leased_waiver_obtained: "已出租（已放弃优先购买权）",
    leased_active_contract: "带租约出售",
  };
  const schoolLabels = {
    unused: "学区名额未占用",
    used_available_after_date: "学区名额已占（后续可释放）",
    not_applicable: "无对口学区限制",
  };
  const hukouLabels = {
    none: "无户口",
    occupied_will_move_out_before_handover: "有户口（过户前迁出）",
    occupied_negotiable: "有户口（迁出时间可协商）",
  };

  if (traits.primaryOrientation || unit.floor?.floorZone || building.hasElevator !== undefined) {
    const bits = [
      traits.southNorthThrough
        ? "南北通透"
        : orientationLabels[traits.primaryOrientation] || traits.primaryOrientation,
      unit.floor?.floorZone
        ? `${floorZoneLabels[unit.floor.floorZone] || unit.floor.floorZone}${unit.floor.totalFloors ? `（共${unit.floor.totalFloors}层）` : ""}`
        : "",
      building.hasElevator === true ? "带电梯" : building.hasElevator === false ? "步梯" : "",
      building.elevatorToHouseholdRatio,
    ].filter(Boolean);
    if (bits.length) verified.push(`楼栋房况：${bits.join(" · ")}`);
  }
  if (deco.decorationLevel || living.sunlightAndObstruction || living.noiseAssessment) {
    const bits = [
      decoLabels[deco.decorationLevel] || deco.decorationLevel,
      deco.renovationYear ? `${deco.renovationYear}年翻新` : "",
      living.sunlightAndObstruction,
      living.noiseAssessment,
    ].filter(Boolean);
    if (bits.length) verified.push(`室内居住体验：${bits.join(" · ")}`);
  }

  const taxSummary = [
    deedLabels[legal.deedHoldingPeriod] || "",
    legal.isSoleFamilyHousing === true
      ? "唯一住房"
      : legal.isSoleFamilyHousing === false
        ? "非唯一住房"
        : "",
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
  if (Array.isArray(metro) && metro.length) {
    const m0 = metro[0];
    verified.push(
      `轨交档案：${[m0.name, m0.walkMinutes ? `步行约${m0.walkMinutes}分钟` : m0.distanceMeters ? `约${m0.distanceMeters}米` : ""].filter(Boolean).join("，")}`,
    );
  } else if (/地铁|号线|轨交/.test(facts)) {
    verified.push("房源说明包含轨交信息，建议实地测算步行时间");
  } else if (commuteSource) {
    gaps.push(`尚未说明到${commuteSource}的通勤路线，需确认步行至地铁站时间`);
  }

  if (legal.mortgageStatus || legal.leaseStatus) {
    verified.push(
      `产权与占有：${[
        mortgageLabels[legal.mortgageStatus] || legal.mortgageStatus,
        leaseLabels[legal.leaseStatus] || legal.leaseStatus,
        tx.transactionTermsAndShowing?.handoverTimeline,
      ]
        .filter(Boolean)
        .join(" · ")}`,
    );
  } else if (!/抵押|贷款|解押/.test(facts)) {
    gaps.push("产权是否有抵押/查封及预计腾房交房时间待核实");
  }

  if (pm.propertyFeeYuanPerSqmMonth || parking.parkingRatio || parking.evChargingPrewiredRatio) {
    verified.push(
      `物业车位：${[
        pm.managementCompany,
        pm.propertyFeeYuanPerSqmMonth ? `物业费 ${pm.propertyFeeYuanPerSqmMonth}元/㎡·月` : "",
        parking.parkingRatio ? `车位比 ${parking.parkingRatio}` : "",
        parking.evChargingPrewiredRatio ? `充电桩 ${parking.evChargingPrewiredRatio}` : "",
      ]
        .filter(Boolean)
        .join(" · ")}`,
    );
  } else if (!/物业|车位/.test(facts)) {
    gaps.push("物业费标准、车位配比与费用待确认");
  }

  if (legal.schoolQuotaStatus || legal.hukouStatus) {
    verified.push(
      `户口学位：${[
        hukouLabels[legal.hukouStatus] || legal.hukouStatus,
        schoolLabels[legal.schoolQuotaStatus] || legal.schoolQuotaStatus,
      ]
        .filter(Boolean)
        .join(" · ")}`,
    );
  }
  if (Array.isArray(tx.verifiedQaHistory) && tx.verifiedQaHistory.length) {
    verified.push(`已沉淀 ${tx.verifiedQaHistory.length} 条卖家本人核实答复`);
  }

  const priceEvidence = buildComparableEvidence({
    target: {
      city: listing.city,
      area: listing.area,
      rooms: listing.rooms,
      askingWan: listing.price,
    },
    list: comparables.list || [],
    catalog: comparables.catalog || [],
    excludedSelf: Boolean(comparables.excludedSelf),
    role: "buyer",
    sourceUpdatedAt: comparables.sourceUpdatedAt || null,
  });
  const priceAssessment = priceEvidence.summaryText;

  const budgetBounds = parseBudgetBounds(demandSummary.budget);
  const budgetPrivateHint =
    budgetBounds.maxWan && listing.price > budgetBounds.maxWan
      ? `私人提示（仅自己可见）：该房源挂牌 ${listing.price} 万，高于你已存预算上限 ${budgetBounds.maxWan} 万。`
      : "";
  const commuteNote = commuteSource
    ? `结合你的通勤要求（${commuteSource}），建议确认小区门口到地铁站的真实步行耗时。`
    : "";

  // Never include private budget, range bounds, commute address or family details
  // in the default outbound seller question draft.
  const publicChecks = [];
  if (gaps.some((g) => /满五唯一/.test(g))) publicChecks.push("是否满五唯一");
  if (gaps.some((g) => /抵押|交房/.test(g))) publicChecks.push("产权是否无抵押及交房时间");
  const checkPhrase = publicChecks.length ? publicChecks.join("、") : "房屋当前居住与税费情况";
  const suggestedQuestion = `你好，我对「${listing.title}」比较感兴趣，想核实一下${checkPhrase}，以及周末是否方便看房？`;

  const preViewingChecklist = buildPreViewingChecklist({
    gaps,
    commuteSource,
    listing,
  });

  return {
    score: scored.score,
    deedVerified,
    criteriaScope: "按已保存需求核查（不含本次聊天临时筛选；匹配度不代表价格优势）",
    safetyReminder: deedVerified
      ? "对方已提交产权核验资料，进入线下约看或签约前仍请核对原件与查封抵押状态。"
      : "安全提醒：该房源暂未核验产权证。双方匹配开聊前需完成实名认证；进入看房或交易前，请先确认对方出示不动产权证原件并核验权属。",
    conclusion:
      scored.score >= 80
        ? "与已保存硬条件较贴合，可核对价格分组与待核项后再决定是否联系卖家。"
        : scored.score >= 60
          ? "整体条件较贴合，存在部分待核实项，建议先向卖家核清关键细节再决定。"
          : "与当前已保存条件有一定偏差，可作为备选了解。",
    matchPoints: scored.reasons,
    verified,
    gaps,
    priceAssessment,
    priceEvidence,
    budgetPrivateHint,
    preViewingChecklist,
    commuteNote,
    suggestedQuestion,
    privacyNotice:
      "本核查仅基于房源公开资料、同城公开挂牌分组及你的已保存需求；默认对外提问不含私人预算、通勤地址或私聊。",
  };
}

// Seller's own Agent evaluates a buyer strictly from their PUBLIC demand summary & question.
// Never reads private chat, private notes, or transaction history.
function inspectBuyerForSeller({ demandSummary = {}, listing, question = "" }) {
  const scored = (demandSummary.city &&
    scoreCandidate(listing, {
      city: demandSummary.city,
      summary: demandSummary,
    })) || { score: 0, reasons: ["公开条件不足或不符，请先核对"], agentNote: "" };

  const budgetWan = parseBudgetBounds(demandSummary.budget).maxWan;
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
    "若确认对方条件合适，可先接受意向，再分别确认个人方案，后续在直聊中约定线下看房。",
  ];

  return {
    score: scored.score,
    recommendation:
      scored.score >= 75
        ? "高匹配意向买家，建议同意直连并约定看房。"
        : scored.score >= 55
          ? "中度匹配买家，有一定预算或片区弹性，可沟通确认诚意。"
          : "条件不符或资料待核实，请先核对。",
    matchPoints: scored.reasons,
    budgetFit,
    focusPoints,
    replyTips,
    privacyNotice: "本评估仅依据买家公开的购房需求摘要与本次提问，未查阅任何私人聊天或交易记录。",
  };
}

function classifyDirectListings(listings = [], demandSummary = {}) {
  if (demandSummary?.kind === "新房") {
    return { exact: [], relaxed: [], relaxAdvice: [] };
  }
  const exact = [],
    relaxed = [];
  for (const item of listings) {
    const match = scoreCandidate(item, {
      city: demandSummary.city || item.city,
      summary: demandSummary,
    });
    if (!match) continue;
    const group = match.changes.length ? relaxed : exact;
    group.push({ ...item, score: match.score, reasons: match.reasons, relaxHints: match.changes });
  }
  exact.sort((a, b) => b.score - a.score);
  relaxed.sort((a, b) => b.score - a.score);
  return {
    exact,
    relaxed,
    relaxAdvice: exact.length
      ? []
      : [
          relaxed.length
            ? "以下房源只有一项相近条件，请核对差异。"
            : "暂未找到符合条件的房源，可以调整条件再找。",
        ],
  };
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
        if (data.demandSummary?.kind === "新房") {
          data.directListings = [];
          data.exactListings = [];
          data.relaxedListings = [];
          data.relaxAdvice = [];
        } else {
          const classified = classifyDirectListings(
            data.directListings || [],
            data.demandSummary || {},
          );
          data.exactListings = classified.exact;
          data.relaxedListings = classified.relaxed;
          data.relaxAdvice = classified.relaxAdvice;
        }
      } else if (data.role === "seller") {
        const primaryListing = (data.myListings || [])[0];
        data.buyerLeads = (data.buyerLeads || [])
          .filter((lead) => lead.summary?.kind !== "新房")
          .map((lead) => {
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
    case "skipCandidate": {
      // Never accept a browser-supplied match score, rank, or eligibility flag.
      const data = await rpc(owner, op, { assistantId: arg.assistantId, action: "overview" });
      const { exact } = classifyDirectListings(data.directListings, data.demandSummary);
      const target = exact.find(
        (x) => x.id === arg.listingId && x.revision === arg.listingRevision,
      );
      if (
        data.role !== "buyer" ||
        !target ||
        !target.area ||
        !target.rooms ||
        !(target.price > 0) ||
        !target.title ||
        !target.facts?.trim() ||
        data.demandId !== arg.demandId ||
        data.demandRevision !== arg.demandRevision
      )
        throw new PublicError("这条推荐已更新或资料待核实，请重新查看。");
      return rpc(
        owner,
        op,
        {
          assistantId: arg.assistantId,
          action: "skipCandidate",
          demandId: data.demandId,
          demandRevision: data.demandRevision,
          listingId: target.id,
          listingRevision: target.revision,
        },
        requestId,
      );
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
    case "viewingFeedback": {
      if (
        !uuid(arg.connectId) ||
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
          connectId: arg.connectId,
          meetupId: arg.meetupId,
          revision: arg.revision,
          choice: arg.choice,
          confirmed: arg.confirmed === true,
        },
        requestId,
      );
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
