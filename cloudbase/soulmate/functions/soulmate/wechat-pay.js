const crypto = require("node:crypto");
const { PublicError } = require("./business");

const DEFAULT_FEE_CENTS = 990; // 历史单次兼容默认
const DEFAULT_SUBSCRIPTION_FEE_CENTS = 9900; // 角色月度订阅默认 99.00 元 / 30 天（不退费）

function feeCents(env = process.env) {
  const raw = env.ANJIA_GROUP_FEE_CENTS;
  if (raw === undefined || raw === "") return DEFAULT_FEE_CENTS;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 1000000) return DEFAULT_FEE_CENTS;
  return parsed;
}

function subscriptionFeeCents(env = process.env) {
  const raw = env.ANJIA_SUBSCRIPTION_FEE_CENTS;
  if (raw === undefined || raw === "") return DEFAULT_SUBSCRIPTION_FEE_CENTS;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 1000000) {
    return DEFAULT_SUBSCRIPTION_FEE_CENTS;
  }
  return parsed;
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

function signMiniProgram(appId, prepayId, privateKey) {
  const timeStamp = String(Math.floor(Date.now() / 1000));
  const nonceStr = crypto.randomBytes(16).toString("hex");
  const pkg = `prepay_id=${prepayId}`;
  const paySign = crypto
    .sign("RSA-SHA256", Buffer.from([appId, timeStamp, nonceStr, pkg, ""].join("\n")), privateKey)
    .toString("base64");
  return { timeStamp, nonceStr, package: pkg, signType: "RSA", paySign };
}

async function checkoutTarget({
  op,
  idField,
  targetId,
  resultKey,
  description,
  owner,
  assistantId,
  orderId,
  platform = {},
  rpc,
  env = process.env,
  wxRequest = request,
}) {
  if (isLiveEnabled(env)) {
    const c = config(env);
    if (!platform.WX_OPENID || platform.WX_APPID !== c.APP_ID) {
      throw new PublicError("请在微信小程序内完成微信支付。");
    }
    if (ownerFromOpenId(c.APP_ID, platform.WX_OPENID) !== owner) {
      throw new PublicError("当前登录身份与微信支付账号不一致。");
    }
    const order = await rpc(owner, op, {
      assistantId,
      action: "payOrder",
      [idField]: targetId,
      ...(orderId ? { orderId } : {}),
      provider: "wechat_jsapi",
      merchant: c.MCH_ID,
      appId: c.APP_ID,
    });
    if (order.paid) return { paid: true, orderId: order.orderId, [resultKey]: order[resultKey] };
    const serial = order.orderId.replace(/-/g, "");
    const prepay = await wxRequest(
      "POST",
      "/v3/pay/transactions/jsapi",
      {
        appid: c.APP_ID,
        mchid: c.MCH_ID,
        description,
        out_trade_no: serial,
        notify_url: c.NOTIFY_URL,
        amount: { total: order.amountCents, currency: "CNY" },
        payer: { openid: platform.WX_OPENID },
      },
      c,
    );
    if (typeof prepay?.prepay_id !== "string" || !prepay.prepay_id) {
      throw new PublicError("微信支付未返回预支付单号，请重试。");
    }
    const latest = await rpc(owner, op, {
      assistantId,
      action: "payOrder",
      [idField]: targetId,
      orderId: order.orderId,
      provider: "wechat_jsapi",
      merchant: c.MCH_ID,
      appId: c.APP_ID,
    });
    if (latest.paid) return { paid: true, orderId: latest.orderId, [resultKey]: latest[resultKey] };
    return {
      paid: false,
      mode: "wechat_jsapi",
      orderId: order.orderId,
      amountCents: order.amountCents,
      paymentParams: signMiniProgram(c.APP_ID, prepay.prepay_id, c.PRIVATE_KEY),
    };
  }
  if (isSandboxEnabled(env)) {
    const order = await rpc(owner, op, {
      assistantId,
      action: "payOrder",
      [idField]: targetId,
      ...(orderId ? { orderId } : {}),
      provider: "local_sandbox",
      merchant: "local-sandbox",
      appId: platform.WX_APPID || "local-sandbox",
    });
    if (order.paid) return { paid: true, orderId: order.orderId, [resultKey]: order[resultKey] };
    return {
      paid: false,
      mode: "local_sandbox",
      orderId: order.orderId,
      amountCents: order.amountCents,
    };
  }
  throw new PublicError("微信支付尚未在当前环境开通。");
}

function checkout(args) {
  return checkoutTarget({
    ...args,
    op: "brokerMatch",
    idField: "matchId",
    targetId: args.matchId,
    resultKey: "match",
    description: "安家知己三方沟通服务费",
  });
}

function checkoutDirect(args) {
  return checkoutTarget({
    ...args,
    op: "directConnect",
    idField: "connectId",
    targetId: args.connectId,
    resultKey: "connect",
    description: "安家知己买卖直聊服务费",
  });
}

async function checkoutBillingOrder({
  orderAction,
  orderParams,
  description,
  resultKey,
  owner,
  assistantId,
  orderId,
  platform = {},
  rpc,
  env = process.env,
  wxRequest = request,
}) {
  if (isLiveEnabled(env)) {
    const c = config(env);
    if (!platform.WX_OPENID || platform.WX_APPID !== c.APP_ID) {
      throw new PublicError("请在微信小程序内完成微信支付。");
    }
    if (ownerFromOpenId(c.APP_ID, platform.WX_OPENID) !== owner) {
      throw new PublicError("当前登录身份与微信支付账号不一致。");
    }
    const order = await rpc(owner, "billing", {
      assistantId,
      action: orderAction,
      ...orderParams,
      ...(orderId ? { orderId } : {}),
      provider: "wechat_jsapi",
      merchant: c.MCH_ID,
      appId: c.APP_ID,
    });
    if (order.paid) return { paid: true, orderId: order.orderId, [resultKey]: order[resultKey] };
    const serial = order.orderId.replace(/-/g, "");
    const prepay = await wxRequest(
      "POST",
      "/v3/pay/transactions/jsapi",
      {
        appid: c.APP_ID,
        mchid: c.MCH_ID,
        description,
        out_trade_no: serial,
        notify_url: c.NOTIFY_URL,
        amount: { total: Number(order.amountCents), currency: "CNY" },
        payer: { openid: platform.WX_OPENID },
      },
      c,
    );
    if (typeof prepay?.prepay_id !== "string" || !prepay.prepay_id) {
      throw new PublicError("微信支付未返回预支付单号，请重试。");
    }
    return {
      paid: false,
      mode: "wechat_jsapi",
      orderId: order.orderId,
      amountCents: Number(order.amountCents),
      paymentParams: signMiniProgram(c.APP_ID, prepay.prepay_id, c.PRIVATE_KEY),
    };
  }
  if (isSandboxEnabled(env)) {
    const order = await rpc(owner, "billing", {
      assistantId,
      action: orderAction,
      ...orderParams,
      ...(orderId ? { orderId } : {}),
      provider: "local_sandbox",
      merchant: "local-sandbox",
      appId: platform.WX_APPID || "local-sandbox",
    });
    if (order.paid) return { paid: true, orderId: order.orderId, [resultKey]: order[resultKey] };
    return {
      paid: false,
      mode: "local_sandbox",
      orderId: order.orderId,
      amountCents: Number(order.amountCents),
    };
  }
  throw new PublicError("微信支付尚未在当前环境开通。");
}

function checkoutSubscription({
  owner,
  assistantId,
  orderId,
  targetKind,
  targetId,
  nonRefundableAck = false,
  platform,
  rpc,
  env = process.env,
  wxRequest = request,
}) {
  return checkoutBillingOrder({
    orderAction: "subscribeOrder",
    orderParams: {
      amountCents: subscriptionFeeCents(env),
      nonRefundableAck: nonRefundableAck === true,
      ...(targetKind ? { targetKind, targetId } : {}),
    },
    description: "安家知己角色月度订阅（30天·不退费）",
    resultKey: "subscription",
    owner,
    assistantId,
    orderId,
    platform,
    rpc,
    env,
    wxRequest,
  });
}

function checkoutCommission({
  owner,
  assistantId,
  dealId,
  orderId,
  platform,
  rpc,
  env = process.env,
  wxRequest = request,
}) {
  return checkoutBillingOrder({
    orderAction: "commissionOrder",
    orderParams: { dealId },
    description: "安家知己成交千分之一手续费",
    resultKey: "deal",
    owner,
    assistantId,
    orderId,
    platform,
    rpc,
    env,
    wxRequest,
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
      receipt: existing.receiptRef || `paid:${orderId}`,
    });
  }
  if (existing.provider === "local_sandbox") {
    if (!isSandboxEnabled(env) || !sandboxConfirm) {
      return { orderId, paid: false, status: existing.status };
    }
    return rpc(owner, "billing", {
      action: settleAction,
      orderId,
      cents: Number(existing.amountCents),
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
    return rpc(owner, "billing", {
      action: settleAction,
      orderId: settled.orderId,
      cents: settled.cents,
      provider: "wechat_jsapi",
      merchant: c.MCH_ID,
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
      receipt: settled.receipt,
    });
    return { statusCode: 204, body: "" };
  } catch {
    return { statusCode: 400, body: "failure" };
  }
}

module.exports = {
  DEFAULT_FEE_CENTS,
  DEFAULT_SUBSCRIPTION_FEE_CENTS,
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
  signMiniProgram,
  checkout,
  checkoutDirect,
  checkoutSubscription,
  checkoutCommission,
  verifyOrder,
  verifyDirectOrder,
  verifySubscriptionOrder,
  verifyCommissionOrder,
  handleWebhook,
};
