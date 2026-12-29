const crypto = require("node:crypto");
const { PublicError } = require("../business");

const VALID_PROVINCE_CODES = new Set([
  "11",
  "12",
  "13",
  "14",
  "15",
  "21",
  "22",
  "23",
  "31",
  "32",
  "33",
  "34",
  "35",
  "36",
  "37",
  "41",
  "42",
  "43",
  "44",
  "45",
  "46",
  "50",
  "51",
  "52",
  "53",
  "54",
  "61",
  "62",
  "63",
  "64",
  "65",
  "71",
  "81",
  "82",
]);

const ID_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
const ID_CHECK_CHARS = ["1", "0", "X", "9", "8", "7", "6", "5", "4", "3", "2"];

const USCC_CHARS = "0123456789ABCDEFGHJKLMNPQRTUWXY";
const USCC_WEIGHTS = [1, 3, 9, 27, 19, 26, 16, 17, 20, 29, 25, 13, 8, 24, 10, 30, 28];

const CERT_TYPES = {
  national_broker: "全国房地产经纪人职业资格证",
  national_associate: "全国房地产经纪人协理职业资格证",
  local_card: "地方房地产经纪行业从业信息卡",
};

const OFFICIAL_AUTHORITY_LINKS = [
  {
    id: "cpta",
    label: "中国人事考试网 · 职业资格证书查验",
    url: "https://www.cpta.com.cn/",
    scope: "national",
  },
  {
    id: "cirea",
    label: "中房学 · 房地产经纪专业人员信用档案",
    url: "https://www.cirea.org.cn/",
    scope: "national",
  },
  {
    id: "gsxt",
    label: "国家企业信用信息公示系统",
    url: "https://www.gsxt.gov.cn/",
    scope: "agency",
  },
];

const OFFICIAL_QR_DOMAINS = [
  "cpta.com.cn",
  "cirea.org.cn",
  "breaa.cn",
  "sh.gov.cn",
  "beijing.gov.cn",
  "sz.gov.cn",
  "gz.gov.cn",
  "hz.gov.cn",
  "gov.cn",
  "zhrealtor.com",
  "srea.org.cn",
  "szrea.com",
];

function validateChineseIdCard(raw, now = new Date()) {
  const id = String(raw || "")
    .trim()
    .toUpperCase();
  if (!/^\d{17}[\dX]$/.test(id)) {
    return { valid: false, reason: "身份证号需为18位有效居民身份证号码。" };
  }
  const province = id.slice(0, 2);
  if (!VALID_PROVINCE_CODES.has(province)) {
    return { valid: false, reason: "身份证号行政区划代码无效。" };
  }
  const year = Number(id.slice(6, 10));
  const month = Number(id.slice(10, 12));
  const day = Number(id.slice(12, 14));
  const birth = new Date(Date.UTC(year, month - 1, day));
  if (
    birth.getUTCFullYear() !== year ||
    birth.getUTCMonth() !== month - 1 ||
    birth.getUTCDate() !== day ||
    year < 1920 ||
    birth > now
  ) {
    return { valid: false, reason: "身份证号出生日期无效。" };
  }
  let sum = 0;
  for (let i = 0; i < 17; i++) sum += Number(id[i]) * ID_WEIGHTS[i];
  const expected = ID_CHECK_CHARS[sum % 11];
  if (id[17] !== expected) {
    return { valid: false, reason: "身份证号校验位不匹配，请核对是否填写错误。" };
  }
  let age = now.getUTCFullYear() - year;
  const mDiff = now.getUTCMonth() + 1 - month;
  if (mDiff < 0 || (mDiff === 0 && now.getUTCDate() < day)) age -= 1;
  if (age < 18) {
    return { valid: false, reason: "房产经纪从业人员需年满18周岁。" };
  }
  const gender = Number(id[16]) % 2 === 1 ? "男" : "女";
  return {
    valid: true,
    normalized: id,
    birthDate: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    age,
    gender,
  };
}

function validateCreditCode(raw) {
  const code = String(raw || "")
    .trim()
    .toUpperCase();
  if (!/^[0-9A-HJ-NPQRTUWXY]{18}$/.test(code)) {
    return { valid: false, reason: "统一社会信用代码需为18位大写字母与数字组合。" };
  }
  let sum = 0;
  for (let i = 0; i < 17; i++) {
    const val = USCC_CHARS.indexOf(code[i]);
    if (val < 0) return { valid: false, reason: "统一社会信用代码包含非法字符。" };
    sum += val * USCC_WEIGHTS[i];
  }
  const checkIndex = (31 - (sum % 31)) % 31;
  if (code[17] !== USCC_CHARS[checkIndex]) {
    return { valid: false, reason: "统一社会信用代码校验位不正确，请核对营业执照。" };
  }
  return { valid: true, normalized: code };
}

function parseDateEnd(text) {
  const s = String(text || "").trim();
  if (!s) return { empty: true };
  if (/长期|永久/.test(s)) return { longTerm: true, expired: false, nearExpiry: false };
  const dateMatches = [...s.matchAll(/(\d{4})[./-](\d{1,2})[./-](\d{1,2})/g)];
  const m = dateMatches[dateMatches.length - 1];
  if (!m) return { invalid: true };
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59));
  if (Number.isNaN(dt.getTime())) return { invalid: true };
  const now = new Date();
  const daysLeft = Math.floor((dt.getTime() - now.getTime()) / 86400000);
  return {
    date: `${m[1]}-${String(m[2]).padStart(2, "0")}-${String(m[3]).padStart(2, "0")}`,
    expired: daysLeft < 0,
    nearExpiry: daysLeft >= 0 && daysLeft <= 30,
    daysLeft,
  };
}

function maskIdCard(raw) {
  const id = String(raw || "")
    .trim()
    .toUpperCase();
  if (id.length < 8) return "";
  return `${id.slice(0, 4)}${"*".repeat(Math.max(4, id.length - 8))}${id.slice(-4)}`;
}

function hashIdCard(raw, secret = "broker-kyc-default-salt") {
  const id = String(raw || "")
    .trim()
    .toUpperCase();
  if (!id) return "";
  return crypto.createHmac("sha256", String(secret)).update(`cn-id:${id}`).digest("hex");
}

function sealIdCard(raw, box) {
  const id = String(raw || "")
    .trim()
    .toUpperCase();
  if (!id || !box || typeof box.seal !== "function") return "";
  return box.seal(id);
}

function validateQrUrl(url) {
  const s = String(url || "").trim();
  if (!s) return { present: false };
  try {
    const parsed = new URL(s);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return { present: true, trusted: false, reason: "二维码链接协议无效。" };
    }
    const host = parsed.hostname.toLowerCase();
    const trusted = OFFICIAL_QR_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
    return { present: true, trusted, host };
  } catch {
    return { present: true, trusted: false, reason: "二维码链接格式无效。" };
  }
}

function markerHint(...items) {
  return items
    .map((x) => (typeof x === "string" ? x : x?.name || ""))
    .join(" ")
    .toUpperCase();
}

function checkItem(code, label, status, detail) {
  return { code, label, status, detail };
}

function tc3Signature({ secretId, secretKey, service, host, action, version, region, payload }) {
  const timestamp = Math.floor(Date.now() / 1000);
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
  const body = JSON.stringify(payload);
  const hashedPayload = crypto.createHash("sha256").update(body).digest("hex");
  const canonicalHeaders = `content-type:application/json; charset=utf-8\nhost:${host}\nx-tc-action:${action.toLowerCase()}\n`;
  const signedHeaders = "content-type;host;x-tc-action";
  const canonicalRequest = ["POST", "/", "", canonicalHeaders, signedHeaders, hashedPayload].join(
    "\n",
  );
  const credentialScope = `${date}/${service}/tc3_request`;
  const stringToSign = [
    "TC3-HMAC-SHA256",
    String(timestamp),
    credentialScope,
    crypto.createHash("sha256").update(canonicalRequest).digest("hex"),
  ].join("\n");
  const hmac = (key, msg) => crypto.createHmac("sha256", key).update(msg).digest();
  const secretDate = hmac(`TC3${secretKey}`, date);
  const secretService = hmac(secretDate, service);
  const secretSigning = hmac(secretService, "tc3_request");
  const signature = crypto.createHmac("sha256", secretSigning).update(stringToSign).digest("hex");
  const authorization = `TC3-HMAC-SHA256 Credential=${secretId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return {
    url: `https://${host}`,
    headers: {
      Authorization: authorization,
      "Content-Type": "application/json; charset=utf-8",
      Host: host,
      "X-TC-Action": action,
      "X-TC-Timestamp": String(timestamp),
      "X-TC-Version": version,
      ...(region ? { "X-TC-Region": region } : {}),
    },
    body,
  };
}

function mapTencentApiError(code, rawMessage, scene = "核验") {
  const c = String(code || "");
  const m = String(rawMessage || "");
  if (
    c.startsWith("AuthFailure") ||
    c.includes("UnauthorizedOperation") ||
    c.includes("UnOpenError") ||
    /未开通|未授权|权限/.test(m)
  ) {
    return `${scene}服务尚未开通或权限配置不足，请联系管理员检查腾讯云核验服务配置。`;
  }
  if (
    c.includes("ResourceInsufficient") ||
    c.includes("FailedOperation.Arrears") ||
    /余额|欠费|资源包/.test(m)
  ) {
    return `${scene}服务额度暂不可用，请稍后重试或联系平台客服。`;
  }
  if (c.includes("RequestLimitExceeded") || /频率|限流/.test(m)) {
    return "当前核验请求较多，请稍后再试。";
  }
  if (
    c.includes("ImageSizeTooLarge") ||
    c.includes("ImageDecodeFailed") ||
    /图片过大|解码/.test(m)
  ) {
    return "证照图片过大或格式不支持，请压缩至 4MB 以内清晰原图后重试。";
  }
  if (c.includes("OcrFailed") || c.includes("NoCardInImage") || c.includes("ImageBlur")) {
    return "未能清晰识别证件内容，请保持光线充足、边角完整后重试。";
  }
  if (c.includes("InvalidParameter") || /参数/.test(m)) {
    return "提交的身份信息格式有误，请核对后重试。";
  }
  if (c === "TIMEOUT" || c === "NETWORK_ERROR") {
    return `${scene}服务响应超时，请检查网络后重试。`;
  }
  return m ? `${scene}失败：${m}` : `${scene}服务暂时不可用，请稍后重试。`;
}

async function callTencentApi({
  secretId,
  secretKey,
  sessionToken,
  service,
  host,
  action,
  version,
  region,
  payload,
  scene = "实名核验",
}) {
  const req = tc3Signature({
    secretId,
    secretKey,
    service,
    host,
    action,
    version,
    region,
    payload,
  });
  if (sessionToken) req.headers["X-TC-Token"] = sessionToken;
  let response;
  try {
    response = await fetch(req.url, {
      method: "POST",
      headers: req.headers,
      body: req.body,
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    const isTimeout = err?.name === "TimeoutError" || err?.name === "AbortError";
    const error = new PublicError(
      mapTencentApiError(isTimeout ? "TIMEOUT" : "NETWORK_ERROR", "", scene),
    );
    error.code = isTimeout ? "TIMEOUT" : "NETWORK_ERROR";
    throw error;
  }
  let json;
  try {
    json = await response.json();
  } catch {
    throw new PublicError(`${scene}服务返回异常，请稍后重试。`);
  }
  if (!response.ok || json?.Response?.Error) {
    const err = json?.Response?.Error;
    const error = new PublicError(mapTencentApiError(err?.Code, err?.Message, scene));
    error.code = err?.Code || "PROVIDER_ERROR";
    throw error;
  }
  return json.Response;
}

function resolveTencentCreds(env = process.env) {
  if (env.BROKER_VERIFY_SECRET_ID && env.BROKER_VERIFY_SECRET_KEY) {
    return {
      secretId: env.BROKER_VERIFY_SECRET_ID.trim(),
      secretKey: env.BROKER_VERIFY_SECRET_KEY.trim(),
      sessionToken: undefined,
    };
  }
  if (env.TENCENTCLOUD_SECRET_ID && env.TENCENTCLOUD_SECRET_KEY) {
    return {
      secretId: env.TENCENTCLOUD_SECRET_ID.trim(),
      secretKey: env.TENCENTCLOUD_SECRET_KEY.trim(),
      sessionToken: undefined,
    };
  }
  if (env.TENCENTCLOUD_SECRETID && env.TENCENTCLOUD_SECRETKEY) {
    return {
      secretId: env.TENCENTCLOUD_SECRETID.trim(),
      secretKey: env.TENCENTCLOUD_SECRETKEY.trim(),
      sessionToken: env.TENCENTCLOUD_SESSIONTOKEN || undefined,
    };
  }
  return null;
}

function createSandboxAdapter() {
  return {
    name: "sandbox",
    async ocrIdCard({ frontFile, backFile, claimedName, claimedIdNumber, claimedValidUntil }) {
      const hint = markerHint(frontFile, backFile);
      if (hint.includes("BLURRY")) {
        return {
          ok: false,
          reason: "身份证照片模糊或存在反光遮挡，请重新拍摄清晰原件。",
          warnings: ["IMAGE_BLURRY"],
        };
      }
      const ocrName = frontFile?.file_id
        ? hint.includes("NAME_MISMATCH")
          ? `${claimedName || "张三"}（不符）`
          : claimedName || "林清"
        : "";
      const ocrIdNumber = frontFile?.file_id ? claimedIdNumber || "110105199208184560" : "";
      const validUntil = backFile?.file_id
        ? hint.includes("EXPIRED")
          ? "2020.01.01-2023.01.01"
          : claimedValidUntil || "2020.05.01-2030.05.01"
        : claimedValidUntil || "";
      return {
        ok: true,
        name: ocrName,
        idNumber: ocrIdNumber,
        validUntil,
        authority: backFile?.file_id ? "公安机关居民身份证签发中心" : "",
        warnings: hint.includes("COPY") ? ["疑似复印件或屏幕翻拍，请人工复核原件。"] : [],
      };
    },
    async verifyFaceAndIdentity({ faceFile, idNumber, name }) {
      const hint = markerHint(faceFile);
      if (hint.includes("LOW_LIVENESS")) {
        return {
          ok: false,
          livenessScore: 42,
          faceMatchScore: 51,
          reason: "人脸比对未通过，请保持光线充足正对镜头重新采集。",
        };
      }
      const idCheck = validateChineseIdCard(idNumber);
      if (!idCheck.valid || !name) {
        return {
          ok: false,
          livenessScore: 95,
          faceMatchScore: 0,
          reason: idCheck.reason || "实名二要素核验未通过。",
        };
      }
      return {
        ok: true,
        livenessScore: 98,
        faceMatchScore: 96,
      };
    },
    async ocrQualification({ certFile, certType, certNo, holderName, validUntil }) {
      const hint = markerHint(certFile);
      if (hint.includes("BLURRY")) {
        return { ok: false, reason: "行业资格证图片模糊，无法识别编号与姓名。" };
      }
      return {
        ok: true,
        certType: certType || "national_broker",
        certNo: certNo || "SH202600888",
        holderName: hint.includes("MISMATCH") ? "其他持证人" : holderName || "林清",
        validUntil: hint.includes("EXPIRED") ? "2022-12-31" : validUntil || "2030-12-31",
      };
    },
    async ocrAndCheckAgency({ licenseFile, companyName, creditCode }) {
      const hint = markerHint(licenseFile);
      if (hint.includes("BLURRY")) {
        return { ok: false, reason: "营业执照照片不清晰，请重新拍摄。" };
      }
      if (hint.includes("REVOKED")) {
        return {
          ok: false,
          enterpriseStatus: "吊销/注销",
          businessScopeMatched: false,
          reason: "工商状态异常（疑似注销或吊销），无法以机构身份入驻。",
        };
      }
      return {
        ok: true,
        companyName: hint.includes("NAME_MISMATCH")
          ? `${companyName || ""}（名称不符）`
          : companyName || "",
        creditCode: creditCode || "",
        enterpriseStatus: "存续",
        businessScopeMatched: !hint.includes("SCOPE_INVALID"),
        businessScope: hint.includes("SCOPE_INVALID")
          ? "一般项目：日用百货销售"
          : "房地产经纪；房地产咨询；住房租赁",
      };
    },
  };
}

function createTencentCloudAdapter({ env, readFileBuffer }) {
  const creds = resolveTencentCreds(env) || {};
  const secretId = creds.secretId;
  const secretKey = creds.secretKey;
  const sessionToken = creds.sessionToken;
  const region = env.BROKER_VERIFY_REGION || "ap-shanghai";

  async function toBase64(file) {
    if (!readFileBuffer || !file?.file_id) {
      throw new Error("缺少证照读取能力");
    }
    const buf = await readFileBuffer(file.file_id);
    return Buffer.from(buf).toString("base64");
  }

  return {
    name: "tencent-cloud",
    async ocrIdCard({ frontFile, backFile, claimedValidUntil }) {
      let name = "";
      let idNumber = "";
      let validUntil = claimedValidUntil || "";
      let authority = "";
      const warnings = [];
      if (frontFile?.file_id) {
        const frontBase64 = await toBase64(frontFile);
        const front = await callTencentApi({
          secretId,
          secretKey,
          sessionToken,
          service: "ocr",
          host: "ocr.tencentcloudapi.com",
          action: "IDCardOCR",
          version: "2018-11-19",
          region,
          payload: {
            ImageBase64: frontBase64,
            CardSide: "FRONT",
            Config: JSON.stringify({ CopyWarn: true, ReshootWarn: true, BorderCheckWarn: true }),
          },
        });
        name = front.Name || "";
        idNumber = front.IdNum || "";
        if (front.AdvancedInfo) {
          try {
            const adv = JSON.parse(front.AdvancedInfo);
            if (Array.isArray(adv.WarnInfos) && adv.WarnInfos.length) {
              warnings.push("证件存在翻拍/复印/边框异常告警，请上传清晰原件照片。");
            }
          } catch {}
        }
      }
      if (backFile?.file_id) {
        const backBase64 = await toBase64(backFile);
        const back = await callTencentApi({
          secretId,
          secretKey,
          sessionToken,
          service: "ocr",
          host: "ocr.tencentcloudapi.com",
          action: "IDCardOCR",
          version: "2018-11-19",
          region,
          payload: { ImageBase64: backBase64, CardSide: "BACK" },
        });
        validUntil = back.ValidDate || validUntil;
        authority = back.Authority || "";
      }
      return {
        ok: true,
        name,
        idNumber,
        validUntil,
        authority,
        warnings,
      };
    },
    async verifyFaceAndIdentity({ faceFile, idNumber, name }) {
      const payload = { IdCard: idNumber, Name: name };
      if (faceFile?.file_id) {
        const faceBase64 = await toBase64(faceFile);
        const res = await callTencentApi({
          secretId,
          secretKey,
          sessionToken,
          service: "faceid",
          host: "faceid.tencentcloudapi.com",
          action: "ImageRecognition",
          version: "2018-03-01",
          region,
          payload: { ...payload, ImageBase64: faceBase64 },
        });
        const sim = Number(res.Sim || 0);
        return {
          ok: res.Result === "Success" && sim >= 75,
          livenessScore: null,
          faceMatchScore: sim,
          reason: res.Result === "Success" ? "" : res.Description || "人脸身份核验未通过。",
        };
      }
      const res = await callTencentApi({
        secretId,
        secretKey,
        sessionToken,
        service: "faceid",
        host: "faceid.tencentcloudapi.com",
        action: "IdCardVerification",
        version: "2018-03-01",
        region,
        payload,
      });
      return {
        ok: res.Result === "0",
        livenessScore: null,
        faceMatchScore: null,
        reason: res.Result === "0" ? "" : res.Description || "身份证二要素核验不一致。",
      };
    },
    async ocrQualification({ certFile, certType, certNo, holderName, validUntil }) {
      const imgBase64 = await toBase64(certFile);
      const res = await callTencentApi({
        secretId,
        secretKey,
        sessionToken,
        service: "ocr",
        host: "ocr.tencentcloudapi.com",
        action: "GeneralAccurateOCR",
        version: "2018-11-19",
        region,
        payload: { ImageBase64: imgBase64 },
      });
      const text = (res.TextDetections || []).map((x) => x.DetectedText).join("\n");
      const detectedNo =
        text.match(/(?:管理号|证书编号|编号|登记号|卡号)[:：\s]*([A-Za-z0-9-]{6,32})/)?.[1] ||
        (certNo && text.includes(certNo) ? certNo : "");
      const detectedName =
        text.match(/(?:姓\s*名|持证人)[:：\s]*([\u4e00-\u9fa5·]{2,12})/)?.[1] ||
        (holderName && text.includes(holderName) ? holderName : "");
      const detectedValidUntil =
        text.match(
          /(?:有效期(?:至)?|有效期限)[:：\s]*((?:长期|永久|\d{4}[./-]\d{1,2}[./-]\d{1,2}(?:\s*[-至到]\s*(?:长期|\d{4}[./-]\d{1,2}[./-]\d{1,2}))?))/,
        )?.[1] ||
        validUntil ||
        "";
      return {
        ok: true,
        certType:
          certType ||
          (text.includes("协理")
            ? "national_associate"
            : text.includes("信息卡")
              ? "local_card"
              : "national_broker"),
        certNo: detectedNo,
        holderName: detectedName,
        validUntil: detectedValidUntil,
        rawTextMatched: !holderName || text.includes(holderName),
      };
    },
    async ocrAndCheckAgency({ licenseFile }) {
      const imgBase64 = await toBase64(licenseFile);
      const res = await callTencentApi({
        secretId,
        secretKey,
        sessionToken,
        service: "ocr",
        host: "ocr.tencentcloudapi.com",
        action: "BizLicenseOCR",
        version: "2018-11-19",
        region,
        payload: { ImageBase64: imgBase64 },
      });
      const scope = String(res.Business || "");
      return {
        ok: true,
        companyName: res.Name || "",
        creditCode: res.RegNum || "",
        enterpriseStatus: "已识别（请结合公示系统复核存续状态）",
        businessScopeMatched: /房地产经纪|房产中介|房地产居间|房地产代理|房产经纪/.test(scope),
        businessScope: scope,
      };
    },
  };
}

module.exports = {
  CERT_TYPES,
  OFFICIAL_AUTHORITY_LINKS,
  validateChineseIdCard,
  validateCreditCode,
  parseDateEnd,
  maskIdCard,
  hashIdCard,
  sealIdCard,
  validateQrUrl,
  checkItem,
  resolveTencentCreds,
  callTencentApi,
  mapTencentApiError,
  createSandboxAdapter,
  createTencentCloudAdapter,
};
