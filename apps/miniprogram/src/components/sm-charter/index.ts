import { COMMUNITY_CHARTER } from "../../lib/credit";

const ruleDigests: Record<number, string> = {
  1: "用 AI 低成本匹配你的个人供需",
  2: "如实发布信息，低于 60 分将停用",
  3: "公开与撤回由你决定，礼貌回应互动",
  4: "支持直连，也可授权经纪 72 小时跟进",
  5: "无需留手机号，对话随时一键关闭",
  6: "线下决策自主判断，靠双方信用互评约束",
  7: "每月享 1 次免扣分反悔权",
  8: "匹配后再计费，可选月订阅或成交付费",
  9: "初始 80 分，14 天内享三重申诉保障",
  10: "共建真诚省心的平权 AI 空间",
};

const charterRules = COMMUNITY_CHARTER.rules.map((r) => ({
  ...r,
  code: String(r.index).padStart(2, "0"),
  digest: ruleDigests[r.index] || "",
}));

Component({
  options: { styleIsolation: "apply-shared" },
  properties: {
    mode: { type: String, value: "" },
    accepted: { type: Boolean, value: false },
    busy: { type: Boolean, value: false },
  },
  data: {
    charter: COMMUNITY_CHARTER,
    rules: charterRules,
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
