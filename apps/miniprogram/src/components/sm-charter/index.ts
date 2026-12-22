import { COMMUNITY_CHARTER } from "../../lib/credit";

Component({
  options: { styleIsolation: "apply-shared" },
  properties: {
    mode: { type: String, value: "" },
    accepted: { type: Boolean, value: false },
    busy: { type: Boolean, value: false },
  },
  data: {
    charter: COMMUNITY_CHARTER,
    reachedBottom: false,
    checked: false,
    scrollTarget: "",
  },
  observers: {
    mode(value: string) {
      if (value) this.setData({ reachedBottom: false, checked: false, scrollTarget: "" });
    },
  },
  methods: {
    reachedEnd() {
      if (!this.data.reachedBottom) this.setData({ reachedBottom: true });
    },
    jumpBottom() {
      this.setData({ scrollTarget: "charter-bottom", reachedBottom: true });
    },
    toggleCheck(e: WechatMiniprogram.CustomEvent<{ value: string[] }>) {
      this.setData({ checked: e.detail.value.includes("yes") });
    },
    agree() {
      if (this.properties.busy || !this.data.checked) return;
      this.triggerEvent("agree");
    },
    close() {
      if (this.properties.busy) return;
      this.triggerEvent("close");
    },
  },
});
