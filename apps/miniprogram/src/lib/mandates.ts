import type {
  MandateCommand,
  MandatePanel as Panel,
  Thread,
} from "@rakazo/contracts/soulmate-client";
import {
  brokerMandate,
  exclusiveCaption,
  mandateListing,
  mandateStatus,
  mandateSummary,
  pastMandate,
  principalMandate,
  respondToMandate,
} from "@rakazo/contracts/soulmate-client";
import type { CaseSnapshot } from "./detail-case";
import type { Details, Row } from "./details";

type Button = NonNullable<Row["actions"]>[number];
const panels = new WeakMap<Details, { bot: string; data?: Panel }>();

export async function loadMandates(view: Details) {
  panels.delete(view);
  const thread = view.thread;
  if (!thread) return;
  const { role, id } = thread.assistant;
  if (
    !(role === "buyer" && view.kind === "demand" && thread.business.demand) &&
    !(role === "seller" && view.kind === "seller" && thread.business.list?.length) &&
    !(role === "broker" && view.kind === "broker" && thread.business.broker?.status === "approved")
  )
    return;
  const state: { bot: string; data?: Panel } = { bot: id };
  panels.set(view, state);
  const result = await view.client.call<Panel>("mandates", { assistantId: id, action: "list" });
  if (
    result &&
    Array.isArray(result.sources) &&
    Array.isArray(result.work) &&
    Array.isArray(result.requests)
  )
    state.data = result;
}

function button(view: Details, item: MandateCommand, note?: string, primary = false): Button {
  const assistantId = view.thread!.assistant.id;
  const key = view.command(
    item.label,
    async (values) => {
      if (view.thread?.assistant.id !== assistantId) throw Error("当前知己已切换，请重新打开。");
      const payload = item.input(assistantId, values);
      await view.client.call("mandates", payload);
      if (item.action === "grant" && payload.enableRecommendations === true) {
        const next = await view.client.call<Thread>("state", { assistantId });
        if (view.thread?.assistant.id === assistantId && next?.assistant?.id === assistantId) {
          view.thread = next;
        }
      }
      await loadMandates(view);
    },
    item.fields,
    view.boot?.review?.isolated && ["grant", "prepare", "post", "confirm"].includes(item.action)
      ? "仅限当前隔离联调组，组外不可见。" + item.consent
      : item.consent,
  );
  const action = view.actions.get(key)!;
  action.formId = item.key;
  if (note) action.note = note;
  action.submitLabel =
    item.action === "accept"
      ? "确认接单"
      : item.action === "grant"
        ? "确认委托"
        : item.action === "recommendations"
          ? "确认设置"
          : item.label.startsWith("确认")
            ? item.label
            : `确认${item.label}`;
  return { key, label: item.label, destructive: item.destructive, primary };
}

export function getBuyerMandateSource(view: Details) {
  const panel = panels.get(view);
  const demand = view.thread?.business.demand;
  if (!panel?.data || !demand || panel.bot !== view.thread?.assistant.id) return undefined;
  return panel.data.sources.find(
    (s) => s.kind === "buyer" && s.source === demand.id && s.revision === demand.revision,
  );
}

function principal(view: Details, s: Panel["sources"][number]) {
  const seller = s.kind === "seller";
  const row = seller ? view.rows.find((r) => r.key === `listing-${s.source}`) : undefined;
  const demand = view.thread!.business.demand;
  if (seller) {
    if (
      !row ||
      (!s.consentVersion && !s.recommendationVersion) ||
      !view.thread!.business.list?.some(
        (l) => l.id === s.source && l.status === "published" && l.revision === s.revision,
      )
    )
      return;
  } else if (demand?.id !== s.source || demand.revision !== s.revision) return;
  const a = s.assignment;
  const model = principalMandate(s);
  const { caption, preview } = model;
  // For buyers, broker recommendations are unified with demand sharing inline on the demand sheet.
  const commands = seller
    ? model.actions
    : model.actions.filter((action) => action.action !== "recommendations");
  const targetLabel = seller ? "房源" : "找房需求";
  const actions = commands.map((action) => {
    const isPrimary = ["grant", "confirm", "confirmExclusive", "renewExclusive"].includes(
      action.action,
    );
    const note =
      action.action === "confirmExclusive" || action.action === "renewExclusive"
        ? `服务对象：${preview}\n受托经纪人：${a?.name || "已选经纪人"}\n\n确认后，本条${targetLabel}将进入 72 小时独家跟进期，期间仅由该经纪人一对一跟进，到期不自动续期且可随时撤回。`
        : action.action === "releaseExclusive"
          ? `服务对象：${preview}\n\n撤回独家委托后，普通委托仍有效，你也可以继续接收其他合规跟进。`
          : action.action === "confirm"
            ? `待公开摘要：${preview}\n\n确认后将由${a?.name || "经纪人"}以“经纪人代发”方式展示给同城匹配对象。`
            : action.action === "revoke"
              ? `撤回对象：${preview}\n\n撤回后将停止该经纪人的代发与跟进授权，已有咨询与预约记录不受影响。`
              : action.action === "recommendations"
                ? `适用${targetLabel}：${preview}\n\n此设置仅控制是否接收同城经纪人推荐，不改变原有公开范围或已有委托。`
                : action.action === "grant"
                  ? `委托${targetLabel}：${preview}\n\n选择同城已认证经纪人及授权方式，确认后经纪人即可一对一为你服务。`
                  : undefined;
    return button(view, action, note, isPrimary);
  });
  if (row) {
    // The thread snapshot can predate a post or revoke on this sheet.
    row.caption = [row.caption?.replace(/ · 经纪人代发$/, ""), caption].filter(Boolean).join(" · ");
    // Place positive actions first, keep destructive actions (revoke / unlist) at the end.
    const existing = row.actions || [];
    const combined = [...actions, ...existing];
    row.actions = [
      ...combined.filter((x) => x.primary && !x.destructive),
      ...combined.filter((x) => !x.primary && !x.destructive),
      ...combined.filter((x) => x.destructive),
    ];
  } else {
    if (a || s.inactiveId || actions.length) {
      view.rows.push({
        kind: "record",
        key: `mandate-${s.source}`,
        label: "定向委托",
        caption: caption || undefined,
        body: a?.status === "prepared" ? preview : undefined,
        actions,
      });
    }
    for (const response of s.responses) {
      const label = "查看房源";
      const key = view.command(label, () =>
        view.navigate("listing", `published:${response.source}`),
      );
      view.rows.push({
        kind: "record",
        key: `response-${response.source}`,
        label: "卖家回应",
        body: mandateSummary(response.summary),
        actions: [{ key, label }],
      });
    }
  }
}

function broker(view: Details, items: Panel["work"]) {
  let group = "";
  for (const item of items) {
    const heading = `${item.kind === "buyer" ? "买家代买委托" : "卖家代卖委托"} · 客户 ${item.client}`;
    if (group !== heading) {
      group = heading;
      view.heading(heading);
    }
    const { preview, actions: commands } = brokerMandate(item);
    const hasAccept = commands.some((c) => c.action === "accept");
    const actions = commands.map((action) => {
      const isPrimary =
        action.action === "accept" ||
        (!hasAccept && (action.action === "post" || action.action === "prepare"));
      const note =
        action.action === "accept"
          ? `委托内容：${preview}\n\n接单后，你可以一对一跟进该${item.kind === "buyer" ? "买家找房" : "卖家挂牌"}需求，并按授权为其整理与发布推介信息。`
          : action.action === "prepare"
            ? `委托内容：${preview}\n\n请选择一项最吸引对方的亮点作为卡片首行展示；${item.scope === "prepare" ? "提交后需由客户确认再公开。" : "整理完成后即可直接公开发布。"}`
            : action.action === "post"
              ? `即将发布摘要：${preview}\n\n发布后将标注“经纪人代发”，仅对同城匹配对象可见。`
              : action.action === "resign"
                ? `放弃委托对象：${preview}\n\n放弃后将结束本次服务授权，已有约看记录仍会保留。`
                : undefined;
      return button(view, action, note, isPrimary);
    });
    // A matching case is navigable only when the journey snapshot already
    // grants access to this broker, independently of the mandate.
    for (const c of view.thread!.journeys.cases as CaseSnapshot[]) {
      const match =
        item.kind === "buyer"
          ? c.demand_id === item.source && c.demand_revision === item.revision
          : c.listing_id === item.source && c.listing_revision === item.revision;
      if (c.side === "broker" && match) {
        const label = `跟进咨询 · ${c.title}`;
        actions.push({ label, key: view.command(label, () => view.navigate("case", c.id)) });
      }
    }
    view.rows.push({
      kind: "record",
      key: `mandate-${item.id}`,
      label: preview,
      badge: mandateStatus(item),
      caption: exclusiveCaption(item.exclusive),
      actions,
    });
  }
}

function previousService(view: Details, history: Panel["history"]) {
  const broker = view.kind === "broker";
  const visible = (history || []).filter((item) => {
    const demand = view.thread?.business.demand;
    const listing = view.thread?.business.list?.find((l) => l.id === item.source);
    return broker || (view.kind === "demand" ? demand?.id === item.source : !!listing);
  });
  if (!visible.length) return;
  if (broker) view.heading("历史委托");
  for (const item of visible) {
    const e = item.exclusive;
    const listing = view.thread?.business.list?.find((l) => l.id === item.source);
    const label = listing?.title || (item.kind === "buyer" ? "找房需求" : "挂牌房源");
    const actions = pastMandate(item, broker, label).map((action) => button(view, action));
    view.rows.push({
      key: `service-${item.id}`,
      kind: "record",
      label: `${label} · 原委托`,
      caption: exclusiveCaption(e),
      actions,
    });
  }
}

export function renderBrokerHistoryAndMarket(view: Details) {
  const panel = panels.get(view);
  if (!panel?.data || panel.bot !== view.thread?.assistant.id) return;
  if (view.kind !== "broker" || view.thread.business.broker?.status !== "approved") return;
  previousService(view, panel.data.history);
  const market = panel.data.market || [];
  if (market.length) view.heading("同城卖家开放的房源");
  for (const [index, home] of market.entries())
    view.rows.push({
      key: "market-" + index,
      kind: "record",
      label: mandateSummary(home),
      badge: "仅供查看",
      caption: "卖家已开放同城查看，如需进一步服务请由卖家在房源页发起委托代卖。",
    });
}

export function renderMandates(view: Details, options?: { splitHistoryAndMarket?: boolean }) {
  const panel = panels.get(view);
  if (!panel?.data || panel.bot !== view.thread?.assistant.id) return;
  const { sources, work, requests } = panel.data;
  if (view.kind === "broker") {
    if (view.thread.business.broker?.status !== "approved") return;
    broker(view, work);
    if (!options?.splitHistoryAndMarket) renderBrokerHistoryAndMarket(view);
    return;
  }
  if (!["demand", "seller"].includes(view.kind)) return;
  for (const source of sources) principal(view, source);
  previousService(view, panel.data.history);
  if (view.kind !== "seller" || !requests.length) return;
  view.heading("同城找房需求");
  for (const request of requests) {
    const { preview, respond } = respondToMandate(request);
    view.rows.push({
      key: `request-${request.id}`,
      kind: "record",
      label: preview,
      badge: "经纪人代发",
      actions: [button(view, respond)],
    });
  }
}

export function hasMandateWork(view: Details): boolean {
  const panel = panels.get(view);
  return (
    !!(panel?.data?.work.length || panel?.data?.market?.length || panel?.data?.history?.length) &&
    panel.bot === view.thread?.assistant.id
  );
}

// A seller can reply with a listing outside the current search filters. Read
// the live relationship again for both opening the card and sending a question.
export async function findMandateListing(view: Details, key: string) {
  const thread = view.thread;
  const demand = thread?.business.demand;
  if (!demand || thread?.assistant.role !== "buyer" || !key.startsWith("published:")) return;
  const panel = await view.client.call<Panel>("mandates", {
    assistantId: thread.assistant.id,
    action: "list",
  });
  if (view.thread !== thread) return;
  return mandateListing(panel, demand, key);
}
