import type { OpsHome } from "@rakazo/contracts/soulmate-client";

export type ReviewPanelProps = {
  home: OpsHome | null;
  pending: boolean;
  operate: (name: string, input: Record<string, unknown>, after?: () => void) => void;
};

export type BrokerFilters = {
  status: string;
  brokerType: string;
  riskLevel: string;
  query: string;
};

export const STATUS_LABELS: Record<string, string> = {
  pending: "待审核",
  approved: "已通过",
  returned: "待补正",
  rejected: "已拒绝",
  suspended: "已暂停",
};

export const RISK_LABELS: Record<string, string> = {
  low: "低风险",
  medium: "需关注",
  high: "高风险",
};

export function formatTime(value?: string) {
  if (!value) return "—";
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return value;
  return new Date(dt.getTime() + 8 * 3600 * 1000).toISOString().replace("T", " ").slice(0, 16);
}
