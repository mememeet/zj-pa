import type { Role } from "./client.js";

export type CreditStatus = "active" | "restricted" | "expelled";
export type CreditTier = "excellent" | "great" | "good" | "watch" | "restricted" | "expelled";
export type CreditAppealStatus = "none" | "pending" | "approved" | "rejected";
export type CreditRoleContext = Role | "general";
export type SystemMessageSeverity = "positive" | "info" | "warning" | "danger";

export interface SystemMessageTarget {
  kind:
    | "credit"
    | "progress"
    | "case"
    | "direct_connect"
    | "broker_match"
    | "chat"
    | "properties"
    | "demand"
    | "seller"
    | "broker";
  assistantId?: string;
  id?: string;
  caseId?: string;
  appointmentId?: string;
}

export interface SystemMessageItem {
  priority?: "urgent" | "action" | "normal";
  target?: SystemMessageTarget | null;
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
    counted?: boolean;
    appeal_deadline?: string;
    restriction_scope?: string;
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
  latest_unread?: SystemMessageItem | null;
  opened?: SystemMessageItem | null;
}

interface CreditDecision {
  accountId: string;
  reason: string;
  evidenceRef: string;
}

export type CreditAdjustment = CreditDecision &
  (
    | {
        eventCode: "deal_regret_repeat";
        caseId: string;
        occurredAt: string;
        responsibility: "unilateral";
      }
    | {
        eventCode: "chat_misconduct";
        caseId: string;
        buyerStatement: string;
        sellerStatement: string;
        unexcused: true;
      }
    | {
        eventCode: "payment_overdue";
        caseId: string;
        dealId: string;
        receiptChecked: true;
        objectionChecked: true;
        intentional: true;
        writtenNotice: string;
      }
    | { eventCode: "fake_info_expel"; listingId: string; intentional: true; severe: true }
    | { eventCode: "info_inaccurate"; listingId: string }
  );
export type CreditOpsEventCode = CreditAdjustment["eventCode"];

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
  fulfillment_count?: number;
  regret_count_12m?: number;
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
  occurred_at?: string;
  notified_at?: string | null;
  counted?: boolean;
  effective_delta?: number;
  restriction_scope?: "new_paid_connections" | "expelled" | null;
  recovery?: string;
  appeal_deadline?: string | null;
  can_appeal?: boolean;
  can_supplement?: boolean;
  review_reason?: string;
  appeal_status: CreditAppealStatus;
  appeal_reason: string;
  reversal_of: string | null;
  created_at: string;
}

export interface CreditFeedbackCase {
  case_id: string;
  title: string;
  occurred_at: string;
  submitted_at: string | null;
}

export interface CreditProfile {
  feedback_cases?: CreditFeedbackCase[];
  summary: CreditSummary;
  ledger: CreditLedgerEntry[];
  quiz_eligible: boolean;
}

export interface CaseParticipantCredit {
  role: Role;
  label: string;
  score?: number;
  score_text?: string;
  can_serve?: boolean;
  tier: CreditTier;
  tier_label: string;
  status?: CreditStatus;
  is_self?: boolean;
}

export interface CreditSubject {
  title: string;
  case_id?: string;
  deal_id?: string;
  listing_id?: string;
  second_review?: boolean;
  time: string;
}

export interface CreditFeedback {
  kind: "fulfillment";
  caseId: string;
  reason: string;
}

export interface CreditFeedbackResult {
  recorded: boolean;
  profile: CreditProfile;
}

export interface OpsCreditAccount {
  subjects?: CreditSubject[];
  legacy_reviews?: { id: string; reason: string; created_at: string; delta: number }[];
  account_id: string;
  owner_hint: string;
  roles: string[];
  score: number;
  score_text: string;
  tier_label: string;
  status: CreditStatus;
  restricted_until: string | null;
  fulfillment_count?: number;
  regret_count_12m?: number;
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
  version: "v2",
  title: "知己社区公约",
  shortText:
    "欢迎使用知己。请如实填写信息，分享前看清谁能收到。你可以先找房、问在售，再决定是否正式开聊。开聊前你能看到自己的收费方式。拒绝推荐、取消授权、正常改约都不扣分。\n\n你的平台信用从 80 分开始。双方确认签约成交与价格后，因自身原因单方反悔，经核实，过去 12 个月没有同类记录的，这次不扣分，否则扣 5 分。即使没扣分，你也能在通知可查起 14 天内申请纠正。",
  subtitle: "各角色共用主账号信用，80 分起，最高 100 分。分数本身不限制服务。",
  chatBrief:
    "请在站内沟通。双方确认同一房屋、成交结果和总价后，核实的单方反悔按近 12 个月计次，首次不扣分，之后每次扣 5 分。计次也可申诉。",
  paymentRule:
    "选择成交后付费的，每人各付确认总价的千分之一。本人应付账单可查后 7 个自然日内支付，争议核对期间暂停计时。",
  decaySummary: "合规履约每笔加 1 分，满分仍累计履约次数。看房、学习和反馈不加分。",
  rules: [
    {
      index: 1,
      title: "使用自己的身份",
      detail:
        "你可用同一账号买房、卖房。对外发布、接受真实对接或委托时，请按提示核验。经纪人须通过本人及服务资格审核，在获准城市内按委托服务。",
    },
    {
      index: 2,
      title: "只发布有依据的内容",
      detail:
        "请如实填写房屋、价格和需求，只使用有权发布的资料。参考项目、样板间和实际可售房屋应清楚区分。信息变化请及时更新或下架。过期信息可能暂停展示。",
    },
    {
      index: 3,
      title: "由你决定分享范围",
      detail:
        "私人偏好用于帮你找房。分享前请检查内容和接收人。允许经纪人看资料、推荐、代发、参与会话或代约由你分别决定。撤回后停止相关新增分享和代办。",
    },
    {
      index: 4,
      title: "专属服务可以撤回",
      detail:
        "你选定一位经纪人并单独同意专属服务，经纪人也接单后，服务生效。此后连续 72 小时，其他经纪人不能就这条委托新增联系。原本允许的买卖直连仍可使用。你能查看截止时间，随时撤回。期满不自动续期，只恢复仍有效的授权。已下架或已结束的内容不会重新发布。",
    },
    {
      index: 5,
      title: "保护彼此隐私",
      detail:
        "请在站内沟通，别在公开内容或聊天中留下私人联系方式，别向他人索要证件原图。核验材料请通过指定入口提交。遇到骚扰或误拦截，可以反馈。",
    },
    {
      index: 6,
      title: "共同确认看房安排",
      detail:
        "请按参加人确认的时间和地点赴约。有变动请及时通知并重新确认。拒绝加群、正常改约、拒绝写入手机日历都不扣分。首次无故爽约会收到提醒，核实重复无故爽约后扣 3 分。",
    },
    {
      index: 7,
      title: "看房后告诉知己进展",
      detail:
        "你可以继续谈、换一套、暂停或结束寻找。停止找房不会生成账单。多次拒绝符合条件的房源时，知己会询问是否需要调整条件。你可以保留原条件。",
    },
    {
      index: 8,
      title: "按本人的选择付费",
      detail:
        "查资料、问在售、发出或接收意向、请经纪人作初步说明都免费。双方想进一步沟通时，请在正式开聊前确认自己的方案。会话开通时锁定，转入同一笔的群聊不重复收取。订阅覆盖的事项免收本次成交服务费。开通后再买订阅不会改变这笔选择。\n\n选择成交后付费的，未成交不收本笔服务费。线下签约后，请买卖双方各自确认同一房屋、成交结果和总价。每位选择成交后付费的人各付总价的千分之一。对方的选择不改变你的费率。请在本人应付账单可查后 7 个自然日内按列明的截止时间支付。如有争议可申请核对，核对期间暂停计时，重新核定后告知新期限。",
    },
    {
      index: 9,
      title: "反悔和解除",
      detail:
        "双方确认上述成交信息后，如果你因自身原因单方反悔，知己会先听取说明并核实责任。各角色合并计算。此前 12 个月内没有已认定的单方反悔，这次记一次但不扣分，否则本次扣 5 分。双方协商解除、对方隐瞒重要事实经核实或系统出错等情况不计。费用问题另行核对。",
    },
    {
      index: 10,
      title: "平台信用和服务限制",
      detail:
        "信用由各角色共用，初始 80 分，最低 0 分，最高 100 分。按约完成一笔合规交易加 1 分。履约次数另记。你可查看本人明细，已建立事项的对方只看到等级和当前能否服务。提交事实反馈由你选择，无需互相评分。\n\n逾期会先核对回执和异议。只有复核确认故意拒付并告知你依据后，才会暂停新的收费对接，不另扣分。结清或纠错后解除该项限制，已有事项、查账、退款和申诉仍可用。涉嫌造假的内容可先暂停。两人独立复核确认故意且严重后，才会清退。分数本身不决定服务权限，同一事实不重复处罚。",
    },
    {
      index: 11,
      title: "查看依据和申诉",
      detail:
        "通知会说明原因、影响、期限和恢复办法。从通知可以查看时起，你有 14 天对计次、扣分、限权或清退申请复核。即使是 0 分记录也可申请。复核由其他工作人员处理，重要新证据可补交。误判会更正分数、次数，复查后续记录并恢复受影响的权限。已撤回的授权不会自动重新开放。",
    },
    {
      index: 12,
      title: "知己能替你做什么",
      detail:
        "知己可以整理条件、找房、起草内容、提醒核对。公开信息、授权、确认成交和付款须由你决定。未读消息、一次拒绝、单方陈述或 AI 推测都不会单独成为失信结论。工作人员可以协调争议，不能替你确认成交或价格。",
    },
  ] as CharterRuleItem[],
} as const;

export const CREDIT_OPS_EVENTS: {
  code: CreditOpsEventCode;
  label: string;
  kind: "penalty" | "expel" | "notice" | "restriction";
  basePoints: number;
  hint: string;
}[] = [
  {
    code: "chat_misconduct",
    label: "核实无故爽约",
    kind: "penalty",
    basePoints: -3,
    hint: "须有已确认的预约和双方说明。首次提醒，核实重复无故爽约扣 3 分。",
  },
  {
    code: "deal_regret_repeat",
    label: "核实单方反悔",
    kind: "penalty",
    basePoints: -5,
    hint: "须双方同房同价确认成交。此前 12 个月无有效记录记 0 分，否则扣 5 分。协商解除和免责不计。",
  },
  {
    code: "payment_overdue",
    label: "复核故意拒付",
    kind: "restriction",
    basePoints: 0,
    hint: "先查回执及异议。证实故意拒付并书面告知后，仅暂停新收费对接，结清或纠错解除。",
  },
  {
    code: "fake_info_expel",
    label: "复核严重造假",
    kind: "expel",
    basePoints: 0,
    hint: "先暂停涉事内容。两名不同人员独立确认故意且严重后才清退，可申诉。",
  },
  {
    code: "info_inaccurate",
    label: "提醒更新过期资料",
    kind: "notice",
    basePoints: 0,
    hint: "仅提醒核实这条房源，纠正后再验。",
  },
];

export function participantCreditLabel(person: CaseParticipantCredit): string {
  const value = person.is_self && person.score_text ? person.score_text : person.tier_label;
  const available = person.can_serve ?? person.status === "active";
  return `${person.label} ${value} · ${available ? "可服务" : "服务受限"}`;
}

export function formatCreditScore(score: number): string {
  const safe = Number.isFinite(score) ? Math.max(0, Math.min(100, score)) : 80;
  const rounded = Math.round(safe * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}分` : `${rounded.toFixed(1)}分`;
}

export function creditTierMeta(
  score: number,
  status: CreditStatus = "active",
): { tier: CreditTier; label: string } {
  if (status === "expelled") return { tier: "expelled", label: "已清退" };
  if (status === "restricted") return { tier: "restricted", label: "新收费对接受限" };
  if (score >= 95) return { tier: "excellent", label: "卓越信用" };
  if (score >= 88) return { tier: "great", label: "信用优秀" };
  if (score >= 80) return { tier: "good", label: "信用良好" };
  return { tier: "watch", label: "信用一般" };
}

export function formatPaymentDeadline(dueAt?: string | null): string {
  if (!dueAt || !Number.isFinite(Date.parse(dueAt))) return "";
  const hours = Math.ceil((Date.parse(dueAt) - Date.now()) / 3_600_000);
  if (hours <= 0) return "已到付款期限，请核对账单和付款回执";
  if (hours <= 24) return `距付款截止还剩约 ${hours} 小时`;
  return `距付款截止还剩 ${Math.floor(hours / 24)} 天${hours % 24 ? ` ${hours % 24} 小时` : ""}`;
}
