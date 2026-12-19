import type {
  BrokerCertType,
  BrokerMaterialRef,
  BrokerMaterialSlot,
  BrokerProfile,
  BrokerReturnField,
  BrokerRoleType,
  BrokerVerificationReport,
} from "@rakazo/contracts/soulmate-client";

export type OnboardingStep = "role" | "identity" | "qualification" | "submit";

export const ONBOARDING_STEPS: { key: OnboardingStep; label: string }[] = [
  { key: "role", label: "角色与档案" },
  { key: "identity", label: "身份核验" },
  { key: "qualification", label: "执业与机构" },
  { key: "submit", label: "预审提交" },
];

export const ROLE_OPTIONS: {
  value: BrokerRoleType;
  title: string;
  desc: string;
}[] = [
  {
    value: "agency",
    title: "房产中介",
    desc: "由本人接单，另需机构营业执照和接单授权书",
  },
  {
    value: "individual",
    title: "个人经纪人",
    desc: "独立执业的持证经纪人，需完成实名核身并提交行业资格证",
  },
];

export const CERT_TYPE_OPTIONS: { value: BrokerCertType; label: string }[] = [
  { value: "national_broker", label: "全国房地产经纪人职业资格证" },
  { value: "national_associate", label: "全国房地产经纪人协理职业资格证" },
  { value: "local_card", label: "地方房地产经纪行业从业信息卡" },
];

export const RETURN_FIELD_LABELS: Record<BrokerReturnField, string> = {
  basic_info: "基础信息",
  id_card_front: "身份证人像面",
  id_card_back: "身份证国徽面",
  face_snapshot: "实人核身照",
  qualification_cert: "行业资格证",
  business_license: "机构营业执照",
  agency_filing: "机构备案证明",
  employment_proof: "机构接单授权书",
};

export interface BrokerFormState {
  brokerType: BrokerRoleType;
  name: string;
  phone: string;
  city: string;
  serviceArea: string;
  yearsExperience: string;
  idNumber: string;
  idCardValidUntil: string;
  certType: BrokerCertType;
  certNo: string;
  certValidUntil: string;
  certQrUrl: string;
  organization: string;
  storeName: string;
  licenseCreditCode: string;
  filingNo: string;
}

export interface BrokerMaterialState {
  id_card_front?: BrokerMaterialRef;
  id_card_back?: BrokerMaterialRef;
  face_snapshot?: BrokerMaterialRef;
  qualification_cert?: BrokerMaterialRef;
  business_license?: BrokerMaterialRef;
  agency_filing?: BrokerMaterialRef;
  employment_proof?: BrokerMaterialRef;
}

export interface BrokerStepVerifyResult {
  provider: string;
  checked_at: string;
  step: string;
  passed: boolean;
  overall_status?: "passed" | "warning" | "failed";
  risk_level?: "low" | "medium" | "high";
  identity?: BrokerVerificationReport["identity"];
  qualification?: BrokerVerificationReport["qualification"];
  agency?: BrokerVerificationReport["agency"];
  warnings: string[];
  blockers: string[];
}

export function brokerRoleLabel(type?: string) {
  return type === "individual" ? "个人经纪人" : "房产中介";
}

export function certTypeLabel(type?: string) {
  return CERT_TYPE_OPTIONS.find((x) => x.value === type)?.label || "未填写";
}

export function returnFieldLabels(fields?: BrokerReturnField[]) {
  return (fields || []).map((f) => RETURN_FIELD_LABELS[f] || f);
}

export function initialBrokerForm(
  broker?: BrokerProfile,
  draft?: Record<string, string>,
): BrokerFormState {
  const brokerType: BrokerRoleType = broker?.broker_type === "individual" ? "individual" : "agency";
  return {
    brokerType,
    name: broker?.name || draft?.name || "",
    phone: broker?.phone || "",
    city: broker?.city || draft?.city || "",
    serviceArea: broker?.service_area || draft?.area || "",
    yearsExperience:
      broker?.years_experience !== undefined && broker?.years_experience !== null
        ? String(broker.years_experience)
        : "",
    idNumber: "",
    idCardValidUntil: broker?.id_card_valid_until || "",
    certType:
      broker?.cert_type === "national_associate" || broker?.cert_type === "local_card"
        ? broker.cert_type
        : "national_broker",
    certNo: broker?.cert_no || "",
    certValidUntil: broker?.cert_valid_until || "",
    certQrUrl: "",
    organization: brokerType === "agency" ? broker?.organization || draft?.organization || "" : "",
    storeName: broker?.store_name || "",
    licenseCreditCode: broker?.license_credit_code || "",
    filingNo: broker?.filing_no || "",
  };
}

export function initialBrokerMaterials(broker?: BrokerProfile): BrokerMaterialState {
  const m = broker?.materials || {};
  return {
    ...(m.id_card_front ? { id_card_front: m.id_card_front } : {}),
    ...(m.id_card_back ? { id_card_back: m.id_card_back } : {}),
    ...(m.face_snapshot ? { face_snapshot: m.face_snapshot } : {}),
    ...(m.qualification_cert ? { qualification_cert: m.qualification_cert } : {}),
    ...(m.business_license ? { business_license: m.business_license } : {}),
    ...(m.agency_filing ? { agency_filing: m.agency_filing } : {}),
    ...(m.employment_proof ? { employment_proof: m.employment_proof } : {}),
  };
}

export function materialIdMap(materials: BrokerMaterialState): Record<string, string> {
  const out: Record<string, string> = {};
  const slots: BrokerMaterialSlot[] = [
    "id_card_front",
    "id_card_back",
    "face_snapshot",
    "qualification_cert",
    "business_license",
    "agency_filing",
    "employment_proof",
  ];
  for (const slot of slots) {
    const ref = materials[slot];
    if (ref?.id) out[slot] = ref.id;
  }
  return out;
}

export function validateStepLocally(
  step: OnboardingStep,
  form: BrokerFormState,
  materials: BrokerMaterialState,
): Record<string, string> {
  const errors: Record<string, string> = {};
  if (step === "role") {
    if (!form.name.trim()) errors.name = "请填写真实姓名。";
    if (!/^[0-9+\-\s]{7,20}$/.test(form.phone.trim())) errors.phone = "请填写有效联系电话。";
    const city = form.city.trim().replace(/市$/, "");
    if (!/^[一-龥]{2,12}$/.test(city) || ["不限", "全国", "待确认"].includes(city))
      errors.city = "请填写一座服务城市。";
    if (form.yearsExperience.trim()) {
      const y = Number(form.yearsExperience);
      if (!Number.isInteger(y) || y < 0 || y > 60)
        errors.yearsExperience = "请填写0到60之间的整数。";
    }
  } else if (step === "identity") {
    if (!/^\d{17}[\dXx]$/.test(form.idNumber.trim()))
      errors.idNumber = "请填写18位有效居民身份证号码。";
    if (!materials.id_card_front?.id) errors.id_card_front = "请上传身份证人像面照片。";
    if (!materials.id_card_back?.id) errors.id_card_back = "请上传身份证国徽面照片。";
  } else if (step === "qualification") {
    if (!form.certNo.trim() || form.certNo.trim().length < 6)
      errors.certNo = "请填写有效的行业资格证书编号（6位以上）。";
    if (!materials.qualification_cert?.id)
      errors.qualification_cert = "行业资格证为必填项，请上传证书照片。";
    if (form.brokerType === "agency") {
      if (!form.organization.trim()) errors.organization = "请填写所属房产经纪机构全称。";
      if (!/^[0-9A-Za-z]{18}$/.test(form.licenseCreditCode.trim()))
        errors.licenseCreditCode = "请填写18位统一社会信用代码。";
      if (!materials.business_license?.id) errors.business_license = "请上传机构营业执照照片。";
      if (!materials.employment_proof?.id)
        errors.employment_proof = "请上传机构向本人出具的接单授权书。";
    }
  }
  return errors;
}

export function buildVerifyPayload(
  step: "identity" | "qualification" | "agency" | "all",
  form: BrokerFormState,
  materials: BrokerMaterialState,
) {
  return {
    step,
    brokerType: form.brokerType,
    name: form.name.trim(),
    idNumber: form.idNumber.trim().toUpperCase(),
    idCardValidUntil: form.idCardValidUntil.trim(),
    certType: form.certType,
    certNo: form.certNo.trim(),
    certValidUntil: form.certValidUntil.trim(),
    certQrUrl: form.certQrUrl.trim(),
    organization: form.brokerType === "agency" ? form.organization.trim() : "个人独立经纪人",
    storeName: form.brokerType === "agency" ? form.storeName.trim() : "",
    licenseCreditCode:
      form.brokerType === "agency" ? form.licenseCreditCode.trim().toUpperCase() : "",
    filingNo: form.brokerType === "agency" ? form.filingNo.trim() : "",
    materialIds: materialIdMap(materials),
  };
}

export function buildApplyBrokerPayload(form: BrokerFormState, materials: BrokerMaterialState) {
  return {
    brokerType: form.brokerType,
    name: form.name.trim(),
    phone: form.phone.trim(),
    city: form.city.trim(),
    serviceArea: form.serviceArea.trim(),
    ...(form.yearsExperience.trim() !== ""
      ? { yearsExperience: Number(form.yearsExperience.trim()) }
      : {}),
    idNumber: form.idNumber.trim().toUpperCase(),
    idCardValidUntil: form.idCardValidUntil.trim(),
    certType: form.certType,
    certNo: form.certNo.trim(),
    certValidUntil: form.certValidUntil.trim(),
    certQrUrl: form.certQrUrl.trim(),
    organization: form.brokerType === "agency" ? form.organization.trim() : "个人独立经纪人",
    storeName: form.brokerType === "agency" ? form.storeName.trim() : "",
    licenseCreditCode:
      form.brokerType === "agency" ? form.licenseCreditCode.trim().toUpperCase() : "",
    filingNo: form.brokerType === "agency" ? form.filingNo.trim() : "",
    materialIds: materialIdMap(materials),
    agreed: true,
  };
}
