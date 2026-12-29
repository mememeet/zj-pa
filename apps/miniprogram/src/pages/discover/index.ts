import { appearance, bootstrap, call } from "../../lib/api";
import { shareAppMessage } from "../../lib/space/share";
import { shellStyle } from "../../lib/theme";

type Summary = {
  key: string;
  name: string;
  city: string;
  district: string;
  fromWan?: number;
  asOf: string;
};
Page({
  data: {
    busy: false,
    loading: true,
    appearance: "system",
    shellStyle: "",
    project: null,
    error: "",
    assistantId: "",
  },
  async onLoad(query: { ref?: string }) {
    this.setData({ appearance: appearance(), shellStyle: shellStyle() });
    this._ref = query.ref;
    await this.loadProject();
  },
  async loadProject() {
    this.setData({ error: "", loading: true });
    try {
      if (!this._ref) throw Error("链接无效。");
      const { items } = await call<{ items: Summary[] }>("discoveryResolve", { ref: this._ref });
      const project = items[0] || null;
      this.setData({ project, loading: false });
      return project;
    } catch {
      this.setData({ error: "暂时无法读取项目，请重试。", loading: false });
    }
  },
  async details() {
    if (this.data.busy || !this.data.project) return;
    this.setData({ busy: true });
    try {
      if (!(await this.loadProject())) return;
      if (!this.data.assistantId) {
        await bootstrap();
        const thread = await call("createAssistant", { role: "buyer" });
        this.setData({ assistantId: thread.assistant.id });
      }
      await wx.redirectTo({
        url:
          "/pages/chat/index?id=" + this.data.assistantId + "&ref=" + encodeURIComponent(this._ref),
      });
    } catch {
      this.setData({ error: "暂时无法打开详情，请稍后重试。" });
    } finally {
      this.setData({ busy: false });
    }
  },
  home() {
    wx.reLaunch({ url: "/pages/home/index" });
  },
  onShareAppMessage: shareAppMessage,
});
