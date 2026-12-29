const HAN_DIGIT = {
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

function normalizeDistrict(value) {
  const s = String(value || "").trim();
  if (!s) return "";
  return s.replace(/(?:新区|自治区|自治州|市辖区|地区|市|区|县)$/u, "").trim() || s;
}

function normalizeRoomCount(value) {
  if (Number.isInteger(value) && value > 0 && value < 20) return value;
  const s = String(value || "").trim();
  if (!s) return null;
  const m = s.match(/([一二两三四五六七八九1-9])\s*[室房居]/u);
  if (!m) return null;
  return HAN_DIGIT[m[1]] ?? Number(m[1]);
}

function parsePositiveWan(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

// Parse budget ranges consistently across equivalent forms like
// "450万到500万", "450到500万", "450-500万", "最多470万", "500万以内".
function parseBudgetBounds(text) {
  const s = String(text || "").trim();
  if (!s || /不限|不设|随便|没限制/.test(s)) return { minWan: null, maxWan: null };
  const range = s.match(/(\d+(?:\.\d+)?)\s*万?\s*(?:到|至|-|~|～)\s*(\d+(?:\.\d+)?)\s*万?/u);
  if (range) {
    const a = Number(range[1]);
    const b = Number(range[2]);
    if (Number.isFinite(a) && Number.isFinite(b) && a > 0 && b > 0) {
      return { minWan: Math.min(a, b), maxWan: Math.max(a, b) };
    }
  }
  const upper = s.match(
    /(?:最多|不超过|不超|最高|封顶|上限)\s*(\d+(?:\.\d+)?)\s*万?|(?:^|[^\d])(\d+(?:\.\d+)?)\s*万?(?:以内|以下|封顶)/u,
  );
  if (upper) {
    const val = Number(upper[1] || upper[2]);
    if (Number.isFinite(val) && val > 0) return { minWan: null, maxWan: val };
  }
  const lower = s.match(
    /(?:至少|最低|不低于)\s*(\d+(?:\.\d+)?)\s*万?|(?:^|[^\d])(\d+(?:\.\d+)?)\s*万?(?:以上|起)/u,
  );
  if (lower) {
    const val = Number(lower[1] || lower[2]);
    if (Number.isFinite(val) && val > 0) return { minWan: val, maxWan: null };
  }
  const single = s.match(/(\d+(?:\.\d+)?)\s*万/u);
  if (single) {
    const val = Number(single[1]);
    if (Number.isFinite(val) && val > 0) return { minWan: null, maxWan: val };
  }
  return { minWan: null, maxWan: null };
}

function roundTenth(value) {
  return Math.round(value * 10) / 10;
}

// Compute median in integer yuan to avoid floating-point drift, then display in 0.1 wan.
function computeMedianWan(pricesWan) {
  const sortedYuan = pricesWan.map((p) => Math.round(p * 10000)).sort((a, b) => a - b);
  const len = sortedYuan.length;
  if (!len) return null;
  const mid = Math.floor(len / 2);
  const medianYuan = len % 2 === 1 ? sortedYuan[mid] : (sortedYuan[mid - 1] + sortedYuan[mid]) / 2;
  return roundTenth(medianYuan / 10000);
}

function dedupeListingRows(rows) {
  const seen = new Set();
  const out = [];
  for (const row of rows || []) {
    if (!row || typeof row !== "object") continue;
    const price = parsePositiveWan(row.price_wan ?? row.price);
    if (!price) continue;
    const key = [
      String(row.title || "").trim(),
      String(row.city || "").trim(),
      normalizeDistrict(row.area),
      normalizeRoomCount(row.rooms) ?? String(row.rooms || "").trim(),
      Math.round(price * 10000),
    ].join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      title: String(row.title || "").trim() || "在售挂牌",
      city: String(row.city || "").trim(),
      area: String(row.area || "").trim(),
      rooms: String(row.rooms || "").trim(),
      priceWan: price,
      brokerPosted: Boolean(row.brokerPosted),
    });
  }
  return out;
}

function normalizeCatalogRows(catalog) {
  const out = [];
  for (const row of catalog || []) {
    if (!row || typeof row !== "object") continue;
    const minWan = parsePositiveWan(row.price_min_wan);
    const maxWan = parsePositiveWan(row.price_max_wan);
    if (!minWan && !maxWan) continue;
    out.push({
      title: String(row.title || "").trim() || "参考项目",
      city: String(row.city || "").trim(),
      area: String(row.area || "").trim(),
      kind: row.kind === "new_home_product" ? "new_home" : "resale_ref",
      bedrooms: normalizeRoomCount(row.bedrooms),
      minWan,
      maxWan,
    });
  }
  return out;
}

// Single source of truth for seller and buyer comparable grouping.
// Never mixes catalog starting prices or other districts into same-cohort listing stats.
function buildComparableEvidence({
  target = {},
  list = [],
  catalog = [],
  excludedSelf = false,
  role = "seller",
  sourceUpdatedAt = null,
} = {}) {
  const askingWan = parsePositiveWan(target.askingWan ?? target.price_wan ?? target.price);
  const targetDistrict = normalizeDistrict(target.area);
  const targetRooms = normalizeRoomCount(target.rooms);

  const listings = dedupeListingRows(list);
  const catalogItems = normalizeCatalogRows(catalog);

  const sameCohort = [];
  const otherListings = [];
  for (const row of listings) {
    const rowDistrict = normalizeDistrict(row.area);
    const rowRooms = normalizeRoomCount(row.rooms);
    const districtMatch = Boolean(targetDistrict && rowDistrict && rowDistrict === targetDistrict);
    const roomsMatch = Boolean(targetRooms && rowRooms && rowRooms === targetRooms);
    if (districtMatch && roomsMatch) sameCohort.push(row);
    else otherListings.push(row);
  }

  const scopeLabel =
    targetDistrict && targetRooms
      ? `本次返回 · ${target.area || targetDistrict}${targetRooms}房挂牌`
      : target.city
        ? `本次返回 · ${target.city}同城挂牌`
        : "本次返回 · 同城挂牌";

  const missing = ["建筑面积", "楼层", "成交记录"];
  if (!targetDistrict) missing.unshift("所在行政区");
  if (!targetRooms) missing.unshift("室数");

  const base = {
    kind: role === "buyer" ? "buyer_reference" : "seller_reference",
    scope: scopeLabel,
    selection: "district_rooms_then_nearest_asking",
    askingWan,
    excludedSelf: Boolean(excludedSelf),
    matchedRows: sameCohort.length,
    sameCohort,
    otherListings,
    catalogItems,
    excluded: {
      otherListings: otherListings.length,
      catalog: catalogItems.length,
    },
    medianWan: null,
    deltaWan: null,
    deltaPct: null,
    missing,
    sourceUpdatedAt,
    summaryText: "",
  };

  if (!askingWan) {
    return {
      ...base,
      state: "missing_price",
      summaryText: "未确认公开挂牌价，暂不进行价格对比。",
    };
  }

  if (!listings.length && !catalogItems.length) {
    return {
      ...base,
      state: "empty",
      summaryText: `挂牌 ${askingWan} 万，本次暂无站内同城公开挂牌与参考目录。`,
    };
  }

  if (role === "buyer" && !excludedSelf) {
    const parts = [`本套公开挂牌 ${askingWan} 万`];
    if (sameCohort.length) {
      parts.push(`同区同室挂牌返回 ${sameCohort.length} 条（参考里可能含本套，暂不判断高低）`);
    } else if (otherListings.length) {
      parts.push(`暂无同区同室挂牌，另有其他区域/户型挂牌 ${otherListings.length} 条`);
    } else {
      parts.push("暂无同区同室公开挂牌");
    }
    if (catalogItems.length) {
      parts.push(`参考目录/新房起价 ${catalogItems.length} 条已单列，不参与挂牌统计`);
    }
    return {
      ...base,
      state: "self_unexcluded",
      summaryText: `${parts.join("；")}。`,
    };
  }

  if (sameCohort.length < 3) {
    const parts = [`本套公开挂牌 ${askingWan} 万`];
    if (sameCohort.length > 0) {
      const pricesText = sameCohort.map((r) => `${r.priceWan}万`).join("、");
      parts.push(
        `${scopeLabel}仅返回 ${sameCohort.length} 条（${pricesText}），不足 3 条门槛，暂不算中位数`,
      );
    } else {
      parts.push(`本次未返回同区同室公开挂牌，暂不算中位数`);
    }
    if (otherListings.length) parts.push(`其他挂牌 ${otherListings.length} 条已单列`);
    if (catalogItems.length)
      parts.push(`目录/起价 ${catalogItems.length} 条已单列，不参与挂牌统计`);
    return {
      ...base,
      state: "few_samples",
      summaryText: `${parts.join("；")}。`,
    };
  }

  const medianWan = computeMedianWan(sameCohort.map((r) => r.priceWan));
  const deltaWan = roundTenth(
    (Math.round(askingWan * 10000) - Math.round(medianWan * 10000)) / 10000,
  );
  const deltaPct = roundTenth((deltaWan / medianWan) * 100);
  const diffPhrase =
    deltaWan === 0
      ? "与本组中位数持平"
      : deltaWan > 0
        ? `高 ${deltaWan} 万（+${deltaPct}%）`
        : `低 ${Math.abs(deltaWan)} 万（${deltaPct}%）`;
  const sideNotes = [];
  if (otherListings.length) sideNotes.push(`异区/异室 ${otherListings.length} 条单列`);
  if (catalogItems.length) sideNotes.push(`目录起价 ${catalogItems.length} 条不参与计算`);

  return {
    ...base,
    state: "ready",
    medianWan,
    deltaWan,
    deltaPct,
    summaryText: `这 ${sameCohort.length} 条${scopeLabel.replace(/^本次返回 · /, "")}的中间价是 ${medianWan} 万，你的挂牌价${diffPhrase}（${sideNotes.length ? `${sideNotes.join("，")}；` : ""}面积与楼层尚未对齐，不代表成交估值或降价建议）。`,
  };
}

// Read-only what-if simulation for S5: never mutates listing or draft state.
function simulateAsking(evidence, simulatedWan) {
  const sim = parsePositiveWan(simulatedWan);
  if (!sim || !evidence || evidence.state !== "ready" || !evidence.medianWan) {
    return {
      ok: false,
      simulatedWan: sim,
      reason: "当前同口径挂牌样本不足 3 条，暂不支持位置试算。",
    };
  }
  const deltaWan = roundTenth(
    (Math.round(sim * 10000) - Math.round(evidence.medianWan * 10000)) / 10000,
  );
  const deltaPct = roundTenth((deltaWan / evidence.medianWan) * 100);
  const cohortPrices = [...evidence.sameCohort.map((r) => r.priceWan), sim].sort((a, b) => a - b);
  const rank = cohortPrices.indexOf(sim) + 1;
  return {
    ok: true,
    simulated: true,
    simulatedWan: sim,
    medianWan: evidence.medianWan,
    deltaWan,
    deltaPct,
    rank,
    total: cohortPrices.length,
    note: "仅本地试算预览，未修改挂牌或草稿，不预测成交天数。",
  };
}

// Up to 3 actionable pre-viewing checks derived strictly from missing facts / buyer focus.
function buildPreViewingChecklist({ gaps = [], commuteSource = "", listing = {} } = {}) {
  const items = [];
  if (commuteSource) {
    items.push(`实测从小区单元门步行到最近地铁站的时间（对照你的通勤关注：${commuteSource}）`);
  }
  for (const gap of gaps) {
    if (items.length >= 3) break;
    if (/产权证尚未核验/.test(gap)) {
      items.push("看房或签约前请卖家出示不动产权证原件与本人身份核对");
    } else if (/满五唯一/.test(gap)) {
      items.push("核对产证取得日期、是否满五唯一及税费承担方式");
    } else if (/抵押|交房/.test(gap)) {
      items.push("确认房屋是否有抵押/查封，以及腾房与户口迁出时间");
    } else if (/实拍图/.test(gap)) {
      items.push("现场检查室内采光、窗外遮挡及卧室关窗后的隔音情况");
    } else if (/物业|车位/.test(gap)) {
      items.push("向物业或卖家核实物业费标准与车位配比情况");
    }
  }
  if (items.length < 3 && listing?.title) {
    items.push("在主卧关窗静听 1 分钟，核实临街或楼上噪音与实际采光");
  }
  return items.slice(0, 3);
}

// Shared next-question selector for B1 (both quick-intake and model path).
// Never asks more than one question, never infers unstated preferences.
function chooseBuyerNextQuestion({
  fields = {},
  skippedBudget = false,
  candidatePrices = [],
} = {}) {
  if (!fields.city) return { field: "city", question: "你想先看哪个城市的房源？" };
  const validPrices = candidatePrices.map(parsePositiveWan).filter(Boolean);
  const spread = validPrices.length >= 2 ? Math.max(...validPrices) - Math.min(...validPrices) : 0;
  if (!fields.budget && !skippedBudget && (validPrices.length === 0 || spread >= 30)) {
    return {
      field: "budget",
      question: "总价最多考虑多少？（也可回复“预算不限”或先看结果）",
    };
  }
  if (!fields.rooms && !fields.size) {
    return { field: "rooms", question: "更倾向几房或大概多大面积？（可跳过）" };
  }
  if (!fields.area) {
    return { field: "area", question: "有优先考虑的区域或片区吗？（可跳过）" };
  }
  return null;
}

module.exports = {
  normalizeDistrict,
  normalizeRoomCount,
  parseBudgetBounds,
  computeMedianWan,
  dedupeListingRows,
  buildComparableEvidence,
  simulateAsking,
  buildPreViewingChecklist,
  chooseBuyerNextQuestion,
};
