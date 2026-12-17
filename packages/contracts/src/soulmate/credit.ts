import type { Role } from "./client.js";

export type CreditStatus = "active" | "restricted" | "expelled";
export type CreditTier = "excellent" | "great" | "good" | "watch" | "restricted" | "expelled";
export type CreditAppealStatus = "none" | "pending" | "approved" | "rejected";
export type CreditRoleContext = Role | "general";
export type SystemMessageSeverity = "positive" | "info" | "warning" | "danger";

export interface SystemMessageItem {
  id: string;
  account_id: string;
  category: "credit" | "charter" | "trade" | "review";
  severity: SystemMessageSeverity;
  title: string;
  body: string;
  event_code: string;
  ledger_id: string | null;
  case_id: string | null;
  meta: {
    delta?: number;
    score_before?: number;
    score_after?: number;
    score_before_text?: string;
    score_after_text?: string;
    status?: CreditStatus;
    regret_remaining?: number;
    can_appeal?: boolean;
  };
  read_at: string | null;
  created_at: string;
}

export interface SystemMessageSummary {
  unread_count: number;
  latest_unread: SystemMessageItem | null;
}

export interface SystemMessagesResponse {
  unread_count: number;
  items: SystemMessageItem[];
}

export type CreditOpsEventCode =
  | "fake_info_expel"
  | "deal_regret_repeat"
  | "payment_overdue"
  | "chat_misconduct"
  | "info_inaccurate"
  | "verified_listing_contribution"
  | "valid_report_contribution"
  | "broker_dual_praise";

export interface CreditSummary {
  account_id: string;
  score: number;
  score_text: string;
  tier: CreditTier;
  tier_label: string;
  status: CreditStatus;
  restricted_until: string | null;
  charter_version: string;
  charter_accepted: boolean;
  charter_accepted_at: string | null;
  regret_used: boolean;
  regret_remaining: number;
  regret_used_at: string | null;
  next_fee_multiplier: number;
}

export interface CreditLedgerEntry {
  id: string;
  account_id: string;
  case_id: string | null;
  role_context: CreditRoleContext;
  event_code: string;
  label: string;
  base_points: number;
  decay_factor: number;
  delta: number;
  score_before: number;
  score_after: number;
  reason: string;
  evidence_ref: string;
  appeal_status: CreditAppealStatus;
  appeal_reason: string;
  reversal_of: string | null;
  created_at: string;
}

export interface CreditProfile {
  summary: CreditSummary;
  ledger: CreditLedgerEntry[];
  quiz_eligible: boolean;
}

export interface CaseParticipantCredit {
  role: Role;
  label: string;
  score: number;
  score_text: string;
  tier: CreditTier;
  tier_label: string;
  status: CreditStatus;
  is_self?: boolean;
}

export interface OpsCreditAccount {
  account_id: string;
  owner_hint: string;
  roles: string[];
  score: number;
  score_text: string;
  tier_label: string;
  status: CreditStatus;
  restricted_until: string | null;
  regret_used: boolean;
  charter_accepted: boolean;
  violation_count: number;
  updated_at: string;
}

export interface OpsCreditAppeal {
  id: string;
  account_id: string;
  owner_hint: string;
  event_code: string;
  label: string;
  delta: number;
  score_after: number;
  reason: string;
  appeal_reason: string;
  created_at: string;
}

export interface CharterRuleItem {
  index: number;
  title: string;
  detail: string;
}

export const COMMUNITY_CHARTER = {
  version: "v1",
  title: "安家社区公约",
  subtitle: "买家、卖家、经纪人初始信用分均为 80 分，满分 100 分，全角色共用主账号信用分。",
  chatBrief:
    "请遵守《安家社区公约》：信息真实、对话诚信；点击成交后终身有 1 次反悔机会（扣 5 分），第 2 次反悔无效（扣 20 分并限权）；故意发布虚假信息核实后直接清出。",
  paymentRule: "点击成交后请于 3 天内完成平台付款，逾期将扣减信用分并限制新交易。",
  decaySummary:
    "80–85 分按基准全额加分，85–90 分加分系数约 35%–65%，90–95 分约 12%–35%，95 分以上单次加分递减；日常守约最高可加至 88 分，88–100 分须由核验成交或突出贡献推动。",
  rules: [
    {
      index: 1,
      title: "信息真实",
      detail: "发布的房源、找房需求及核验资料须真实有效，信息变动应及时更新。",
    },
    {
      index: 2,
      title: "对话诚信",
      detail: "两方或三方沟通及线下预约须诚信履约，不无故爽约、不引导站外跳单。",
    },
    {
      index: 3,
      title: "有一次反悔的机会",
      detail: "点击「成交」后若单方毁约，主账号终身享有 1 次反悔机会（消耗机会并轻扣 5 分）。",
    },
    {
      index: 4,
      title: "违背会扣平台信用分",
      detail:
        "所有参与方初始 80 分、上限 100 分，越接近 100 分加分越难；违规扣分将影响匹配与权限。",
    },
    {
      index: 5,
      title: "第二次反悔无效，一次发布虚假清出",
      detail:
        "成交后第 2 次单方毁约免责失效（重扣 20 分并限权 30 天）；故意发布虚假信息核实后直接清出。",
    },
  ] as CharterRuleItem[],
} as const;

export const CREDIT_OPS_EVENTS: {
  code: CreditOpsEventCode;
  label: string;
  kind: "penalty" | "expel" | "reward";
  basePoints: number;
  hint: string;
}[] = [
  {
    code: "fake_info_expel",
    label: "发布虚假信息（清出平台）",
    kind: "expel",
    basePoints: -100,
    hint: "核实故意发布假房源/假资质/伪造凭据，信用分归零并永久清出",
  },
  {
    code: "deal_regret_repeat",
    label: "成交后再次毁约（反悔无效）",
    kind: "penalty",
    basePoints: -20,
    hint: "重扣 20 分并限制发起新成交与三方对接 30 天",
  },
  {
    code: "payment_overdue",
    label: "跳单 / 成交后超 3 天拒付平台费",
    kind: "penalty",
    basePoints: -15,
    hint: "扣 15 分并限制新交易权限直至结清",
  },
  {
    code: "chat_misconduct",
    label: "对话失信 / 无故爽约 / 引导站外",
    kind: "penalty",
    basePoints: -8,
    hint: "扣 8 分，严重或累犯将触发限权",
  },
  {
    code: "info_inaccurate",
    label: "信息过时未更新 / 轻度履约瑕疵",
    kind: "penalty",
    basePoints: -3,
    hint: "轻扣 3 分，提醒及时更新房源或沟通状态",
  },
  {
    code: "verified_listing_contribution",
    label: "突出贡献：高质量核验房源资料",
    kind: "reward",
    basePoints: 3,
    hint: "基准 +3 分（按当前分数边际衰减，可突破 88 分）",
  },
  {
    code: "valid_report_contribution",
    label: "突出贡献：有效举报虚假或违规",
    kind: "reward",
    basePoints: 3,
    hint: "基准 +3 分（按当前分数边际衰减，可突破 88 分）",
  },
  {
    code: "broker_dual_praise",
    label: "突出贡献：促成复杂成交获双方好评",
    kind: "reward",
    basePoints: 2.5,
    hint: "基准 +2.5 分（按当前分数边际衰减，可突破 88 分）",
  },
];

export function formatCreditScore(score: number): string {
  const safe = Number.isFinite(score) ? Math.max(0, Math.min(100, score)) : 80;
  const rounded = Math.round(safe * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}分` : `${rounded.toFixed(1)}分`;
}

export function creditTierMeta(
  score: number,
  status: CreditStatus = "active",
): { tier: CreditTier; label: string } {
  if (status === "expelled") return { tier: "expelled", label: "已清出" };
  if (status === "restricted" || score < 60) return { tier: "restricted", label: "信用受限" };
  if (score >= 95) return { tier: "excellent", label: "卓越信用" };
  if (score >= 88) return { tier: "great", label: "信用优秀" };
  if (score >= 80) return { tier: "good", label: "信用良好" };
  return { tier: "watch", label: "信用一般" };
}

export function computeDiminishingGain(
  currentScore: number,
  basePoints: number,
  options: { gamma?: number; cap?: number } = {},
): { decayFactor: number; delta: number; scoreAfter: number } {
  const gamma = options.gamma ?? 1.5;
  const cap = Math.min(100, options.cap ?? 100);
  if (basePoints <= 0 || currentScore >= cap) {
    return { decayFactor: 0, delta: 0, scoreAfter: currentScore };
  }
  const ratio = Math.min(1, Math.max(0, (100 - currentScore) / 20));
  const decayFactor = Number((ratio ** gamma).toFixed(4));
  const raw = Math.round(basePoints * decayFactor * 100) / 100;
  const delta = Math.max(0, Math.min(Number((cap - currentScore).toFixed(2)), raw));
  const scoreAfter = Math.min(100, Number((currentScore + delta).toFixed(2)));
  return { decayFactor, delta, scoreAfter };
}

export function formatPaymentDeadline(dueAt?: string | null): string {
  if (!dueAt) return "";
  const dueMs = Date.parse(dueAt);
  if (!Number.isFinite(dueMs)) return "";
  const diffHours = Math.ceil((dueMs - Date.now()) / (3600 * 1000));
  if (diffHours <= 0) return "平台付款已逾 3 天期限，请尽快完成付款以免影响信用分";
  if (diffHours <= 24) return `距 3 天内平台付款截止还剩约 ${diffHours} 小时`;
  const days = Math.floor(diffHours / 24);
  const remHours = diffHours % 24;
  return `距 3 天内平台付款截止还剩 ${days} 天${remHours > 0 ? ` ${remHours} 小时` : ""}`;
}
