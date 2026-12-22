import { appearance, boot, bootstrap, call, reset, toast } from "../../lib/api";
import { COMMUNITY_CHARTER } from "../../lib/credit";
import { clearNotice, showNotice } from "../../lib/domain-notice";
import { rubberBand, Spring } from "../../lib/motion";
import type { OverviewResult } from "../../lib/overview";
import {
  askOverview,
  clearOverview,
  incomingOverview,
  overviewState,
  routeOverview,
} from "../../lib/overview";
import { navigationLayout } from "../../lib/theme";

const openingKey = "soulmate:opening";
const openingVersion = "v4";

Page({
  data: {
    opening: false,
    notice: "",
    noticeLeaving: false,
    appearance: "system",
    shellStyle: "",
    entered: false,
    loading: true,
    error: "",
    sheet: "",
    charter: COMMUNITY_CHARTER,
    charterMode: "",
    charterFull: false,
    mapScale: 1,
    cameraX: 0,
    cameraY: 0,
    hint: true,
    name: "",
    nameRequired: false,
    text: "",
    busy: false,
    mood: "idle",
    status: "",
    sidebar: false,
    voiceOpen: false,
    choice: null,
    keyboardHeight: 0,
    focusInput: false,
  },
  onResize() {
    const { bottom, style } = navigationLayout();
    const { windowWidth, windowHeight } = wx.getSystemInfoSync();
    this.setData({
      shellStyle: style,
      mapScale: Math.max(
        0.32,
        Math.min(1, (windowHeight - bottom - 156) / 640, (windowWidth - 20) / 356),
      ),
    });
  },
  onLoad() {
    this.onResize();
    const opening = wx.getStorageSync(openingKey) !== openingVersion;
    if (opening) wx.setStorageSync(openingKey, openingVersion);
    this._alive = true;
    this._x = new Spring();
    this._y = new Spring();
    const saved = wx.getStorageSync("soulmate:map") || {};
    this._x.value = Number.isFinite(saved.x) ? Math.max(-48, Math.min(48, saved.x)) : 0;
    this._y.value = Number.isFinite(saved.y) ? Math.max(-48, Math.min(48, saved.y)) : 0;
    this.setData({
      opening,
      cameraX: this._x.value,
      cameraY: this._y.value,
      hint: !wx.getStorageSync("soulmate:map:explored"),
    });
  },
  onShow() {
    this._visible = true;
    if (this._deferredResult) {
      const pending = this._deferredResult;
      this._deferredResult = null;
      void this.present(pending.result, pending.text).catch(toast);
    }
    this.setData({ appearance: appearance() });
    void this.refresh();
  },
  viewCharter() {
    this.setData({ charterMode: "read", charterFull: true });
  },
  confirmCharter() {
    if (!this._visible) return Promise.resolve(false);
    this.setData({ charterMode: "confirm", charterFull: false, focusInput: false, status: "" });
    return new Promise<boolean>((resolve) => {
      this._resolveCharter = resolve;
    });
  },
  expandCharter() {
    this.setData({ charterFull: true });
  },
  agreeCharter() {
    this._resolveCharter?.(true);
    this._resolveCharter = undefined;
    this.setData({ charterMode: "" });
  },
  closeCharter() {
    this._resolveCharter?.(false);
    this._resolveCharter = undefined;
    if (this.data.charterMode) this.setData({ charterMode: "" });
  },
  finishOpening() {
    if (this.data.opening) this.setData({ opening: false });
  },
  onHide() {
    this.finishOpening();
    this.closeCharter();
    clearNotice(this);
    this._visible = false;
    this.setData({ focusInput: false, voiceOpen: false, keyboardHeight: 0 });
    this._x?.stop();
    this._y?.stop();
    this.saveCamera();
  },
  onUnload() {
    this.closeCharter();
    clearNotice(this, true);
    this._alive = false;
    this._x?.stop();
    this._y?.stop();
  },
  async refresh() {
    this.setData({ loading: true, error: "" });
    const cached = boot();
    if (cached) this.setData({ name: cached.overview?.name || "" });
    try {
      await bootstrap();
      const overview = await overviewState();
      if (!this._alive) return;
      wx.setStorageSync("soulmate:entered", true);
      const draftKey = overview.draftScope
        ? "soulmate:overview:homeDraft:" + overview.draftScope
        : "";
      if (draftKey !== this._draftKey) {
        this._draftKey = draftKey;
        this._retryRoute = null;
        this.setData({ text: draftKey ? wx.getStorageSync(draftKey) || "" : "" });
      }
      this.setData({
        entered: true,
        name: overview.name,
        nameRequired: !overview.name,
        appearance: appearance(),
        loading: false,
      });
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
  enter() {
    if (this.data.loading || this._dragged || this.data.busy) return;
    if (!this.data.name) {
      this.setData({ nameRequired: true });
      return;
    }
    const state = boot();
    if (!state) return;
    const recent =
      state.assistants.find((a) => a.id === state.preferences.lastAssistant) ?? state.assistants[0];
    wx.navigateTo({ url: recent ? `/pages/chat/index?id=${recent.id}` : "/pages/create/index" });
  },
  input(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    clearNotice(this);
    this.setData({ text: e.detail.value, status: "", mood: e.detail.value ? "attentive" : "idle" });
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
    this.setData({ busy: true, mood: "thinking", status: "正在理解你的想法…", error: "" });
    try {
      const result =
        this._retryRoute?.text === text ? this._retryRoute.result : await askOverview(text, "home");
      if (!this._alive) return;
      await this.present(result, text);
    } catch (e) {
      if (this._alive) {
        this.setData({ text, status: e instanceof Error ? e.message : "暂时没能完成，请重试。" });
        if (this._draftKey) wx.setStorageSync(this._draftKey, text);
      }
    } finally {
      if (this._alive) this.setData({ busy: false, mood: "idle" });
    }
  },
  async present(result: OverviewResult, text: string) {
    if (!this._visible) {
      this._deferredResult = { result, text };
      return;
    }
    if (result.kind !== "notice") {
      this.setData({ text: "" });
      if (this._draftKey) wx.removeStorageSync(this._draftKey);
    }
    if (result.kind === "route") {
      this.setData({ mood: "transfer", status: "正在接上你的知己" });
      this._retryRoute = { text, result };
      await routeOverview(result);
      this._retryRoute = null;
      if (this._alive) this.setData({ status: "" });
    } else if (result.kind === "notice") {
      this.setData({ status: "" });
      showNotice(this, result.reply || "暂未开通");
    } else if (result.kind === "choice") this.setData({ choice: result, status: "" });
    else {
      this.setData({ status: "" });
      wx.navigateTo({ url: "/pages/overview/index" });
    }
  },
  async choose(e: WechatMiniprogram.BaseEvent) {
    if (this.data.busy) return;
    const choice = this.data.choice,
      id = e.currentTarget.dataset.id;
    if (!choice?.turnId) {
      this.setData({ choice: null });
      wx.navigateTo({ url: `/pages/chat/index?id=${id}` });
      return;
    }
    this.setData({ busy: true });
    try {
      const result = await call<OverviewResult>("overviewChoose", {
        turnId: choice.turnId,
        assistantId: id,
      });
      if (result.kind === "route") await routeOverview(result);
      else {
        incomingOverview(result);
        await wx.navigateTo({ url: "/pages/overview/index" });
      }
      this.setData({ choice: null });
    } catch (e) {
      toast(e);
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  closeChoice() {
    this.setData({ choice: null });
  },
  pending(e: WechatMiniprogram.BaseEvent) {
    if (!this._dragged && !this.data.busy && !this.data.loading)
      showNotice(this, `${e.currentTarget.dataset.label}领域暂未开通`);
  },
  overview() {
    if (this.data.name) wx.navigateTo({ url: "/pages/overview/index" });
    else this.setData({ nameRequired: true });
  },
  menu() {
    clearNotice(this);
    this.setData({ sidebar: true });
  },
  closeSidebar() {
    this.setData({ sidebar: false });
  },
  create() {
    this.closeSidebar();
    if (this.data.name) wx.navigateTo({ url: "/pages/create/index" });
    else this.setData({ nameRequired: true });
  },
  selectAssistant(e: WechatMiniprogram.CustomEvent<{ id: string }>) {
    this.closeSidebar();
    wx.navigateTo({ url: `/pages/chat/index?id=${e.detail.id}` });
  },
  total() {
    this.closeSidebar();
    this.overview();
  },
  panel(e: WechatMiniprogram.CustomEvent<{ kind: string }>) {
    this.setData({ sidebar: false, sheet: e.detail.kind });
  },
  home() {
    this.closeSidebar();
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
  start() {
    void this.enter();
  },
  touchStart(e: WechatMiniprogram.TouchEvent) {
    if (!e.touches.length) return;
    this._x.stop();
    this._y.stop();
    this._dragged = false;
    const p = e.touches[0];
    this._pointer = {
      x: p.clientX,
      y: p.clientY,
      ox: this._x.value,
      oy: this._y.value,
      lastX: p.clientX,
      lastY: p.clientY,
      time: Date.now(),
      vx: 0,
      vy: 0,
    };
  },
  touchMove(e: WechatMiniprogram.TouchEvent) {
    const p = this._pointer;
    if (!p || !e.touches.length) return;
    const t = e.touches[0],
      dx = t.clientX - p.x,
      dy = t.clientY - p.y,
      now = Date.now(),
      dt = Math.max(1, now - p.time);
    p.vx = (t.clientX - p.lastX) / dt;
    p.vy = (t.clientY - p.lastY) / dt;
    p.lastX = t.clientX;
    p.lastY = t.clientY;
    p.time = now;
    if (Math.hypot(dx, dy) > 7) {
      this._dragged = true;
      wx.setStorageSync("soulmate:map:explored", true);
      this.setData({ hint: false });
    }
    if (this._dragged) {
      this._x.value = rubberBand(p.ox + dx * 0.6, 48);
      this._y.value = rubberBand(p.oy + dy * 0.6, 48);
      this.setData({ cameraX: this._x.value, cameraY: this._y.value });
    }
  },
  touchEnd() {
    const p = this._pointer;
    this._pointer = null;
    if (!p || !this._dragged) return;
    const x = Math.max(-48, Math.min(48, this._x.value + p.vx * 35)),
      y = Math.max(-48, Math.min(48, this._y.value + p.vy * 35));
    this._x.to(
      x,
      (cameraX: number) => this.setData({ cameraX }),
      () => this.saveCamera(),
      p.vx * 120,
    );
    this._y.to(
      y,
      (cameraY: number) => this.setData({ cameraY }),
      () => this.saveCamera(),
      p.vy * 120,
    );
  },
  touchCancel() {
    this.touchEnd();
  },
  saveCamera() {
    if (this._x && this._y)
      wx.setStorageSync("soulmate:map", {
        x: Math.max(-48, Math.min(48, this._x.value)),
        y: Math.max(-48, Math.min(48, this._y.value)),
      });
  },
  appearance(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    this.setData({ appearance: appearance(e.detail.value) });
  },
  close() {
    this.setData({ sheet: "" });
  },
  logout() {
    this.closeCharter();
    reset();
    clearOverview();
    this._deferredResult = null;
    this._retryRoute = null;
    wx.removeStorageSync("soulmate:entered");
    this.setData({
      entered: false,
      sheet: "",
      name: "",
      nameRequired: false,
      text: "",
      status: "",
      error: "",
      loading: false,
    });
  },
  onShareAppMessage() {
    return { title: "知己 · 和小安一起安家", path: "/pages/home/index" };
  },
});
