import type { Journey, Thread } from "@rakazo/contracts/soulmate-client";
import { appointmentCalendar } from "./connectors";
import { COMMUNITY_CHARTER, participantCreditLabel } from "./credit";
import { beijingTime, fields, object, status } from "./detail-values";
import type { Details, Field } from "./details";

// Extra fields provided by the authorized journey snapshot.
export type CaseSnapshot = Journey & {
  listing_id?: string;
  listing_status?: string;
  listing_city?: string;
  listing_revision?: number;
  demand_id?: string;
  demand_revision?: number;
};

export function caseStatus(c: Journey) {
  if (c.status === "consulting") return "咨询中";
  if (c.status === "connected") return "已对接";
  return status(c.status);
}

export function renderSellerCases(view: Details, thread: Thread) {
  if (thread.assistant.role !== "seller") return;
  for (const listing of thread.business.list || []) {
    const row = view.rows.find((r) => r.key === `listing-${listing.id}`);
    if (!row) continue;
    const cases = (thread.journeys.cases as CaseSnapshot[]).filter(
      (c) => c.side === "seller" && c.listing_id === listing.id && !endedCase(c),
    );
    const actions = cases.map((c, i) => {
      const a = object(c.data.appointment);
      const label =
        cases.length === 1
          ? "咨询与约看"
          : `咨询 ${i + 1} · ${a.time ? beijingTime(a.time).slice(5, 16) : String(c.data.question || caseStatus(c)).slice(0, 14)}`;
      return {
        label,
        primary: i === 0,
        key: view.command(label, () => view.navigate("case", c.id)),
      };
    });
    if (actions.length) row.actions = [...actions, ...(row.actions || [])];
  }
}

function endedCase(c: Journey) {
  return ["closed", "completed", "dispute", "withdrawal_review"].includes(c.status);
}

function changedCase(view: Details, c: CaseSnapshot) {
  const demand = view.thread?.business.demand;
  return (
    c.data.conditions_changed === true ||
    (c.listing_status && c.listing_status !== "published") ||
    (c.side === "buyer" &&
      demand &&
      c.demand_id === demand.id &&
      c.demand_revision &&
      c.demand_revision !== demand.revision)
  );
}

export function renderAppointment(view: Details, c: CaseSnapshot) {
  const data = object(c.data);
  const appointment = object(data.appointment);
  const party = c.side === "buyer" || c.side === "seller";
  const open = data.conversation_open === true;
  if (!party && (c.side !== "broker" || !open)) return;
  view.heading("预约与看房");
  if (endedCase(c) || changedCase(view, c)) {
    view.text(endedCase(c) ? "当前事项已停止预约。" : "请先核对已变更的对接条件。");
    return;
  }
  if (!open) {
    view.text("沟通开通后，双方可提出看房时间。");
    return;
  }
  const phase = String(appointment.status || "");
  const time = beijingTime(appointment.time);
  const confirmed = phase === "confirmed";
  const pending = phase === "proposed" || phase === "countered";
  if (appointment.time) {
    const label = phase === "declined" ? "已婉拒" : phase === "expired" ? "已失效" : status(phase);
    view.text(`${time} · ${label}`);
  }
  if (!pending && !confirmed) {
    if (!phase || ["declined", "canceled", "expired"].includes(phase))
      view.caseAction(
        c,
        party ? "提出看房预约" : "建议看房时间",
        "book",
        {},
        fields(["time"]),
        party
          ? `我确认「${c.title}」的看房时间，发送后待对方确认。`
          : `向「${c.title}」的买卖双方建议此时间，由双方本人确认。`,
      );
    return;
  }
  if (appointment.place) view.text(String(appointment.place));
  const version =
    typeof appointment.revision === "number" ? { appointment_revision: appointment.revision } : {};
  const buyer = confirmed || (appointment.buyer_confirmed ?? phase === "proposed");
  const seller = confirmed || (appointment.seller_confirmed ?? phase === "countered");
  const agreed = c.side === "buyer" ? buyer : seller;
  if (confirmed) {
    view.rows.push({
      kind: "checklist",
      key: "buyer-check",
      label: "看房准备清单",
      body: [
        "实际房况与照片一致吗？有过漏水或维修吗？",
        "窗外是道路、坡道还是空地？早晚噪声和遮挡怎么样？",
        "从小区门口走到地铁站要多久？车位已装充电桩还是仅预留？",
        "物业、停车每月分别多少钱？交付时间写进合同了吗？",
      ].join("\n\n"),
    });
    appointmentCalendar(view, c);
    if (!party) return;
    if (c.side === "buyer" && !data.visit_buyer) {
      view.heading("看完这套房，下一步呢？");
      for (const [followup, label] of [
        ["discuss", "继续谈"],
        ["skip", "不合适，继续找"],
        ["pause", "暂时停找"],
        ["report", "反馈成交，去核价"],
      ])
        view.caseAction(c, label, "visit", { ...version, text: label, followup });
      view.caseAction(
        c,
        "更多 · 结束寻找",
        "visit",
        { ...version, text: "结束寻找", followup: "finish", consent: true },
        [],
        "结束这条需求的推荐，保留现有预约。",
      );
    } else if (c.side === "seller" && !data.visit_seller) {
      view.caseAction(c, "记录接待反馈", "visit", version, fields(["text"]));
    } else if (data.followup === "report") {
      view.text("已记录意向。双方分别核对签约房屋和总价后才能确认成交。");
    } else if (data.followup) {
      view.text(
        (
          {
            discuss: "继续谈",
            skip: "不合适，继续找",
            pause: "暂时停找",
            finish: "结束寻找",
          } as Record<string, string>
        )[String(data.followup)] || "已反馈",
      );
    }
    if (
      data.visit_buyer ||
      data.visit_seller ||
      data.terms ||
      Date.parse(String(appointment.time)) <= Date.now()
    )
      return;
  } else {
    const source = appointment.proposed_by === "broker" ? "经纪人建议 · " : "";
    view.text(`${source}等待${buyer ? "卖家" : seller ? "买家" : "买卖双方"}确认。`);
    if (!party) return;
    // Existing unversioned seller counteroffers retain their original reply form.
    if (phase === "countered" && c.side === "buyer" && !appointment.proposed_by) {
      view.caseAction(
        c,
        "回复改期",
        "bookingAccept",
        version,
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
        `我确认回复「${c.title}」的新时间（${time}）。`,
      );
      return;
    }
  }
  view.caseAction(
    c,
    agreed ? "调整预约" : phase === "countered" ? "回复改期" : "回复预约",
    "bookingReply",
    version,
    [
      {
        key: "decision",
        label: "预约回复",
        required: true,
        options: [
          ...(!agreed ? [{ value: "confirm", label: "确认时间" }] : []),
          { value: "counter", label: "提出改期" },
          { value: "cancel", label: agreed ? "取消预约" : "婉拒预约" },
        ],
      },
      ...fields(["time"]).map((f) => ({ ...f, when: { key: "decision", value: "counter" } })),
    ],
    `我确认发送对「${c.title}」预约（${time}）的回复。`,
  );
}

export function renderCase(view: Details, c: CaseSnapshot) {
  view.title = c.title;
  const data = object(c.data),
    appointment = object(data.appointment),
    terms = object(data.terms),
    handling = object(data[`handling_${c.side}`]);
  const party = c.side === "buyer" || c.side === "seller",
    ended = endedCase(c);
  const canDecline =
    c.side === "seller" &&
    c.status === "consulting" &&
    !data.seller_confirmed &&
    !data.conversation_open &&
    !data.consensus_at;
  const brokers: Field = {
    key: "broker",
    label: "经纪人",
    required: true,
    options: (view.thread?.journeys.brokers || [])
      .filter((b) => !c.listing_city || b.city === c.listing_city)
      .map((b) => ({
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
          (index === 2 && appointment.status === "confirmed" && !changedCase(view, c)) ||
          (index === 3 && !!terms.version) ||
          (index === 4 && c.status === "completed"),
      }),
    ),
  });
  view.heading(data.conversation_open ? "事项沟通" : "房源咨询");
  if (c.participant_credits?.length) {
    view.row("fact", "参与方信用", c.participant_credits.map(participantCreditLabel).join(" / "));
  }
  if (!ended) {
    view.row("quote", COMMUNITY_CHARTER.chatBrief);
    view.link("社区公约与信用评价", "credit", c.id);
  }
  if (party && data.question) view.row("quote", `买家提问 · ${data.question}`);
  if (party && c.status === "closed" && typeof data.close_reason === "string" && data.close_reason)
    view.row("fact", "结束原因", data.close_reason);
  for (const message of c.messages) {
    const source =
      (
        {
          buyer_agent: "买家知己",
          seller_agent: "卖家知己",
          seller_verified: "卖家本人",
        } as Record<string, string>
      )[message.kind] ||
      ({ buyer: "买家", seller: "卖家", broker: "经纪人" } as Record<string, string>)[
        String(object(message).sender_role)
      ];
    view.row("quote", source ? `${source} · ${message.body}` : message.body);
  }
  if (!party && !data.conversation_open && !ended)
    view.text("客户开通沟通后，可一对一协助跟进和建议看房时间。");
  if (!ended && changedCase(view, c)) {
    view.text("挂牌或需求已变更，请核对原事项。");
    if (party) {
      if (data.own_grant)
        view.caseAction(
          c,
          "结束我的经纪委托",
          "revoke",
          {},
          [],
          "我确认结束我在本事项中的经纪委托。",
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
    return;
  }
  if (!ended) {
    if (data.conversation_open) view.caseAction(c, "发送沟通消息", "message", {}, fields(["text"]));
    else if (party) {
      if (!data[`${c.side}_confirmed`]) {
        view.caseAction(
          c,
          "确认本次对接",
          "connectConfirm",
          { consent: true },
          [],
          "我已核对当前对接对象与方案。",
        );
        if (canDecline)
          view.caseAction(
            c,
            "婉拒本次咨询",
            "close",
            {},
            [{ key: "text", label: "婉拒原因", type: "textarea", required: true }],
            "我确认结束这次咨询。买家可以看到原因，请勿填写私人信息。",
          );
      } else
        view.caseAction(
          c,
          "申请开通会话",
          "payRequest",
          {},
          [],
          "我已核对开通范围，申请按当前方案办理。",
        );
    }
    if (c.side === "seller") {
      view.caseAction(
        c,
        "核实房屋答复",
        "humanAnswer",
        {},
        [
          ...fields(["text"]),
          {
            key: "archive",
            label: "答复范围",
            required: true,
            options: [
              { value: "consult", label: "仅回复本次咨询" },
              { value: "private", label: "回复并另存私人档案" },
            ],
          },
        ],
        "我已核对答复内容和接收人。本次不会改动公开挂牌。",
      );
      const ansKeys = [...view.actions.keys()];
      const ansKey = ansKeys[ansKeys.length - 1];
      const ansAction = ansKey ? view.actions.get(ansKey) : undefined;
      if (ansAction) {
        ansAction.note =
          "回复将发送给本次咨询的对方；选择“回复并另存私人档案”后，同类问题下次可直接复用，不会改动公开挂牌内容。";
        ansAction.submitLabel = "确认发送答复";
      }
      if (Array.isArray(data.private_answers) && data.private_answers.length) {
        view.heading("私人档案 · 仅自己可见");
        for (const answer of data.private_answers)
          view.text([answer.question, answer.answer].filter(Boolean).join("\n"));
      }
    }
  }
  renderAppointment(view, c);
  if (!party && !data.handling_buyer && !data.handling_seller) return;
  if (party && (terms.version || (data.visit_buyer && data.visit_seller))) view.heading("交易条件");
  if (terms.version) {
    view.text(`第 ${terms.version} 版 · ${terms.price} 万元`);
    view.text(String(terms.conditions || ""));
    view.text(
      `买家：${data.terms_buyer ? "已确认" : "待确认"} · 卖家：${data.terms_seller ? "已确认" : "待确认"}`,
    );
  }
  if (!ended && party && (terms.version || (data.visit_buyer && data.visit_seller))) {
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
        "我确认本版交易条件。确认条件不会产生账单或计次。",
      );
  }
  const handlingReady = c.status === "consensus";
  if (handlingReady || handling.mode || c.evidence.length || data.can_feedback)
    view.heading("办理与交割");
  if (data.can_feedback === true) view.link("反馈履约事实（自愿）", "credit", c.id);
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
  if (!ended && party && handlingReady) {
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
    const delegates = Array.isArray(data.delegates) ? data.delegates.map(object) : [];
    const names = [
      ...new Set(delegates.map((d) => String(d.name || "").trim()).filter(Boolean)),
    ].join("、");
    if (names) view.text(`当前受托经纪人 · ${names}`);
    if (brokers.options?.length)
      view.caseAction(
        c,
        "授权经纪人跟进",
        "delegate",
        { consent: true },
        [brokers],
        "我同意把本事项所需条件摘要共享给所选经纪人，不含私人对话。",
      );
    if (data.own_grant || delegates.some((d) => d.side === c.side))
      view.caseAction(
        c,
        "结束我的经纪委托",
        "revoke",
        {},
        [],
        "我确认结束我在本事项中的经纪委托。",
      );
    if (c.side === "buyer" && data.buyer_search === "paused" && !data.own_grant)
      view.caseAction(
        c,
        "恢复自主找房",
        "resume",
        {},
        [],
        "当前有效委托已结束，我确认恢复自主找房。",
      );
    if (!canDecline)
      view.caseAction(
        c,
        "关闭本次对接",
        "close",
        {},
        data.consensus_at
          ? [
              {
                key: "mutual_release",
                label: "解除原因类型",
                required: true,
                options: [
                  { value: "false", label: "本人提出结束" },
                  { value: "true", label: "双方协商解除" },
                ],
              },
              ...fields(["text"]),
            ]
          : fields(["text"]),
        "关闭本次对接不会自动扣分。未结事项仍可核对。",
      );
  }
}
