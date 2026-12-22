const { locationPrefix } = require("./intake-location");

class PublicError extends Error {}
function requireValue(condition, message) {
  if (!condition) throw new PublicError(message);
}
function value(text, max = 80) {
  requireValue(typeof text === "string" && text.trim().length <= max, "输入内容格式或长度有误。");
  return text.trim();
}
function id(text) {
  requireValue(
    typeof text === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(text),
    "事项编号无效。",
  );
  return text;
}

const keys = ["budget", "rooms", "commute", "area"];
function fields(input) {
  requireValue(input && typeof input === "object", "请核对需求条件。");
  return Object.fromEntries(
    [...keys, ...["city", "size", "preferences", "kind"].filter((key) => key in input)].map(
      (key) => [key, value(input[key] || "")],
    ),
  );
}
// 提取明确表达过的条件。歧义或未提及的条件保留给用户确认。
function extract(text, current = fields({})) {
  const next = { ...current };
  const budget = text.match(
    /(?:预算|房款)\s*(\d+(?:\.\d+)?)\s*万(?:元)?\s*(以内|以下|之内|左右|以上)?/,
  );
  if (budget) next.budget = `房款${budget[1]}万${budget[2] || "（范围待确认）"}`;
  const rooms = text.match(/([二两三四五2345])\s*(居|房|室)/);
  if (rooms)
    next.rooms = `${{ 两: "二", 2: "二", 3: "三", 4: "四", 5: "五" }[rooms[1]] || rooms[1]}居`;
  const commute = text.match(/(?:通勤|单程)[^，。；,]{0,8}?(\d+)\s*分钟(以内|以下|左右|内)?/);
  if (commute) next.commute = `${commute[1]}分钟${commute[2] || "（范围待确认）"}`;
  else if (/通勤太远|通勤近|离公司近/.test(text)) next.commute = "希望通勤近一点";
  const parts = text.split(/[，。；,;！!？?]/).map((part) => part.trim());
  const places = parts
    .map((part) =>
      locationPrefix(
        part
          .replace(/^(?:我想在|我想买|想在|买房城市[：:])/, "")
          .replace(/(?:的)?(?:新房|二手房)?(?:[二两三四五2345][居房室])?$/, ""),
      ),
    )
    .filter(Boolean);
  if (places.length === 1 && !/或者|还是|不想|不考虑|不要|排除|不选|除了|除外|以外/.test(text)) {
    next.city = places[0].city;
    if (places[0].area) next.area = places[0].area;
  } else if (!places.length) {
    const district = parts.find((part) => part.includes("宝山"));
    if (district) {
      if (/不想|不考虑|不要|排除|不选|除了|除外/.test(district)) {
        if (next.area === "宝山") next.area = "";
      } else if (!/或者|还是|和|或|以外/.test(district)) next.area = "宝山";
    }
  }
  return next;
}

function normalize(op, input) {
  const required = (key, max) => {
    const s = value(input[key], max);
    requireValue(s.length > 0, "请填写完整信息。");
    return s;
  };
  const version = () => {
    requireValue(Number.isSafeInteger(input.revision) && input.revision > 0, "需求版本无效。");
    return input.revision;
  };
  const current = () => ({ demand: id(input.demand), revision: version() });
  const optionalDemand = input.demand ? { demand: id(input.demand) } : {};
  switch (op) {
    case "home":
      return optionalDemand;
    case "board":
    case "opsHome":
    case "sellerHome":
      return {};
    case "listings":
      return {
        ...optionalDemand,
        city: value(input.city || "", 30),
        district: value(input.district || "", 30),
      };
    case "catalogSearch":
    case "agentProperties": {
      const args = {
        ...optionalDemand,
        city: value(input.city || "上海", 30),
        district: value(input.district || "", 30),
        query: value(input.query || "", 100),
        kind: value(input.kind || "", 30),
      };
      requireValue(
        ["", "new_home_product", "resale_listing"].includes(args.kind),
        "房源类型无效。",
      );
      for (const key of [
        "max_price_wan",
        "target_area_sqm",
        "target_price_wan",
        "min_area_sqm",
        "max_area_sqm",
        "bedrooms",
        "limit",
        "offset",
      ])
        if (input[key] !== undefined && input[key] !== null && input[key] !== "") {
          requireValue(
            typeof input[key] === "number" &&
              Number.isFinite(input[key]) &&
              input[key] >= 0 &&
              input[key] <= 10000000,
            "筛选数值无效。",
          );
          if (["bedrooms", "limit", "offset"].includes(key))
            requireValue(Number.isSafeInteger(input[key]), "筛选数值应为整数。");
          args[key] = input[key];
        }
      if (input.revision !== undefined) args.revision = version();
      if (op === "agentProperties")
        requireValue(!!optionalDemand.demand, "请先选择本人的找房需求。");
      return args;
    }
    case "catalogDetail":
      return { key: required("key", 100), ...optionalDemand };
    case "create": {
      const text = required("text", 1000);
      return { text, fields: extract(text) };
    }
    case "privateNote":
      return { ...current(), text: required("text", 1000) };
    case "append": {
      const text = required("text", 1000),
        parsed = extract(text);
      const patch = Object.fromEntries(Object.entries(parsed).filter(([, v]) => v !== ""));
      return {
        ...current(),
        text,
        patch,
        clearBaoshan: extract(text, { area: "宝山" }).area === "",
      };
    }
    case "save":
      return { ...current(), fields: fields(input.fields) };
    case "confirm":
      requireValue(input.audience === "approved_city_brokers", "请确认共享范围。");
      return { ...current(), city: required("city", 30) };
    case "accept":
      return { ...current(), handoff: id(input.handoff), broker: id(input.broker) };
    case "withdraw":
      return { ...current(), handoff: id(input.handoff) };
    case "applyBroker": {
      requireValue(input.agreed === true, "请同意服务约定。");
      const isKycV2 =
        "brokerType" in input ||
        "idNumber" in input ||
        "useAccountKyc" in input ||
        "certType" in input ||
        "materialIds" in input;
      if (!isKycV2) {
        return {
          name: required("name", 30),
          city: required("city", 30),
          organization: required("organization", 80),
          verificationRef: required("verificationRef", 100),
        };
      }
      const useAccountKyc = input.useAccountKyc === true;
      const brokerType = value(input.brokerType || "individual", 20);
      requireValue(
        ["agency", "individual"].includes(brokerType),
        "请选择房产中介或个人经纪人角色。",
      );
      const phone = required("phone", 20);
      requireValue(/^[0-9+\-\s]{7,20}$/.test(phone), "请填写有效的联系电话。");
      const certType = value(input.certType || "national_broker", 30);
      requireValue(
        ["national_broker", "national_associate", "local_card"].includes(certType),
        "请选择行业资格证类型。",
      );
      const rawMaterials = input.materialIds;
      requireValue(
        rawMaterials && typeof rawMaterials === "object" && !Array.isArray(rawMaterials),
        "请先上传所需证照材料。",
      );
      const allowedSlots = new Set([
        "id_card_front",
        "id_card_back",
        "face_snapshot",
        "qualification_cert",
        "business_license",
        "agency_filing",
        "employment_proof",
      ]);
      const materialIds = {};
      for (const [slot, mid] of Object.entries(rawMaterials)) {
        if (!mid) continue;
        requireValue(allowedSlots.has(slot), "证照类型无效。");
        materialIds[slot] = id(mid);
      }
      let yearsExperience;
      if (
        input.yearsExperience !== undefined &&
        input.yearsExperience !== null &&
        input.yearsExperience !== ""
      ) {
        const y = Number(input.yearsExperience);
        requireValue(Number.isInteger(y) && y >= 0 && y <= 60, "从业年限需为0到60之间的整数。");
        yearsExperience = y;
      }
      return {
        _kycV2: true,
        useAccountKyc,
        brokerType,
        name: useAccountKyc ? value(input.name || "", 30) : required("name", 30),
        phone,
        city: required("city", 30),
        serviceArea: value(input.serviceArea || "", 60),
        ...(yearsExperience !== undefined ? { yearsExperience } : {}),
        idNumber: useAccountKyc
          ? value(input.idNumber || "", 30).toUpperCase()
          : required("idNumber", 30).toUpperCase(),
        idCardValidUntil: value(input.idCardValidUntil || "", 40),
        certType,
        certNo: required("certNo", 40),
        certValidUntil: value(input.certValidUntil || "", 40),
        certQrUrl: value(input.certQrUrl || "", 500),
        organization:
          brokerType === "agency"
            ? required("organization", 80)
            : value(input.organization || "个人独立经纪人", 80),
        storeName: brokerType === "agency" ? value(input.storeName || "", 60) : "",
        licenseCreditCode:
          brokerType === "agency" ? required("licenseCreditCode", 30).toUpperCase() : "",
        filingNo: brokerType === "agency" ? value(input.filingNo || "", 60) : "",
        materialIds,
      };
    }
    case "offer":
      return { handoff: id(input.handoff) };
    case "brokerUpdate":
      return { handoff: id(input.handoff), note: required("note", 240) };
    case "publish": {
      const price = Number(input.price);
      requireValue(
        input.consent === true && Number.isFinite(price) && price >= 0.01 && price < 10000000,
        "请确认发布权及房价。",
      );
      return {
        title: required("title", 60),
        city: required("city", 30),
        area: required("area", 30),
        rooms: required("rooms", 16),
        facts: value(input.facts || "", 500),
        price,
      };
    }
    case "unlist":
      return { listing: id(input.listing), revision: version() };
    case "ask":
      return {
        listing: id(input.listing),
        revision: version(),
        demand: id(input.demand),
        question: required("question", 250),
      };
    case "answer":
      return { id: id(input.id), answer: required("answer", 500) };
    case "reviewBroker": {
      const reason = value(input.reason || "", 300);
      const allowedDecisions = new Set([
        "approved",
        "returned",
        "rejected",
        "suspended",
        "restored",
      ]);
      const allowedReturnFields = new Set([
        "basic_info",
        "id_card_front",
        "id_card_back",
        "face_snapshot",
        "qualification_cert",
        "business_license",
        "agency_filing",
        "employment_proof",
      ]);
      const decision =
        typeof input.decision === "string" && input.decision.trim()
          ? input.decision.trim()
          : typeof input.approve === "boolean"
            ? input.approve
              ? "approved"
              : "returned"
            : "";
      requireValue(allowedDecisions.has(decision), "请选择有效的审核决定。");
      requireValue(
        ["approved", "restored"].includes(decision) || reason.length > 0,
        "请填写审核原因或退回说明。",
      );
      const returnFields = Array.isArray(input.returnFields)
        ? input.returnFields.map((x) => {
            const s = value(x, 40);
            requireValue(allowedReturnFields.has(s), "退回补正项无效。");
            return s;
          })
        : [];
      return {
        id: id(input.id),
        decision,
        approve: decision === "approved" || decision === "restored",
        reason,
        returnFields: decision === "returned" ? [...new Set(returnFields)] : [],
      };
    }
    case "reviewListing": {
      const reason = value(input.reason || "", 160);
      requireValue(
        typeof input.approve === "boolean" && (input.approve || reason),
        "请确认审核结果及退回原因。",
      );
      return {
        id: id(input.id),
        approve: input.approve,
        reason,
        revision: version(),
      };
    }
    case "agentLocalDeliver":
      return { ...input, ...current() };
    case "agentLocalInput":
    case "agentStart":
    case "agentCheck":
      return current();
    default:
      throw new PublicError("未知操作。");
  }
}

const reads = {
  business: new Set(["home", "sellerHome", "board", "listings"]),
  journey: new Set(["home", "search", "searchPermission"]),
  catalog: new Set(["catalogSearch", "catalogDetail", "agentProperties"]),
};
const businessRoles = {
  buyer: new Set([
    "home",
    "create",
    "append",
    "privateNote",
    "save",
    "confirm",
    "accept",
    "withdraw",
    "listings",
    "ask",
  ]),
  seller: new Set(["sellerHome", "publish", "unlist", "answer"]),
  broker: new Set(["home", "board", "applyBroker", "offer", "brokerUpdate"]),
};
const journeyActions = new Set([
  "draftAssist",
  "demandAssist",
  "draftCreate",
  "draftClaim",
  "draftSave",
  "draftSubmit",
  "open",
  "humanAnswer",
  "connectConfirm",
  "payRequest",
  "message",
  "book",
  "bookingReply",
  "bookingAccept",
  "visit",
  "terms",
  "termsConfirm",
  "handling",
  "serviceReply",
  "serviceProgress",
  "serviceAck",
  "evidence",
  "resultConfirm",
  "sold",
  "delegate",
  "jointConsent",
  "revoke",
  "resume",
  "expire",
  "redCard",
  "listingChange",
  "reconfirm",
  "close",
  "refund",
  "brokerConnect",
  "brokerConfirm",
  "brokerPayRequest",
  "brokerMessage",
  "intent",
  "expireInvitation",
]);

module.exports = { normalize, PublicError, reads, businessRoles, journeyActions };
