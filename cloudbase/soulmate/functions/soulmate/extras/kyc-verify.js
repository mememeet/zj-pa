const crypto = require("node:crypto");
const { PublicError } = require("../business");
const { hashIdCard, sealIdCard, resolveTencentCreds } = require("../broker-credentials");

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
  if (s.length < 8) return "****";
  return `${s.slice(0, 4)}**********${s.slice(-4)}`;
}

function maskPhone(phone) {
  const s = String(phone || "").trim();
  if (s.length !== 11) return "****";
  return `${s.slice(0, 3)}****${s.slice(-4)}`;
}

function sha256Hex(str) {
  return crypto.createHash("sha256").update(str, "utf8").digest("hex");
}

function hmac(key, msg, encoding) {
  return crypto.createHmac("sha256", key).update(msg, "utf8").digest(encoding);
}

async function verifyTencentPhone3Elem({
  name,
  idNumber,
  phone,
  secretId,
  secretKey,
  sessionToken,
}) {
  const host = "faceid.tencentcloudapi.com";
  const service = "faceid";
  const action = "PhoneVerification";
  const version = "2018-03-01";
  const payload = JSON.stringify({ IdCard: idNumber, Name: name, Phone: phone });
  const timestamp = Math.floor(Date.now() / 1000);
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
  const canonicalHeaders = `content-type:application/json; charset=utf-8\nhost:${host}\nx-tc-action:${action.toLowerCase()}\n`;
  const signedHeaders = "content-type;host;x-tc-action";
  const canonicalRequest = [
    "POST",
    "/",
    "",
    canonicalHeaders,
    signedHeaders,
    sha256Hex(payload),
  ].join("\n");
  const credentialScope = `${date}/${service}/tc3_request`;
  const stringToSign = [
    "TC3-HMAC-SHA256",
    String(timestamp),
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");
  const kDate = hmac(`TC3${secretKey}`, date);
  const kService = hmac(kDate, service);
  const kSigning = hmac(kService, "tc3_request");
  const signature = hmac(kSigning, stringToSign, "hex");
  const authorization = `TC3-HMAC-SHA256 Credential=${secretId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const headers = {
    Authorization: authorization,
    "Content-Type": "application/json; charset=utf-8",
    Host: host,
    "X-TC-Action": action,
    "X-TC-Timestamp": String(timestamp),
    "X-TC-Version": version,
  };
  if (sessionToken) headers["X-TC-Token"] = sessionToken;

  const res = await fetch(`https://${host}/`, {
    method: "POST",
    headers,
    body: payload,
    signal: AbortSignal.timeout(10000),
  });
  const json = await res.json();
  const body = json?.Response || {};
  if (body.Error) {
    throw new PublicError(body.Error.Message || "实名核验服务暂时不可用，请稍后重试。");
  }
  const matched = String(body.Result) === "0";
  return {
    channel: "tencent_phone_3elem",
    verdict: matched ? "verified" : "failed",
    providerRequestId: String(body.RequestId || ""),
    reason: String(body.Description || (matched ? "三要素核验一致" : "姓名、证件号或手机号不一致")),
  };
}

async function submitKycVerification(
  arg,
  { id, string, requireValue, call, getVerifier, box, idHashSecret } = {},
) {
  requireValue(arg.agreed === true, "请先勾选同意实名核验授权声明。");
  const rawMaterials = arg.materialIds;
  const hasMaterials =
    rawMaterials &&
    typeof rawMaterials === "object" &&
    !Array.isArray(rawMaterials) &&
    (rawMaterials.id_card_front || rawMaterials.id_card_back);

  const salt = idHashSecret || process.env.SOULMATE_ENCRYPTION_KEY || "broker-kyc-default-salt";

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

    return call("recordKycVerification", {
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
  const creds = resolveTencentCreds(process.env);

  let outcome;
  if (creds) {
    outcome = await verifyTencentPhone3Elem({
      name,
      idNumber,
      phone,
      secretId: creds.secretId,
      secretKey: creds.secretKey,
      sessionToken: creds.sessionToken,
    });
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
  return saved;
}

module.exports = {
  isValidChinaId,
  maskName,
  maskId,
  maskPhone,
  submitKycVerification,
};
