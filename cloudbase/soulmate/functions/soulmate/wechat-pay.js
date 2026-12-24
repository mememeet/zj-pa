const crypto = require("node:crypto");
const { PublicError } = require("./business");

const DEFAULT_FEE_CENTS = 990; // 历史单次兼容默认
const TRIAL_SUBSCRIPTION_CENTS = 2900;

function feeCents(env = process.env) {
  const raw = env.ANJIA_GROUP_FEE_CENTS;
  if (raw === undefined || raw === "") return DEFAULT_FEE_CENTS;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 1000000) return DEFAULT_FEE_CENTS;
  return parsed;
}

function subscriptionFeeCents(env = process.env) {
  return isSandboxEnabled(env) ? TRIAL_SUBSCRIPTION_CENTS : null;
}

// Reuses the exact WeChat Pay API v3 JSAPI convention from mewyo-avatar.
function config(env = process.env) {
  const names = [
    "MCH_ID",
    "APP_ID",
    "MCH_SERIAL",
    "PRIVATE_KEY",
    "VERIFY_ID",
    "VERIFY_KEY",
    "API_V3_KEY",
    "NOTIFY_URL",
  ];
  const aliases = {
    APP_ID: "APP_ID",
    MCH_ID: "MCH_ID",
    MCH_SERIAL: "MERCHANT_SERIAL",
    PRIVATE_KEY: "PRIVATE_KEY",
    VERIFY_ID: "PUBLIC_KEY_ID",
    VERIFY_KEY: "PUBLIC_KEY",
    API_V3_KEY: "API_V3_KEY",
    NOTIFY_URL: "NOTIFY_URL",
  };
  const settings = {};
  for (const name of names) {
    settings[name] =
      env[`ANJIA_WXPAY_${name}`] ||
      env[`WXPAY_${name}`] ||
      env[`WECHAT_PAY_${aliases[name]}`] ||
      "";
  }
  if (names.some((name) => !settings[name])) {
    throw new PublicError("当前环境尚未配置微信支付商户。");
  }
  return Object.fromEntries(names.map((name) => [name, settings[name].replace(/\\n/g, "\n")]));
}

function isLiveEnabled(env = process.env) {
  return env.ANJIA_WXPAY_ENABLED === "true" || env.WXPAY_ENABLED === "true";
}

function isSandboxEnabled(env = process.env) {
  return !isLiveEnabled(env) && env.ANJIA_WXPAY_LOCAL_SANDBOX === "true";
}

function ownerFromOpenId(appId, openId) {
  if (!/^wx[0-9a-f]{16}$/i.test(appId) || typeof openId !== "string" || !openId.trim()) {
    throw new PublicError("微信登录身份无效，请重新打开小程序。");
  }
  return `wechat:${crypto.createHash("sha256").update(`${appId}:${openId}`).digest("hex")}`;
}

function verify(headers, body, c, now = Date.now()) {
  const h = new Headers(headers);
  const ts = h.get("wechatpay-timestamp");
  const nonce = h.get("wechatpay-nonce");
  const sig = h.get("wechatpay-signature");
  if (
    !ts ||
    !nonce ||
    !sig ||
    !/^\d+$/.test(ts) ||
    Math.abs(Number(ts) - now / 1000) > 300 ||
    h.get("wechatpay-serial") !== c.VERIFY_ID ||
    !crypto.verify(
      "RSA-SHA256",
      Buffer.from(`${ts}\n${nonce}\n${body}\n`),
      c.VERIFY_KEY,
      Buffer.from(sig, "base64"),
    )
  ) {
    throw new PublicError("微信支付签名校验失败。");
  }
}

function notification(headers, raw, c, expectedType = "TRANSACTION.SUCCESS", now = Date.now()) {
  verify(headers, raw, c, now);
  const event = JSON.parse(raw);
  if (event.event_type !== expectedType || event.resource?.algorithm !== "AEAD_AES_256_GCM") {
    throw new PublicError("微信支付通知类型无效。");
  }
  const r = event.resource;
  const cipher = Buffer.from(r.ciphertext, "base64");
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    Buffer.from(c.API_V3_KEY),
    Buffer.from(r.nonce),
  );
  decipher.setAuthTag(cipher.subarray(-16));
  decipher.setAAD(Buffer.from(r.associated_data || ""));
  return JSON.parse(Buffer.concat([decipher.update(cipher.subarray(0, -16)), decipher.final()]));
}

function trade(order, c) {
  if (
    order.appid !== c.APP_ID ||
    order.mchid !== c.MCH_ID ||
    order.trade_state !== "SUCCESS" ||
    order.trade_type !== "JSAPI" ||
    order.amount?.currency !== "CNY" ||
    !Number.isSafeInteger(order.amount?.total) ||
    order.amount.total <= 0 ||
    !order.transaction_id ||
    !order.payer?.openid ||
    !/^[a-f\d]{32}$/i.test(order.out_trade_no)
  ) {
    throw new PublicError("微信支付订单信息不一致。");
  }
  return {
    orderId: order.out_trade_no.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5"),
    receipt: order.transaction_id,
    cents: order.amount.total,
    ownerId: ownerFromOpenId(c.APP_ID, order.payer.openid),
  };
}

async function request(method, path, payload, c, fetchImpl = fetch) {
  const body = payload ? JSON.stringify(payload) : "";
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomBytes(16).toString("hex");
  const signature = crypto
    .sign("RSA-SHA256", Buffer.from([method, path, ts, nonce, body, ""].join("\n")), c.PRIVATE_KEY)
    .toString("base64");
  const authorization =
    "WECHATPAY2-SHA256-RSA2048 " +
    Object.entries({
      mchid: c.MCH_ID,
      nonce_str: nonce,
      timestamp: ts,
      serial_no: c.MCH_SERIAL,
      signature,
    })
      .map(([k, v]) => `${k}="${v}"`)
      .join(",");
  const response = await fetchImpl(`https://api.mch.weixin.qq.com${path}`, {
    method,
    body: body || undefined,
    headers: {
      authorization,
      accept: "application/json",
      "content-type": "application/json",
      "Wechatpay-Serial": c.VERIFY_ID,
    },
    signal: AbortSignal.timeout(9000),
  });
  const raw = await response.text();
  verify(response.headers, raw, c);
  if (!response.ok) throw new PublicError("微信支付暂未接受该订单，请稍后重试。");
  return JSON.parse(raw);
}

// Historical per-contact orders can still be queried, settled and refunded.
async function checkout() {
  throw new PublicError("按次付费已停止新开，请查原订单或选择本次对接方案。");
}

async function checkoutTrial({ owner, assistantId, orderId, rpc, env = process.env }, input) {
  if (!isSandboxEnabled(env)) {
    throw new PublicError("仅隔离试用支持模拟支付，正式收费暂未开放。");
  }
  const order = await rpc(owner, "billing", {
    ...input,
    assistantId,
    orderId,
    provider: "local_sandbox",
    merchant: "local-sandbox",
    appId: "local-sandbox",
  });
  return { ...order, mode: "local_sandbox" };
}

function checkoutSubscription(args) {
  return checkoutTrial(args, {
    action: "subscribeOrder",
    amountCents: TRIAL_SUBSCRIPTION_CENTS,
    nonRefundableAck: args.nonRefundableAck === true,
  });
}

function checkoutCommission(args) {
  return checkoutTrial(args, {
    action: "commissionOrder",
    dealId: args.dealId,
    version: args.version,
  });
}

async function verifyTargetOrder({
  op,
  owner,
  orderId,
  rpc,
  env = process.env,
  wxRequest = request,
  sandboxConfirm = false,
}) {
  const existing = await rpc(owner, op, { action: "orderLookup", orderId });
  if (existing.status === "paid") {
    return rpc(owner, op, {
      action: "paySettle",
      orderId,
      cents: existing.amountCents,
      provider: existing.provider,
      merchant: existing.merchantId,
      receipt: existing.receiptRef || `paid:${orderId}`,
    });
  }
  if (existing.provider === "local_sandbox") {
    if (!isSandboxEnabled(env) || !sandboxConfirm) {
      return { orderId, paid: false, status: existing.status };
    }
    return rpc(owner, op, {
      action: "paySettle",
      orderId,
      cents: existing.amountCents,
      provider: "local_sandbox",
      merchant: "local-sandbox",
      receipt: `sandbox_${orderId.replace(/-/g, "").slice(0, 16)}`,
    });
  }
  if (!isLiveEnabled(env)) throw new PublicError("微信支付核验尚未在当前环境开通。");
  const c = config(env);
  if (existing.merchantId !== c.MCH_ID || existing.appId !== c.APP_ID) {
    throw new PublicError("订单收款商户配置已变更，请联系平台核对。");
  }
  const serial = orderId.replace(/-/g, "");
  const queried = await wxRequest(
    "GET",
    `/v3/pay/transactions/out-trade-no/${serial}?mchid=${encodeURIComponent(c.MCH_ID)}`,
    null,
    c,
  );
  if (queried.out_trade_no !== serial || queried.appid !== c.APP_ID || queried.mchid !== c.MCH_ID) {
    throw new PublicError("微信订单信息与本单不符。");
  }
  if (queried.trade_state === "SUCCESS") {
    const settled = trade(queried, c);
    if (settled.ownerId !== owner) throw new PublicError("微信付款人与当前账号不符。");
    return rpc(owner, op, {
      action: "paySettle",
      orderId: settled.orderId,
      cents: settled.cents,
      provider: "wechat_jsapi",
      merchant: c.MCH_ID,
      receipt: settled.receipt,
    });
  }
  if (queried.trade_state === "CLOSED") {
    return rpc(owner, op, { action: "payClose", orderId });
  }
  return { orderId, paid: false, status: queried.trade_state || existing.status };
}

function verifyOrder(args) {
  return verifyTargetOrder({ ...args, op: "brokerMatch" });
}

function verifyDirectOrder(args) {
  return verifyTargetOrder({ ...args, op: "directConnect" });
}

async function verifyBillingOrder({
  lookupAction,
  settleAction,
  closeAction,
  owner,
  orderId,
  rpc,
  env = process.env,
  wxRequest = request,
  sandboxConfirm = false,
}) {
  const existing = await rpc(owner, "billing", { action: lookupAction, orderId });
  if (existing.status === "paid") {
    return rpc(owner, "billing", {
      action: settleAction,
      orderId,
      cents: Number(existing.amountCents),
      provider: existing.provider,
      merchant: existing.merchantId,
      appId: existing.appId,
      receipt: existing.receiptRef || `paid:${orderId}`,
    });
  }
  if (existing.provider === "local_sandbox") {
    if (existing.status !== "pending" || !isSandboxEnabled(env) || !sandboxConfirm) {
      return { orderId, paid: false, status: existing.status };
    }
    return rpc(owner, "billing", {
      action: settleAction,
      orderId,
      cents: Number(existing.amountCents),
      provider: "local_sandbox",
      merchant: "local-sandbox",
      appId: existing.appId,
      receipt: `sandbox_${orderId.replace(/-/g, "")}`,
    });
  }
  if (!isLiveEnabled(env)) throw new PublicError("微信支付核验尚未在当前环境开通。");
  const c = config(env);
  if (existing.merchantId !== c.MCH_ID || existing.appId !== c.APP_ID) {
    throw new PublicError("订单收款商户配置已变更，请联系平台核对。");
  }
  const serial = orderId.replace(/-/g, "");
  const queried = await wxRequest(
    "GET",
    `/v3/pay/transactions/out-trade-no/${serial}?mchid=${encodeURIComponent(c.MCH_ID)}`,
    null,
    c,
  );
  if (queried.out_trade_no !== serial || queried.appid !== c.APP_ID || queried.mchid !== c.MCH_ID) {
    throw new PublicError("微信订单信息与本单不符。");
  }
  if (queried.trade_state === "SUCCESS") {
    const settled = trade(queried, c);
    if (settled.ownerId !== owner) throw new PublicError("微信付款人与当前账号不符。");
    return rpc(owner, "billing", {
      action: settleAction,
      orderId: settled.orderId,
      cents: settled.cents,
      provider: "wechat_jsapi",
      merchant: c.MCH_ID,
      appId: c.APP_ID,
      receipt: settled.receipt,
    });
  }
  if (queried.trade_state === "CLOSED") {
    return rpc(owner, "billing", { action: closeAction, orderId });
  }
  return { orderId, paid: false, status: queried.trade_state || existing.status };
}

function verifySubscriptionOrder(args) {
  return verifyBillingOrder({
    ...args,
    lookupAction: "subscribeLookup",
    settleAction: "subscribeSettle",
    closeAction: "subscribeClose",
  });
}

function verifyCommissionOrder(args) {
  return verifyBillingOrder({
    ...args,
    lookupAction: "commissionLookup",
    settleAction: "commissionSettle",
    closeAction: "commissionClose",
  });
}

async function dispatchWebhookRpc(rpc, owner, payload) {
  const routes =
    payload.action === "payRefund"
      ? [
          ["brokerMatch", payload],
          ["directConnect", payload],
        ]
      : [
          ["brokerMatch", payload],
          ["directConnect", payload],
          ["billing", { ...payload, action: "subscribeSettle" }],
          ["billing", { ...payload, action: "commissionSettle" }],
        ];
  let lastError;
  for (const [opName, opPayload] of routes) {
    try {
      return await rpc(owner, opName, opPayload);
    } catch (error) {
      if (String(error?.message || "").includes("支付订单不存在")) {
        lastError = error;
        continue;
      }
      throw error;
    }
  }
  throw lastError || new PublicError("支付订单不存在。");
}

async function handleWebhook(event, rpc, env = process.env) {
  if (!isLiveEnabled(env)) return { statusCode: 503, body: "disabled" };
  if (event.httpMethod !== "POST") return { statusCode: 405, body: "" };
  try {
    const c = config(env);
    const raw = event.isBase64Encoded
      ? Buffer.from(event.body || "", "base64").toString("utf8")
      : String(event.body || "");
    if (!raw || Buffer.byteLength(raw) > 65536) throw new PublicError("支付通知体无效。");
    const parsedType = JSON.parse(raw).event_type;
    if (parsedType === "REFUND.SUCCESS") {
      const refund = notification(event.headers || {}, raw, c, "REFUND.SUCCESS");
      if (
        refund.mchid !== c.MCH_ID ||
        refund.refund_status !== "SUCCESS" ||
        !refund.refund_id ||
        !/^[a-f\d]{32}$/i.test(refund.out_trade_no || "")
      ) {
        throw new PublicError("退款通知信息无效。");
      }
      const orderId = refund.out_trade_no.replace(
        /^(.{8})(.{4})(.{4})(.{4})(.{12})$/,
        "$1-$2-$3-$4-$5",
      );
      await dispatchWebhookRpc(rpc, "__wxpay_webhook__", {
        action: "payRefund",
        orderId,
        refundId: refund.refund_id,
        merchant: c.MCH_ID,
        refundCents: refund.amount?.refund,
      });
      return { statusCode: 204, body: "" };
    }
    const payload = notification(event.headers || {}, raw, c, "TRANSACTION.SUCCESS");
    const settled = trade(payload, c);
    await dispatchWebhookRpc(rpc, settled.ownerId, {
      action: "paySettle",
      orderId: settled.orderId,
      cents: settled.cents,
      provider: "wechat_jsapi",
      merchant: c.MCH_ID,
      appId: c.APP_ID,
      receipt: settled.receipt,
    });
    return { statusCode: 204, body: "" };
  } catch {
    return { statusCode: 400, body: "failure" };
  }
}

module.exports = {
  DEFAULT_FEE_CENTS,
  TRIAL_SUBSCRIPTION_CENTS,
  feeCents,
  subscriptionFeeCents,
  config,
  isLiveEnabled,
  isSandboxEnabled,
  ownerFromOpenId,
  verify,
  notification,
  trade,
  request,
  checkout,
  checkoutDirect: checkout,
  checkoutSubscription,
  checkoutCommission,
  verifyOrder,
  verifyDirectOrder,
  verifySubscriptionOrder,
  verifyCommissionOrder,
  handleWebhook,
};
