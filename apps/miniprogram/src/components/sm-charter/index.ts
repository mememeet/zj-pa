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
    expanded: 0,
    full: false,
  },
  observers: {
    mode(value: string) {
      if (value) this.setData({ expanded: 0, full: false });
    },
  },
  methods: {
    toggleRule(e: WechatMiniprogram.TouchEvent) {
      const index = Number(e.currentTarget.dataset.index);
      this.setData({ expanded: this.data.expanded === index ? 0 : index });
    },
    toggleAll() {
      this.setData({ full: !this.data.full, expanded: 0 });
    },
    agree() {
      if (this.properties.busy || this.properties.accepted) return;
      this.triggerEvent("agree");
    },
    close() {
      if (this.properties.busy) return;
      this.triggerEvent("close");
    },
  },
});
