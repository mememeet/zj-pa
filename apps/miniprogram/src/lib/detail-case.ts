import type { Journey } from "@rakazo/contracts/soulmate-client";
import { appointmentCalendar } from "./connectors";
import { beijingTime, fields, object, status } from "./detail-values";
import type { Details, Field } from "./details";

// Extra fields provided by the authorized journey snapshot.
export type CaseSnapshot = Journey & {
  listing_id?: string;
  listing_status?: string;
  listing_revision?: number;
  demand_id?: string;
  demand_revision?: number;
};

export function caseStatus(c: Journey) {
  if (c.status === "consulting") return "咨询中";
  if (c.status === "connected") return "已对接";
  return status(c.status);
}

function endedCase(c: Journey) {
  return ["closed", "completed", "dispute", "withdrawal_review"].includes(c.status);
}

export function renderAppointment(view: Details, c: CaseSnapshot) {
  const data = object(c.data);
  const appointment = object(data.appointment);
  const party = c.side === "buyer" || c.side === "seller";
  const demand = view.thread?.business.demand;
  const changed =
    data.conditions_changed ||
    (c.listing_status && c.listing_status !== "published") ||
    (c.side === "buyer" &&
      demand &&
      c.demand_id === demand.id &&
      c.demand_revision &&
      c.demand_revision !== demand.revision);
  if (!party && !appointment.time) return;
  view.heading("预约与看房");
  if (appointment.time)
    view.text(`${beijingTime(appointment.time)} · ${status(String(appointment.status || ""))}`);
  if (appointment.place) view.text(String(appointment.place));
  if (!party) return;
  if (endedCase(c) || changed) {
    if (changed) view.text("请先核对已变更的对接条件。");
    else view.text("当前事项已停止预约。");
    return;
  }
  if (appointment.status === "confirmed") {
    if (c.side === "buyer")
      view.rows.push({
        kind: "checklist",
        key: "buyer-check",
        label: "看房时问什么",
        body: [
          "实际房况与照片一致吗？有过漏水或维修吗？",
          "窗外是道路、坡道还是空地？早晚噪声和遮挡怎么样？",
          "从小区门口走到地铁站要多久？车位已装充电桩还是仅预留？",
          "物业、停车每月分别多少钱？交付时间写进合同了吗？",
        ].join("\n\n"),
      });
    appointmentCalendar(view, c);
    view.caseAction(c, "记录看房反馈", "visit", {}, fields(["text"]));
    return;
  }
  if (appointment.status === "proposed") {
    if (c.side === "buyer") view.text("等待卖家确认看房时间。");
    else
      view.caseAction(
        c,
        "回复预约",
        "bookingReply",
        {},
        [
          {
            key: "decision",
            label: "预约回复",
            required: true,
            options: [
              { value: "confirm", label: "确认时间" },
              { value: "counter", label: "提出改期" },
              { value: "cancel", label: "取消预约" },
            ],
          },
          ...fields(["time"]).map((f) => ({ ...f, when: { key: "decision", value: "counter" } })),
        ],
        `我确认回复「${c.title}」的看房预约（${beijingTime(appointment.time)}）。`,
      );
    return;
  }
  if (appointment.status === "countered") {
    if (c.side === "seller") view.text("等待买家确认新的看房时间。");
    else
      view.caseAction(
        c,
        "回复改期",
        "bookingAccept",
        {},
        [
          {
            key: "accept",
            label: "是否接受新时间",
            required: true,
            options: [
              { value: "true", label: "确认改期" },
              { value: "false", label: "取消预约" },
            ],
          },
        ],
        `我确认回复「${c.title}」的新时间（${beijingTime(appointment.time)}）。`,
      );
    return;
  }
  if (data.conversation_open !== true) {
    view.text("共同会话开通后，可由买家提出看房时间。");
  } else if (c.side === "buyer" && (!appointment.status || appointment.status === "canceled")) {
    view.caseAction(
      c,
      "提出看房预约",
      "book",
      {},
      fields(["time"]),
      `我确认向「${c.title}」的卖家提出此时间，待对方确认。`,
    );
  } else if (c.side === "seller") view.text("等待买家提出看房时间。");
}

export function renderCase(view: Details, c: Journey) {
  view.title = c.title;
  const data = object(c.data),
    appointment = object(data.appointment),
    terms = object(data.terms),
    handling = object(data[`handling_${c.side}`]);
  const party = c.side === "buyer" || c.side === "seller",
    ended = endedCase(c);
  const brokers: Field = {
    key: "broker",
    label: "经纪人",
    required: true,
    options: (view.thread?.journeys.brokers || []).map((b) => ({
      value: b.id,
      label: `${b.name}（${b.city}）`,
    })),
  };
  view.rows.push({
    key: "case-summary",
    kind: "summary",
    label: caseStatus(c),
    caption: "当前进展",
    value: `参考总价 ${c.price_wan} 万元`,
  });
  view.rows.push({
    key: "case-timeline",
    kind: "timeline",
    label: "事项进展",
    steps: ["确认需求", "房源核实与对接", "预约看房", "确认交易条件", "办理与交割"].map(
      (label, index) => ({
        label,
        done:
          index === 0 ||
          (index === 1 && data.conversation_open === true) ||
          (index === 2 && appointment.status === "confirmed") ||
          (index === 3 && !!terms.version) ||
          (index === 4 && c.status === "completed"),
      }),
    ),
  });
  view.heading("共同会话");
  for (const message of c.messages) view.row("quote", message.body);
  if (!ended) {
    if (data.conversation_open)
      view.caseAction(c, "发送共同会话消息", "message", {}, fields(["text"]));
    else if (party) {
      if (!data[`${c.side}_confirmed`])
        view.caseAction(
          c,
          "确认本次对接",
          "connectConfirm",
          { consent: true },
          [],
          "我已核对当前对接对象与方案。",
        );
      else
        view.caseAction(
          c,
          "申请开通会话",
          "payRequest",
          {},
          [],
          "我已核对开通范围，申请按当前方案办理。",
        );
    }
    if (c.side === "seller")
      view.caseAction(c, "核实房屋答复", "humanAnswer", {}, fields(["text"]));
  }
  renderAppointment(view, c);
  view.heading("交易条件");
  if (terms.version) {
    view.text(`第 ${terms.version} 版 · ${terms.price} 万元`);
    view.text(String(terms.conditions || ""));
    view.text(
      `买家：${data.terms_buyer ? "已确认" : "待确认"} · 卖家：${data.terms_seller ? "已确认" : "待确认"}`,
    );
  }
  if (!ended && party) {
    view.caseAction(
      c,
      "提出交易条件",
      "terms",
      {},
      fields(["price", "conditions"]),
      "我确认向对方提出以上交易条件。",
    );
    if (terms.version)
      view.caseAction(
        c,
        "确认当前版本",
        "termsConfirm",
        { version: terms.version },
        [],
        "我确认页面展示的这一版价格和全部交易条件。",
      );
  }
  view.heading("办理与交割");
  if (handling.mode)
    view.text(
      `${handling.mode === "self" ? "自行办理" : "经纪服务"} · ${status(String(handling.status || ""))}`,
    );
  if (handling.scope) view.text(String(handling.scope));
  if (handling.progress && handling.status !== "completed") view.text(String(handling.progress));
  for (const evidence of c.evidence)
    view.text(
      `${({ contract: "合同凭据", registration: "登记凭据", funds: "资金凭据", handover: "交接凭据" } as Record<string, string>)[evidence.kind] || "办理凭据"}：${evidence.reference}`,
    );
  if (!ended && party) {
    view.caseAction(
      c,
      "选择自行办理",
      "handling",
      { mode: "self" },
      [],
      "我确认自行办理，不产生额外经纪服务费。",
    );
    view.caseAction(
      c,
      "委托经纪人办理",
      "handling",
      { mode: "broker" },
      [brokers, ...fields(["scope", "fee"])],
      "我已核对经纪人、服务范围、费用及付款方。",
    );
    view.caseAction(c, "确认办理服务完成", "serviceAck", {}, [], "我已核对约定服务确已完成。");
    view.caseAction(
      c,
      "确认交割结果",
      "resultConfirm",
      {},
      [],
      "我已核对合同、登记、资金与交接凭据，确认我的办理结果。",
    );
    if (c.side === "seller")
      view.caseAction(c, "确认结束销售", "sold", {}, [], "双方结果和凭据已一致，我确认结束销售。");
  }
  const side: Field = {
    key: "side",
    label: "服务对象",
    required: true,
    options: [
      { value: "buyer", label: "买家" },
      { value: "seller", label: "卖家" },
    ],
  };
  if (!ended && c.side === "broker") {
    view.caseAction(
      c,
      "回复办理委托",
      "serviceReply",
      { accept: true },
      [side],
      "我同意按约定范围和费用提供服务。",
    );
    view.caseAction(c, "更新办理进展", "serviceProgress", {}, [side, ...fields(["text"])]);
  }
  if (!ended && party) {
    view.heading("授权与事项管理");
    view.caseAction(
      c,
      "授权经纪人跟进",
      "delegate",
      { consent: true },
      [brokers],
      "我同意把本事项所需条件摘要共享给所选经纪人，不含私人对话。",
    );
    view.caseAction(
      c,
      "允许经纪人加入共同会话",
      "jointConsent",
      { consent: true },
      [],
      "我同意受托经纪人查看和参与本事项共同会话。",
    );
    view.caseAction(c, "结束我的经纪委托", "revoke", {}, [], "我确认结束我在本事项中的经纪委托。");
    if (c.side === "buyer")
      view.caseAction(
        c,
        "恢复自主找房",
        "resume",
        {},
        [],
        "当前有效委托已结束，我确认恢复自主找房。",
      );
    view.caseAction(
      c,
      "关闭本次对接",
      "close",
      {},
      fields(["text"]),
      "我确认关闭本次对接，未结事项按原规则处理。",
    );
  }
}
