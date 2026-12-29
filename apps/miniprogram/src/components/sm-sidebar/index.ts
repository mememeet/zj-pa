import { boot, observe } from "../../lib/api";
import { confirmedSummary } from "../../lib/assistant-summary";
import { clearNotice, showNotice } from "../../lib/domain-notice";
import { motion } from "../../lib/motion";
import { overviewCache } from "../../lib/overview";

Component({
  options: { styleIsolation: "apply-shared" },
  properties: {
    open: { type: Boolean, value: false },
    activeId: { type: String, value: "" },
    busy: { type: Boolean, value: false },
  },
  data: {
    notice: "",
    noticeLeaving: false,
    expanded: true,
    anchor: "",
    mounted: false,
    visible: false,
    assistants: [],
    overviewName: "",
    domains: [],
    unreadSystemMessages: 0,
    creditScore: 80,
    creditScoreText: "80分",
  },
  observers: {
    open(value: boolean) {
      if (this._timer) clearTimeout(this._timer);
      if (value) {
        this.update();
        this.setData(
          { mounted: true, expanded: wx.getSystemInfoSync().windowHeight >= 650, anchor: "" },
          () => {
            if (this.properties.open)
              this.setData({
                visible: true,
                anchor: this.properties.activeId ? `bot-${this.properties.activeId}` : "",
              });
          },
        );
      } else if (this.data.mounted) {
        clearNotice(this);
        this.setData({ visible: false });
        this._timer = setTimeout(() => this.setData({ mounted: false }), motion.panel);
      }
    },
  },
  lifetimes: {
    attached() {
      this._off = observe(() => this.update());
      this.update();
    },
    detached() {
      clearNotice(this, true);
      this._off?.();
      if (this._timer) clearTimeout(this._timer);
    },
  },
  methods: {
    update() {
      this.setData({
        assistants: (boot()?.assistants || []).map((a) => ({
          id: a.id,
          name: a.name,
          role: a.role,
          summary: confirmedSummary(a),
        })),
        overviewName: boot()?.overview?.name || overviewCache()?.name || "小知",
        domains: overviewCache()?.domains?.filter((d) => d.id !== "anjia") || [],
        unreadSystemMessages: boot()?.system_messages?.unread_count || 0,
        creditScore: boot()?.credit?.score ?? 80,
        creditScoreText: boot()?.credit?.score_text || "80分",
      });
    },
    close() {
      this.triggerEvent("close");
    },
    home() {
      this.triggerEvent("home");
    },
    create() {
      this.triggerEvent("create");
    },
    total() {
      this.triggerEvent("overview");
    },
    openDomain(e: WechatMiniprogram.BaseEvent) {
      const id = e.currentTarget.dataset.id as string;
      if (!id) return;
      this.triggerEvent("close");
      wx.navigateTo({ url: `/pages/space/index?domain=${encodeURIComponent(id)}` });
    },
    pending(e: WechatMiniprogram.BaseEvent) {
      showNotice(this, `${e.currentTarget.dataset.label}领域暂未开通`);
    },
    toggle() {
      this.setData({ expanded: !this.data.expanded });
    },
    select(e: WechatMiniprogram.BaseEvent) {
      this.triggerEvent("select", { id: e.currentTarget.dataset.id });
    },
    panel(e: WechatMiniprogram.BaseEvent) {
      this.triggerEvent("panel", { kind: e.currentTarget.dataset.kind });
    },
    stop() {},
  },
});
