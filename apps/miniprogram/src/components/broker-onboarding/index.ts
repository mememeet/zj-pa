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
  KycMethod,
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
import type { IdentityInfo, KycCapabilities } from "../../lib/detail-settings";
import type { EidLaunchSession } from "../../lib/eid-kyc";
import {
  cancelPendingEid,
  clearPendingEidSession,
  EidGestureRequiredError,
  launchEidMiniProgram,
  loadPendingEidSession,
  onEidVerifyDone,
} from "../../lib/eid-kyc";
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

function isDevRuntime(): boolean {
  try {
    const envVersion = wx.getAccountInfoSync?.()?.miniProgram?.envVersion;
    return envVersion === "develop" || envVersion === "trial";
  } catch {
    return false;
  }
}

function defaultCapabilities(info?: IdentityInfo | null): KycCapabilities {
  if (info?.capabilities) return info.capabilities;
  return {
    eid: true,
    phone3Elem: false,
    phone3ElemRealtime: false,
    wechatPhone: false,
    defaultMethod: "eid",
  };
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
    kycMethod: "eid" as KycMethod,
    eidAvailable: true,
    phoneRealtime: false,
    wechatPhoneAvailable: false,
    canSkipKyc: false,
    kycBypassed: false,
    kycPending: false,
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
    verifyingLabel: "",
    readyEidSession: null as EidLaunchSession | null,
    pendingEidToken: "",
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
      this._unsubEidDone = onEidVerifyDone((res) => {
        if (res.eidToken && res.verifyDone) {
          this.setData({ pendingEidToken: res.eidToken });
          void this.confirmPendingEid(res.eidToken);
        }
      });
      void this.hydrate();
    },
    detached() {
      if (typeof this._unsubEidDone === "function") {
        this._unsubEidDone();
        this._unsubEidDone = null;
      }
      cancelPendingEid();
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
      const needFetch = !kycInfo?.capabilities;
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
        kycLoading: needFetch,
      });

      if (needFetch) {
        try {
          kycInfo = await call<IdentityInfo>("identityStatus");
        } catch {
          kycInfo = kycInfo || null;
        }
      }

      const kycReady = mode === "broker" && kycInfo?.realName === "verified";
      const canSkipKyc = Boolean(kycInfo?.isolated) || isDevRuntime();
      const kycPending = kycInfo?.realName === "pending";
      const nextForm = { ...form };
      if (kycReady) {
        if (kycInfo?.verifiedName) nextForm.name = kycInfo.verifiedName;
        if (kycInfo?.idCardValidUntil) nextForm.idCardValidUntil = kycInfo.idCardValidUntil;
      }

      const savedEid = loadPendingEidSession();
      this.setData({
        form: nextForm,
        kycLoading: false,
        kycReady,
        kycBypassed: false,
        kycPending,
        canSkipKyc,
        kycSummary: kycInfo,
        eidAvailable: true,
        phoneRealtime: false,
        wechatPhoneAvailable: false,
        kycMethod: "eid",
        readyEidSession: null,
        pendingEidToken: kycInfo?.realName === "verified" ? "" : savedEid?.eidToken || "",
        stepIndex: kycReady ? 1 : 0,
        step: kycReady ? "qualification" : "identity",
      });
    },
    switchKycMethod(e: WechatMiniprogram.BaseEvent) {
      if (this.data.verifying) return;
      const target = e.currentTarget.dataset.method as KycMethod;
      if (target !== "eid" && target !== "phone_3elem") return;
      if (target === "eid" && !this.data.eidAvailable) return;
      this.setData({
        kycMethod: target,
        errors: {},
        errorBanner: "",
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
          this.setData({ "form.phone": res.phone, errors: nextErrors, errorBanner: "" });
          feedback("已填入微信手机号", "success");
        }
      } catch (err) {
        toast(err);
      } finally {
        this.setData({ phoneLoading: false });
      }
    },
    async uploadSlot(e: WechatMiniprogram.BaseEvent) {
      const slot = e.currentTarget.dataset.slot as "qualification_cert";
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
    async runOcr(slot: "qualification_cert", materialId: string) {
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
      const slot = e.currentTarget.dataset.slot as "qualification_cert";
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
      cancelPendingEid();
      this.setData({ "form.idNumber": "" });
      this.triggerEvent("cancel");
    },
    applyKycResult(identity: IdentityInfo) {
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
    },
    async skipKycForDev() {
      if (this.data.verifying || this.data.submitting || !this.data.canSkipKyc) return;
      this.setData({ verifying: true, verifyingLabel: "正在跳过实名（联调）…", errorBanner: "" });
      try {
        // In isolated sandbox environments, complete sandbox eID verification on server so
        // downstream RPCs (mandates, listings, broker apply) pass server-side KYC checks too.
        if (this.data.kycSummary?.isolated && this.data.eidAvailable) {
          const session = await call<EidLaunchSession>("kycEidInit", { agreed: true });
          const launchResult = await launchEidMiniProgram(session);
          const identity = await call<IdentityInfo>("kycEidConfirm", {
            eidToken: launchResult.eidToken,
          });
          this.applyKycResult(identity);
          return;
        }
        // In dev/trial mode before real eID is wired up, allow advancing directly to Step 2
        // (for broker) or returning verified dev identity (for buyer/seller) so UI can be tested.
        const fallbackName = this.data.form.name.trim() || "联调测试用户";
        const devIdentity: IdentityInfo = {
          ...(this.data.kycSummary || {
            isolated: false,
            presence: "unverified",
            authorized: true,
          }),
          realName: "verified",
          verifiedName: fallbackName,
          maskedName: fallbackName,
          maskedId: "联调已跳过实名",
          idCardValidUntil: "长期",
        };
        this.setData({
          kycBypassed: true,
          kycPending: false,
          "form.name": fallbackName,
        });
        this.applyKycResult(devIdentity);
      } catch (err) {
        this.setData({
          errorBanner: err instanceof Error ? err.message : "联调跳过实名失败，请重试。",
        });
      } finally {
        this.setData({ verifying: false, verifyingLabel: "" });
      }
    },
    async confirmPendingEid(explicitToken?: string | WechatMiniprogram.BaseEvent) {
      const token =
        typeof explicitToken === "string" && explicitToken
          ? explicitToken
          : this.data.pendingEidToken;
      if (!token || this.data.verifying || this.data.submitting) return;
      this.setData({ verifying: true, verifyingLabel: "确认核验结果…", errorBanner: "" });
      try {
        const identity = await call<IdentityInfo>("kycEidConfirm", { eidToken: token });
        clearPendingEidSession();
        this.setData({ pendingEidToken: "", readyEidSession: null });
        this.applyKycResult(identity);
      } catch (err) {
        this.setData({
          errorBanner:
            err instanceof Error ? err.message : "暂未查到核验通过结果，请重新发起刷脸。",
        });
      } finally {
        this.setData({ verifying: false, verifyingLabel: "" });
      }
    },
    async submitIdentityStep() {
      if (
        this.data.verifying ||
        this.data.submitting ||
        this.data.uploadingSlot ||
        this.data.ocrSlot
      )
        return;
      if (!this.data.kycAgreed) {
        this.setData({ errorBanner: "请先勾选同意个人实名核验授权声明。" });
        return;
      }

      if (this.data.kycMethod === "eid") {
        // If a previous tap already created the EidToken and WeChat required a fresh synchronous tap,
        // launch immediately within this click handler without awaiting any network call first.
        const readySession = this.data.readyEidSession;
        if (readySession) {
          this.setData({ verifying: true, verifyingLabel: "正在跳转实人核身…", errorBanner: "" });
          try {
            const launchResult = await launchEidMiniProgram(readySession);
            this.setData({
              readyEidSession: null,
              pendingEidToken: launchResult.eidToken,
              verifyingLabel: "确认核验结果…",
            });
            const identity = await call<IdentityInfo>("kycEidConfirm", {
              eidToken: launchResult.eidToken,
            });
            clearPendingEidSession();
            this.setData({ pendingEidToken: "" });
            this.applyKycResult(identity);
          } catch (err) {
            this.setData({
              errorBanner: err instanceof Error ? err.message : "微信实人核身未完成，请重试。",
            });
          } finally {
            this.setData({ verifying: false, verifyingLabel: "" });
          }
          return;
        }

        const errors = validateStepLocally("identity", this.data.form, this.data.materials, {
          kycMethod: "eid",
        });
        if (Object.keys(errors).length) {
          this.setData({ errors, errorBanner: Object.values(errors)[0] });
          return;
        }
        this.setData({ verifying: true, verifyingLabel: "拉起实人认证…", errorBanner: "" });
        try {
          const session = await call<EidLaunchSession>("kycEidInit", {
            name: this.data.form.name.trim(),
            idNumber: this.data.form.idNumber.trim().toUpperCase(),
            agreed: true,
          });
          this.setData({ pendingEidToken: session.eidToken });
          const launchResult = await launchEidMiniProgram(session);
          this.setData({ verifyingLabel: "确认核验结果…" });
          const identity = await call<IdentityInfo>("kycEidConfirm", {
            eidToken: launchResult.eidToken,
          });
          clearPendingEidSession();
          this.setData({ pendingEidToken: "", readyEidSession: null });
          this.applyKycResult(identity);
        } catch (err) {
          if (err instanceof EidGestureRequiredError) {
            this.setData({
              readyEidSession: err.session,
              pendingEidToken: err.session.eidToken,
              errorBanner: err.message,
            });
          } else {
            this.setData({
              errorBanner: err instanceof Error ? err.message : "微信实人核身未完成，请重试。",
            });
          }
        } finally {
          this.setData({ verifying: false, verifyingLabel: "" });
        }
        return;
      }

      const errors = validateStepLocally("identity", this.data.form, this.data.materials, {
        kycMethod: "phone_3elem",
      });
      if (Object.keys(errors).length) {
        this.setData({ errors, errorBanner: Object.values(errors)[0] });
        return;
      }
      this.setData({ verifying: true, verifyingLabel: "核验中…", errorBanner: "" });
      try {
        const identity = await call<IdentityInfo>("submitKyc", {
          name: this.data.form.name.trim(),
          idNumber: this.data.form.idNumber.trim().toUpperCase(),
          phone: this.data.form.phone.trim(),
          agreed: true,
        });
        this.applyKycResult(identity);
      } catch (err) {
        this.setData({
          errorBanner: err instanceof Error ? err.message : "实名核验失败，请核对信息后重试。",
        });
      } finally {
        this.setData({ verifying: false, verifyingLabel: "" });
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
