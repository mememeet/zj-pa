import type {
  BrokerCertType,
  BrokerMaterialRef,
  BrokerProfile,
  BrokerReturnField,
  BrokerRoleType,
  BrokerVerificationReport,
} from "@rakazo/contracts/soulmate-client";

export type OnboardingStep = "identity" | "qualification";
export type KycMethod = "eid" | "phone_3elem";

export const ONBOARDING_STEPS: { key: OnboardingStep; label: string }[] = [
  { key: "identity", label: "实名认证" },
  { key: "qualification", label: "执业与开通" },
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
  qualification_cert: "执业资格证",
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
  qualification_cert?: BrokerMaterialRef;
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
  return type === "agency" ? "房产中介" : "个人经纪人";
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
  return {
    brokerType: "individual",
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
    organization: "个人独立经纪人",
    storeName: "",
    licenseCreditCode: "",
    filingNo: "",
  };
}

export function initialBrokerMaterials(broker?: BrokerProfile): BrokerMaterialState {
  const m = broker?.materials || {};
  return {
    ...(m.id_card_front ? { id_card_front: m.id_card_front } : {}),
    ...(m.id_card_back ? { id_card_back: m.id_card_back } : {}),
    ...(m.qualification_cert ? { qualification_cert: m.qualification_cert } : {}),
  };
}

export function materialIdMap(materials: BrokerMaterialState): Record<string, string> {
  const out: Record<string, string> = {};
  const slots: (keyof BrokerMaterialState)[] = [
    "id_card_front",
    "id_card_back",
    "qualification_cert",
  ];
  for (const slot of slots) {
    const ref = materials[slot];
    if (ref?.id) out[slot] = ref.id;
  }
  return out;
}

export function validateEidKycLocally(
  form: Pick<BrokerFormState, "name" | "idNumber">,
): Record<string, string> {
  const errors: Record<string, string> = {};
  const name = form.name.trim();
  if (name.length < 2 || !/^[\u4e00-\u9fa5·•A-Za-z\s]{2,30}$/.test(name)) {
    errors.name = "请填写有效的本人真实姓名。";
  }
  if (!/^\d{17}[\dXx]$/.test(form.idNumber.trim())) {
    errors.idNumber = "请输入有效的 18 位中国大陆身份证号。";
  }
  return errors;
}

export function validatePhoneKycLocally(
  form: Pick<BrokerFormState, "name" | "idNumber" | "phone">,
): Record<string, string> {
  const errors = validateEidKycLocally(form);
  if (!/^1[3-9]\d{9}$/.test(form.phone.trim())) {
    errors.phone = "请输入有效的 11 位本人实名手机号。";
  }
  return errors;
}

export function validateStepLocally(
  step: OnboardingStep,
  form: BrokerFormState,
  materials: BrokerMaterialState,
  options?: { kycMethod?: KycMethod },
): Record<string, string> {
  const errors: Record<string, string> = {};
  if (step === "identity") {
    if (options?.kycMethod === "eid") {
      return validateEidKycLocally(form);
    }
    return validatePhoneKycLocally(form);
  } else if (step === "qualification") {
    const city = form.city.trim().replace(/市$/, "");
    if (!/^[一-龥]{2,12}$/.test(city) || ["不限", "全国", "待确认"].includes(city))
      errors.city = "请选择一座服务城市。";
    if (!/^[0-9+\-\s]{7,20}$/.test(form.phone.trim())) errors.phone = "请填写有效联系电话。";
    if (form.yearsExperience.trim()) {
      const y = Number(form.yearsExperience);
      if (!Number.isInteger(y) || y < 0 || y > 60)
        errors.yearsExperience = "请填写0到60之间的整数。";
    }
    if (!materials.qualification_cert?.id)
      errors.qualification_cert = "请上传本人房地产经纪执业资格证书照片。";
    if (!form.certNo.trim() || form.certNo.trim().length < 6)
      errors.certNo = "请确认执业资格证书编号（6位以上，上传证书可自动识别）。";
  }
  return errors;
}

export function buildVerifyPayload(
  step: "identity" | "qualification" | "all",
  form: BrokerFormState,
  materials: BrokerMaterialState,
  options?: { useAccountKyc?: boolean },
) {
  const useAccountKyc = Boolean(options?.useAccountKyc);
  return {
    step,
    brokerType: "individual" as BrokerRoleType,
    useAccountKyc,
    name: form.name.trim(),
    ...(useAccountKyc ? {} : { idNumber: form.idNumber.trim().toUpperCase() }),
    idCardValidUntil: form.idCardValidUntil.trim(),
    certType: form.certType,
    certNo: form.certNo.trim(),
    certValidUntil: form.certValidUntil.trim(),
    organization: "个人独立经纪人",
    materialIds: useAccountKyc
      ? materials.qualification_cert?.id
        ? { qualification_cert: materials.qualification_cert.id }
        : {}
      : materialIdMap(materials),
  };
}

export function buildApplyBrokerPayload(
  form: BrokerFormState,
  materials: BrokerMaterialState,
  options?: { useAccountKyc?: boolean },
) {
  const useAccountKyc = Boolean(options?.useAccountKyc);
  return {
    brokerType: "individual" as BrokerRoleType,
    useAccountKyc,
    name: form.name.trim(),
    phone: form.phone.trim(),
    city: form.city.trim(),
    serviceArea: form.serviceArea.trim(),
    ...(form.yearsExperience.trim() !== ""
      ? { yearsExperience: Number(form.yearsExperience.trim()) }
      : {}),
    ...(useAccountKyc ? {} : { idNumber: form.idNumber.trim().toUpperCase() }),
    idCardValidUntil: form.idCardValidUntil.trim(),
    certType: form.certType,
    certNo: form.certNo.trim(),
    certValidUntil: form.certValidUntil.trim(),
    organization: "个人独立经纪人",
    materialIds: useAccountKyc
      ? materials.qualification_cert?.id
        ? { qualification_cert: materials.qualification_cert.id }
        : {}
      : materialIdMap(materials),
    agreed: true,
  };
}
