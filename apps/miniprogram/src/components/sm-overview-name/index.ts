import { overviewName } from "../../lib/overview";

Component({
  options: { styleIsolation: "apply-shared" },
  properties: { open: { type: Boolean, value: false } },
  data: { value: "", busy: false, error: "" },
  methods: {
    input(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
      this.setData({ value: e.detail.value, error: "" });
    },
    suggest(e: WechatMiniprogram.BaseEvent) {
      this.setData({ value: e.currentTarget.dataset.name, error: "" });
    },
    async confirm() {
      if (this.data.busy) return;
      const name = this.data.value.trim();
      if (!name || Array.from(name).length > 12) {
        this.setData({ error: "名字需要1到12个字。" });
        return;
      }
      this.setData({ busy: true, error: "" });
      try {
        await overviewName(name);
        this.triggerEvent("confirm", { name });
      } catch (e) {
        this.setData({ error: e instanceof Error ? e.message : "保存失败，请重试。" });
      } finally {
        this.setData({ busy: false });
      }
    },
    stop() {},
  },
});
