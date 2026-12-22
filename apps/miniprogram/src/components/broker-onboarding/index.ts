import type {
  BrokerMaterialSlot,
  BrokerProfile,
  BrokerReturnField,
  BrokerRoleType,
  Thread,
} from "@rakazo/contracts/soulmate-client";
import {
  call,
  previewBrokerMaterial,
  toast,
  uploadBrokerMaterial,
  verifyBrokerStep,
} from "../../lib/api";
import type {
  BrokerFormState,
  BrokerMaterialState,
  BrokerStepVerifyResult,
  OnboardingStep,
} from "../../lib/broker-onboarding";
import {
  buildApplyBrokerPayload,
  buildVerifyPayload,
  CERT_TYPE_OPTIONS,
  initialBrokerForm,
  initialBrokerMaterials,
  ONBOARDING_STEPS,
  RETURN_FIELD_LABELS,
  ROLE_OPTIONS,
  returnFieldLabels,
  validateStepLocally,
} from "../../lib/broker-onboarding";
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
    assistantId: { type: String, value: "" },
    broker: { type: Object, value: null },
    brokerDraft: { type: Object, value: null },
  },
  data: {
    steps: ONBOARDING_STEPS,
    stepIndex: 0,
    step: "role" as OnboardingStep,
    roles: ROLE_OPTIONS,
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
    verifying: "",
    submitting: false,
    agreed: false,
    identityCheck: null as BrokerStepVerifyResult | null,
    qualificationCheck: null as BrokerStepVerifyResult | null,
    agencyCheck: null as BrokerStepVerifyResult | null,
    fullCheck: null as BrokerStepVerifyResult | null,
    errorBanner: "",
    isResubmit: false,
    previousCity: "",
    areaOptions: districtsForCity("上海"),
    yearsOptions: YEARS_OPTIONS,
    phoneLoading: false,
  },
  lifetimes: {
    attached() {
      this.hydrate();
    },
    detached() {
      // Clear sensitive ID card number from memory when leaving onboarding.
      this.setData({ "form.idNumber": "" });
    },
  },
  observers: {
    "broker, brokerDraft": function () {
      if (!this._hydrated) this.hydrate();
    },
  },
  methods: {
    hydrate() {
      this._hydrated = true;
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
        stepIndex: 0,
        step: "role",
        agreed: false,
        errors: {},
        errorBanner: "",
        identityCheck: null,
        qualificationCheck: null,
        agencyCheck: null,
        fullCheck: null,
      });
    },
    chooseRole(e: WechatMiniprogram.BaseEvent) {
      const value = e.currentTarget.dataset.value as BrokerRoleType;
      if (value !== "agency" && value !== "individual") return;
      this.setData({
        "form.brokerType": value,
        agencyCheck: null,
        fullCheck: null,
        errorBanner: "",
      });
    },
    onInput(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
      const key = e.currentTarget.dataset.key as keyof BrokerFormState;
      if (!key) return;
      const nextErrors = { ...this.data.errors };
      delete nextErrors[key];
      const patch: Record<string, unknown> = {
        [`form.${key}`]: e.detail.value,
        errors: nextErrors,
        errorBanner: "",
        fullCheck: null,
      };
      if (["name", "idNumber", "idCardValidUntil"].includes(key)) patch.identityCheck = null;
      if (["certNo", "certValidUntil", "certQrUrl", "name"].includes(key))
        patch.qualificationCheck = null;
      if (["organization", "storeName", "licenseCreditCode", "filingNo"].includes(key))
        patch.agencyCheck = null;
      this.setData(patch);
    },
    pickCertType(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
      const idx = Number(e.detail.value);
      const item = CERT_TYPE_OPTIONS[idx];
      if (!item) return;
      this.setData({
        certTypeIndex: idx,
        certTypeLabel: item.label,
        "form.certType": item.value,
        qualificationCheck: null,
        fullCheck: null,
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
      const slot = e.currentTarget.dataset.slot as BrokerMaterialSlot;
      if (!slot || this.data.uploadingSlot || this.data.submitting) return;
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
        const patch: Record<string, unknown> = {
          [`materials.${slot}`]: ref,
          [`previews.${slot}`]: file.tempFilePath,
          errors: nextErrors,
          fullCheck: null,
        };
        if (["id_card_front", "id_card_back", "face_snapshot"].includes(slot))
          patch.identityCheck = null;
        if (slot === "qualification_cert") patch.qualificationCheck = null;
        if (["business_license", "agency_filing", "employment_proof"].includes(slot))
          patch.agencyCheck = null;
        this.setData(patch);
        feedback(`已上传${RETURN_FIELD_LABELS[slot] || "证照"}`, "success");
      } catch (err) {
        if ((err as { errMsg?: string })?.errMsg?.includes("cancel")) return;
        toast(err);
      } finally {
        this.setData({ uploadingSlot: "" });
      }
    },
    async previewSlot(e: WechatMiniprogram.BaseEvent) {
      const slot = e.currentTarget.dataset.slot as BrokerMaterialSlot;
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
    async runVerify(step: "identity" | "qualification" | "agency" | "all") {
      if (this.data.verifying || this.data.submitting) return null;
      this.setData({ verifying: step, errorBanner: "" });
      try {
        const result = await verifyBrokerStep(
          buildVerifyPayload(step, this.data.form, this.data.materials),
        );
        const patch: Record<string, unknown> = {};
        if (step === "identity") {
          patch.identityCheck = result;
          if (result.identity?.valid_until && !this.data.form.idCardValidUntil) {
            patch["form.idCardValidUntil"] = result.identity.valid_until;
          }
        } else if (step === "qualification") {
          patch.qualificationCheck = result;
          if (result.qualification?.valid_until && !this.data.form.certValidUntil) {
            patch["form.certValidUntil"] = result.qualification.valid_until;
          }
        } else if (step === "agency") {
          patch.agencyCheck = result;
        } else {
          patch.fullCheck = result;
        }
        this.setData(patch);
        if (result.passed) {
          feedback(
            result.provider === "sandbox" ? "仅供隔离联调" : "预检完成，待人工审核",
            "success",
          );
        } else if (result.blockers?.[0]) {
          this.setData({ errorBanner: result.blockers[0] });
        }
        return result;
      } catch (err) {
        const msg = err instanceof Error ? err.message : "核验服务暂时不可用，请稍后重试。";
        this.setData({ errorBanner: msg });
        return null;
      } finally {
        this.setData({ verifying: "" });
      }
    },
    async tapVerify(e: WechatMiniprogram.BaseEvent) {
      const step = e.currentTarget.dataset.step as "identity" | "qualification" | "agency" | "all";
      if (!step) return;
      await this.runVerify(step);
    },
    jumpStep(e: WechatMiniprogram.BaseEvent) {
      const idx = Number(e.currentTarget.dataset.index);
      if (idx < 0 || idx >= ONBOARDING_STEPS.length || idx > this.data.stepIndex) return;
      this.setData({
        stepIndex: idx,
        step: ONBOARDING_STEPS[idx].key,
        errorBanner: "",
      });
    },
    prevStep() {
      if (this.data.stepIndex <= 0) {
        this.triggerEvent("cancel");
        return;
      }
      const next = this.data.stepIndex - 1;
      this.setData({
        stepIndex: next,
        step: ONBOARDING_STEPS[next].key,
        errorBanner: "",
      });
    },
    async nextStep() {
      if (this.data.verifying || this.data.submitting) return;
      const current = this.data.step;
      const errors = validateStepLocally(current, this.data.form, this.data.materials);
      if (
        current === "role" &&
        this.data.previousCity &&
        this.data.form.city.trim().replace(/市$/, "") === this.data.previousCity.replace(/市$/, "")
      )
        errors.city = "请填写希望变更到的城市。";
      if (Object.keys(errors).length) {
        this.setData({ errors, errorBanner: Object.values(errors)[0] });
        return;
      }
      if (current === "identity") {
        const res = await this.runVerify("identity");
        if (!res?.passed) return;
      } else if (current === "qualification") {
        const qRes = await this.runVerify("qualification");
        if (!qRes?.passed) return;
        if (this.data.form.brokerType === "agency") {
          const aRes = await this.runVerify("agency");
          if (!aRes?.passed) return;
        }
      }
      const next = Math.min(ONBOARDING_STEPS.length - 1, this.data.stepIndex + 1);
      const nextKey = ONBOARDING_STEPS[next].key;
      this.setData({
        stepIndex: next,
        step: nextKey,
        errors: {},
        errorBanner: "",
      });
      if (nextKey === "submit") {
        await this.runVerify("all");
      }
    },
    onAgree(e: WechatMiniprogram.CustomEvent<{ value: string[] }>) {
      this.setData({ agreed: e.detail.value.includes("yes") });
    },
    async submitApplication() {
      if (this.data.submitting || this.data.verifying) return;
      if (!this.data.agreed) {
        this.setData({ errorBanner: "请先阅读并同意房产经纪人执业与合规服务约定。" });
        return;
      }
      let check = this.data.fullCheck;
      if (!check) check = await this.runVerify("all");
      if (!check?.passed) {
        this.setData({
          errorBanner: check?.blockers?.[0] || "前台机审未通过，请先修正拦截项。",
        });
        return;
      }
      this.setData({ submitting: true, errorBanner: "" });
      try {
        const payload = buildApplyBrokerPayload(this.data.form, this.data.materials);
        const res = await call<{ state: Thread }>("business", {
          assistantId: this.properties.assistantId,
          channel: "business",
          action: "applyBroker",
          input: payload,
          label: this.data.previousCity
            ? "提交服务城市变更审核"
            : this.data.isResubmit
              ? "补正并重新提交经纪人入驻资料"
              : "提交经纪人实名入驻资料",
        });
        this.setData({ "form.idNumber": "" });
        feedback("已提交，等待运营审核", "success");
        this.triggerEvent("submitted", { state: res.state });
      } catch (err) {
        this.setData({
          errorBanner: err instanceof Error ? err.message : "提交失败，请稍后重试。",
        });
      } finally {
        this.setData({ submitting: false });
      }
    },
  },
});
