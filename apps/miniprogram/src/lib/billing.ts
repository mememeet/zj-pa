import { formatYuan } from "./broker-match";
import { beijingTime } from "./detail-values";

export type BillingMode = "subscription" | "commission_1pm";
export type BillingTargetKind = "broker_match" | "direct_connect";

export interface RoleSubscription {
  role: "buyer" | "seller" | "broker";
  active: boolean;
  startedAt?: string | null;
  expiresAt?: string | null;
  daysLeft: number;
  autoRenew?: boolean;
  nonRefundable: boolean;
}

export interface DealCommission {
  id: string;
  targetKind: BillingTargetKind;
  targetId: string;
  dealPriceWan: number;
  rateBps: number;
  commissionCents: number;
  proposedBy: "buyer" | "seller" | "broker";
  buyerConfirmed: boolean;
  sellerConfirmed: boolean;
  buyerApplies: boolean;
  sellerApplies: boolean;
  status: "proposed" | "confirmed_unpaid" | "paid" | "no_deal";
  buyerPaymentStatus: "not_applicable" | "unpaid" | "pending" | "paid";
  sellerPaymentStatus: "not_applicable" | "unpaid" | "pending" | "paid";
  myApplies: boolean;
  myPaymentStatus: "not_applicable" | "unpaid" | "pending" | "paid";
  updatedAt?: string;
}

export interface BillingCheckoutResult {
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
  subscription?: RoleSubscription;
  deal?: DealCommission;
}

export interface SubscribeVerifyResult {
  orderId: string;
  paid: boolean;
  status: string;
  opened?: boolean;
  caseId?: string | null;
  subscription?: RoleSubscription;
}

export interface CommissionVerifyResult {
  orderId: string;
  paid: boolean;
  status: string;
  deal?: DealCommission;
}

export interface ConsentPlanResult {
  opened: boolean;
  caseId?: string | null;
  subscription?: RoleSubscription;
}

export const DEFAULT_SUBSCRIPTION_FEE_CENTS = 9900;

export function roleTitle(role?: string): string {
  return role === "seller" ? "卖家" : role === "buyer" ? "买家" : "当前身份";
}

export function formatSubscriptionExpiry(expiresAt?: string | null): string {
  if (!expiresAt) return "";
  return beijingTime(expiresAt).slice(0, 10);
}

export function billingModeLabel(mode?: BillingMode | null): string {
  if (mode === "subscription") return "¥99/月角色订阅";
  if (mode === "commission_1pm") return "成交后付 1‰";
  return "";
}

export function dealStatusLabel(
  deal: DealCommission,
  myRole: "buyer" | "seller" | "broker",
): string {
  const fee = formatYuan(deal.commissionCents);
  if (deal.status === "no_deal") return "已标记未成交 · 千分之一手续费 ¥0";
  if (deal.status === "paid") return `成交价 ${deal.dealPriceWan} 万 · 手续费已结清`;
  if (deal.status === "proposed") {
    const waiting =
      !deal.buyerConfirmed && !deal.sellerConfirmed
        ? "等待买卖双方核价"
        : !deal.buyerConfirmed
          ? "卖家已确认 · 等待买家核对成交价"
          : "买家已确认 · 等待卖家核对成交价";
    return `待确认成交价 ${deal.dealPriceWan} 万（1‰ = ¥${fee}）· ${waiting}`;
  }
  if (myRole === "broker") {
    const bText = deal.buyerApplies
      ? deal.buyerPaymentStatus === "paid"
        ? "买家已付"
        : "买家待付"
      : "买家月卡免付";
    const sText = deal.sellerApplies
      ? deal.sellerPaymentStatus === "paid"
        ? "卖家已付"
        : "卖家待付"
      : "卖家月卡免付";
    return `已确认成交 ${deal.dealPriceWan} 万（${bText} · ${sText}）`;
  }
  if (!deal.myApplies) {
    return `已确认成交 ${deal.dealPriceWan} 万 · 你使用月度订阅，本单手续费 ¥0`;
  }
  if (deal.myPaymentStatus === "paid") {
    return `已确认成交 ${deal.dealPriceWan} 万 · 你已付清 1‰ 手续费 ¥${fee}`;
  }
  return `已确认成交 ${deal.dealPriceWan} 万 · 待支付 1‰ 平台手续费 ¥${fee}`;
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

export async function payForSubscription(
  callFn: <T>(op: string, input?: Record<string, unknown>) => Promise<T>,
  assistantId: string,
  opts: {
    targetKind?: BillingTargetKind;
    targetId?: string;
    feeCents?: number;
    role?: string;
  } = {},
): Promise<SubscribeVerifyResult> {
  const feeCents = opts.feeCents || DEFAULT_SUBSCRIPTION_FEE_CENTS;
  const key = `soulmate:wxpay-sub:${assistantId}:${opts.targetId || "standalone"}`;
  const cachedOrderId = wx.getStorageSync?.(key) || undefined;
  const checkout = await callFn<BillingCheckoutResult>("billing", {
    assistantId,
    action: "subscribeCheckout",
    nonRefundableAck: true,
    ...(opts.targetKind && opts.targetId
      ? { targetKind: opts.targetKind, targetId: opts.targetId }
      : {}),
    ...(cachedOrderId ? { orderId: cachedOrderId } : {}),
  });
  if (checkout.orderId) wx.setStorageSync?.(key, checkout.orderId);
  if (checkout.paid) {
    wx.removeStorageSync?.(key);
    return {
      orderId: checkout.orderId,
      paid: true,
      status: "paid",
      subscription: checkout.subscription,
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
      if (/cancel|取消/i.test(msg)) throw Error("已取消微信支付，可随时重新开通或改选成交后 1‰。");
      throw Error("微信支付未完成，请核对订单状态或重试。");
    }
    const verified = await callFn<SubscribeVerifyResult>("billing", {
      assistantId,
      action: "subscribeVerify",
      orderId: checkout.orderId,
    });
    if (verified.paid || verified.status === "closed") wx.removeStorageSync?.(key);
    return verified;
  }
  if (checkout.mode === "local_sandbox") {
    const answer = await wx.showModal({
      title: "本地联调微信支付（月度订阅）",
      content: `测试环境模拟支付 ¥${formatYuan(checkout.amountCents || feeCents)} 开通${roleTitle(opts.role)}月度订阅（30天）。重要提示：订阅费一经开通不支持退款。`,
      confirmText: "模拟支付",
      cancelText: "取消",
    });
    if (!answer.confirm) throw Error("已取消支付。");
    const verified = await callFn<SubscribeVerifyResult>("billing", {
      assistantId,
      action: "subscribeVerify",
      orderId: checkout.orderId,
      sandboxConfirm: true,
    });
    if (verified.paid || verified.status === "closed") wx.removeStorageSync?.(key);
    return verified;
  }
  throw Error("微信支付尚未在当前环境开通。");
}

export async function payForCommission(
  callFn: <T>(op: string, input?: Record<string, unknown>) => Promise<T>,
  assistantId: string,
  dealId: string,
  amountCents: number,
): Promise<CommissionVerifyResult> {
  const key = `soulmate:wxpay-comm:${assistantId}:${dealId}`;
  const cachedOrderId = wx.getStorageSync?.(key) || undefined;
  const checkout = await callFn<BillingCheckoutResult>("billing", {
    assistantId,
    action: "commissionCheckout",
    dealId,
    ...(cachedOrderId ? { orderId: cachedOrderId } : {}),
  });
  if (checkout.orderId) wx.setStorageSync?.(key, checkout.orderId);
  if (checkout.paid) {
    wx.removeStorageSync?.(key);
    return { orderId: checkout.orderId, paid: true, status: "paid", deal: checkout.deal };
  }
  if (checkout.mode === "wechat_jsapi" && checkout.paymentParams) {
    if (typeof wx.requestPayment !== "function") {
      throw Error("当前微信版本不支持微信支付，请升级微信后重试。");
    }
    try {
      await invokeWx("requestPayment", checkout.paymentParams);
    } catch (err) {
      const msg = String((err as { errMsg?: string })?.errMsg || "");
      if (/cancel|取消/i.test(msg)) throw Error("已取消微信支付，可稍后完成千分之一手续费结算。");
      throw Error("微信支付未完成，请核对订单状态或重试。");
    }
    const verified = await callFn<CommissionVerifyResult>("billing", {
      assistantId,
      action: "commissionVerify",
      orderId: checkout.orderId,
    });
    if (verified.paid || verified.status === "closed") wx.removeStorageSync?.(key);
    return verified;
  }
  if (checkout.mode === "local_sandbox") {
    const answer = await wx.showModal({
      title: "本地联调微信支付（1‰ 成交手续费）",
      content: `测试环境模拟支付成交千分之一平台手续费 ¥${formatYuan(checkout.amountCents || amountCents)}，确认后完成结清。`,
      confirmText: "模拟支付",
      cancelText: "取消",
    });
    if (!answer.confirm) throw Error("已取消支付。");
    const verified = await callFn<CommissionVerifyResult>("billing", {
      assistantId,
      action: "commissionVerify",
      orderId: checkout.orderId,
      sandboxConfirm: true,
    });
    if (verified.paid || verified.status === "closed") wx.removeStorageSync?.(key);
    return verified;
  }
  throw Error("微信支付尚未在当前环境开通。");
}
