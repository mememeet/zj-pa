import type { BillingMode, DealCommission, RoleSubscription } from "./billing";
import type { GroupMessage, MatchListing, MeetupItem } from "./broker-match";
import { formatYuan } from "./broker-match";

export interface DirectListingItem extends MatchListing {
  score: number;
  reasons: string[];
  relaxHints: string[];
}

export interface BuyerListingReport {
  score: number;
  conclusion: string;
  matchPoints: string[];
  verified: string[];
  gaps: string[];
  priceAssessment: string;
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

export interface DirectConnectCard {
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
  myPayment: string;
  myBillingMode?: BillingMode | null;
  peerBillingMode?: BillingMode | null;
  myReady?: boolean;
  peerReady?: boolean;
  myOrderId?: string | null;
  myDecision: string;
  peerDecision?: string | null;
  peerPayment?: string | null;
  deal?: DealCommission | null;
  meetupsCount: number;
  buyerEvaluation?: SellerBuyerEvaluation;
}

export interface DirectOverview {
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
  subscriptionFeeCents?: number;
  commissionRateBps?: number;
  feeCents: number;
  payMode: "wechat_jsapi" | "local_sandbox" | "unavailable";
}

export interface DirectChatState {
  connect: DirectConnectCard;
  messages: GroupMessage[];
  meetups: MeetupItem[];
}

export interface DirectPayCheckoutResult {
  paid: boolean;
  mode?: "wechat_jsapi" | "local_sandbox";
  orderId: string;
  amountCents?: number;
  paymentParams?: {
    timeStamp: string;
    nonceStr: string;
    package: string;
    signType: "RSA";
    paySign: string;
  };
  connect?: DirectConnectCard;
}

export interface DirectPayVerifyResult {
  orderId: string;
  paid: boolean;
  status: string;
  opened?: boolean;
  caseId?: string | null;
  connect?: DirectConnectCard;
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
    const peerRefund = c.peerPayment === "refund_review" || c.peerPayment === "refunded";
    if (c.myDecision === "declined") {
      if (peerRefund) return "你已婉拒本次直连 · 对方已付费用将退回";
      return "你已婉拒本次直连，未产生费用";
    }
    if (c.myPayment === "refund_review") {
      return `${peer}已婉拒 · 你已付的 ¥${fee} 已进入退费核查`;
    }
    if (c.myPayment === "refunded") {
      return `${peer}已婉拒 · 你已付的 ¥${fee} 已原路退回`;
    }
    if (c.myBillingMode === "subscription") {
      return `${peer}已婉拒 · 你的月度订阅仍有效（订阅费不退，可用于其他对接）`;
    }
    if (c.myBillingMode === "commission_1pm") {
      return `${peer}已婉拒本次直连，未产生费用`;
    }
    return `${peer}已婉拒本次直连，未产生费用`;
  }
  if (c.status === "closed") return "本次直连已结束";
  if (c.myBillingMode === "subscription") {
    return `已用月度订阅确认 · 等待${peer}同意后开通直聊`;
  }
  if (c.myBillingMode === "commission_1pm") {
    return `已确认成交后付 1‰（成交前 ¥0）· 等待${peer}同意`;
  }
  if (c.myPayment === "paid") {
    return `你已支付 ¥${fee} · 等待${peer}同意并付款后开通直聊`;
  }
  if (c.peerBillingMode) {
    return `${peer}已同意 · 选择 ¥99/月订阅 或 成交后付 1‰ 立即开通直聊`;
  }
  if (c.peerPayment === "paid") {
    return `${peer}已同意并付款 · 完成 ¥${fee} 微信支付立即开通直聊`;
  }
  if (c.initiatedBy === c.myRole) {
    return `已免费发出直连 · 等待${peer}回应，或先选 ¥99/月订阅 / 成交后 1‰ 确认`;
  }
  return `${peer}发起了直连 · 免费查看核查后，可选 ¥99/月订阅 或 成交后付 1‰ 开通直聊`;
}

function invokeWx<T = unknown>(method: string, options: Record<string, unknown> = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    const fn = (wx as unknown as Record<string, (arg: Record<string, unknown>) => void>)[method];
    if (typeof fn !== "function") {
      reject(Error("当前微信版本不支持该操作。"));
      return;
    }
    fn({ ...options, success: resolve, fail: reject });
  });
}

export function directPayStorageKey(assistantId: string, connectId: string): string {
  return `soulmate:wxpay-direct:${assistantId}:${connectId}`;
}

export async function payForDirectConnect(
  callFn: <T>(op: string, input?: Record<string, unknown>) => Promise<T>,
  assistantId: string,
  connectId: string,
  feeCents = 990,
): Promise<DirectPayVerifyResult> {
  const key = directPayStorageKey(assistantId, connectId);
  const cachedOrderId = wx.getStorageSync?.(key) || undefined;
  const checkout = await callFn<DirectPayCheckoutResult>("directConnect", {
    assistantId,
    action: "payCheckout",
    connectId,
    ...(cachedOrderId ? { orderId: cachedOrderId } : {}),
  });
  if (checkout.orderId) wx.setStorageSync?.(key, checkout.orderId);
  if (checkout.paid) {
    wx.removeStorageSync?.(key);
    return {
      orderId: checkout.orderId,
      paid: true,
      status: "paid",
      opened: checkout.connect?.status === "open",
      caseId: checkout.connect?.caseId,
      connect: checkout.connect,
    };
  }
  if (checkout.mode === "wechat_jsapi" && checkout.paymentParams) {
    if (typeof wx.requestPayment !== "function") {
      throw Error("当前微信版本不支持微信支付，请升级微信后重试。");
    }
    try {
      await invokeWx("requestPayment", checkout.paymentParams);
    } catch (err) {
      const msg = String((err as { errMsg?: string })?.errMsg || "");
      if (/cancel|取消/i.test(msg)) throw Error("已取消微信支付，可稍后继续完成开通。");
      throw Error("微信支付未完成，请核对订单状态或重试。");
    }
    const verified = await callFn<DirectPayVerifyResult>("directConnect", {
      assistantId,
      action: "payVerify",
      orderId: checkout.orderId,
    });
    if (verified.paid || verified.status === "closed") wx.removeStorageSync?.(key);
    return verified;
  }
  if (checkout.mode === "local_sandbox") {
    const answer = await wx.showModal({
      title: "本地联调微信支付",
      content: `测试环境模拟支付 ¥${formatYuan(checkout.amountCents || feeCents)}，确认后将核销本单并推进买卖双方直聊。`,
      confirmText: "模拟支付",
      cancelText: "取消",
    });
    if (!answer.confirm) throw Error("已取消支付。");
    const verified = await callFn<DirectPayVerifyResult>("directConnect", {
      assistantId,
      action: "payVerify",
      orderId: checkout.orderId,
      sandboxConfirm: true,
    });
    if (verified.paid || verified.status === "closed") wx.removeStorageSync?.(key);
    return verified;
  }
  throw Error("微信支付尚未在当前环境开通。");
}
