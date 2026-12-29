import type { Thread } from "../../lib/api";
import { showNotice } from "../../lib/domain-notice";
import { parseVoiceToIntake } from "../../lib/intake/voice-form";
import type { intakeForm } from "../../lib/intake-form";
import { prepareIntake, sellerCompletenessHint } from "../../lib/intake-form";
import type { Choice } from "../../lib/property-choice";
import { districtsForCity, normalizeRegionPicker } from "../../lib/regions";
import type { ChatPage } from "./index";

export function hasInquiryFor(thread: Thread | null, chosen: Choice | null): boolean {
  if (!thread || !chosen) return false;
  return thread.messages.some(
    (m) =>
      m.kind === "event" &&
      ((Array.isArray(m.parts) &&
        m.parts.some(
          (p) =>
            typeof p === "object" &&
            p !== null &&
            (p as { action?: string }).action === "propertyInquiry" &&
            (p as { itemKey?: string }).itemKey === chosen.key,
        )) ||
        Boolean(chosen.title && m.body.includes(`已提交「${chosen.title}」咨询意向`))),
  );
}

type IntakeHost = Omit<ChatPage, "setData" | "data"> & {
  data: Omit<ChatPage["data"], "intake" | "chosen"> & {
    intake: ReturnType<typeof intakeForm> | null;
    chosen: Choice | null;
  };
  setData(patch: Record<string, unknown>, cb?: () => void): void;
  _intakeOpen?: boolean;
  _intakeEdits: Record<string, string>;
  _submittingIntake?: boolean;
  _comparison?: Choice[];
  send: (text?: string) => Promise<boolean | undefined>;
  rememberChoice: (target: Choice, note?: string) => void;
};

export const intakeActions = {
  toggleIntake(this: IntakeHost) {
    this._intakeOpen = !this.data.intakeOpen;
    this.setData({ intakeOpen: this._intakeOpen, extraFields: false, scrollInto: "" }, () => {
      if (this._intakeOpen) this.setData({ scrollInto: "intake-form" });
    });
  },
  editIntake(this: IntakeHost) {
    this.close();
    this._intakeOpen = true;
    this.setData({ intakeOpen: true, scrollInto: "" }, () =>
      this.setData({ scrollInto: "intake-form" }),
    );
  },
  toggleExtras(this: IntakeHost) {
    this.setData({ extraFields: !this.data.extraFields });
  },
  fillIntake(this: IntakeHost, e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    const key = e.currentTarget.dataset.key;
    const value = key === "kind" ? this.data.propertyTypes[Number(e.detail.value)] : e.detail.value;
    this._intakeEdits[key] = value;
    wx.setStorageSync(`soulmate:form:${this.data.id}`, this._intakeEdits);
    const nextValues = { ...(this.data.intake?.values || {}), [key]: value };
    const patch: Record<string, unknown> = { [`intake.values.${key}`]: value };
    if (key === "city") patch.areaOptions = districtsForCity(value);
    if (this.data.intake?.role === "seller")
      patch.sellerHint = sellerCompletenessHint(nextValues, this.data.attachments.length);
    this.setData(patch);
  },
  pickIntakeRegion(this: IntakeHost, e: WechatMiniprogram.CustomEvent<{ value: string[] }>) {
    const { city, area } = normalizeRegionPicker(e.detail.value || []);
    const areas = districtsForCity(city);
    this._intakeEdits.city = city;
    this._intakeEdits.area = area;
    wx.setStorageSync(`soulmate:form:${this.data.id}`, this._intakeEdits);
    const nextValues = { ...(this.data.intake?.values || {}), city, area };
    this.setData({
      "intake.values.city": city,
      "intake.values.area": area,
      areaOptions: areas,
      ...(this.data.intake?.role === "seller"
        ? { sellerHint: sellerCompletenessHint(nextValues, this.data.attachments.length) }
        : {}),
    });
  },
  fillIntakeOption(this: IntakeHost, e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    const key = e.currentTarget.dataset.key as string;
    const listMap: Record<string, string[]> = {
      area: this.data.areaOptions,
      budget: this.data.budgetOptions,
      size: this.data.sizeOptions,
      rooms:
        this.data.intake?.role === "seller" ? this.data.sellerRoomsOptions : this.data.roomsOptions,
      orientation: this.data.orientationOptions,
      decoration: this.data.decorationOptions,
    };
    const picked = listMap[key]?.[Number(e.detail.value)] || "";
    const value = picked === "全部区域" || picked === "不限" ? "" : picked;
    this._intakeEdits[key] = value;
    wx.setStorageSync(`soulmate:form:${this.data.id}`, this._intakeEdits);
    const nextValues = { ...(this.data.intake?.values || {}), [key]: value };
    this.setData({
      [`intake.values.${key}`]: value,
      ...(this.data.intake?.role === "seller"
        ? { sellerHint: sellerCompletenessHint(nextValues, this.data.attachments.length) }
        : {}),
    });
  },
  voiceIntake(
    this: IntakeHost & {
      _voiceId?: string;
      _voiceTarget?: string;
      selectComponent: (sel: string) => { start: () => void };
    },
  ) {
    const { id, loading, busy, switching, voiceOpen } = this.data;
    if (!id || loading || busy || switching || voiceOpen) return;
    this._voiceId = id;
    this._voiceTarget = "intake";
    this.selectComponent("#voice").start();
  },
  applyVoiceIntake(this: IntakeHost, transcript: string) {
    const intake = this.data.intake;
    if (!intake) return false;
    const parsed = parseVoiceToIntake(intake.role, transcript, intake.values);
    if (!parsed.count) return false;
    const patch: Record<string, unknown> = {};
    const nextValues = { ...intake.values };
    for (const [k, v] of Object.entries(parsed.fields)) {
      this._intakeEdits[k] = v;
      nextValues[k] = v;
      patch[`intake.values.${k}`] = v;
    }
    if (parsed.fields.city) patch.areaOptions = districtsForCity(parsed.fields.city);
    if (parsed.hasOptional && !this.data.extraFields) patch.extraFields = true;
    if (intake.role === "seller")
      patch.sellerHint = sellerCompletenessHint(nextValues, this.data.attachments.length);
    wx.setStorageSync(`soulmate:form:${this.data.id}`, this._intakeEdits);
    this.setData(patch);
    showNotice(this, `已语音填入 ${parsed.count} 项，请核对或继续补充`);
    return true;
  },
  dismissRevisit(this: IntakeHost & { _revisitDismissed?: boolean }) {
    this._revisitDismissed = true;
    this.setData({ revisitSummary: null });
  },
  async submitIntake(this: IntakeHost) {
    if (
      this._submittingIntake ||
      this.data.busy ||
      this.data.voiceOpen ||
      this.data.switching ||
      !this.data.intake?.available
    )
      return;
    const { role, values, fresh } = this.data.intake;
    const { text, error } = prepareIntake(role, values, this.data.attachments.length);
    if (error) return showNotice(this, error);
    if (this.data.uploadError) return showNotice(this, "请先重试上传，也可以取消本次上传");
    const lastUser = (this.data.thread as Thread | null)?.messages
      ?.filter((m) => m.kind === "user")
      .slice(-1)[0];
    if (!fresh && lastUser && lastUser.body.trim() === text.trim()) {
      this._intakeOpen = false;
      this.setData({ intakeOpen: false });
      showNotice(this, "条件未变化，已为你保留当前查找结果");
      if (role === "buyer" && this.data.thread?.propertyCards?.items?.length)
        this.setData({ sheet: "properties", sheetId: "chat" });
      return;
    }
    const id = this.data.id;
    this._submittingIntake = true;
    try {
      const sent = await this.send(text);
      if (!sent || !this._alive || id !== this.data.id) return;
      if (role === "broker") this.setData({ sheet: "broker", sheetId: "", brokerSeed: values });
    } finally {
      this._submittingIntake = false;
    }
  },
  syncDirectVisible(
    this: IntakeHost,
    e: WechatMiniprogram.CustomEvent<{ sellerVisible: boolean }>,
  ) {
    this.setData({ directSellerVisible: !!e.detail?.sellerVisible });
  },
  compareOrder(this: IntakeHost, e: WechatMiniprogram.CustomEvent<{ items: Choice[] }>) {
    this._comparison = e.detail.items;
  },
  rememberChoice(this: IntakeHost, target: Choice, note = "") {
    const t = this.data.thread as Thread | null;
    this.setData({ chosen: target, chosenInquired: hasInquiryFor(t, target), viewingNote: note });
    wx.setStorageSync(`soulmate:choice:${this.data.id}`, target);
  },
  chooseProperty(this: IntakeHost, e: WechatMiniprogram.CustomEvent<Choice>) {
    this.rememberChoice(
      e.detail,
      this.data.chosen?.key === e.detail.key ? this.data.viewingNote : "",
    );
  },
  clearChoice(this: IntakeHost) {
    this.setData({ chosen: null, chosenInquired: false, viewingNote: "" });
    wx.removeStorageSync(`soulmate:choice:${this.data.id}`);
  },
};
