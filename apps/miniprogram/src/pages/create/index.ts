import { appearance, bootstrap, call } from "../../lib/api";
import { COMMUNITY_CHARTER } from "../../lib/credit";
import { overviewState } from "../../lib/overview";
import { shellStyle } from "../../lib/theme";

Page({
  data: {
    appearance: "system",
    shellStyle: "",
    busy: false,
    creatingRole: "",
    error: "",
    sidebar: false,
    sheet: "",
    charterRequired: false,
    charterAgreed: false,
    charterTitle: COMMUNITY_CHARTER.title,
    charterSubtitle: COMMUNITY_CHARTER.subtitle,
    charterRules: COMMUNITY_CHARTER.rules,
    charterPayment: COMMUNITY_CHARTER.paymentRule,
    roles: [
      { id: "buyer", name: "我要买房", detail: "说说找房条件，查看匹配房源" },
      { id: "seller", name: "我要卖房", detail: "梳理房屋信息，安心推进出售" },
      { id: "broker", name: "我是经纪人", detail: "登记服务资料，查看审核进度" },
    ],
  },
  onResize() {
    this.setData({ shellStyle: shellStyle() });
  },
  onLoad() {
    this._alive = true;
    this.setData({ shellStyle: shellStyle() });
  },
  onUnload() {
    this._alive = false;
  },
  onShow() {
    this.setData({ appearance: appearance() });
    void overviewState().catch(() => undefined);
    void this.syncCharter();
  },
  async syncCharter() {
    try {
      const current = await bootstrap();
      if (this._alive) {
        this.setData({
          charterRequired: !!current.credit && !current.credit.charter_accepted,
        });
      }
    } catch {
      // ignore offline/unauthenticated check
    }
  },
  toggleCharter(e: WechatMiniprogram.CheckboxGroupChange) {
    this.setData({ charterAgreed: (e.detail.value || []).includes("yes") });
  },
  async select(e?: WechatMiniprogram.BaseEvent) {
    if (this.data.busy) return;
    if (this.data.charterRequired && !this.data.charterAgreed) {
      this.setData({ error: "请先阅读并勾选同意《安家社区公约》。" });
      return;
    }
    const role = e?.currentTarget.dataset.role || this.data.creatingRole;
    this.setData({ busy: true, error: "", creatingRole: role });
    try {
      if (this.data.charterRequired) {
        await call("acceptCharter", { version: COMMUNITY_CHARTER.version, agreed: true });
        if (this._alive) this.setData({ charterRequired: false });
      }
      const thread = await call("createAssistant", { role });
      await bootstrap();
      if (this._alive) wx.redirectTo({ url: `/pages/chat/index?id=${thread.assistant.id}` });
    } catch (e) {
      if (this._alive)
        this.setData({ error: e instanceof Error ? e.message : "暂时无法创建，请重试。" });
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  home() {
    wx.reLaunch({ url: "/pages/home/index" });
  },
  menu() {
    this.setData({ sidebar: true });
  },
  total() {
    this.closeSidebar();
    wx.redirectTo({ url: "/pages/overview/index" });
  },
  closeSidebar() {
    this.setData({ sidebar: false });
  },
  create() {
    this.closeSidebar();
  },
  selectAssistant(e: WechatMiniprogram.CustomEvent<{ id: string }>) {
    this.closeSidebar();
    wx.redirectTo({ url: `/pages/chat/index?id=${e.detail.id}` });
  },
  panel(e: WechatMiniprogram.CustomEvent<{ kind: string }>) {
    this.setData({ sidebar: false, sheet: e.detail.kind });
  },
  close() {
    this.setData({ sheet: "" });
  },
  appearance(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    this.setData({ appearance: appearance(e.detail.value) });
  },
  logout() {
    wx.removeStorageSync("soulmate:entered");
    this.home();
  },
  retry() {
    void this.select();
  },
});
