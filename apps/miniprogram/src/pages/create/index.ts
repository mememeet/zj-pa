import { appearance, boot, bootstrap, call } from "../../lib/api";
import { overviewState } from "../../lib/overview";
import { shareAppMessage } from "../../lib/space/share";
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
    const existing = boot()?.assistants?.find((a) => a.role === "broker");
    this.setData({
      appearance: appearance(),
      roles: this.data.roles.map((item: { id: string; name: string; detail: string }) =>
        item.id !== "broker"
          ? item
          : existing
            ? { ...item, name: "继续经纪服务", detail: "回到已有会话，按委托查看各项进展" }
            : { ...item, name: "我是经纪人", detail: "登记服务资料，查看审核进度" },
      ),
    });
    void overviewState().catch(() => undefined);
  },
  async select(e?: WechatMiniprogram.BaseEvent) {
    if (this.data.busy) return;
    const role = e?.currentTarget.dataset.role || this.data.creatingRole;
    this.setData({ busy: true, error: "", creatingRole: role });
    try {
      const broker = role === "broker" && boot()?.assistants?.find((a) => a.role === "broker");
      if (broker) {
        await call("preferences", { lastAssistant: broker.id });
        if (this._alive) wx.redirectTo({ url: `/pages/chat/index?id=${broker.id}` });
        return;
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
  onShareAppMessage: shareAppMessage,
});
