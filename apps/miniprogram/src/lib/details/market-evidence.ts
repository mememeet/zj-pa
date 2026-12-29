import type { BuyerCard } from "../buyer-details";
import { buyerView } from "../buyer-details";
import type { SellerComparison } from "../seller-home";

const HAN_DIGIT: Record<string, number> = {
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

export interface ComparableTargetMeta {
  title?: string;
  city?: string;
  area?: string;
  rooms?: string;
  askingWan?: number;
}

export interface SellerPriceAnalysis {
  state: "ready" | "few_samples" | "empty" | "missing_price";
  scope: string;
  askingWan: number | null;
  sameCohort: Array<{ title: string; area: string; rooms: string; priceWan: number }>;
  otherListings: Array<{ title: string; area: string; rooms: string; priceWan: number }>;
  catalogItems: Array<{ title: string; area: string; kind: string; minWan: number }>;
  medianWan: number | null;
  deltaWan: number | null;
  deltaPct: number | null;
  summary: string;
}

export interface SellerPriceSimulation {
  ok: boolean;
  simulatedWan: number;
  medianWan?: number;
  deltaWan?: number;
  deltaPct?: number;
  rank?: number;
  total?: number;
  summary: string;
}

export interface CompareSummary {
  headline: string;
  pending: string;
  scope: string;
}

function normalizeDistrict(value?: string): string {
  const s = String(value || "").trim();
  if (!s) return "";
  return s.replace(/(?:新区|自治区|自治州|市辖区|地区|市|区|县)$/u, "").trim() || s;
}

function normalizeRoomCount(value?: string | number): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value > 0 && value < 20) return value;
  const s = String(value || "").trim();
  if (!s) return null;
  const m = s.match(/([一二两三四五六七八九1-9])\s*[室房居]/u);
  if (!m) return null;
  return HAN_DIGIT[m[1]] ?? Number(m[1]);
}

function roundTenth(n: number): number {
  return Math.round(n * 10) / 10;
}

function computeMedianWan(prices: number[]): number | null {
  const sorted = prices.map((p) => Math.round(p * 10000)).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  const yuan = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return roundTenth(yuan / 10000);
}

export function parseBudgetMaxWan(text?: string): number | null {
  const s = String(text || "").trim();
  if (!s || /不限|不设|随便|没限制/.test(s)) return null;
  const range = s.match(/(\d+(?:\.\d+)?)\s*万?\s*(?:到|至|-|~|～)\s*(\d+(?:\.\d+)?)\s*万?/u);
  if (range) {
    const a = Number(range[1]);
    const b = Number(range[2]);
    if (Number.isFinite(a) && Number.isFinite(b) && a > 0 && b > 0) return Math.max(a, b);
  }
  const upper = s.match(
    /(?:最多|不超过|不超|最高|封顶|上限)\s*(\d+(?:\.\d+)?)\s*万?|(?:^|[^\d])(\d+(?:\.\d+)?)\s*万?(?:以内|以下|封顶)/u,
  );
  if (upper) {
    const val = Number(upper[1] || upper[2]);
    if (Number.isFinite(val) && val > 0) return val;
  }
  const single = s.match(/(\d+(?:\.\d+)?)\s*万/u);
  if (single) {
    const val = Number(single[1]);
    if (Number.isFinite(val) && val > 0) return val;
  }
  return null;
}

export function analyzeSellerComparison(
  comp?: SellerComparison | null,
  target?: ComparableTargetMeta,
): SellerPriceAnalysis | null {
  if (!comp) return null;
  const askingWan =
    target?.askingWan && Number.isFinite(target.askingWan) && target.askingWan > 0
      ? target.askingWan
      : null;
  const targetDistrict = normalizeDistrict(target?.area);
  const targetRooms = normalizeRoomCount(target?.rooms);

  const seen = new Set<string>();
  const listings: Array<{ title: string; area: string; rooms: string; priceWan: number }> = [];
  for (const row of comp.list || []) {
    const priceWan = Number(row.price_wan);
    if (!Number.isFinite(priceWan) || priceWan <= 0) continue;
    const key = [
      String(row.title || "").trim(),
      normalizeDistrict(row.area),
      normalizeRoomCount(row.rooms) ?? String(row.rooms || "").trim(),
      Math.round(priceWan * 10000),
    ].join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    listings.push({
      title: row.title || "在售挂牌",
      area: row.area || "",
      rooms: row.rooms || "",
      priceWan,
    });
  }

  const catalogItems = (comp.catalog || [])
    .filter((c) => Number.isFinite(Number(c.price_min_wan)) && Number(c.price_min_wan) > 0)
    .map((c) => ({
      title: c.title || "参考项目",
      area: c.area || "",
      kind: c.kind || "new_home_product",
      minWan: Number(c.price_min_wan),
    }));

  const sameCohort: typeof listings = [];
  const otherListings: typeof listings = [];
  for (const row of listings) {
    const hasFilter = Boolean(targetDistrict && targetRooms);
    if (!hasFilter) {
      sameCohort.push(row);
      continue;
    }
    const dMatch = normalizeDistrict(row.area) === targetDistrict;
    const rMatch = normalizeRoomCount(row.rooms) === targetRooms;
    if (dMatch && rMatch) sameCohort.push(row);
    else otherListings.push(row);
  }

  const scope =
    targetDistrict && targetRooms
      ? `本次返回 · ${target?.area || targetDistrict}${targetRooms}房挂牌`
      : comp.city
        ? `本次返回 · ${comp.city}同城挂牌`
        : "本次返回 · 同城挂牌";

  if (!listings.length && !catalogItems.length) {
    return {
      state: "empty",
      scope,
      askingWan,
      sameCohort: [],
      otherListings: [],
      catalogItems: [],
      medianWan: null,
      deltaWan: null,
      deltaPct: null,
      summary: "站内暂无同城同类挂牌参考样本，可按你的预期自由定价",
    };
  }

  if (sameCohort.length < 3) {
    const parts: string[] = [];
    if (sameCohort.length > 0) {
      parts.push(
        `${scope}仅 ${sameCohort.length} 条（${sameCohort.map((x) => `${x.priceWan}万`).join("、")}），不足 3 条暂不算中位数`,
      );
    } else {
      parts.push("本次无同区同室挂牌，暂不算中位数");
    }
    if (otherListings.length) parts.push(`其他挂牌 ${otherListings.length} 条单列`);
    if (catalogItems.length) parts.push(`目录起价 ${catalogItems.length} 条不参与统计`);
    return {
      state: "few_samples",
      scope,
      askingWan,
      sameCohort,
      otherListings,
      catalogItems,
      medianWan: null,
      deltaWan: null,
      deltaPct: null,
      summary: parts.join(" · "),
    };
  }

  const medianWan = computeMedianWan(sameCohort.map((x) => x.priceWan));
  if (!medianWan) return null;

  const deltaWan =
    askingWan !== null
      ? roundTenth((Math.round(askingWan * 10000) - Math.round(medianWan * 10000)) / 10000)
      : null;
  const deltaPct = deltaWan !== null ? roundTenth((deltaWan / medianWan) * 100) : null;

  const deltaNote =
    deltaWan === null
      ? ""
      : deltaWan === 0
        ? "与中位数持平"
        : deltaWan > 0
          ? `本套高 ${deltaWan} 万（+${deltaPct}%）`
          : `本套低 ${Math.abs(deltaWan)} 万（${deltaPct}%）`;
  const side: string[] = [];
  if (otherListings.length) side.push(`其他挂牌 ${otherListings.length} 条单列`);
  if (catalogItems.length) side.push(`目录起价 ${catalogItems.length} 条不混算`);

  return {
    state: "ready",
    scope,
    askingWan,
    sameCohort,
    otherListings,
    catalogItems,
    medianWan,
    deltaWan,
    deltaPct,
    summary: [
      `${scope} ${sameCohort.length} 条中位数 ${medianWan} 万`,
      deltaNote,
      ...side,
      "仅供参考，不代表成交估值",
    ]
      .filter(Boolean)
      .join(" · "),
  };
}

// Local read-only price simulation for S5 (never writes draft or listing).
export function simulateSellerPrice(
  analysis: SellerPriceAnalysis | null,
  simulatedWan: number,
): SellerPriceSimulation {
  if (!Number.isFinite(simulatedWan) || simulatedWan <= 0) {
    return { ok: false, simulatedWan, summary: "请输入有效的试算总价（万元）。" };
  }
  if (!analysis || analysis.state !== "ready" || !analysis.medianWan) {
    return {
      ok: false,
      simulatedWan,
      summary: "当前同口径挂牌不足 3 条，暂不支持本组位置试算。",
    };
  }
  const deltaWan = roundTenth(
    (Math.round(simulatedWan * 10000) - Math.round(analysis.medianWan * 10000)) / 10000,
  );
  const deltaPct = roundTenth((deltaWan / analysis.medianWan) * 100);
  const sorted = [...analysis.sameCohort.map((x) => x.priceWan), simulatedWan].sort(
    (a, b) => a - b,
  );
  const rank = sorted.indexOf(simulatedWan) + 1;
  const diff =
    deltaWan === 0
      ? "与本组中位数持平"
      : deltaWan > 0
        ? `高于中位数 ${deltaWan} 万（+${deltaPct}%）`
        : `低于中位数 ${Math.abs(deltaWan)} 万（${deltaPct}%）`;
  return {
    ok: true,
    simulatedWan,
    medianWan: analysis.medianWan,
    deltaWan,
    deltaPct,
    rank,
    total: sorted.length,
    summary: `试算 ${simulatedWan} 万（仅预览，未修改挂牌）：在当前 ${sorted.length} 条同口径挂牌中排第 ${rank} 低，${diff}。不预测成交周期。`,
  };
}

// Header trade-off and key pending check for B2 multi-property comparison table.
export function summarizeComparison(
  cards: BuyerCard[],
  budgetText?: string,
  roomsText?: string,
): CompareSummary | null {
  if (!cards || cards.length < 2) return null;
  const maxWan = parseBudgetMaxWan(budgetText);
  const minRooms = normalizeRoomCount(roomsText);
  const atLeastRooms = /至少|以上|起/.test(String(roomsText || ""));

  const within: string[] = [];
  const over: string[] = [];
  const startingOnly: string[] = [];
  const pendingNotes: string[] = [];

  for (const card of cards) {
    const view = buyerView(card);
    const shortName = view.title.slice(0, 14);
    const isListing = card.kind === "resale_listing" || card.key.startsWith("published:");
    const maxCardPrice = (card as { price_max_wan?: number }).price_max_wan;
    const isRangeOrStart =
      !isListing ||
      Boolean(maxCardPrice && card.price_min_wan && maxCardPrice !== card.price_min_wan) ||
      /起|–|-/.test(view.price);
    const knownTotal =
      !isRangeOrStart &&
      Number.isFinite(Number(card.price_min_wan)) &&
      Number(card.price_min_wan) > 0
        ? Number(card.price_min_wan)
        : null;

    if (maxWan !== null) {
      if (knownTotal !== null) {
        if (knownTotal <= maxWan) {
          const cardRooms = normalizeRoomCount(view.rooms);
          const roomOk =
            !minRooms ||
            !cardRooms ||
            (atLeastRooms ? cardRooms >= minRooms : cardRooms >= minRooms);
          if (roomOk) within.push(`${shortName}（${knownTotal}万）`);
          else pendingNotes.push(`${shortName}户型与要求有差异`);
        } else {
          over.push(`${shortName}（${knownTotal}万超上限）`);
        }
      } else {
        startingOnly.push(`${shortName}（${view.price}）`);
      }
    } else if (isRangeOrStart) {
      startingOnly.push(`${shortName}（${view.price}）`);
    }
  }

  const scopeBits = [maxWan ? `预算≤${maxWan}万` : "", roomsText ? String(roomsText) : ""].filter(
    Boolean,
  );
  const scope = scopeBits.length
    ? `本次取舍参考 · ${scopeBits.join(" · ")}`
    : "本次取舍参考 · 按当前已选房源公开资料";

  let headline = "";
  if (within.length) {
    headline = `已知总价在预算内：${within.join("、")}`;
    if (over.length) headline += `；超出上限：${over.join("、")}`;
  } else if (over.length) {
    headline = `当前所选已知总价均超上限：${over.join("、")}`;
  } else {
    headline = `已选 ${cards.length} 项：请先对照下方总价口径与户型差异`;
  }

  const pendingParts: string[] = [];
  if (startingOnly.length) {
    pendingParts.push(`仅有起价/区间（上界待核，不判更便宜）：${startingOnly.join("、")}`);
  }
  if (pendingNotes.length) pendingParts.push(pendingNotes.join("；"));
  const pending = pendingParts.length
    ? pendingParts.join("；")
    : "具体楼层、采光、噪音声源及满五税费仍需实地或向卖家核实。";

  return { headline, pending, scope };
}
