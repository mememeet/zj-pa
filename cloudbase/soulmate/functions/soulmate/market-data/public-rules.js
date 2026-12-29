// Versioned public reference rules (offline-safe, no external vendor required).
// Every rule carries an explicit source and effectiveDate; missing cities or expired rules
// degrade to "pending verification" and never fabricate zero tax or guaranteed rates.

const PUBLIC_LPR_5Y = {
  ratePct: 3.5,
  effectiveDate: "2026-12-20",
  source: "中国人民银行公开 5 年期以上 LPR（仅作试算假设，实际以贷款银行审批为准）",
};

const PUBLIC_CITY_POLICY_BASELINES = {
  上海: {
    city: "上海",
    effectiveDate: "2026-12-01",
    source: "上海市公开房贷与交易税费指引（试算参考，具体以网签当日官方口径为准）",
    firstHomeMinDownRatio: 0.15,
    secondHomeMinDownRatio: 0.25,
    pendingCosts: [
      "契税（按套数与面积口径核定）",
      "个人所得税 / 增值税（按满五唯一与原值核定）",
      "评估费及登记费",
    ],
  },
  北京: {
    city: "北京",
    effectiveDate: "2026-12-01",
    source: "北京市公开房贷与交易税费指引（试算参考，具体以网签当日官方口径为准）",
    firstHomeMinDownRatio: 0.15,
    secondHomeMinDownRatio: 0.3,
    pendingCosts: [
      "契税（按套数与面积口径核定）",
      "个人所得税 / 增值税（按满五唯一与原值核定）",
      "评估费及登记费",
    ],
  },
  深圳: {
    city: "深圳",
    effectiveDate: "2026-12-01",
    source: "深圳市公开房贷与交易税费指引（试算参考，具体以网签当日官方口径为准）",
    firstHomeMinDownRatio: 0.15,
    secondHomeMinDownRatio: 0.2,
    pendingCosts: [
      "契税（按套数与面积口径核定）",
      "个人所得税 / 增值税（按满五唯一与原值核定）",
      "评估费及登记费",
    ],
  },
};

function getPublicTaxAndRateRule(city) {
  const key = String(city || "")
    .replace(/市$/u, "")
    .trim();
  const baseline = PUBLIC_CITY_POLICY_BASELINES[key] || null;
  return {
    configured: Boolean(baseline),
    lpr5y: PUBLIC_LPR_5Y,
    cityPolicy: baseline,
    note: baseline
      ? "当前仅提供公开基准假设，精确税费、资格与利率加点以签约当日官方和银行审批为准；不确定费用绝不填 0。"
      : "暂无该城市公开规则基准，仅按用户输入参数试算；所有税费与资格项均标为待核实。",
  };
}

module.exports = {
  PUBLIC_LPR_5Y,
  PUBLIC_CITY_POLICY_BASELINES,
  getPublicTaxAndRateRule,
};
