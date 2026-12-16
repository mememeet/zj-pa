const { PublicError } = require("./business");
const wechatPay = require("./wechat-pay");

const uuid = (v) =>
  typeof v === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(v);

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

  switch (arg.action) {
    case "status": {
      const data = await rpc(owner, op, { assistantId: arg.assistantId, action: "status" });
      return {
        ...data,
        subscriptionFeeCents: wechatPay.subscriptionFeeCents(env),
        commissionRateBps: 10,
        payMode: wechatPay.isLiveEnabled(env)
          ? "wechat_jsapi"
          : wechatPay.isSandboxEnabled(env)
            ? "local_sandbox"
            : "unavailable",
      };
    }
    case "subscribeCheckout": {
      if (arg.nonRefundableAck !== true) {
        throw new PublicError("请先阅读并勾选确认「月度订阅费一经开通不支持退款」条款。");
      }
      if (arg.orderId !== undefined && !uuid(arg.orderId)) {
        throw new PublicError("订单编号无效。");
      }
      if (
        arg.targetKind !== undefined &&
        !["broker_match", "direct_connect"].includes(arg.targetKind)
      ) {
        throw new PublicError("对接类型无效。");
      }
      if (arg.targetId !== undefined && !uuid(arg.targetId)) {
        throw new PublicError("对接编号无效。");
      }
      return wechatPay.checkoutSubscription({
        owner,
        assistantId: arg.assistantId,
        orderId: arg.orderId,
        targetKind: arg.targetKind,
        targetId: arg.targetId,
        nonRefundableAck: true,
        platform,
        rpc,
        env,
        wxRequest,
      });
    }
    case "subscribeVerify": {
      if (!uuid(arg.orderId)) throw new PublicError("订单编号无效。");
      return wechatPay.verifySubscriptionOrder({
        owner,
        orderId: arg.orderId,
        rpc,
        env,
        wxRequest,
        sandboxConfirm: arg.sandboxConfirm === true,
      });
    }
    case "consentWithPlan": {
      if (!["broker_match", "direct_connect"].includes(arg.targetKind) || !uuid(arg.targetId)) {
        throw new PublicError("请核对要同意的对接事项。");
      }
      if (!["subscription", "commission_1pm"].includes(arg.mode)) {
        throw new PublicError("请选择「¥99/月订阅」或「成交后付 1‰」方案。");
      }
      if (arg.agreed !== true) {
        throw new PublicError("请先勾选确认本次对接与费用规则。");
      }
      return rpc(
        owner,
        op,
        {
          assistantId: arg.assistantId,
          action: "consentWithPlan",
          targetKind: arg.targetKind,
          targetId: arg.targetId,
          mode: arg.mode,
          agreed: true,
        },
        requestId,
      );
    }
    case "reportDeal": {
      if (!["broker_match", "direct_connect"].includes(arg.targetKind) || !uuid(arg.targetId)) {
        throw new PublicError("成交对接编号无效。");
      }
      const price = Number(arg.dealPriceWan);
      if (!Number.isFinite(price) || price <= 0 || price > 1000000) {
        throw new PublicError("请填写有效的成交总价（万元）。");
      }
      return rpc(
        owner,
        op,
        {
          assistantId: arg.assistantId,
          action: "reportDeal",
          targetKind: arg.targetKind,
          targetId: arg.targetId,
          dealPriceWan: Math.round(price * 100) / 100,
        },
        requestId,
      );
    }
    case "confirmDeal": {
      if (!uuid(arg.dealId)) throw new PublicError("成交单编号无效。");
      if (!["confirm", "no_deal"].includes(arg.decision)) {
        throw new PublicError("请选择有效的成交确认操作。");
      }
      return rpc(
        owner,
        op,
        {
          assistantId: arg.assistantId,
          action: "confirmDeal",
          dealId: arg.dealId,
          decision: arg.decision,
        },
        requestId,
      );
    }
    case "commissionCheckout": {
      if (!uuid(arg.dealId)) throw new PublicError("成交单编号无效。");
      if (arg.orderId !== undefined && !uuid(arg.orderId)) throw new PublicError("订单编号无效。");
      return wechatPay.checkoutCommission({
        owner,
        assistantId: arg.assistantId,
        dealId: arg.dealId,
        orderId: arg.orderId,
        platform,
        rpc,
        env,
        wxRequest,
      });
    }
    case "commissionVerify": {
      if (!uuid(arg.orderId)) throw new PublicError("订单编号无效。");
      return wechatPay.verifyCommissionOrder({
        owner,
        orderId: arg.orderId,
        rpc,
        env,
        wxRequest,
        sandboxConfirm: arg.sandboxConfirm === true,
      });
    }
    default:
      throw new PublicError("未知计费操作。");
  }
}

module.exports = { dispatch };
