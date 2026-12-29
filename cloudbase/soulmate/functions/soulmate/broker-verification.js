const {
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
  createSandboxAdapter,
  createTencentCloudAdapter,
} = require("./extras/broker-credentials");

const { PublicError } = require("./business");
function createBrokerVerifier({ env = process.env, readFileBuffer, adapter: customAdapter } = {}) {
  const configured = (env.BROKER_VERIFY_PROVIDER || "").trim().toLowerCase();
  const hasTencentCreds = Boolean(resolveTencentCreds(env));
  const adapter =
    customAdapter ||
    (configured === "unavailable"
      ? null
      : configured === "sandbox"
        ? createSandboxAdapter()
        : (configured === "" || configured === "tencent-cloud") && hasTencentCreds
          ? createTencentCloudAdapter({ env, readFileBuffer })
          : null);

  if (!adapter) {
    const unavailable = async () => {
      throw new PublicError("证照核验服务暂不可用，请保留资料，稍后重试。");
    };
    return {
      provider: "unavailable",
      ocrMaterial: unavailable,
      verifyIdentity: unavailable,
      verifyQualification: unavailable,
      verifyAgency: unavailable,
      verifyStep: unavailable,
      verifyAll: unavailable,
    };
  }

  const authorityUrl =
    adapter.name === "sandbox" ? "" : (env.BROKER_CERT_AUTHORITY_URL || "").trim();

  async function ocrMaterial({ slot, file }) {
    if (!file?.file_id) {
      throw new PublicError("请先上传清晰证件照片后再识别。");
    }
    if (slot === "id_card_front") {
      const res = await adapter.ocrIdCard({ frontFile: file });
      return {
        provider: adapter.name,
        slot,
        ok: Boolean(res?.ok),
        name: res?.name || "",
        idNumber: (res?.idNumber || "").trim().toUpperCase(),
        warnings: Array.isArray(res?.warnings) ? res.warnings : [],
        reason: res?.reason || "",
      };
    }
    if (slot === "id_card_back") {
      const res = await adapter.ocrIdCard({ backFile: file });
      return {
        provider: adapter.name,
        slot,
        ok: Boolean(res?.ok),
        validUntil: res?.validUntil || "",
        authority: res?.authority || "",
        warnings: Array.isArray(res?.warnings) ? res.warnings : [],
        reason: res?.reason || "",
      };
    }
    if (slot === "qualification_cert") {
      const res = await adapter.ocrQualification({ certFile: file });
      return {
        provider: adapter.name,
        slot,
        ok: Boolean(res?.ok),
        certType: res?.certType || "national_broker",
        certNo: res?.certNo || "",
        holderName: res?.holderName || "",
        validUntil: res?.validUntil || "",
        reason: res?.reason || "",
      };
    }
    throw new PublicError("当前证照类型暂不支持自动识别。");
  }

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

    let ocr = {
      ok: false,
      name: name || "",
      idNumber: idNumber || "",
      validUntil: idCardValidUntil || "",
      warnings: [],
    };
    if (front?.file_id && back?.file_id) {
      ocr = await adapter.ocrIdCard({
        frontFile: front,
        backFile: back,
        claimedName: name,
        claimedIdNumber: idNumber,
        claimedValidUntil: idCardValidUntil,
      });
    }

    const effectiveIdNumber = (idNumber || ocr.idNumber || "").trim().toUpperCase();
    const effectiveName = (name || ocr.name || "").trim();
    const idCheck = validateChineseIdCard(effectiveIdNumber);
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

    if (front?.file_id && back?.file_id) {
      if (!ocr.ok) {
        blockers.push(ocr.reason || "身份证OCR识别失败。");
        checks.push(checkItem("id_ocr", "身份证OCR识别", "failed", ocr.reason || "识别失败"));
      } else {
        checks.push(checkItem("id_ocr", "身份证OCR识别", "passed", `已识别姓名：${ocr.name}`));
        if (
          !ocr.name ||
          !ocr.idNumber ||
          (idCheck.valid && ocr.idNumber.trim().toUpperCase() !== idCheck.normalized)
        ) {
          blockers.push("身份证识别信息缺失或与填写号码不一致，请核对原件。");
          checks.push(checkItem("id_number_match", "证件号码一致性", "failed", "请核对原件"));
        }
        if (effectiveName && ocr.name && ocr.name !== effectiveName) {
          blockers.push("身份证OCR识别姓名与填写姓名不一致。");
          checks.push(
            checkItem(
              "id_name_match",
              "证件姓名一致性",
              "failed",
              `识别“${ocr.name}”与填写“${effectiveName}”不符`,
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
      warnings.push("未自动识别到身份证有效期，请确认国徽面清晰完整。");
      checks.push(checkItem("id_expiry", "身份证有效期", "warning", "未自动识别到有效期"));
    }

    let faceResult = null;
    if (idCheck.valid && effectiveName && typeof adapter.verifyFaceAndIdentity === "function") {
      faceResult = await adapter.verifyFaceAndIdentity({
        ...(face?.file_id ? { faceFile: face } : {}),
        idNumber: idCheck.normalized,
        name: effectiveName,
      });
      if (!faceResult.ok) {
        blockers.push(faceResult.reason || "实名身份核验未通过。");
        checks.push(
          checkItem(
            "real_name_match",
            "实名身份核验",
            "failed",
            faceResult.reason || "姓名与身份证号不一致",
          ),
        );
      } else {
        checks.push(
          checkItem(
            "real_name_match",
            "实名身份核验",
            "passed",
            faceResult.faceMatchScore != null
              ? `实名核验通过（${faceResult.faceMatchScore}）`
              : "身份证实名核验一致",
          ),
        );
      }
    }

    const status = blockers.length ? "failed" : warnings.length ? "warning" : "passed";
    const result = {
      status,
      ocr_name: ocr.name || effectiveName || "",
      id_masked: maskIdCard(idCheck.normalized || effectiveIdNumber),
      valid_until: validUntilText,
      gender: idCheck.gender || "",
      liveness_score: faceResult?.livenessScore ?? null,
      face_match_score: faceResult?.faceMatchScore ?? null,
      checks,
      warnings,
      blockers,
    };
    if (idCheck.valid) {
      Object.defineProperty(result, "_normalizedId", {
        value: idCheck.normalized,
        enumerable: false,
      });
    }
    return result;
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
      if (!ocr.ok || !ocr.holderName?.trim() || !ocr.certNo?.trim()) {
        blockers.push(ocr.reason || "未能识别行业资格证的持证人和编号，请重新上传清晰图片。");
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
        if (ocr.certNo && ocr.certNo.trim().toUpperCase() !== cleanedNo.toUpperCase()) {
          blockers.push("资格证编号与填写内容不一致，请核对证书原件。");
        }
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
        if (!resp.ok) throw Error();
        const data = await resp.json();
        if (typeof data?.verified !== "boolean") throw Error();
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
      } catch {
        authorityStatus = "unavailable";
        blockers.push("资格证联网核验暂不可用，请稍后重试。");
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
      name_matched: Boolean(ocr.ok && name && ocr.holderName === name),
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
      blockers.push("请上传所属机构为本人出具的接单授权书。");
      checks.push(
        checkItem("agency_employment", "机构接单授权书", "failed", "未上传机构接单授权书"),
      );
    } else {
      checks.push(
        checkItem("agency_employment", "机构接单授权书", "passed", "已上传授权书，待人工复核"),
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
      if (!ocr.ok || !ocr.companyName?.trim() || !ocr.creditCode?.trim()) {
        blockers.push(ocr.reason || "未能识别营业执照的企业名称与统一社会信用代码。");
        checks.push(checkItem("agency_ocr", "营业执照识别", "failed", ocr.reason || "核验失败"));
      } else {
        checks.push(
          checkItem(
            "agency_ocr",
            "营业执照识别",
            "passed",
            `企业状态：${ocr.enterpriseStatus || "待人工核实"}`,
          ),
        );
        if (ocr.creditCode.trim().toUpperCase() !== codeCheck.normalized) {
          blockers.push("营业执照统一社会信用代码与填写内容不一致。");
          checks.push(
            checkItem(
              "agency_code_match",
              "统一社会信用代码一致性",
              "failed",
              "请核对营业执照原件",
            ),
          );
        }
        if (organization && ocr.companyName !== organization.trim()) {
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
    const brokerType = input.brokerType === "agency" ? "agency" : "individual";
    let identity;
    if (input.useAccountKyc) {
      const kyc = input.accountKyc || {};
      const checks = [];
      const warnings = [];
      const blockers = [];
      if (kyc.realName !== "verified") {
        blockers.push("请先完成个人实名认证（KYC）。");
        checks.push(checkItem("account_kyc", "个人实名认证（KYC）", "failed", "尚未完成实名认证"));
      } else {
        checks.push(
          checkItem(
            "account_kyc",
            "个人实名认证（KYC）",
            "passed",
            `已复用账号实名认证${kyc.maskedId ? `（${kyc.maskedId}）` : ""}`,
          ),
        );
      }
      const validUntilText = kyc.idCardValidUntil || input.idCardValidUntil || "";
      const expiry = parseDateEnd(validUntilText);
      if (expiry.expired) {
        blockers.push("实名身份证已超过有效期，请重新完成实名认证。");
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
      }
      identity = {
        status: blockers.length ? "failed" : warnings.length ? "warning" : "passed",
        ocr_name: kyc.verifiedName || input.name || "",
        id_masked: kyc.maskedId || "",
        valid_until: validUntilText,
        gender: "",
        liveness_score: null,
        face_match_score: null,
        reused_account_kyc: true,
        checks,
        warnings,
        blockers,
      };
    } else {
      identity = await verifyIdentity(input);
    }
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
    ocrMaterial,
    verifyIdentity,
    verifyQualification,
    verifyAgency,
    verifyAll,
    verifyStep,
  };
}

const brokerMaterialSlots = new Set([
  "id_card_front",
  "id_card_back",
  "face_snapshot",
  "qualification_cert",
  "business_license",
  "agency_filing",
  "employment_proof",
]);

module.exports = {
  brokerMaterialSlots,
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
