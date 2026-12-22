const { PublicError } = require("./business");

// Only the user message attached to this run can authorize a draft. Neither
// history, an attachment nor a model-supplied description is a request.
function brokerTurn(text) {
  const intent = text.replace(/[“「『"][^”」』"]*[”」』"]/gu, "").replace(/\s/gu, "");
  const clauses = intent
    .split(/[，,。；;！!、]/u)
    .map((s) => s.replace(/^(?:我|请|先|暂时|帮我|麻烦)+/u, "").replace(/[吧了]$/u, ""));
  const decline = clauses.some(
    (part) =>
      /^(?:不确认|拒绝|取消|撤销|不要)(?:刚才)?[这那]?[个份张条]?(?:新建)?房[屋源]草稿(?:建议)?$/u.test(
        part,
      ) ||
      /^(?:不要|不用|别|不想|不同意)(?:再|帮我|给我)*(?:新建|创建|建|代拟|录入)房[源屋]?(?:草稿)?$/u.test(
        part,
      ),
  );
  const checklist =
    /带看|看房|约看|约房/u.test(text) &&
    /准备|清单|核对单|备忘|笔记|便签|草稿|注意事项|自己看|私人|私用|仅自己|只在这里/u.test(text);
  const draft =
    !decline &&
    !checklist &&
    !/假设|假如|如果|举例|比如|能否|怎么|如何|是否|解释|了解|演示|[?？]|(?:别|不|禁止).{0,8}(?:建|代拟|预填|录入)/u.test(
      intent,
    ) &&
    clauses.some((part) =>
      /^(?:(?:要|想|按|根据|替|为|给|直接).{0,32})?(?:新建|创建|代拟|预填|录入|建)(?:一[个套份张条]?|这套|该|的)?(?:房屋|房源|挂牌)(?:草稿|资料)?$/u.test(
        part,
      ),
    );
  return { decline, checklist, draft };
}

function sellerMandate(work, text) {
  const eligible = work.filter(
    (m) => m.kind === "seller" && m.status === "granted" && ["prepare", "post"].includes(m.scope),
  );
  const named = eligible.filter((m) => m.summary.title && text.includes(m.summary.title));
  if (named.length === 1) return named[0];
  if (eligible.length === 1 && /当前|现有|唯一|这套|这份|该委托/u.test(text)) return eligible[0];
}

function brokerDraftInput(mandate, input) {
  if (!mandate) throw new PublicError("请先核对要代拟的房屋和卖家委托范围。");
  const { title, city, area, rooms, price } = mandate.summary;
  const data = { title, city, area, rooms, price, source: "broker" };
  if (
    !input?.data ||
    input.data.title !== data.title ||
    Object.keys(input).some((key) => key !== "data") ||
    Object.entries(input.data).some(
      ([key, value]) => !Object.hasOwn(data, key) || value !== data[key],
    )
  )
    throw new PublicError("代拟内容必须与卖家授权的本版房屋摘要一致。");
  return { mandate: mandate.id, revision: mandate.revision, data };
}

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
  if (action === "draftCreate" && input.mandate)
    rows.push({ label: "本次操作", value: "仅按卖家委托代拟草稿，不发布或发送" });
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
module.exports = { brokerTurn, sellerMandate, brokerDraftInput, summarizeProposal };
