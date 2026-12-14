const labels = {
  text: "内容",
  budget: "预算",
  rooms: "户型",
  commute: "通勤",
  area: "区域",
  city: "城市",
  title: "标题",
  price: "价格（万元）",
  facts: "房屋情况",
  evidence_ref: "资料凭据",
  auto_reply: "授权资料自动答复",
  question: "咨询问题",
  answer: "答复",
  time: "预约时间",
  decision: "回复方式",
  conditions: "交易条件",
  version: "条款版本",
  mode: "办理方式",
  scope: "共享／服务范围",
  fee: "服务费用",
  side: "委托方",
  note: "备注",
  name: "姓名",
  organization: "机构",
  verificationRef: "资质凭据",
  reason: "原因",
  audience: "共享对象",
  accept: "接受",
  consent: "本次授权",
  agreed: "本次约定",
};
const values = {
  approved_city_brokers: "本城市已审核经纪人",
  buyer: "买家",
  seller: "卖家",
  self: "自行办理",
  broker: "经纪协助",
  confirm: "确认",
  counter: "建议改期",
  cancel: "取消",
};
function summarizeProposal(state, action, input) {
  const rows = [];
  const c = state.journeys.cases.find((c) => c.id === input.case);
  if (c)
    rows.push(
      { label: "事项", value: c.title },
      { label: "事项版本", value: String(input.revision) },
    );
  if (input.demand)
    rows.push(
      {
        label: "找房需求",
        value: state.business.demand?.id === input.demand ? "当前知己的找房需求" : "所选找房需求",
      },
      { label: "需求版本", value: String(input.revision || input.demand_revision || "当前") },
    );
  if (input.listing) {
    const l = state.business.list?.find((l) => l.id === input.listing);
    rows.push({ label: "房源", value: l?.title || c?.title || "所选已授权房源" });
  }
  if (input.draft)
    rows.push(
      { label: "房源草稿", value: "当前知己的房源草稿" },
      { label: "草稿版本", value: String(input.revision) },
    );
  if (input.broker || input.data?.broker) {
    const id = input.broker || input.data.broker;
    const b = state.journeys.brokers.find((b) => b.id === id);
    rows.push({ label: "经纪人", value: b?.name || "已选择的审核经纪人" });
  }
  const add = (object) => {
    for (const [k, v] of Object.entries(object || {})) {
      if (k === "data" || k === "fields") {
        add(v);
        continue;
      }
      if (!labels[k] || v == null) continue;
      rows.push({
        label: labels[k],
        value:
          typeof v === "boolean"
            ? v
              ? "是"
              : "否"
            : values[String(v)] || String(v).slice(0, 3000),
      });
    }
  };
  add(input);
  if (action === "draftSubmit")
    rows.push({
      label: "发布授权",
      value: "我核对房屋身份、处置权及公开展示范围后，提交审核；审核通过后对外展示。",
    });
  return rows;
}
module.exports = { summarizeProposal };
