import { appearance, call, reset, toast } from "../../lib/api";
import { clearNotice, showNotice } from "../../lib/domain-notice";
import type { OverviewPrivate, OverviewResult, OverviewState } from "../../lib/overview";
import {
  askOverview,
  clearOverview,
  describeSources,
  incomingOverview,
  overviewCache,
  overviewSession,
  overviewState,
  routeOverview,
} from "../../lib/overview";
import { shellStyle } from "../../lib/theme";

Page({
  data: {
    notice: "",
    noticeLeaving: false,
    appearance: "system",
    shellStyle: "",
    name: "",
    nameRequired: false,
    messages: [],
    text: "",
    loading: true,
    busy: false,
    error: "",
    mood: "idle",
    sidebar: false,
    sheet: "",
    voiceOpen: false,
    focusInput: false,
    keyboardHeight: 0,
    scrollInto: "",
    permission: null,
    scopes: [],
    allowMessages: false,
    allowMemory: false,
    duration: 0,
    grantError: "",
    privateResult: null,
    durations: ["仅本次查看", "本次小程序会话"],
    sendingText: "",
  },
  onResize() {
    this.setData({ shellStyle: shellStyle() });
  },
  onLoad() {
    this._alive = true;
    this.setData({
      shellStyle: shellStyle(),
    });
    const cached = overviewCache();
    if (cached) this.paint(cached);
    const incoming = incomingOverview();
    if (incoming?.kind === "permission") this.showPermission(incoming);
  },
  onShow() {
    this._visible = true;
    this.setData({ appearance: appearance() });
    void this.refresh();
  },
  onHide() {
    clearNotice(this);
    this._visible = false;
    this._privateGeneration = (this._privateGeneration || 0) + 1;
    this.setData({
      privateResult: null,
      permission: null,
      focusInput: false,
      voiceOpen: false,
      keyboardHeight: 0,
    });
  },
  onUnload() {
    clearNotice(this, true);
    this._alive = false;
  },
  paint(state: OverviewState) {
    const draftKey = state.draftScope ? "soulmate:overview:draft:" + state.draftScope : "";
    if (draftKey !== this._draftKey) {
      this._draftKey = draftKey;
      this.setData({ text: draftKey ? wx.getStorageSync(draftKey) || "" : "" });
    }
    this.setData({
      name: state.name,
      nameRequired: !state.name,
      loading: false,
      messages: state.messages.map((m) => ({
        ...m,
        sources: describeSources(m.payload.sources || []),
        choices: describeSources(m.payload.choices || []),
      })),
    });
  },
  async refresh() {
    try {
      const state = await overviewState();
      if (this._alive) {
        this.paint(state);
        this.setData({ error: "" });
      }
    } catch (e) {
      if (this._alive)
        this.setData({
          loading: false,
          error: e instanceof Error ? e.message : "暂时无法加载，请重试。",
        });
    }
  },
  named(e: WechatMiniprogram.CustomEvent<{ name: string }>) {
    this.setData({ name: e.detail.name, nameRequired: false });
  },
  input(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    clearNotice(this);
    this.setData({ text: e.detail.value });
    if (this._draftKey) wx.setStorageSync(this._draftKey, e.detail.value);
  },
  keyboard(e: WechatMiniprogram.CustomEvent<{ height: number }>) {
    this.setData({
      keyboardHeight: e.detail.height || 0,
      ...(!e.detail.height ? { focusInput: false } : {}),
    });
  },
  async submit() {
    clearNotice(this);
    const text = this.data.text.trim();
    if (!text || this.data.busy || !this.data.name) return;
    this.setData({ busy: true, mood: "thinking", error: "", sendingText: text });
    try {
      const result = await askOverview(text);
      if (!this._alive) return;
      this.setData({ text: "" });
      if (this._draftKey) wx.removeStorageSync(this._draftKey);
      await this.resolve(result);
    } catch (e) {
      if (this._alive) {
        this.setData({ text, error: e instanceof Error ? e.message : "暂时没能完成，请重试。" });
        if (this._draftKey) wx.setStorageSync(this._draftKey, text);
      }
    } finally {
      if (this._alive) this.setData({ busy: false, mood: "idle", sendingText: "" });
    }
  },
  async resolve(result: OverviewResult) {
    if (result.kind === "route") {
      this.setData({ mood: "transfer" });
      await routeOverview(result, true);
    } else {
      await this.refresh();
      if (result.kind === "notice" && this._visible) showNotice(this, result.reply || "暂未开通");
      this.setData({ scrollInto: "overview-bottom" });
    }
  },
  async choose(e: WechatMiniprogram.BaseEvent) {
    if (this.data.busy) return;
    this.setData({ busy: true });
    try {
      const result = await call<OverviewResult>("overviewChoose", {
        turnId: e.currentTarget.dataset.turn,
        assistantId: e.currentTarget.dataset.id,
      });
      if (!this._alive) return;
      if (result.kind === "permission") this.showPermission(result);
      else await this.resolve(result);
    } catch (e) {
      toast(e);
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  source(e: WechatMiniprogram.BaseEvent) {
    if (!this.data.busy)
      wx.redirectTo({ url: `/pages/chat/index?id=${e.currentTarget.dataset.id}` });
  },
  permission(e: WechatMiniprogram.BaseEvent) {
    const m = this.data.messages.find((m: { id: string }) => m.id === e.currentTarget.dataset.id);
    if (m) this.showPermission(m.payload);
  },
  showPermission(result: OverviewResult) {
    const source = overviewCache()?.sources.find((s) => s.id === result.assistantId);
    this.setData({
      permission: { ...result, sourceName: source?.name || result.sourceName },
      scopes: result.scopes || [],
      allowMessages: !!result.scopes?.includes("messages"),
      allowMemory: !!result.scopes?.includes("memory"),
      duration: 0,
      grantError: "",
    });
  },
  scope(e: WechatMiniprogram.CustomEvent<{ value: string[] }>) {
    this.setData({
      scopes: e.detail.value,
      allowMessages: e.detail.value.includes("messages"),
      allowMemory: e.detail.value.includes("memory"),
    });
  },
  duration(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    this.setData({ duration: Number(e.detail.value) });
  },
  closePermission() {
    if (!this.data.busy) this.setData({ permission: null, grantError: "" });
  },
  async approve() {
    if (this.data.busy || !this.data.scopes.length || !this.data.permission) return;
    this.setData({ busy: true, grantError: "" });
    this._privateGeneration = (this._privateGeneration || 0) + 1;
    const generation = this._privateGeneration;
    try {
      const sessionId = await overviewSession(),
        grant = await call<{ grantId: string }>("overviewGrant", {
          assistantId: this.data.permission.assistantId,
          scopes: this.data.scopes,
          duration: this.data.duration === 0 ? "once" : "session",
          sessionId,
          agreed: true,
        });
      const value = await call<OverviewPrivate>("overviewRead", {
        grantId: grant.grantId,
        sessionId,
      });
      if (!this._alive || !this._visible || generation !== this._privateGeneration) return;
      this.setData({ permission: null, privateResult: value });
      await this.refresh();
    } catch (e) {
      if (this._alive)
        this.setData({ grantError: e instanceof Error ? e.message : "暂时无法读取，请重新授权。" });
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  closePrivate() {
    this.setData({ privateResult: null });
  },
  summary() {
    this.setData({ text: "看看各位知己的进展" });
    void this.submit();
  },
  menu() {
    clearNotice(this);
    this.setData({ sidebar: true });
  },
  closeSidebar() {
    this.setData({ sidebar: false });
  },
  home() {
    if (!this.data.busy) {
      if (getCurrentPages().length > 1) wx.navigateBack();
      else wx.redirectTo({ url: "/pages/home/index" });
    }
  },
  create() {
    if (!this.data.busy) {
      this.closeSidebar();
      wx.navigateTo({ url: "/pages/create/index" });
    }
  },
  total() {
    this.closeSidebar();
  },
  selectAssistant(e: WechatMiniprogram.CustomEvent<{ id: string }>) {
    if (!this.data.busy) {
      this.closeSidebar();
      wx.redirectTo({ url: `/pages/chat/index?id=${e.detail.id}` });
    }
  },
  panel(e: WechatMiniprogram.CustomEvent<{ kind: string }>) {
    this.setData({ sidebar: false, sheet: e.detail.kind });
  },
  permissions() {
    this.setData({ sheet: "overviewPermissions" });
  },
  close() {
    this.setData({ sheet: "", privateResult: null });
    void this.refresh();
  },
  appearance(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    this.setData({ appearance: appearance(e.detail.value) });
  },
  logout() {
    reset();
    clearOverview();
    wx.removeStorageSync("soulmate:entered");
    wx.reLaunch({ url: "/pages/home/index" });
  },
  voice() {
    if (!this.data.name || this.data.loading || this.data.busy || this.data.voiceOpen) return;
    clearNotice(this);
    this.selectComponent("#voice").start();
  },
  listening() {
    this.setData({ voiceOpen: true, focusInput: false, keyboardHeight: 0 });
  },
  closeVoice() {
    this.setData({ voiceOpen: false });
  },
  voiceResult(
    e: WechatMiniprogram.CustomEvent<{ text: string; hint?: string; keyboard?: boolean }>,
  ) {
    if (!this._visible) return;
    const { text, hint, keyboard } = e.detail;
    const draft = this.data.text + text;
    this.setData({ voiceOpen: false, focusInput: !!keyboard });
    if (text && draft.length <= 6000) {
      this.setData({ text: draft, mood: "attentive" });
      if (this._draftKey) wx.setStorageSync(this._draftKey, draft);
    }
    if (draft.length > 6000) showNotice(this, "文字过长，已保留原草稿");
    else if (hint) showNotice(this, hint);
  },
});
