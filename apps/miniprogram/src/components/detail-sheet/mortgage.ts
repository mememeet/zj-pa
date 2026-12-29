import { buyerView } from "../../lib/buyer-details";
import type { Details } from "../../lib/details";

type MortgageValues = {
  total: string;
  amount: string;
  years: string;
  rate: string;
};

export function sanitizeMortgageInput(key: string, raw: string): string {
  const value = String(raw || "");
  if (key === "years") return value.replace(/\D/g, "").slice(0, 2);
  const cleaned = value.replace(/[^0-9.]/g, "");
  const firstDot = cleaned.indexOf(".");
  const normalized =
    firstDot >= 0
      ? cleaned.slice(0, firstDot + 1) + cleaned.slice(firstDot + 1).replace(/\./g, "")
      : cleaned;
  const [intPart = "", decPart] = normalized.split(".");
  const maxInt = key === "rate" ? 2 : 6;
  const trimmedInt = intPart.slice(0, maxInt);
  if (decPart !== undefined) return `${trimmedInt || "0"}.${decPart.slice(0, 2)}`;
  return trimmedInt;
}

export function loanAmount(total: string) {
  return Number(total) > 0 ? String(Math.round(Number(total) * 70) / 100) : "";
}

export function mortgageFields(view: Details, fromSelection: boolean) {
  const item = view.detail;
  const listing = view.published;
  const info = item && buyerView(item);
  const quoted =
    listing?.price_wan ??
    (item?.kind === "resale_listing" && !item.availability && !item.guide?.facts.供应
      ? item.price_min_wan
      : undefined);
  const total = quoted && quoted > 0 ? String(quoted) : "";
  return {
    mortgageFollowUp: fromSelection
      ? "返回已选房源"
      : view.rows[0]?.kind === "action"
        ? view.rows[0].label
        : "",
    mortgageUnavailable: !!view.id && !listing && !item,
    mortgageTitle: listing?.title || info?.title || "",
    mortgageNote: view.viewing?.key === view.id ? view.viewing.text : "",
    mortgagePrice: listing
      ? `挂牌价 ${listing.price_wan} 万元`
      : info
        ? `${info.kind} · ${info.price}`
        : "",
    mortgage: {
      total,
      amount: view.id ? loanAmount(total) : "200",
      years: "30",
      rate: "3",
    },
  };
}

export function calculateMortgage(values: MortgageValues, bound: boolean) {
  const total = Number(values.total),
    amount = Number(values.amount) * 10000,
    years = Number(values.years),
    rate = Number(values.rate) / 1200,
    months = years * 12;
  const invalidTotal = bound && (!Number.isFinite(total) || total <= 0);
  const over = bound && Number(values.amount) > total;
  if (
    invalidTotal ||
    over ||
    !values.years ||
    !values.rate ||
    !values.amount ||
    !Number.isInteger(years) ||
    !Number.isFinite(amount + years + rate) ||
    amount <= 0 ||
    years < 1 ||
    years > 40 ||
    rate < 0
  ) {
    return {
      monthly: "",
      interest: "",
      downPayment: "",
      principalPercent: 0,
      mortgageError: invalidTotal
        ? "请先填写本套房源的试算总价。"
        : over
          ? "贷款金额不能超过试算总价。"
          : "请核对金额、年限和利率。",
    };
  }
  const monthly =
    rate === 0 ? amount / months : (amount * rate) / -Math.expm1(-months * Math.log1p(rate));
  return {
    downPayment: bound ? (total - Number(values.amount)).toFixed(2) : "",
    interest: (Math.max(0, monthly * months - amount) / 10000).toFixed(2),
    principalPercent: Math.round((100 * amount) / (monthly * months)),
    monthly: Number.isFinite(monthly) ? monthly.toFixed(2) : "—",
    mortgageError: "",
  };
}
