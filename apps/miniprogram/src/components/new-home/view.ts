const states: Record<string, string> = {
  submitted: "已提交，等待接待",
  transfer: "运营正在转接",
  received: "已接待，待核实可售",
  verified: "已核实，待客户许可",
  consented: "已许可，待接待人报备",
  pending: "待机构回执",
  registered: "报备已通过，待确认到访",
  scheduled: "已约定到访",
  visited: "已带看，待回填",
  withdrawn: "已撤回",
  disputed: "待运营核实",
  ended: "已结束",
};

export const labels: Record<string, string> = {
  inquire: "咨询该户型",
  transfer: "申请同机构转接",
  withdraw: "撤回咨询",
  receive: "确认接待",
  verify: "核实可售并提议到访",
  consent: "同意本次报备",
  submit: "生成报备单",
  ack: "登记机构回执",
  schedule: "确认到访安排",
  arrive: "确认本人已到访",
  show: "确认本人已带看",
  finish: "回填结果并结束",
  dispute: "请运营核实",
};

export const choices: Record<string, Record<string, string>> = {
  ack: { accepted: "报备通过", duplicate: "已有报备", conflict: "归属有争议" },
  finish: { interested: "有意向", declined: "不考虑", signed: "已签约", undecided: "待定" },
  dispute: { ownership: "报备归属", visit: "到访或带看", availability: "在售情况" },
};

interface Disclosure {
  recipient: string;
  purpose: string;
  until: string;
  fields: string[];
}

export interface Entry {
  id: string;
  project: string;
  phase: string;
  layout: string;
  agency: string;
  receiver: string;
  totalWan: number;
  areaSqm: number;
  revision?: number;
  state?: string;
  actions?: string[];
  dueAt?: string;
  createdAt?: string;
  timedOut?: boolean;
  available?: boolean;
  visitAt?: string;
  meetingPoint?: string;
  arrivedAt?: string;
  shownAt?: string;
  outcome?: string;
  disclosure?: Disclosure;
  report?: Disclosure & { payload: { reference: string } };
}

export interface Panel {
  simulation: boolean;
  assigned: boolean;
  role: "buyer" | "receiver";
  offers: Entry[];
  cases: Entry[];
}

export function localTime(timestamp: string) {
  const time = new Date(new Date(timestamp).getTime() + 8 * 3600 * 1000);
  return time.toISOString().slice(0, 16).replace("T", " ");
}

export function present(entry: Entry) {
  const { state, disclosure } = entry;
  const actions = state ? entry.actions || [] : ["inquire"];
  const title = [entry.project, entry.phase, entry.layout].join(" · ");
  const visit = entry.visitAt ? `${localTime(entry.visitAt)} · ${entry.meetingPoint}` : "";
  let status = state ? states[state] : "可咨询";
  if (state === "submitted" && entry.dueAt)
    status = entry.timedOut ? "接待超时" : `等待接待至 ${localTime(entry.dueAt)}`;
  if (state === "scheduled" && entry.arrivedAt) status = "已到访，待接待人确认带看";
  if (state === "scheduled" && entry.shownAt) status = "接待人已确认，待客户确认到访";
  if (
    entry.visitAt &&
    ["verified", "consented", "pending", "registered"].includes(state || "") &&
    Date.parse(entry.visitAt) <= Date.now()
  )
    status = "到访时间已过，请运营核实或撤回";
  if (state === "ended" && entry.outcome)
    status += ` · ${choices.finish[entry.outcome] || "运营已处理"}`;
  if (entry.available === false && state !== "withdrawn" && state !== "ended")
    status = "接待已暂停，待运营处理";
  return {
    id: entry.id,
    title,
    status,
    visit,
    price: `${entry.areaSqm}㎡ · ${entry.totalWan} 万元`,
    publisher: [entry.agency, entry.receiver, entry.createdAt && localTime(entry.createdAt)]
      .filter(Boolean)
      .join(" · "),
    disclosure: disclosure
      ? `同意向${disclosure.recipient}提供${disclosure.fields.join("、")}，仅用于${disclosure.purpose}。许可截止 ${localTime(disclosure.until)}`
      : "",
    canCopy: !!entry.report && actions.includes("ack"),
    buttons: actions
      .filter((key) => key in labels)
      .map((key) => ({
        key,
        label: labels[key],
        primary: !["withdraw", "dispute"].includes(key),
      })),
  };
}

export function actionFields(entry: Entry, action: string, form: Record<string, string>) {
  const fields: Record<string, unknown> = { action, id: entry.id, agreed: true };
  if (action === "inquire" && !entry.state) return fields;
  if (!entry.actions?.includes(action)) throw Error("事项已变化，请刷新。");
  fields.revision = entry.revision;
  if (action === "consent") {
    if (!entry.disclosure) throw Error("请重新核对报备许可。");
    fields.disclosure = entry.disclosure;
  }
  if (choices[action] && !Object.keys(choices[action]).includes(form.choice))
    throw Error("请先选择结果。");
  const ref = form.ref?.trim();
  if (["verify", "ack", "finish"].includes(action) && !ref) throw Error("请填写核实或回执依据。");
  if (action === "verify") {
    const meetingPoint = form.meetingPoint?.trim();
    if (!meetingPoint || !form.date || !form.time) throw Error("请选择到访时间，填写集合地点。");
    const visitAt = `${form.date}T${form.time}:00+08:00`;
    if (!(Date.parse(visitAt) > Date.now())) throw Error("请选择未来的到访时间。");
    return { ...fields, verificationRef: ref, visitAt, meetingPoint };
  }
  if (action === "ack") return { ...fields, receipt: ref, decision: form.choice };
  if (action === "finish") return { ...fields, settlementRef: ref, outcome: form.choice };
  if (action === "dispute") return { ...fields, reason: form.choice };
  return fields;
}
