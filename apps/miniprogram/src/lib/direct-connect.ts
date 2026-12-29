import type { BillingMode, DealCommission, PlanCard, RoleSubscription } from "./billing";
import { formatYuan, planStatus } from "./billing";
import type { GroupMessage, MatchListing, MeetupItem } from "./broker-match";

export interface DirectListingItem extends MatchListing {
  score: number;
  reasons: string[];
  relaxHints: string[];
}

export interface BuyerPriceEvidence {
  state: string;
  scope: string;
  askingWan: number | null;
  excludedSelf: boolean;
  matchedRows: number;
  sameCohort: Array<{ title: string; area: string; rooms: string; priceWan: number }>;
  otherListings: Array<{ title: string; area: string; rooms: string; priceWan: number }>;
  catalogItems: Array<{ title: string; area: string; kind: string; minWan: number }>;
  medianWan: number | null;
  deltaWan: number | null;
  deltaPct: number | null;
  summaryText: string;
}

export interface BuyerListingReport {
  score: number;
  deedVerified?: boolean;
  criteriaScope?: string;
  safetyReminder?: string;
  conclusion: string;
  matchPoints: string[];
  verified: string[];
  gaps: string[];
  priceAssessment: string;
  priceEvidence?: BuyerPriceEvidence;
  budgetPrivateHint?: string;
  preViewingChecklist?: string[];
  commuteNote: string;
  suggestedQuestion: string;
  privacyNotice: string;
}

export interface SellerBuyerEvaluation {
  score: number;
  recommendation: string;
  matchPoints: string[];
  budgetFit: string;
  focusPoints: string[];
  replyTips: string[];
  privacyNotice: string;
}

export interface DirectBuyerLead {
  demandId: string;
  revision: number;
  city: string;
  summary: Record<string, string>;
  changedAt?: string;
  evaluation?: SellerBuyerEvaluation | null;
}

export interface DirectConnectCard extends PlanCard {
  id: string;
  mode: "direct";
  initiatedBy: "buyer" | "seller";
  status: "pending" | "open" | "declined" | "closed";
  city: string;
  question: string;
  pitch: string;
  feeCents: number;
  caseId?: string | null;
  createdAt?: string;
  openedAt?: string | null;
  listing: MatchListing;
  demand: { id: string; revision: number; summary: Record<string, string> };
  buyerDecision: "pending" | "requested" | "agreed" | "declined";
  sellerDecision: "pending" | "requested" | "agreed" | "declined";
  buyerPayment: string;
  sellerPayment: string;
  buyerBillingMode?: BillingMode | null;
  sellerBillingMode?: BillingMode | null;
  myRole: "buyer" | "seller";
  peerBillingMode?: BillingMode | null;
  myReady?: boolean;
  peerReady?: boolean;
  myDecision: string;
  peerDecision?: string | null;
  peerPayment?: string | null;
  deal?: DealCommission | null;
  meetupsCount: number;
  buyerEvaluation?: SellerBuyerEvaluation;
}

export interface DirectOverview {
  searchPaused?: boolean;
  role: "buyer" | "seller";
  demandId?: string | null;
  demandRevision?: number | null;
  city?: string;
  demandSummary?: Record<string, string>;
  sellerVisible?: boolean;
  exactListings?: DirectListingItem[];
  relaxedListings?: DirectListingItem[];
  relaxAdvice?: string[];
  myListings?: (MatchListing & { brokerVisible?: boolean })[];
  buyerLeads?: DirectBuyerLead[];
  connects: DirectConnectCard[];
  subscription?: RoleSubscription | null;
  subscriptionFeeCents?: number | null;
  commissionRateBps?: number;
  feeCents: number;
  payMode: "wechat_jsapi" | "local_sandbox" | "unavailable";
}

export interface DirectChatState {
  canScheduleMeetup?: boolean;
  connect: DirectConnectCard;
  messages: GroupMessage[];
  meetups: MeetupItem[];
}

export function directStatusLabel(c: DirectConnectCard): string {
  const fee = formatYuan(c.feeCents);
  const peer = c.myRole === "buyer" ? "卖家" : "买家";
  if (c.status === "open") {
    return c.meetupsCount
      ? `买卖直聊已开通 · ${c.meetupsCount} 个看房确认`
      : "买卖直聊已开通（无经纪人）";
  }
  if (c.status === "declined") {
    const bothDeclined = c.buyerDecision === "declined" && c.sellerDecision === "declined";
    if (bothDeclined) return "买卖双方均已婉拒，本次直连已结束";
    if (c.myDecision === "declined") return "你已婉拒本次直连，未产生费用";
    if (c.myPayment === "refund_review") {
      return `${peer}已婉拒 · 你已付的 ¥${fee} 已进入退费核查`;
    }
    if (c.myPayment === "refunded") {
      return `${peer}已婉拒 · 你已付的 ¥${fee} 已原路退回`;
    }
    return `${peer}已婉拒本次直连，未产生费用`;
  }
  if (c.status === "closed") return "本次直连已结束";
  if (c.identityReview) return planStatus(c, peer);
  if (c.myPayment === "paid" && !c.myBillingMode) return `你已支付 ¥${fee} · 等待${peer}回应`;
  if (c.initiatedBy === c.myRole && !c.peerIntentAccepted && !c.myBillingMode && !c.myOrderId) {
    return (
      (c.peerCredit ? peer + "信用 " + c.peerCredit + " · " : "") +
      `已免费发出直连 · 等待${peer}回应`
    );
  }
  return planStatus(c, peer);
}
