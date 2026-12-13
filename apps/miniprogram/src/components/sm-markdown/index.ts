import { markdown } from "../../lib/markdown";
import { currentTheme, themeObserver } from "../../lib/theme";

Component({
  options: { styleIsolation: "apply-shared" },
  properties: { content: { type: String, value: "" } },
  data: { parts: [], links: [] },
  observers: {
    content() {
      this.render();
    },
  },
  lifetimes: {
    attached() {
      this.render();
      this._off = themeObserver(() => this.render());
    },
    detached() {
      this._off?.();
    },
  },
  methods: {
    render() {
      this.setData(markdown(this.properties.content, currentTheme()));
    },
    copy(e: WechatMiniprogram.BaseEvent) {
      const code = this.data.parts[Number(e.currentTarget.dataset.index)];
      if (code?.text) wx.setClipboardData({ data: code.text });
    },
    async link(e: WechatMiniprogram.BaseEvent) {
      const link = this.data.links[Number(e.currentTarget.dataset.index)];
      if (!link) return;
      const answer = await wx.showModal({
        title: "打开外部链接？",
        content: link.url,
        confirmText: "复制链接",
      });
      if (answer.confirm) wx.setClipboardData({ data: link.url });
    },
  },
});
