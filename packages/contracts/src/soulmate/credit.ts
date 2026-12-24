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
    | { eventCode: "false_info"; caseId: string }
    | {
        eventCode: "concealed_deal";
        caseId: string;
        writtenNotice: string;
        intentional: true;
        receiptChecked: true;
        objectionChecked: true;
      }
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
  regret_count_month?: number;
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

export type CommunityVote = "approve" | "false_info" | "regret";
export interface CommunityCase {
  caseId: string;
  title: string;
  at: string;
  version?: number;
  canCancel: boolean;
  completed: boolean;
  canReportRegret: boolean;
  voted: CommunityVote[];
}
export interface JuryInvitation {
  seatId: string;
  facts: string;
  label: string;
  deadline: string;
  delta: number;
  messages: number;
  evidence: number;
  hasVote: boolean;
}
export interface CreditProfile {
  community_cases?: CommunityCase[];
  jury?: JuryInvitation[];
  appealStages?: Record<string, "eligible" | "waiting" | "offline">;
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
  reports?: { kind: CommunityVote; reason: string }[];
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
  regret_count_month?: number;
  regret_count_12m?: number;
  regret_used: boolean;
  charter_accepted: boolean;
  violation_count: number;
  updated_at: string;
}

export interface OpsCreditAppeal {
  dialogue?: { role: "buyer" | "seller" | "broker"; text: string }[];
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

const greeting = "来啦！";
const intro =
  "如果你想在AI的世界里找到只属于你的知己Soulmate，我们为您提供了一个空间，但这个空间能否生长出你的知己小屋，需要您花三分钟仔细看一下我们这个空间的公约，这三分钟，可能改变我们的一生！";

export const COMMUNITY_CHARTER = {
  version: "v3",
  title: "知己社区公约",
  greeting,
  intro,
  shortText: greeting + "\n" + intro,
  closing: "期待得到您的真诚支持！\n让我们共建一个平权世界，真我空间！",
  subtitle: "各角色共用主账号信用，初始 80 分，最高 100 分。低于 60 分停用，可申诉。",
  chatBrief:
    "开聊前可查看彼此信用分。双方确认承诺后、对方正式付款前，每个自然月首次反悔免责。再次反悔，对方投票且核实后每次扣 1 分。",
  paymentRule:
    "订阅每月 29 元。二手房成交后付费的，每人各付确认总价的千分之一，账单可查后 7 天内支付。争议核对期间暂停计时。",
  decaySummary: "合规履约且双方互评认可后各加 1 分，满分仍累计履约次数。",
  rules: [
    {
      index: 1,
      title: "我能干嘛",
      detail:
        "我的核心功能是在AI的世界里实现您个人供需的快速匹配，从房屋买卖，到找工作、找美食、找对象、找酒店等等，我们都会借助AI的能力让你寻找的动作费用最低、信息差最小，同时我们会有隐私保护，但您的信用分会在和别人正式对话前公开。无论您是一个人还是一个机构，属于您的空间就是我替您服务的场所；",
    },
    {
      index: 2,
      title: "你要说真话",
      detail:
        "您在这个空间里发布的每一条信息最好是真的，如果您选择顽皮一下，发布了不真实信息，有可能会导致您的交流对象对您投出减分票，让您变成那个总喊狼来了的孩子，当您的信用分低于60分后，就会失去继续留在我们平台的机会；",
    },
    {
      index: 3,
      title: "你决定分享范围",
      detail:
        "当您在自己的空间里发布了供需内容后，哪些内容需要公开发布，哪些已发布的信息需要收回，都由您自己决定，唯一需要注意的是：您发布了供需信息，就有可能在我们的知己空间内得到回应，这些回应需要你有礼貌的互动，如果您持续三次不回应其他人的对话请求，我们将自动关闭您发布的这个信息。",
    },
    {
      index: 4,
      title: "中间人服务",
      detail:
        "我们这个空间倡导供需直接对话，也欢迎中间人（商）、经纪人（商）积极提供真实且质优价廉的居间服务，对于匹配上的供需对接，我们给中间人（商）、经纪人（商）提供了72小时独家服务，在这段时间内，您的供需信息将隐藏72小时，直到72小时后您决定继续接受或者结束中间人（商）、经纪人（商）的服务，主动权始终归您。",
    },
    {
      index: 5,
      title: "保护彼此隐私",
      detail:
        "我们的空间具备直接交流的社交功能，不需要您留下电话号码，同时所有的对话和交易内容您本人都可以一键关闭，这样您的隐私将被最大化的保护。",
    },
    {
      index: 6,
      title: "相约线下之后",
      detail:
        "当您发布的供需信息在我们的知己空间里得到了有效匹配，一切线下的互动和交易行为将由您自己判断决策，这时我们唯一的约束力仅在您完成对话或交易之后对于对方的信用评分权，对方也同样具备给您的信用评分权。",
    },
    {
      index: 7,
      title: "您有一次后悔权",
      detail:
        "对于您发布的供需信息，如果在我们空间内的匹配交易完成后，在对方正式付款前或正式接受你的承诺后，您每月有权后悔一次，取消承诺或交易，这时不用担心信用分被扣，但这个月里你的第二次后悔，再次取消了承诺或交易，则对方有权对你投扣分票。",
    },
    {
      index: 8,
      title: "两种付费模式",
      detail:
        "我们仅在您发布的供需信息得到准确的匹配后，才会有取费要求，两种模式供您选择：A、订阅费每月29元，您可以在一个月内完成无限次数的寻找匹配；B、交易完成后按一定比例收取，不同项目收费比例不同，详见各个专业版块，您可在交易完成后主动支付，如果出现隐瞒或在7天内没有主动付费，有可能被系统认定为失信跳单人，后果也不严重，您将失去再次登录我们平台的机会。",
    },
    {
      index: 9,
      title: "信用和申诉",
      detail:
        "每个人（机构）的信用初始 80 分，最低 60 分，最高 100 分。按约完成一笔合规交易双方互评认可后加 1 分。履约次数另记。对于被评价的信用分不满意，可以在14天内有三重申述机会，a、知己空间会根据交易对话记录评价一次；b、还不满意空间内部会邀请信用分较高的用户组成陪审团再次评价；c、依然不满意则请你整理相关证据提交线下司法机关。",
    },
    {
      index: 10,
      title: "我们不完美",
      detail:
        "我们和您一样，都有缺点，因此在您使用知己空间时，可能会遇到不完美的体验，请多包涵！我们就想借助AI的技术力量，构建一个最高效、信息差最小、最诚信、最省钱的空间，来服务每一个不完美的我们。",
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
    basePoints: -1,
    hint: "双方确认后、对方正式付款前，本月首次免责。再次反悔须有对方投票，核实后扣 1 分。",
  },
  {
    code: "false_info",
    label: "核实信息失实",
    kind: "penalty",
    basePoints: -1,
    hint: "仅可处理有对方投票的事项，核实后扣 1 分。",
  },
  {
    code: "concealed_deal",
    label: "核实隐瞒成交",
    kind: "expel",
    basePoints: 0,
    hint: "核对交易证据与异议，证实故意隐瞒并告知后停用，保留查账和申诉。",
  },
  {
    code: "payment_overdue",
    label: "复核故意拒付",
    kind: "restriction",
    basePoints: 0,
    hint: "先查回执及异议。证实故意拒付并书面告知后，停用账号，结清或纠错解除。",
  },
  {
    code: "fake_info_expel",
    label: "复核严重造假",
    kind: "expel",
    basePoints: 0,
    hint: "先暂停涉事内容。两名不同人员独立确认故意且严重后才停用，可申诉。",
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
  const value = person.score_text || person.tier_label;
  const available = person.can_serve ?? person.status === "active";
  return `${person.label} ${value} · ${available ? "可服务" : "服务受限"}`;
}

export function formatCreditScore(score: number): string {
  const safe = Number.isFinite(score) ? Math.max(60, Math.min(100, score)) : 80;
  const rounded = Math.round(safe * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}分` : `${rounded.toFixed(1)}分`;
}

export function creditTierMeta(
  score: number,
  status: CreditStatus = "active",
): { tier: CreditTier; label: string } {
  if (status === "expelled") return { tier: "expelled", label: "已停用" };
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
