const { PublicError } = require("./business");
const wechatPay = require("./wechat-pay");

const uuid = (v) =>
  typeof v === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(v);

function target({ targetKind, targetId }) {
  if (!["broker_match", "direct_connect"].includes(targetKind) || !uuid(targetId)) {
    throw new PublicError("请核对对接事项。");
  }
  return { targetKind, targetId };
}

function priceWan(value) {
  if (
    !["string", "number"].includes(typeof value) ||
    !/^\d{1,7}(?:\.\d{1,2})?$/.test(String(value)) ||
    Number(value) <= 0 ||
    Number(value) > 1000000
  ) {
    throw new PublicError("请填写有效的成交总价（万元），最多两位小数。");
  }
  return Number(value);
}

function version(value) {
  if (!Number.isSafeInteger(value) || value < 1 || value >= 2147483647) {
    throw new PublicError("请刷新后核对当前成交版本。");
  }
  return value;
}

async function dispatch(
  owner,
  op,
  arg,
  requestId,
  rpc,
  { platform = {}, env = process.env, wxRequest = wechatPay.request } = {},
) {
  if (
    op !== "billing" ||
    typeof owner !== "string" ||
    !owner.trim() ||
    !arg ||
    typeof arg !== "object" ||
    Array.isArray(arg) ||
    !uuid(arg.assistantId)
  ) {
    throw new PublicError("计费参数无效。");
  }
  const { assistantId, action, orderId, dealId } = arg;
  const call = (input = {}) => rpc(owner, op, { assistantId, action, ...input }, requestId);
  const payment = { owner, assistantId, platform, rpc, env, wxRequest };
  if (orderId !== undefined && !uuid(orderId)) throw new PublicError("订单编号无效。");

  switch (action) {
    case "status": {
      const data = await call();
      const trial = data.isolated === true && wechatPay.isSandboxEnabled(env);
      return {
        ...data,
        subscriptionFeeCents: trial ? wechatPay.subscriptionFeeCents(env) : null,
        subscriptionDays: 30,
        commissionRateBps: 10,
        payMode: trial ? "local_sandbox" : "unavailable",
      };
    }
    case "subscribeCheckout": {
      if (arg.nonRefundableAck !== true) throw new PublicError("请先确认本次模拟订阅。");
      // A subscription never grants consent for a conversation, even on an old client.
      return wechatPay.checkoutSubscription({
        ...payment,
        orderId: orderId || requestId,
        nonRefundableAck: true,
      });
    }
    case "subscribeVerify":
    case "commissionVerify": {
      if (!uuid(orderId)) throw new PublicError("订单编号无效。");
      const verify =
        action === "subscribeVerify"
          ? wechatPay.verifySubscriptionOrder
          : wechatPay.verifyCommissionOrder;
      return verify({ ...payment, orderId, sandboxConfirm: arg.sandboxConfirm === true });
    }
    case "acceptIntent":
    case "withdrawPlan":
      return call(target(arg));
    case "consentWithPlan": {
      if (!["subscription", "commission_1pm"].includes(arg.mode)) {
        throw new PublicError("请选择使用有效订阅或成交后付 1‰。");
      }
      if (arg.agreed !== true) throw new PublicError("请先确认本次对接与费用规则。");
      return call({ ...target(arg), mode: arg.mode, agreed: true });
    }
    case "reportDeal":
      return call({
        ...target(arg),
        dealPriceWan: priceWan(arg.dealPriceWan),
        ...(arg.version === undefined ? {} : { version: version(arg.version) }),
      });
    case "confirmDeal": {
      if (!uuid(dealId)) throw new PublicError("成交单编号无效。");
      if (!["confirm", "no_deal", "dispute", "payment_dispute"].includes(arg.decision)) {
        throw new PublicError("请选择有效的成交确认操作。");
      }
      if (arg.reason !== undefined && (typeof arg.reason !== "string" || arg.reason.length > 300)) {
        throw new PublicError("核对说明最多 300 字。");
      }
      return call({
        dealId,
        version: version(arg.version),
        decision: arg.decision,
        ...(arg.reason ? { reason: arg.reason.trim() } : {}),
        ...(arg.dealPriceWan === undefined ? {} : { dealPriceWan: priceWan(arg.dealPriceWan) }),
      });
    }
    case "commissionCheckout": {
      if (!uuid(dealId)) throw new PublicError("成交单编号无效。");
      return wechatPay.checkoutCommission({
        ...payment,
        dealId,
        version: version(arg.version),
        orderId: orderId || requestId,
      });
    }
    default:
      throw new PublicError("未知计费操作。");
  }
}

module.exports = { dispatch };
