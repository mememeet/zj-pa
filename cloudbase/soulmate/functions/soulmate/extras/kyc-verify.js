const crypto = require("node:crypto");
const { PublicError } = require("../business");
const {
  hashIdCard,
  sealIdCard,
  resolveTencentCreds,
  callTencentApi,
} = require("./broker-credentials");

const DEFAULT_EID_APP_ID = "wx0e2cb0b052a91c92";
const SANDBOX_SAMPLE_ID = "110105199208184560";
const ID_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
const ID_CHECKS = ["1", "0", "X", "9", "8", "7", "6", "5", "4", "3", "2"];

function isValidChinaId(raw) {
  const id = String(raw || "")
    .trim()
    .toUpperCase();
  if (!/^\d{17}[\dX]$/.test(id)) return false;
  const year = Number(id.slice(6, 10));
  const month = Number(id.slice(10, 12));
  const day = Number(id.slice(12, 14));
  const d = new Date(Date.UTC(year, month - 1, day));
  if (
    year < 1900 ||
    year > new Date().getUTCFullYear() ||
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() + 1 !== month ||
    d.getUTCDate() !== day
  )
    return false;
  let sum = 0;
  for (let i = 0; i < 17; i++) sum += Number(id[i]) * ID_WEIGHTS[i];
  return ID_CHECKS[sum % 11] === id[17];
}

function maskName(name) {
  const s = String(name || "").trim();
  if (s.length <= 1) return s;
  if (s.length === 2) return `${s[0]}*`;
  return `${s[0]}${"*".repeat(Math.min(s.length - 2, 4))}${s[s.length - 1]}`;
}

function maskId(id) {
  const s = String(id || "")
    .trim()
    .toUpperCase();
  if (s.length < 8) return "";
  return `${s.slice(0, 4)}**********${s.slice(-4)}`;
}

function maskPhone(phone) {
  const s = String(phone || "").trim();
  if (s.length !== 11) return "";
  return `${s.slice(0, 3)}****${s.slice(-4)}`;
}

function hmac(key, msg, encoding) {
  return crypto.createHmac("sha256", key).update(msg, "utf8").digest(encoding);
}

function resolveEidConfig(env = process.env) {
  const merchantId = (env.TENCENT_EID_MERCHANT_ID || env.BROKER_EID_MERCHANT_ID || "").trim();
  const eidCreds =
    env.TENCENT_EID_SECRET_ID && env.TENCENT_EID_SECRET_KEY
      ? {
          secretId: env.TENCENT_EID_SECRET_ID.trim(),
          secretKey: env.TENCENT_EID_SECRET_KEY.trim(),
          sessionToken: undefined,
        }
      : resolveTencentCreds(env);
  const appId = (env.TENCENT_EID_APP_ID || DEFAULT_EID_APP_ID).trim();
  const envVersion = (env.TENCENT_EID_ENV_VERSION || "release").trim();
  const region = (env.BROKER_VERIFY_REGION || "").trim();
  return {
    configured: Boolean(merchantId && eidCreds),
    merchantId,
    creds: eidCreds,
    appId,
    envVersion: ["develop", "trial", "release"].includes(envVersion) ? envVersion : "release",
    region,
  };
}

function resolveKycCapabilities(env = process.env, { isolatedSandbox = false } = {}) {
  const eidCfg = resolveEidConfig(env);
  const eid = eidCfg.configured || Boolean(isolatedSandbox);
  return {
    eid,
    eidAppId: eidCfg.appId,
    phone3Elem: false,
    phone3ElemRealtime: false,
    wechatPhone: false,
    defaultMethod: "eid",
  };
}

async function verifyTencentPhone3Elem({
  name,
  idNumber,
  phone,
  secretId,
  secretKey,
  sessionToken,
  region,
}) {
  const body = await callTencentApi({
    secretId,
    secretKey,
    sessionToken,
    service: "faceid",
    host: "faceid.tencentcloudapi.com",
    action: "PhoneVerification",
    version: "2018-03-01",
    region,
    payload: { IdCard: idNumber, Name: name, Phone: phone },
    scene: "手机号实名核验",
  });
  const matched = String(body.Result) === "0";
  return {
    channel: "tencent_phone_3elem",
    verdict: matched ? "verified" : "failed",
    providerRequestId: String(body.RequestId || ""),
    reason: String(
      body.Description || (matched ? "三要素核验一致" : "姓名、身份证号或手机号不一致"),
    ),
  };
}

async function initKycEid(
  arg,
  { string, requireValue, call, getVerifier, box, env = process.env } = {},
) {
  requireValue(arg.agreed === true, "请先勾选同意实名核验授权声明。");
  const claimedName = string(arg.name || "", 30);
  const claimedId = string(arg.idNumber || "", 20).toUpperCase();
  if (claimedName || claimedId) {
    requireValue(
      claimedName.length >= 2 && /^[\u4e00-\u9fa5·•A-Za-z\s]{2,30}$/.test(claimedName),
      "请填写有效的本人真实姓名。",
    );
    requireValue(isValidChinaId(claimedId), "请输入有效的 18 位中国大陆身份证号。");
  }

  const eidCfg = resolveEidConfig(env);
  const verifier = typeof getVerifier === "function" ? await getVerifier() : null;
  const isSandbox = !eidCfg.configured && verifier?.provider === "sandbox";

  let eidToken = "";
  let channel = "tencent_eid";
  if (eidCfg.configured) {
    const inputType = claimedName && claimedId ? "4" : "1";
    const payload = {
      MerchantId: eidCfg.merchantId,
      Config: {
        InputType: inputType,
      },
      ...(claimedName && claimedId ? { Name: claimedName, IdCard: claimedId } : {}),
    };
    const res = await callTencentApi({
      secretId: eidCfg.creds.secretId,
      secretKey: eidCfg.creds.secretKey,
      sessionToken: eidCfg.creds.sessionToken,
      service: "faceid",
      host: "faceid.tencentcloudapi.com",
      action: "GetEidToken",
      version: "2018-03-01",
      region: eidCfg.region,
      payload,
      scene: "微信实人核身（E证通）",
    });
    eidToken = String(res.EidToken || "").trim();
    requireValue(eidToken.length >= 8, "未能创建实人核身会话，请稍后重试。");
  } else if (isSandbox) {
    eidToken = `sandbox-eid-${crypto.randomUUID()}`;
    channel = "isolated_sample";
  } else {
    throw new PublicError("微信实人核身（E证通）尚未开通，请改用手机号实名核验。");
  }

  const claimedIdEncrypted = claimedId && box ? sealIdCard(claimedId, box) : "";
  await call("createKycEidSession", {
    eidToken,
    channel,
    claimedName,
    claimedIdEncrypted,
    ttlSeconds: 600,
  });

  return {
    eidToken,
    appId: eidCfg.appId,
    envVersion: eidCfg.envVersion,
    embedded: true,
    sandbox: isSandbox,
  };
}

async function confirmKycEid(
  arg,
  { string, requireValue, call, box, idHashSecret, env = process.env } = {},
) {
  const eidToken = string(arg.eidToken || "", 200);
  requireValue(eidToken.length >= 8, "实名核验会话无效，请重新发起。");

  const session = await call("resolveKycEidSession", { eidToken });
  const salt = idHashSecret || env.SOULMATE_ENCRYPTION_KEY || "broker-kyc-default-salt";

  if (session.status === "verified") {
    const status = await call("identityStatus", {});
    return {
      ...status,
      capabilities: resolveKycCapabilities(env, { isolatedSandbox: Boolean(status?.isolated) }),
    };
  }

  let unsealedClaimedId = "";
  if (session.claimedIdEncrypted && box && typeof box.open === "function") {
    try {
      unsealedClaimedId = box.open(session.claimedIdEncrypted).trim().toUpperCase();
    } catch {
      unsealedClaimedId = "";
    }
  }

  if (session.channel === "isolated_sample") {
    const finalName = (session.claimedName || "林清").trim();
    const finalId = isValidChinaId(unsealedClaimedId) ? unsealedClaimedId : SANDBOX_SAMPLE_ID;
    const idCardHash = hashIdCard(finalId, salt);
    const saved = await call("recordKycVerification", {
      channel: "isolated_sample",
      verdict: "verified",
      verifiedName: finalName,
      maskedName: maskName(finalName),
      maskedId: maskId(finalId),
      maskedPhone: "",
      identityHash: idCardHash,
      idCardHash,
      idCardEncrypted: box ? sealIdCard(finalId, box) : "",
      idCardValidUntil: "长期",
      eidToken,
      verification: {
        provider: "sandbox",
        method: "tencent_eid",
        checked_at: new Date().toISOString(),
      },
      providerRequestId: eidToken,
      reason: "隔离联调微信实人核身（E证通）通过",
    });
    return {
      ...saved,
      capabilities: resolveKycCapabilities(env, { isolatedSandbox: true }),
    };
  }

  const eidCfg = resolveEidConfig(env);
  requireValue(eidCfg.configured, "微信实人核身（E证通）服务暂不可用，请稍后重试。");

  const res = await callTencentApi({
    secretId: eidCfg.creds.secretId,
    secretKey: eidCfg.creds.secretKey,
    sessionToken: eidCfg.creds.sessionToken,
    service: "faceid",
    host: "faceid.tencentcloudapi.com",
    action: "GetEidResult",
    version: "2018-03-01",
    region: eidCfg.region,
    payload: {
      EidToken: eidToken,
      // Only fetch text verdict/fields; never pull raw ID card or face images to our server.
      InfoType: "1",
    },
    scene: "获取微信实人核身结果",
  });

  const text = res?.Text || {};
  const errCodeRaw = text.ErrCode;
  if (errCodeRaw === undefined || errCodeRaw === null || String(errCodeRaw) === "") {
    throw new PublicError("尚未完成微信实人核身，请在实人认证页面完成刷脸后返回。");
  }
  const errCode = Number(errCodeRaw);
  const errMsg = String(text.ErrMsg || "").trim();
  if (errCode !== 0) {
    if (errCode === -1 || /未完成|取消|未核身/.test(errMsg)) {
      throw new PublicError("尚未完成微信实人核身，请重新发起并在微信实人页面完成刷脸。");
    }
    const failHash = hmac(salt, `eid-fail:${eidToken}`, "hex");
    await call("recordKycVerification", {
      channel: "tencent_eid",
      verdict: "failed",
      verifiedName: "",
      maskedName: session.claimedName ? maskName(session.claimedName) : "",
      maskedId: unsealedClaimedId ? maskId(unsealedClaimedId) : "",
      maskedPhone: "",
      identityHash: failHash,
      eidToken,
      providerRequestId: String(res.RequestId || ""),
      reason: errMsg || "微信实人核身未通过",
    });
    throw new PublicError(errMsg || "微信实人核身未通过，请确认本人操作后重试。");
  }

  const textName = String(text.Name || text.OcrName || "").trim();
  const finalName =
    textName && !/\*/.test(textName) ? textName : String(session.claimedName || textName).trim();
  const textId = String(text.IdCard || text.OcrIdCard || "")
    .trim()
    .toUpperCase();
  const rawId = isValidChinaId(textId)
    ? textId
    : isValidChinaId(unsealedClaimedId)
      ? unsealedClaimedId
      : textId;
  const validUntil = String(text.OcrValidDate || "").trim();
  const hasFullId = isValidChinaId(rawId);
  const idCardHash = hasFullId
    ? hashIdCard(rawId, salt)
    : hmac(salt, `eid-verified:${eidToken}`, "hex");
  const idCardEncrypted = hasFullId && box ? sealIdCard(rawId, box) : "";
  const maskedIdValue = hasFullId ? maskId(rawId) : maskId(rawId) || "已实人核验";

  const saved = await call("recordKycVerification", {
    channel: "tencent_eid",
    verdict: "verified",
    verifiedName: finalName,
    maskedName: finalName ? maskName(finalName) : "已实人认证",
    maskedId: maskedIdValue,
    maskedPhone: "",
    identityHash: idCardHash,
    idCardHash,
    idCardEncrypted,
    idCardValidUntil: validUntil,
    eidToken,
    verification: {
      provider: "tencent-cloud",
      method: "tencent_eid",
      live_status: text.LiveStatus ?? null,
      compare_status: text.CompareStatus ?? null,
      sim: text.Sim ?? null,
      checked_at: new Date().toISOString(),
    },
    providerRequestId: String(res.RequestId || ""),
    reason: "微信实人核身（E证通）通过",
  });

  return {
    ...saved,
    capabilities: resolveKycCapabilities(env, { isolatedSandbox: Boolean(saved?.isolated) }),
  };
}

async function submitKycVerification(
  arg,
  { id, string, requireValue, call, getVerifier, box, idHashSecret, env = process.env } = {},
) {
  requireValue(arg.agreed === true, "请先勾选同意实名核验授权声明。");
  const rawMaterials = arg.materialIds;
  const hasMaterials =
    rawMaterials &&
    typeof rawMaterials === "object" &&
    !Array.isArray(rawMaterials) &&
    (rawMaterials.id_card_front || rawMaterials.id_card_back);

  const salt = idHashSecret || env.SOULMATE_ENCRYPTION_KEY || "broker-kyc-default-salt";

  // Backward compatibility for older miniprogram builds still uploading ID card images.
  if (hasMaterials) {
    requireValue(
      Boolean(rawMaterials.id_card_front && rawMaterials.id_card_back),
      "请先上传居民身份证人像面和国徽面照片。",
    );
    const materialIds = {
      id_card_front: id(rawMaterials.id_card_front),
      id_card_back: id(rawMaterials.id_card_back),
    };
    const claimedName = string(arg.name || "", 30);
    const claimedId = string(arg.idNumber || "", 20).toUpperCase();
    const claimedValidUntil = string(arg.idCardValidUntil || "", 40);
    const phone = string(arg.phone || "", 20);
    if (phone) {
      requireValue(/^1[3-9]\d{9}$/.test(phone), "请输入有效的 11 位本人实名手机号。");
    }

    const materials = await call("brokerMaterialResolve", { materialIds });
    const verifier = typeof getVerifier === "function" ? await getVerifier() : null;
    requireValue(Boolean(verifier), "证照核验服务暂不可用，请保留资料，稍后重试。");

    const identity = await verifier.verifyIdentity({
      name: claimedName,
      idNumber: claimedId,
      idCardValidUntil: claimedValidUntil,
      materials,
    });
    if (identity.blockers.length > 0) {
      throw new PublicError(identity.blockers[0]);
    }

    const finalName = (identity.ocr_name || claimedName).trim();
    const finalId = (identity._normalizedId || claimedId).trim().toUpperCase();
    const finalValidUntil = (identity.valid_until || claimedValidUntil).trim();
    requireValue(finalName.length >= 2, "未能识别居民身份证姓名，请核对后重试。");
    requireValue(isValidChinaId(finalId), "请输入有效的 18 位中国大陆身份证号。");

    const idCardHash = hashIdCard(finalId, salt);
    const idCardEncrypted = box ? sealIdCard(finalId, box) : "";
    const channel = verifier.provider === "sandbox" ? "isolated_sample" : "tencent_idcard_ocr";

    const saved = await call("recordKycVerification", {
      channel,
      verdict: "verified",
      verifiedName: finalName,
      maskedName: maskName(finalName),
      maskedId: maskId(finalId),
      maskedPhone: phone ? maskPhone(phone) : "",
      identityHash: idCardHash,
      idCardHash,
      idCardEncrypted,
      idCardValidUntil: finalValidUntil,
      materials,
      verification: {
        provider: verifier.provider,
        checked_at: new Date().toISOString(),
        identity,
      },
      providerRequestId: "",
      reason: "身份证OCR与实名核验一致",
    });
    return {
      ...saved,
      capabilities: resolveKycCapabilities(env, { isolatedSandbox: Boolean(saved?.isolated) }),
    };
  }

  const name = string(arg.name || "", 30);
  const idNumber = string(arg.idNumber || "", 20).toUpperCase();
  const phone = string(arg.phone || "", 20);
  requireValue(
    name.length >= 2 && /^[\u4e00-\u9fa5·•A-Za-z\s]{2,30}$/.test(name),
    "请填写有效的本人真实姓名。",
  );
  requireValue(isValidChinaId(idNumber), "请输入有效的 18 位中国大陆身份证号。");
  requireValue(/^1[3-9]\d{9}$/.test(phone), "请输入有效的 11 位本人实名手机号。");

  const identityHash = hmac(salt, `${name}|${idNumber}|${phone}`, "hex");
  const idCardHash = hashIdCard(idNumber, salt);
  const idCardEncrypted = box ? sealIdCard(idNumber, box) : "";
  const creds = resolveTencentCreds(env);
  const verifier = !creds && typeof getVerifier === "function" ? await getVerifier() : null;

  let outcome;
  if (creds) {
    outcome = await verifyTencentPhone3Elem({
      name,
      idNumber,
      phone,
      secretId: creds.secretId,
      secretKey: creds.secretKey,
      sessionToken: creds.sessionToken,
      region: (env.BROKER_VERIFY_REGION || "").trim(),
    });
  } else if (verifier?.provider === "sandbox") {
    outcome = {
      channel: "isolated_sample",
      verdict: "verified",
      providerRequestId: "",
      reason: "隔离联调三要素实名核验一致",
    };
  } else {
    outcome = {
      channel: "manual_review",
      verdict: "pending",
      providerRequestId: "",
      reason: "已提交实名核验资料，等待审核确认",
    };
  }

  const saved = await call("recordKycVerification", {
    channel: outcome.channel,
    verdict: outcome.verdict,
    verifiedName: name,
    maskedName: maskName(name),
    maskedId: maskId(idNumber),
    maskedPhone: maskPhone(phone),
    identityHash,
    idCardHash,
    idCardEncrypted,
    providerRequestId: outcome.providerRequestId,
    reason: outcome.reason,
  });

  if (outcome.verdict === "failed") {
    throw new PublicError(outcome.reason || "姓名、身份证号与手机号不一致，请核对后重试。");
  }
  return {
    ...saved,
    capabilities: resolveKycCapabilities(env, { isolatedSandbox: Boolean(saved?.isolated) }),
  };
}

module.exports = {
  DEFAULT_EID_APP_ID,
  isValidChinaId,
  maskName,
  maskId,
  maskPhone,
  resolveEidConfig,
  resolveKycCapabilities,
  initKycEid,
  confirmKycEid,
  submitKycVerification,
};
