import { beijingTime } from "./detail-values";

export type BillingMode = "subscription" | "commission_1pm";
export type BillingTargetKind = "broker_match" | "direct_connect";
type Party = "buyer" | "seller" | "broker";

export interface RoleSubscription {
  role?: Party;
  scope?: "account";
  active: boolean;
  startedAt?: string | null;
  expiresAt?: string | null;
  daysLeft?: number;
  overlapReview?: boolean;
}

export interface BillingStatus {
  subscription?: RoleSubscription | null;
  subscriptionFeeCents: number | null;
  subscriptionDays: number;
  commissionRateBps: number;
  payMode: "local_sandbox" | "unavailable";
}

export interface PlanCard {
  peerCredit?: string;
  myRole: Party;
  initiatedBy?: "buyer" | "seller";
  status: string;
  myPayment: string;
  myOrderId?: string | null;
  myIntentAccepted?: boolean;
  peerIntentAccepted?: boolean;
  myBillingMode?: BillingMode | null;
  billingLocked?: boolean;
  reusedPlan?: boolean;
  planExpired?: boolean;
  identityReview?: boolean;
}

export interface ConsentPlanResult {
  card?: PlanCard;
  opened: boolean;
  caseId?: string | null;
}

export function planActions(card: PlanCard) {
  const pending = card.status === "pending" || card.status === "invited";
  const legacy =
    !card.myBillingMode && ["paid", "pending", "refund_review"].includes(card.myPayment);
  const editable = pending && card.myRole !== "broker" && !card.billingLocked && !legacy;
  const canChoose =
    editable && !card.identityReview && !!card.myIntentAccepted && !!card.peerIntentAccepted;
  return {
    canAccept: editable && card.myIntentAccepted === false && card.initiatedBy !== card.myRole,
    canChoose: canChoose && (!card.reusedPlan || !!card.myBillingMode),
    canWithdraw: editable && !!card.myBillingMode && !card.reusedPlan,
    canVerifyOrder:
      card.myRole !== "broker" &&
      legacy &&
      !!card.myOrderId &&
      card.myPayment !== "paid" &&
      pending,
  };
}

export function planStatus(card: PlanCard, peer: string) {
  const status = planStatusText(card, peer);
  return card.peerCredit ? peer + "信用 " + card.peerCredit + " · " + status : status;
}
function planStatusText(card: PlanCard, peer: string) {
  if (card.identityReview) return "疑似同一笔对接，核对期间不重复计费";
  if (card.planExpired) return "开通前订阅已到期，请续期或重新选择";
  if (card.reusedPlan) return "同一笔对接沿用原方案，入群不重复收费";
  if (card.billingLocked) return "本笔方案已锁定";
  if (card.myBillingMode) {
    return `本人已选${billingModeLabel(card.myBillingMode)} · 等待${peer}确认，会话开通前可改或撤回`;
  }
  if (card.myPayment === "pending" || card.myPayment === "refund_review")
    return "原按次订单待核对，请勿重复支付";
  if (card.myIntentAccepted && card.peerIntentAccepted)
    return "双方已接受意向，尚未开聊 · 请各自确认订阅或成交后付 1‰";
  if (card.myIntentAccepted) return `已接受意向 · 等待${peer}回应`;
  if (card.myIntentAccepted === false) return "接受意向免费，双方接受后再选方案";
  return "请更新对接状态后再确认";
}

export function formatYuan(cents: number): string {
  return (cents / 100).toFixed(2);
}

export function billingModeLabel(mode?: BillingMode | null): string {
  if (mode === "subscription") return "主账号订阅";
  if (mode === "commission_1pm") return "成交后付 1‰";
  return "";
}

export function subscriptionView(status: BillingStatus) {
  const sub = status.subscription;
  const active =
    sub?.scope === "account" &&
    sub.active &&
    !!sub.expiresAt &&
    Date.parse(sub.expiresAt) > Date.now();
  return {
    active,
    expiresText: sub?.expiresAt ? beijingTime(sub.expiresAt) : "",
    overlapReview: !!sub?.overlapReview,
    canSubscribe:
      status.payMode === "local_sandbox" &&
      status.subscriptionFeeCents === 2900 &&
      status.subscriptionDays === 30,
  };
}

export function parseDealPrice(input: string): number | null {
  if (!/^\d+(?:\.\d{1,2})?$/.test(input)) return null;
  const value = Number(input);
  return value > 0 && value <= 1000000 ? value : null;
}

export function estimateFee(priceWan: number) {
  return Number.isFinite(priceWan) && priceWan > 0 ? formatYuan(Math.round(priceWan * 1000)) : "";
}

export function feePreview(priceWan: number) {
  const estimate = estimateFee(priceWan);
  return [
    "咨询和接受意向免费。阅读公约或预览方案不会开通服务或扣款。",
    "直连或撮合双方在正式开聊前各自确认方案，开聊前可改或撤回。",
    "使用有效的主账号订阅，本笔免成交服务费。订阅能否购买以方案页为准。",
    "选择成交后付，未成交不收费。成交后本人按双方确认的成交总价付 1‰。" +
      (estimate ? `按挂牌价 ${priceWan} 万元估算约 ¥${estimate}。` : ""),
  ].join("\n\n");
}

export interface DealCommission {
  id: string;
  targetKind: BillingTargetKind;
  targetId: string;
  dealPriceWan: number;
  version?: number;
  disputed?: boolean;
  buyerConfirmed: boolean;
  sellerConfirmed: boolean;
  status: "proposed" | "disputed" | "confirmed_unpaid" | "confirmed_free" | "paid" | "no_deal";
  myApplies: boolean;
  myCommissionCents: number;
  myDueCents: number;
  myRefundCents: number;
  myPaymentStatus: "not_applicable" | "unpaid" | "pending" | "paid" | "paused" | "refund_review";
  dueAt?: string | null;
  availableAt?: string | null;
}

export function dealView(deal: DealCommission, role: Party) {
  const party = role === "buyer" || role === "seller";
  const current = party && Number.isSafeInteger(deal.version) && Number(deal.version) > 0;
  const paymentPaused = deal.myPaymentStatus === "paused" && deal.status === "confirmed_unpaid";
  const disputed = deal.status === "disputed" || (deal.disputed && !paymentPaused);
  const proposed = !disputed && deal.status === "proposed";
  const confirmed =
    !disputed &&
    deal.buyerConfirmed &&
    deal.sellerConfirmed &&
    (deal.status === "confirmed_free" ||
      deal.status === "confirmed_unpaid" ||
      deal.status === "paid");
  const myConfirmed = role === "buyer" ? deal.buyerConfirmed : deal.sellerConfirmed;
  const now = Date.now();
  const availableAt = Date.parse(deal.availableAt || "");
  const dueAt = Date.parse(deal.dueAt || "");
  const due =
    confirmed &&
    party &&
    deal.status === "confirmed_unpaid" &&
    deal.myApplies &&
    deal.myPaymentStatus === "unpaid" &&
    Number.isSafeInteger(deal.myDueCents) &&
    deal.myDueCents > 0 &&
    availableAt <= now &&
    dueAt > availableAt;
  const pastDue = due && dueAt <= now;
  let badgeText = "待双方核价";
  let statusLabel = "双方确认同一总价后才出账";
  if (disputed) {
    badgeText = "有异议";
    statusLabel = "等待重新核价，暂停计时和付款";
  } else if (deal.status === "no_deal") {
    badgeText = "未成交";
    statusLabel = "本笔无需付款";
  } else if (proposed && party) {
    statusLabel = myConfirmed ? "你已确认，等待对方核价" : "请核对房屋、签约结果和总价";
  } else if (confirmed) {
    badgeText = "已成交";
    if (!party) statusLabel = "买卖双方已确认签约和总价";
    else if (deal.myPaymentStatus === "refund_review" || deal.myRefundCents > 0) {
      badgeText = "退款核对中";
      statusLabel =
        deal.myRefundCents > 0
          ? `本人待退 ¥${formatYuan(deal.myRefundCents)}，以回执为准`
          : "等待核对退款回执";
    } else if (deal.myPaymentStatus === "paused") {
      badgeText = "付款有异议";
      statusLabel = "本人账单暂停计时，等待核对";
    } else if (deal.myPaymentStatus === "pending") {
      badgeText = "核款中";
      statusLabel = "正在核对本人回执，请勿重复支付";
    } else if (deal.status === "confirmed_free" || !deal.myApplies) {
      statusLabel = "本笔无需付款 · 本人服务费 ¥0";
    } else if (deal.myPaymentStatus === "paid" || deal.status === "paid") {
      statusLabel = "本人服务费已结清";
    } else if (due) {
      badgeText = pastDue ? "到期待核对" : "账单可查";
      statusLabel = pastDue
        ? "请先核对回执和异议"
        : `本人${deal.myDueCents < deal.myCommissionCents ? "待补" : "应付"} ¥${formatYuan(deal.myDueCents)}`;
    } else statusLabel = "本人账单待核对";
  }
  return {
    ...deal,
    badgeText,
    statusLabel,
    canConfirmDeal: current && proposed && !myConfirmed,
    canReport: current && (proposed || deal.status === "disputed"),
    canDeny: current && (proposed || deal.status === "disputed"),
    canDispute: current && (proposed || confirmed),
    canDisputePayment:
      current &&
      confirmed &&
      deal.myApplies &&
      deal.status === "confirmed_unpaid" &&
      (deal.myPaymentStatus === "unpaid" || deal.myPaymentStatus === "pending"),
    canPayCommission: current && due && !pastDue && !(deal.myRefundCents > 0),
    canCheckReceipt: current && confirmed && deal.myApplies && deal.myPaymentStatus === "pending",
    feeText:
      confirmed && party && deal.myApplies && Number.isSafeInteger(deal.myCommissionCents)
        ? formatYuan(deal.myCommissionCents)
        : "",
    availableText: due ? beijingTime(deal.availableAt) : "",
    dueText: due ? beijingTime(deal.dueAt) : "",
  };
}

interface BillingReceipt {
  paid: boolean;
  orderId: string;
  status?: string;
  mode?: string;
  amountCents?: number;
  subscription?: RoleSubscription;
}

type Call = <T>(op: string, input: Record<string, unknown>) => Promise<T>;

export async function checkLegacyOrder(
  call: Call,
  assistantId: string,
  targetKind: BillingTargetKind,
  orderId: string,
) {
  if (!orderId) throw Error("暂无可核对的原订单。");
  return call<BillingReceipt>(targetKind === "direct_connect" ? "directConnect" : "brokerMatch", {
    assistantId,
    action: "payVerify",
    orderId,
  });
}

function paymentKey(assistantId: string, bill?: DealCommission) {
  return `soulmate:sim:${assistantId}:${bill ? `${bill.id}:${bill.version}` : "subscription"}`;
}

export async function checkCommissionReceipt(
  call: Call,
  assistantId: string,
  bill: ReturnType<typeof dealView>,
) {
  const key = paymentKey(assistantId, bill);
  const orderId: string = wx.getStorageSync(key);
  if (!bill.canCheckReceipt || !orderId) throw Error("暂无本机回执，可申请核对本人账单。");
  const result = await call<BillingReceipt>("billing", {
    assistantId,
    action: "commissionVerify",
    orderId,
  });
  if (result.orderId !== orderId) throw Error("回执不一致，请先核对原单。");
  if (result.paid || result.status === "closed") wx.removeStorageSync(key);
  return result;
}

export async function simulatePayment(
  call: Call,
  requestId: () => Promise<string>,
  assistantId: string,
  status: BillingStatus,
  bill?: ReturnType<typeof dealView>,
) {
  if (status.payMode !== "local_sandbox" || (!bill && !subscriptionView(status).canSubscribe)) {
    throw Error("正式价格未配置，当前无法支付。");
  }
  if (bill && (!bill.canPayCommission || !bill.version || bill.myDueCents <= 0)) {
    throw Error("请先核对本人账单。");
  }
  const amount = bill ? bill.myDueCents : status.subscriptionFeeCents;
  const prefix = bill ? "commission" : "subscribe";
  const key = paymentKey(assistantId, bill);
  const orderId: string = wx.getStorageSync(key) || (await requestId());
  wx.setStorageSync(key, orderId);
  const checkout = await call<BillingReceipt>("billing", {
    assistantId,
    action: `${prefix}Checkout`,
    orderId,
    ...(bill ? { dealId: bill.id, version: bill.version } : { nonRefundableAck: true }),
  });
  if (checkout.amountCents !== amount || checkout.mode !== "local_sandbox" || !checkout.orderId) {
    throw Error("订单或金额不一致，请先核对原单。");
  }
  if (checkout.orderId !== orderId) {
    // A pending account order may belong to an earlier role or device.
    if (checkout.status === "pending") wx.setStorageSync(key, checkout.orderId);
    throw Error("有原订单待核对，请确认原单后再继续。");
  }
  if (checkout.paid) {
    wx.removeStorageSync(key);
    return checkout;
  }
  const receipt = await call<BillingReceipt>("billing", {
    assistantId,
    action: `${prefix}Verify`,
    orderId,
    sandboxConfirm: true,
  });
  if (receipt.orderId !== orderId) throw Error("回执不一致，请先核对原单。");
  if (receipt.paid || receipt.status === "closed") wx.removeStorageSync(key);
  return receipt;
}
