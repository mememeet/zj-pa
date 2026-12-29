const { getPublicTaxAndRateRule } = require("./public-rules");

function roundTenth(n) {
  return Math.round(n * 10) / 10;
}

// Deterministic historical max drawdown for B5 (NBS 70-city index or licensed district series).
// Stops ranking whenever months are missing, values are non-positive, or methodology changed.
function computeMaxDrawdown(series, { minMonths = 4 } = {}) {
  if (!Array.isArray(series) || series.length < minMonths) {
    return {
      ok: false,
      reason: "insufficient_months",
      note: "历史月度样本不足，暂不计算最大回撤与横向对比。",
    };
  }
  const months = [];
  let prevYm = null;
  let methodology = null;
  let runningPeak = -Infinity;
  let peakMonth = null;
  let maxDrawdown = 0;
  let troughVal = null;
  let troughMonth = null;
  let peakAtMax = null;

  for (const point of series) {
    const ym = String(point?.month || "").trim();
    const val = Number(point?.index);
    if (!/^\d{4}-\d{2}$/.test(ym) || !Number.isFinite(val) || val <= 0) {
      return {
        ok: false,
        reason: "invalid_point",
        note: "存在缺失月份或非正指数值，已停用历史回撤排名。",
      };
    }
    if (point.methodology) {
      if (methodology && methodology !== point.methodology) {
        return {
          ok: false,
          reason: "methodology_changed",
          note: "统计口径在窗口期内发生变化，已停用横向回撤对比。",
        };
      }
      methodology = point.methodology;
    }
    if (prevYm) {
      const [py, pm] = prevYm.split("-").map(Number);
      const [cy, cm] = ym.split("-").map(Number);
      const diff = (cy - py) * 12 + (cm - pm);
      if (diff !== 1) {
        return {
          ok: false,
          reason: "missing_months",
          note: `历史序列在 ${prevYm} 至 ${ym} 间存在缺月，已停用横向回撤对比。`,
        };
      }
    }
    prevYm = ym;
    months.push({ month: ym, index: val });

    if (val > runningPeak) {
      runningPeak = val;
      peakMonth = ym;
    }
    const dd = 1 - val / runningPeak;
    if (dd > maxDrawdown) {
      maxDrawdown = dd;
      peakAtMax = { month: peakMonth, index: runningPeak };
      troughVal = val;
      troughMonth = ym;
    }
  }

  const last = months[months.length - 1];
  const recovered = peakAtMax ? last.index >= peakAtMax.index : true;
  return {
    ok: true,
    monthsCount: months.length,
    window: `${months[0].month} 至 ${last.month}`,
    maxDrawdownPct: roundTenth(maxDrawdown * 100),
    peak: peakAtMax || { month: months[0].month, index: months[0].index },
    trough: troughMonth ? { month: troughMonth, index: troughVal } : null,
    latest: last,
    recovered,
    note: "仅反映过去该窗口内的同口径历史波动，不构成未来保值或涨跌结论。",
  };
}

// Provider-neutral market data registry.
// Stays off by default so the core product runs offline with zero external vendors.
// Licensed third-party adapters (NBS snapshots, local housing bureau feeds, map routing,
// or commercial real-estate data providers) can be injected through standard settings.
function createMarketDataRegistry(providers = {}) {
  return {
    async getTransactionBenchmark(query) {
      if (typeof providers.transactions?.getBenchmark === "function") {
        return providers.transactions.getBenchmark(query);
      }
      return {
        available: false,
        source: null,
        note: "当前未接入外部授权成交数据源，仅展示站内同口径公开挂牌参考，不出成交价带与去化周期。",
      };
    },
    async getDistrictHistory(query) {
      if (typeof providers.history?.getSeries === "function") {
        const res = await providers.history.getSeries(query);
        if (res?.series) {
          return {
            available: true,
            source: res.source || "已配置历史指数源",
            publishedAt: res.publishedAt || null,
            drawdown: computeMaxDrawdown(res.series),
          };
        }
      }
      return {
        available: false,
        source: null,
        drawdown: null,
        note: "当前未接入授权月度同质成交指数，无法进行历史回撤横排，请先查看在售挂牌快照。",
      };
    },
    async getCommuteEstimate(query) {
      if (typeof providers.commute?.estimate === "function") {
        return providers.commute.estimate(query);
      }
      return {
        available: false,
        fallback: "osm_metro_network",
        note: "当前未启用第三方门到门路径规划，已自动退回站内 OSM 地铁站数与换乘证据；步行与早高峰耗时留作看前待核。",
      };
    },
    getTaxAndRateRules(city) {
      if (typeof providers.policy?.getRules === "function") {
        return providers.policy.getRules(city);
      }
      return getPublicTaxAndRateRule(city);
    },
  };
}

module.exports = {
  computeMaxDrawdown,
  createMarketDataRegistry,
  getPublicTaxAndRateRule,
};
