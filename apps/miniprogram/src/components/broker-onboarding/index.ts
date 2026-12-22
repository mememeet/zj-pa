import type {
  BrokerMaterialSlot,
  BrokerProfile,
  BrokerReturnField,
  Thread,
} from "@rakazo/contracts/soulmate-client";
import {
  call,
  ocrBrokerMaterial,
  previewBrokerMaterial,
  toast,
  uploadBrokerMaterial,
} from "../../lib/api";
import type {
  BrokerFormState,
  BrokerMaterialState,
  OnboardingStep,
} from "../../lib/broker-onboarding";
import {
  buildApplyBrokerPayload,
  CERT_TYPE_OPTIONS,
  initialBrokerForm,
  initialBrokerMaterials,
  ONBOARDING_STEPS,
  RETURN_FIELD_LABELS,
  returnFieldLabels,
  validateStepLocally,
} from "../../lib/broker-onboarding";
import type { IdentityInfo } from "../../lib/detail-settings";
import { feedback } from "../../lib/feedback";
import { districtsForCity, normalizeRegionPicker, YEARS_OPTIONS } from "../../lib/regions";

function guessMime(path: string) {
  const lower = path.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  return "image/jpeg";
}

function fileNameFor(slot: BrokerMaterialSlot, path: string) {
  const ext = path.split(".").pop()?.toLowerCase() || "jpg";
  const safeExt = ["jpg", "jpeg", "png", "webp"].includes(ext) ? ext : "jpg";
  return `${slot}.${safeExt}`;
}

Component({
  options: { styleIsolation: "apply-shared" },
  properties: {
    mode: { type: String, value: "broker" },
    assistantId: { type: String, value: "" },
    broker: { type: Object, value: null },
    brokerDraft: { type: Object, value: null },
    identityInfo: { type: Object, value: null },
  },
  data: {
    steps: ONBOARDING_STEPS,
    stepIndex: 0,
    step: "identity" as OnboardingStep,
    certTypes: CERT_TYPE_OPTIONS,
    certTypeIndex: 0,
    certTypeLabel: CERT_TYPE_OPTIONS[0].label,
    form: initialBrokerForm(),
    materials: {} as BrokerMaterialState,
    previews: {} as Record<string, string>,
    errors: {} as Record<string, string>,
    returnNotice: "",
    returnTags: [] as string[],
    returnMap: {} as Record<string, boolean>,
    uploadingSlot: "",
    ocrSlot: "",
    verifying: false,
    submitting: false,
    kycAgreed: false,
    agreed: false,
    kycReady: false,
    kycLoading: false,
    kycSummary: null as IdentityInfo | null,
    errorBanner: "",
    isResubmit: false,
    previousCity: "",
    areaOptions: districtsForCity("上海"),
    yearsOptions: YEARS_OPTIONS,
    phoneLoading: false,
  },
  lifetimes: {
    attached() {
      void this.hydrate();
    },
    detached() {
      this.setData({ "form.idNumber": "" });
    },
  },
  observers: {
    "mode, broker, brokerDraft, identityInfo": function () {
      if (!this._hydrated) void this.hydrate();
    },
  },
  methods: {
    async hydrate() {
      this._hydrated = true;
      const mode = this.properties.mode === "kyc" ? "kyc" : "broker";
      const broker = (this.properties.broker || undefined) as BrokerProfile | undefined;
      const draft = (this.properties.brokerDraft || undefined) as
        | Record<string, string>
        | undefined;
      const form = initialBrokerForm(broker, draft);
      const materials = initialBrokerMaterials(broker);
      const certIdx = Math.max(
        0,
        CERT_TYPE_OPTIONS.findIndex((x) => x.value === form.certType),
      );
      const returnFields = (broker?.return_fields || []) as BrokerReturnField[];
      const returnMap: Record<string, boolean> = {};
      for (const f of returnFields) returnMap[f] = true;

      let kycInfo = (this.properties.identityInfo || null) as IdentityInfo | null;
      this.setData({
        form,
        materials,
        certTypeIndex: certIdx,
        certTypeLabel: CERT_TYPE_OPTIONS[certIdx].label,
        isResubmit: !!broker,
        previousCity: broker?.status === "approved" ? broker.city : "",
        areaOptions: districtsForCity(form.city || "上海"),
        returnNotice: broker?.status === "returned" ? broker.review_note || "" : "",
        returnTags: returnFieldLabels(returnFields),
        returnMap,
        kycAgreed: false,
        agreed: false,
        errors: {},
        errorBanner: "",
        kycLoading: !kycInfo && mode === "broker",
      });

      if (!kycInfo && mode === "broker") {
        try {
          kycInfo = await call<IdentityInfo>("identityStatus");
        } catch {
          kycInfo = null;
        }
      }

      const kycReady = mode === "broker" && kycInfo?.realName === "verified";
      const nextForm = { ...form };
      if (kycReady) {
        if (kycInfo?.verifiedName) nextForm.name = kycInfo.verifiedName;
        if (kycInfo?.idCardValidUntil) nextForm.idCardValidUntil = kycInfo.idCardValidUntil;
      }

      this.setData({
        form: nextForm,
        kycLoading: false,
        kycReady,
        kycSummary: kycInfo,
        stepIndex: kycReady ? 1 : 0,
        step: kycReady ? "qualification" : "identity",
      });
    },
    onInput(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
      const key = e.currentTarget.dataset.key as keyof BrokerFormState;
      if (!key) return;
      const nextErrors = { ...this.data.errors };
      delete nextErrors[key];
      this.setData({
        [`form.${key}`]: e.detail.value,
        errors: nextErrors,
        errorBanner: "",
      });
    },
    pickCertType(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
      const idx = Number(e.detail.value);
      const item = CERT_TYPE_OPTIONS[idx];
      if (!item) return;
      this.setData({
        certTypeIndex: idx,
        certTypeLabel: item.label,
        "form.certType": item.value,
        errorBanner: "",
      });
    },
    onPickRegion(e: WechatMiniprogram.CustomEvent<{ value: string[] }>) {
      const { city, area } = normalizeRegionPicker(e.detail.value || []);
      const nextErrors = { ...this.data.errors };
      delete nextErrors.city;
      this.setData({
        "form.city": city,
        "form.serviceArea": area || this.data.form.serviceArea,
        areaOptions: districtsForCity(city),
        errors: nextErrors,
        errorBanner: "",
      });
    },
    onPickArea(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
      const picked = this.data.areaOptions[Number(e.detail.value)] || "";
      this.setData({
        "form.serviceArea": picked === "全部区域" ? "" : picked,
        errorBanner: "",
      });
    },
    onPickYears(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
      const picked = this.data.yearsOptions[Number(e.detail.value)] || "";
      const nextErrors = { ...this.data.errors };
      delete nextErrors.yearsExperience;
      this.setData({
        "form.yearsExperience": picked,
        errors: nextErrors,
        errorBanner: "",
      });
    },
    async onWechatPhone(e: WechatMiniprogram.CustomEvent<{ code?: string; errMsg?: string }>) {
      const code = e.detail?.code;
      if (!code) {
        feedback("当前环境暂不支持微信一键获取手机号，请手动输入 11 位手机号。", "info");
        return;
      }
      this.setData({ phoneLoading: true });
      try {
        const res = await call<{ phone: string }>("wechatPhone", { code });
        if (res?.phone) {
          const nextErrors = { ...this.data.errors };
          delete nextErrors.phone;
          this.setData({ "form.phone": res.phone, errors: nextErrors });
          feedback("已填入微信手机号", "success");
        }
      } catch (err) {
        toast(err);
      } finally {
        this.setData({ phoneLoading: false });
      }
    },
    async uploadSlot(e: WechatMiniprogram.BaseEvent) {
      const slot = e.currentTarget.dataset.slot as
        | "id_card_front"
        | "id_card_back"
        | "qualification_cert";
      if (!slot || this.data.uploadingSlot || this.data.submitting || this.data.verifying) return;
      try {
        const picked = await wx.chooseMedia({
          count: 1,
          mediaType: ["image"],
          sourceType: ["album", "camera"],
          sizeType: ["compressed", "original"],
        });
        const file = picked.tempFiles?.[0];
        if (!file?.tempFilePath) return;
        if (file.size > 10 * 1024 * 1024) {
          this.setData({ errorBanner: "单张证照图片需在 10MB 以内。" });
          return;
        }
        this.setData({ uploadingSlot: slot, errorBanner: "" });
        const ref = await uploadBrokerMaterial(slot, {
          path: file.tempFilePath,
          name: fileNameFor(slot, file.tempFilePath),
          size: file.size || 1,
          mime: guessMime(file.tempFilePath),
        });
        const nextErrors = { ...this.data.errors };
        delete nextErrors[slot];
        this.setData({
          [`materials.${slot}`]: ref,
          [`previews.${slot}`]: file.tempFilePath,
          errors: nextErrors,
          uploadingSlot: "",
        });
        await this.runOcr(slot, ref.id);
      } catch (err) {
        if ((err as { errMsg?: string })?.errMsg?.includes("cancel")) return;
        toast(err);
      } finally {
        this.setData({ uploadingSlot: "", ocrSlot: "" });
      }
    },
    async runOcr(
      slot: "id_card_front" | "id_card_back" | "qualification_cert",
      materialId: string,
    ) {
      this.setData({ ocrSlot: slot });
      try {
        const res = await ocrBrokerMaterial(slot, materialId);
        if (!res?.ok) {
          if (res?.reason) this.setData({ errorBanner: res.reason });
          else feedback(`已上传${RETURN_FIELD_LABELS[slot] || "证照"}，请核对下方信息`, "info");
          return;
        }
        const patch: Record<string, unknown> = {};
        const nextErrors = { ...this.data.errors };
        let filled = false;
        if (slot === "id_card_front") {
          if (res.name) {
            patch["form.name"] = res.name;
            delete nextErrors.name;
            filled = true;
          }
          if (res.idNumber) {
            patch["form.idNumber"] = res.idNumber;
            delete nextErrors.idNumber;
            filled = true;
          }
        } else if (slot === "id_card_back") {
          if (res.validUntil) {
            patch["form.idCardValidUntil"] = res.validUntil;
            filled = true;
          }
        } else if (slot === "qualification_cert") {
          if (res.certNo) {
            patch["form.certNo"] = res.certNo;
            delete nextErrors.certNo;
            filled = true;
          }
          if (res.validUntil) {
            patch["form.certValidUntil"] = res.validUntil;
            filled = true;
          }
          if (res.certType) {
            const idx = CERT_TYPE_OPTIONS.findIndex((x) => x.value === res.certType);
            if (idx >= 0) {
              patch.certTypeIndex = idx;
              patch.certTypeLabel = CERT_TYPE_OPTIONS[idx].label;
              patch["form.certType"] = res.certType;
            }
          }
        }
        patch.errors = nextErrors;
        this.setData(patch);
        feedback(
          filled
            ? `已自动识别${RETURN_FIELD_LABELS[slot] || "证照"}信息`
            : `已上传${RETURN_FIELD_LABELS[slot] || "证照"}，请核对下方信息`,
          "success",
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : "";
        if (msg) this.setData({ errorBanner: msg });
        else feedback(`已上传${RETURN_FIELD_LABELS[slot] || "证照"}，可手动核对填写`, "info");
      } finally {
        this.setData({ ocrSlot: "" });
      }
    },
    async previewSlot(e: WechatMiniprogram.BaseEvent) {
      const slot = e.currentTarget.dataset.slot as
        | "id_card_front"
        | "id_card_back"
        | "qualification_cert";
      const local = this.data.previews[slot];
      if (local) {
        await wx.previewImage({ urls: [local], current: local });
        return;
      }
      const ref = this.data.materials[slot];
      if (!ref?.id) return;
      try {
        await previewBrokerMaterial(ref.id);
      } catch (err) {
        toast(err);
      }
    },
    onKycAgree(e: WechatMiniprogram.CustomEvent<{ value: string[] }>) {
      this.setData({ kycAgreed: e.detail.value.includes("yes"), errorBanner: "" });
    },
    onAgree(e: WechatMiniprogram.CustomEvent<{ value: string[] }>) {
      this.setData({ agreed: e.detail.value.includes("yes"), errorBanner: "" });
    },
    cancel() {
      if (this.data.submitting || this.data.verifying) return;
      this.setData({ "form.idNumber": "" });
      this.triggerEvent("cancel");
    },
    async submitIdentityStep() {
      if (
        this.data.verifying ||
        this.data.submitting ||
        this.data.uploadingSlot ||
        this.data.ocrSlot
      )
        return;
      const errors = validateStepLocally("identity", this.data.form, this.data.materials);
      if (Object.keys(errors).length) {
        this.setData({ errors, errorBanner: Object.values(errors)[0] });
        return;
      }
      if (!this.data.kycAgreed) {
        this.setData({ errorBanner: "请先勾选同意个人实名核验授权声明。" });
        return;
      }
      this.setData({ verifying: true, errorBanner: "" });
      try {
        const identity = await call<IdentityInfo>("submitKyc", {
          name: this.data.form.name.trim(),
          idNumber: this.data.form.idNumber.trim().toUpperCase(),
          idCardValidUntil: this.data.form.idCardValidUntil.trim(),
          materialIds: {
            id_card_front: this.data.materials.id_card_front?.id,
            id_card_back: this.data.materials.id_card_back?.id,
          },
          agreed: true,
        });
        this.setData({ "form.idNumber": "" });
        if (identity.realName !== "verified") {
          this.setData({
            kycSummary: identity,
            errorBanner: "实名资料已提交，当前待核验完成后再继续。",
          });
          if (this.properties.mode === "kyc") {
            this.triggerEvent("kycverified", { identity });
          }
          return;
        }
        const nextForm = {
          ...this.data.form,
          idNumber: "",
          name: identity.verifiedName || this.data.form.name,
          idCardValidUntil: identity.idCardValidUntil || this.data.form.idCardValidUntil,
        };
        this.setData({
          form: nextForm,
          kycReady: true,
          kycSummary: identity,
          errors: {},
          errorBanner: "",
          ...(this.properties.mode === "broker"
            ? { stepIndex: 1, step: "qualification" as OnboardingStep }
            : {}),
        });
        feedback("实名认证已通过", "success");
        if (this.properties.mode === "kyc") {
          this.triggerEvent("kycverified", { identity });
        }
      } catch (err) {
        this.setData({
          errorBanner: err instanceof Error ? err.message : "实名核验失败，请核对证件后重试。",
        });
      } finally {
        this.setData({ verifying: false });
      }
    },
    async submitApplication() {
      if (
        this.data.submitting ||
        this.data.verifying ||
        this.data.uploadingSlot ||
        this.data.ocrSlot
      )
        return;
      const errors = validateStepLocally("qualification", this.data.form, this.data.materials);
      if (
        this.data.previousCity &&
        this.data.form.city.trim().replace(/市$/, "") === this.data.previousCity.replace(/市$/, "")
      ) {
        errors.city = "请选择希望变更到的城市。";
      }
      if (Object.keys(errors).length) {
        this.setData({ errors, errorBanner: Object.values(errors)[0] });
        return;
      }
      if (!this.data.agreed) {
        this.setData({ errorBanner: "请先阅读并同意个人房产经纪人执业与合规服务约定。" });
        return;
      }
      this.setData({ submitting: true, errorBanner: "" });
      try {
        const payload = buildApplyBrokerPayload(this.data.form, this.data.materials, {
          useAccountKyc: true,
        });
        const res = await call<{ state: Thread }>("business", {
          assistantId: this.properties.assistantId,
          channel: "business",
          action: "applyBroker",
          input: payload,
          label: this.data.previousCity
            ? "提交服务城市变更审核"
            : this.data.isResubmit
              ? "更新执业资料并重新认证"
              : "提交个人经纪人执业认证",
        });
        const brokerStatus = res.state?.business?.broker?.status;
        feedback(
          brokerStatus === "approved"
            ? "认证已通过，现在可以接收买家和卖家委托"
            : "已提交，等待审核确认",
          "success",
        );
        this.triggerEvent("submitted", { state: res.state });
      } catch (err) {
        this.setData({
          errorBanner: err instanceof Error ? err.message : "认证提交失败，请核对执业证后重试。",
        });
      } finally {
        this.setData({ submitting: false });
      }
    },
  },
});
