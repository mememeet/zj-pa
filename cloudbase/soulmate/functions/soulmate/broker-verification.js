const crypto = require("node:crypto");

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
  const response = await fetch(req.url, {
    method: "POST",
    headers: req.headers,
    body: req.body,
    signal: AbortSignal.timeout(15000),
  });
  const json = await response.json();
  if (!response.ok || json?.Response?.Error) {
    const err = json?.Response?.Error;
    const error = new Error(err?.Message || "第三方核验服务调用失败");
    error.code = err?.Code || "PROVIDER_ERROR";
    throw error;
  }
  return json.Response;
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
      const ocrName = hint.includes("NAME_MISMATCH")
        ? `${claimedName || "张三"}（不符）`
        : claimedName || "";
      const validUntil = hint.includes("EXPIRED")
        ? "2020.01.01-2023.01.01"
        : claimedValidUntil || "2020.05.01-2030.05.01";
      return {
        ok: true,
        name: ocrName,
        idNumber: claimedIdNumber || "",
        validUntil,
        authority: "公安机关居民身份证签发中心",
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
          reason: "活体人脸核身未通过，请保持光线充足正对镜头重新采集。",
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
        certNo: certNo || "",
        holderName: hint.includes("MISMATCH") ? "其他持证人" : holderName || "",
        validUntil: hint.includes("EXPIRED") ? "2022-12-31" : validUntil || "2029-12-31",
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
  const secretId = env.BROKER_VERIFY_SECRET_ID || env.TENCENTCLOUD_SECRETID;
  const secretKey = env.BROKER_VERIFY_SECRET_KEY || env.TENCENTCLOUD_SECRETKEY;
  const sessionToken = env.BROKER_VERIFY_SECRET_ID ? undefined : env.TENCENTCLOUD_SESSIONTOKEN;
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
    async ocrIdCard({ frontFile, backFile, claimedName, claimedIdNumber, claimedValidUntil }) {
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
      let validUntil = claimedValidUntil || "";
      let authority = "";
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
      const warnings = [];
      if (front.AdvancedInfo) {
        try {
          const adv = JSON.parse(front.AdvancedInfo);
          if (Array.isArray(adv.WarnInfos) && adv.WarnInfos.length) {
            warnings.push("证件存在翻拍/复印/边框异常告警，需运营人工重点复核。");
          }
        } catch {}
      }
      return {
        ok: true,
        name: front.Name || claimedName || "",
        idNumber: front.IdNum || claimedIdNumber || "",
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
          livenessScore: sim,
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
        certNo ||
        "";
      const detectedName =
        text.match(/(?:姓\s*名|持证人)[:：\s]*([\u4e00-\u9fa5·]{2,12})/)?.[1] ||
        (holderName && text.includes(holderName) ? holderName : "");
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
        holderName: detectedName || holderName || "",
        validUntil: validUntil || "",
        rawTextMatched: !holderName || text.includes(holderName),
      };
    },
    async ocrAndCheckAgency({ licenseFile, companyName, creditCode }) {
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
        companyName: res.Name || companyName || "",
        creditCode: res.RegNum || creditCode || "",
        enterpriseStatus: "已识别（请结合公示系统复核存续状态）",
        businessScopeMatched: /房地产经纪|房产中介|房地产居间|房地产代理|房产经纪/.test(scope),
        businessScope: scope,
      };
    },
  };
}

function createBrokerVerifier({ env = process.env, readFileBuffer, adapter: customAdapter } = {}) {
  const configured = (env.BROKER_VERIFY_PROVIDER || "").trim().toLowerCase();
  const hasTencentCreds = !!(
    (env.BROKER_VERIFY_SECRET_ID && env.BROKER_VERIFY_SECRET_KEY) ||
    (env.TENCENTCLOUD_SECRETID && env.TENCENTCLOUD_SECRETKEY)
  );
  const adapter =
    customAdapter ||
    (configured === "tencent-cloud" && hasTencentCreds
      ? createTencentCloudAdapter({ env, readFileBuffer })
      : createSandboxAdapter());

  const authorityUrl = (env.BROKER_CERT_AUTHORITY_URL || "").trim();

  async function verifyIdentity({ name, idNumber, idCardValidUntil, materials = {} }) {
    const checks = [];
    const warnings = [];
    const blockers = [];
    const front = materials.id_card_front;
    const back = materials.id_card_back;
    const face = materials.face_snapshot;

    if (!front?.file_id || !back?.file_id) {
      blockers.push("请先上传居民身份证人像面和国徽面照片。");
      checks.push(checkItem("id_files", "身份证正反面照片", "failed", "缺少身份证正面或反面照片"));
    } else {
      checks.push(checkItem("id_files", "身份证正反面照片", "passed", "已上传正反面原件照片"));
    }

    const idCheck = validateChineseIdCard(idNumber);
    if (!idCheck.valid) {
      blockers.push(idCheck.reason);
      checks.push(checkItem("id_format", "身份证号格式与校验位", "failed", idCheck.reason));
    } else {
      checks.push(
        checkItem(
          "id_format",
          "身份证号格式与校验位",
          "passed",
          `符合GB 11643-1999校验规则（${idCheck.gender}，${idCheck.age}岁）`,
        ),
      );
    }

    let ocr = {
      ok: false,
      name: name || "",
      idNumber: idCheck.normalized || idNumber || "",
      validUntil: idCardValidUntil || "",
      warnings: [],
    };
    if (front?.file_id && back?.file_id) {
      ocr = await adapter.ocrIdCard({
        frontFile: front,
        backFile: back,
        claimedName: name,
        claimedIdNumber: idCheck.normalized || idNumber,
        claimedValidUntil: idCardValidUntil,
      });
      if (!ocr.ok) {
        blockers.push(ocr.reason || "身份证OCR识别失败。");
        checks.push(checkItem("id_ocr", "身份证OCR识别", "failed", ocr.reason || "识别失败"));
      } else {
        checks.push(checkItem("id_ocr", "身份证OCR识别", "passed", `已识别姓名：${ocr.name}`));
        if (name && ocr.name && ocr.name !== name) {
          blockers.push("身份证OCR识别姓名与填写姓名不一致。");
          checks.push(
            checkItem(
              "id_name_match",
              "证件姓名一致性",
              "failed",
              `识别“${ocr.name}”与填写“${name}”不符`,
            ),
          );
        } else if (ocr.name) {
          checks.push(
            checkItem("id_name_match", "证件姓名一致性", "passed", "证件姓名与填报姓名一致"),
          );
        }
        if (Array.isArray(ocr.warnings) && ocr.warnings.length) {
          warnings.push(...ocr.warnings);
          checks.push(
            checkItem("id_anti_spoof", "证件防翻拍/复印检测", "warning", ocr.warnings.join("；")),
          );
        } else {
          checks.push(
            checkItem("id_anti_spoof", "证件防翻拍/复印检测", "passed", "未发现明显翻拍或遮挡异常"),
          );
        }
      }
    }

    const validUntilText = ocr.validUntil || idCardValidUntil || "";
    const expiry = parseDateEnd(validUntilText);
    if (expiry.expired) {
      blockers.push("居民身份证已超过有效期，请更换有效证件。");
      checks.push(checkItem("id_expiry", "身份证有效期", "failed", `已过期（${expiry.date}）`));
    } else if (expiry.nearExpiry) {
      warnings.push(`身份证即将到期（剩余${expiry.daysLeft}天），请尽快换领。`);
      checks.push(checkItem("id_expiry", "身份证有效期", "warning", `将于${expiry.date}到期`));
    } else if (expiry.longTerm || expiry.date) {
      checks.push(
        checkItem(
          "id_expiry",
          "身份证有效期",
          "passed",
          expiry.longTerm ? "长期有效" : `有效至 ${expiry.date}`,
        ),
      );
    } else {
      warnings.push("未自动识别到身份证有效期，需运营核对国徽面原件。");
      checks.push(checkItem("id_expiry", "身份证有效期", "warning", "待人工核对国徽面有效期"));
    }

    let faceResult = null;
    if (!face?.file_id) {
      warnings.push("未上传实人自拍/活体核身照，需运营重点核验是否为本人操作。");
      checks.push(
        checkItem("face_liveness", "实人活体/人脸核身", "warning", "未采集实人照，转人工重点核验"),
      );
    } else if (idCheck.valid && name) {
      faceResult = await adapter.verifyFaceAndIdentity({
        faceFile: face,
        idNumber: idCheck.normalized,
        name,
      });
      if (!faceResult.ok) {
        blockers.push(faceResult.reason || "实人活体核验未通过。");
        checks.push(
          checkItem(
            "face_liveness",
            "实人活体/人脸核身",
            "failed",
            faceResult.reason || "核验未通过",
          ),
        );
      } else {
        checks.push(
          checkItem(
            "face_liveness",
            "实人活体/人脸核身",
            "passed",
            faceResult.faceMatchScore != null
              ? `活体分 ${faceResult.livenessScore} / 人脸比对 ${faceResult.faceMatchScore}`
              : "实名核验通过",
          ),
        );
      }
    }

    const status = blockers.length ? "failed" : warnings.length ? "warning" : "passed";
    return {
      status,
      ocr_name: ocr.name || name || "",
      id_masked: maskIdCard(idCheck.normalized || idNumber),
      valid_until: validUntilText,
      gender: idCheck.gender || "",
      liveness_score: faceResult?.livenessScore ?? null,
      face_match_score: faceResult?.faceMatchScore ?? null,
      checks,
      warnings,
      blockers,
    };
  }

  async function verifyQualification({
    name,
    certType,
    certNo,
    certValidUntil,
    certQrUrl,
    materials = {},
  }) {
    const checks = [];
    const warnings = [];
    const blockers = [];
    const certFile = materials.qualification_cert;

    if (!CERT_TYPES[certType]) {
      blockers.push("请选择有效的行业资格证类型（房地产经纪人、经纪人协理或地方从业信息卡）。");
      checks.push(checkItem("cert_type", "资格证类型", "failed", "未选择有效证件类型"));
    } else {
      checks.push(checkItem("cert_type", "资格证类型", "passed", CERT_TYPES[certType]));
    }

    if (!certFile?.file_id) {
      blockers.push("行业资格证为必填项，请上传清晰证书原件或电子证书截图。");
      checks.push(checkItem("cert_file", "资格证原件/电子证", "failed", "尚未上传行业资格证"));
    } else {
      checks.push(checkItem("cert_file", "资格证原件/电子证", "passed", "已上传证书文件"));
    }

    const cleanedNo = String(certNo || "").trim();
    if (!/^[A-Za-z0-9\u4e00-\u9fa5_-]{6,36}$/.test(cleanedNo)) {
      blockers.push("请填写有效的行业资格证书编号 / 管理号 / 从业信息卡号（6~36位）。");
      checks.push(checkItem("cert_no", "证书编号格式", "failed", "编号长度或字符格式不符合要求"));
    } else {
      checks.push(checkItem("cert_no", "证书编号格式", "passed", `编号：${cleanedNo}`));
    }

    let ocr = {
      ok: false,
      holderName: name || "",
      certNo: cleanedNo,
      validUntil: certValidUntil || "",
    };
    if (certFile?.file_id) {
      ocr = await adapter.ocrQualification({
        certFile,
        certType,
        certNo: cleanedNo,
        holderName: name,
        validUntil: certValidUntil,
      });
      if (!ocr.ok) {
        blockers.push(ocr.reason || "行业资格证识别失败，请重新上传清晰图片。");
        checks.push(checkItem("cert_ocr", "资格证OCR提取", "failed", ocr.reason || "识别失败"));
      } else {
        checks.push(
          checkItem(
            "cert_ocr",
            "资格证OCR提取",
            "passed",
            `识别持证人：${ocr.holderName || "待核对"}`,
          ),
        );
        if (name && ocr.holderName && ocr.holderName !== name) {
          blockers.push("行业资格证持证人姓名与实名身份证姓名不一致，禁止借用他人证书入驻。");
          checks.push(
            checkItem(
              "cert_name_match",
              "持证人与实名一致性",
              "failed",
              `证书持证人“${ocr.holderName}”与实名“${name}”不一致`,
            ),
          );
        } else if (name) {
          checks.push(
            checkItem(
              "cert_name_match",
              "持证人与实名一致性",
              "passed",
              "持证人姓名与实名身份一致",
            ),
          );
        }
      }
    }

    const validText = ocr.validUntil || certValidUntil || "";
    const expiry = parseDateEnd(validText);
    if (expiry.expired) {
      blockers.push("行业资格证/登记有效期已过期，请完成延续注册后提交。");
      checks.push(checkItem("cert_expiry", "资格证有效期", "failed", `已过期（${expiry.date}）`));
    } else if (expiry.nearExpiry) {
      warnings.push(`资格证将于${expiry.date}到期，请及时办理延续登记。`);
      checks.push(
        checkItem("cert_expiry", "资格证有效期", "warning", `即将到期（${expiry.date}）`),
      );
    } else if (expiry.longTerm || expiry.date) {
      checks.push(
        checkItem(
          "cert_expiry",
          "资格证有效期",
          "passed",
          expiry.longTerm ? "长期有效" : `有效至 ${expiry.date}`,
        ),
      );
    } else {
      checks.push(
        checkItem("cert_expiry", "资格证有效期", "warning", "未填写有效期，请运营核对证书注册状态"),
      );
    }

    const qr = validateQrUrl(certQrUrl);
    if (qr.present) {
      if (qr.trusted) {
        checks.push(
          checkItem("cert_qr", "亮证二维码域名核验", "passed", `官方域名匹配（${qr.host}）`),
        );
      } else {
        warnings.push("提供的查验链接非已知官方政务/行业协会域名，请运营人工查验。");
        checks.push(
          checkItem(
            "cert_qr",
            "亮证二维码域名核验",
            "warning",
            qr.reason || `非常见官方域名：${qr.host}`,
          ),
        );
      }
    }

    let authorityStatus = "manual_required";
    if (authorityUrl && cleanedNo && name && !blockers.length) {
      try {
        const resp = await fetch(authorityUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ certType, certNo: cleanedNo, holderName: name }),
          signal: AbortSignal.timeout(8000),
        });
        if (resp.ok) {
          const data = await resp.json();
          if (data?.verified === true) {
            authorityStatus = "verified";
            checks.push(
              checkItem("cert_authority", "官方政务/协会联网核验", "passed", "官方联网核验通过"),
            );
          } else if (data?.verified === false) {
            authorityStatus = "rejected";
            blockers.push(data.reason || "官方资格证联网核验未查到有效执业记录。");
            checks.push(
              checkItem(
                "cert_authority",
                "官方政务/协会联网核验",
                "failed",
                data.reason || "未查到有效记录",
              ),
            );
          }
        }
      } catch {
        warnings.push("官方联网核验暂不可达，已自动降级为运营后台人工核验。");
      }
    }
    if (authorityStatus === "manual_required") {
      checks.push(
        checkItem(
          "cert_authority",
          "官方公示平台终审复核",
          "warning",
          "住建部/中房学无公开商业API，提交后由运营通过人事考试网/中房学信用档案人工复核",
        ),
      );
    }

    const status = blockers.length ? "failed" : warnings.length ? "warning" : "passed";
    return {
      status,
      cert_type: certType || "",
      cert_type_label: CERT_TYPES[certType] || "",
      cert_no: cleanedNo,
      holder_name: ocr.holderName || name || "",
      name_matched: !blockers.some((b) => b.includes("姓名不一致")),
      valid_until: validText,
      authority_status: authorityStatus,
      authority_links: OFFICIAL_AUTHORITY_LINKS.filter((l) => l.scope === "national"),
      checks,
      warnings,
      blockers,
    };
  }

  async function verifyAgency({
    brokerType,
    organization,
    storeName,
    licenseCreditCode,
    filingNo,
    materials = {},
  }) {
    if (brokerType === "individual") {
      return {
        status: "skipped",
        company_name: "",
        store_name: "",
        credit_code: "",
        filing_no: "",
        business_scope_matched: true,
        checks: [
          checkItem(
            "agency_skip",
            "中介机构核验",
            "passed",
            "当前为个人独立经纪人角色，无需上传企业营业执照",
          ),
        ],
        warnings: [],
        blockers: [],
      };
    }

    const checks = [];
    const warnings = [];
    const blockers = [];
    const licenseFile = materials.business_license;
    const filingFile = materials.agency_filing;
    const employmentFile = materials.employment_proof;

    if (!String(organization || "").trim()) {
      blockers.push("房产中介角色请填写所属经纪机构全称。");
      checks.push(checkItem("agency_name", "机构全称", "failed", "未填写所属机构名称"));
    } else {
      checks.push(checkItem("agency_name", "机构全称", "passed", organization.trim()));
    }

    const codeCheck = validateCreditCode(licenseCreditCode);
    if (!codeCheck.valid) {
      blockers.push(codeCheck.reason);
      checks.push(checkItem("agency_credit_code", "统一社会信用代码", "failed", codeCheck.reason));
    } else {
      checks.push(
        checkItem(
          "agency_credit_code",
          "统一社会信用代码",
          "passed",
          `符合GB 32100-2015校验（${codeCheck.normalized}）`,
        ),
      );
    }

    if (!licenseFile?.file_id) {
      blockers.push("房产中介角色请上传所属机构营业执照照片。");
      checks.push(
        checkItem("agency_license_file", "营业执照原件/副本", "failed", "未上传营业执照"),
      );
    } else {
      checks.push(
        checkItem("agency_license_file", "营业执照原件/副本", "passed", "已上传营业执照"),
      );
    }

    if (!employmentFile?.file_id) {
      blockers.push("请上传门店在职证明、工牌或劳动/挂靠协议照片，以确认归属关系。");
      checks.push(
        checkItem("agency_employment", "门店在职/挂靠证明", "failed", "未上传在职或挂靠证明"),
      );
    } else {
      checks.push(
        checkItem("agency_employment", "门店在职/挂靠证明", "passed", "已上传在职/挂靠证明"),
      );
    }

    if (!filingFile?.file_id && !String(filingNo || "").trim()) {
      warnings.push(
        "未上传住建部门《房地产经纪机构备案证明》或填写备案号，运营复审将按当地监管要求核实。",
      );
      checks.push(
        checkItem(
          "agency_filing",
          "房地产经纪机构备案证明",
          "warning",
          "未提供备案证明，转运营人工核实",
        ),
      );
    } else {
      checks.push(
        checkItem(
          "agency_filing",
          "房地产经纪机构备案证明",
          "passed",
          filingNo ? `备案号：${filingNo}` : "已上传备案证明文件",
        ),
      );
    }

    let ocr = {
      ok: false,
      companyName: organization || "",
      creditCode: codeCheck.normalized || licenseCreditCode || "",
      enterpriseStatus: "",
      businessScopeMatched: true,
    };
    if (licenseFile?.file_id) {
      ocr = await adapter.ocrAndCheckAgency({
        licenseFile,
        companyName: organization,
        creditCode: codeCheck.normalized || licenseCreditCode,
      });
      if (!ocr.ok) {
        blockers.push(ocr.reason || "营业执照核验未通过。");
        checks.push(
          checkItem("agency_ocr", "营业执照OCR与存续核验", "failed", ocr.reason || "核验失败"),
        );
      } else {
        checks.push(
          checkItem(
            "agency_ocr",
            "营业执照OCR与存续核验",
            "passed",
            `企业状态：${ocr.enterpriseStatus || "存续"}`,
          ),
        );
        if (organization && ocr.companyName && ocr.companyName !== organization.trim()) {
          blockers.push("营业执照识别企业名称与填写机构名称不一致。");
          checks.push(
            checkItem(
              "agency_name_match",
              "营业执照名称一致性",
              "failed",
              `识别“${ocr.companyName}”与填写“${organization}”不一致`,
            ),
          );
        }
        if (!ocr.businessScopeMatched) {
          blockers.push("营业执照经营范围未包含“房地产经纪”相关项，不符合房产中介入驻要求。");
          checks.push(
            checkItem(
              "agency_scope",
              "房地产经纪经营范围校验",
              "failed",
              "经营范围未命中房地产经纪相关条目",
            ),
          );
        } else {
          checks.push(
            checkItem(
              "agency_scope",
              "房地产经纪经营范围校验",
              "passed",
              "经营范围包含房地产经纪相关服务",
            ),
          );
        }
      }
    }

    const status = blockers.length ? "failed" : warnings.length ? "warning" : "passed";
    return {
      status,
      company_name: ocr.companyName || organization || "",
      store_name: String(storeName || "").trim(),
      credit_code:
        codeCheck.normalized ||
        String(licenseCreditCode || "")
          .trim()
          .toUpperCase(),
      filing_no: String(filingNo || "").trim(),
      enterprise_status: ocr.enterpriseStatus || "",
      business_scope_matched: !!ocr.businessScopeMatched,
      authority_links: OFFICIAL_AUTHORITY_LINKS.filter((l) => l.scope === "agency"),
      checks,
      warnings,
      blockers,
    };
  }

  async function verifyAll(input) {
    const brokerType = input.brokerType === "individual" ? "individual" : "agency";
    const identity = await verifyIdentity(input);
    const qualification = await verifyQualification({
      ...input,
      name: identity.ocr_name || input.name,
    });
    const agency = await verifyAgency({ ...input, brokerType });

    const blockers = [...identity.blockers, ...qualification.blockers, ...agency.blockers];
    const warnings = [...identity.warnings, ...qualification.warnings, ...agency.warnings];
    const overall_status = blockers.length ? "failed" : warnings.length ? "warning" : "passed";
    const risk_level = blockers.length
      ? "high"
      : warnings.length >= 2 || identity.status === "warning"
        ? "medium"
        : "low";

    return {
      provider: adapter.name,
      checked_at: new Date().toISOString(),
      broker_type: brokerType,
      overall_status,
      risk_level,
      identity,
      qualification,
      agency,
      warnings,
      blockers,
      authority_links: OFFICIAL_AUTHORITY_LINKS,
    };
  }

  async function verifyStep(step, input) {
    if (step === "identity") {
      const identity = await verifyIdentity(input);
      return {
        provider: adapter.name,
        checked_at: new Date().toISOString(),
        step,
        identity,
        blockers: identity.blockers,
        warnings: identity.warnings,
        passed: identity.blockers.length === 0,
      };
    }
    if (step === "qualification") {
      const qualification = await verifyQualification(input);
      return {
        provider: adapter.name,
        checked_at: new Date().toISOString(),
        step,
        qualification,
        blockers: qualification.blockers,
        warnings: qualification.warnings,
        passed: qualification.blockers.length === 0,
      };
    }
    if (step === "agency") {
      const agency = await verifyAgency(input);
      return {
        provider: adapter.name,
        checked_at: new Date().toISOString(),
        step,
        agency,
        blockers: agency.blockers,
        warnings: agency.warnings,
        passed: agency.blockers.length === 0,
      };
    }
    const full = await verifyAll(input);
    return { ...full, step: "all", passed: full.blockers.length === 0 };
  }

  return {
    provider: adapter.name,
    verifyIdentity,
    verifyQualification,
    verifyAgency,
    verifyAll,
    verifyStep,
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
  createBrokerVerifier,
  createSandboxAdapter,
  createTencentCloudAdapter,
};
