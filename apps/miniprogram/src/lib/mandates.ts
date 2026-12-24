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

function button(view: Details, item: MandateCommand): Button {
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
  action.submitLabel =
    item.action === "accept"
      ? "确认接单"
      : item.action === "grant"
        ? "确认委托"
        : item.action === "recommendations"
          ? "确认设置"
          : `确认${item.label}`;
  return { key, label: item.label, destructive: item.destructive };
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
  const actions = commands.map((action) => button(view, action));
  if (row) {
    // The thread snapshot can predate a post or revoke on this sheet.
    row.caption = [row.caption?.replace(/ · 经纪人代发$/, ""), caption].filter(Boolean).join(" · ");
    row.actions = [...actions, ...(row.actions || [])];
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
    const heading = `${item.kind === "buyer" ? "代买" : "代卖"} · 客户 ${item.client}`;
    if (group !== heading) {
      group = heading;
      view.heading(heading);
    }
    const { preview, actions: commands } = brokerMandate(item);
    const actions = commands.map((action) => button(view, action));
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
  for (const item of history || []) {
    const e = item.exclusive;
    const broker = view.kind === "broker";
    const demand = view.thread?.business.demand;
    const listing = view.thread?.business.list?.find((l) => l.id === item.source);
    if (!broker && !(view.kind === "demand" ? demand?.id === item.source : listing)) continue;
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

export function renderMandates(view: Details) {
  const panel = panels.get(view);
  if (!panel?.data || panel.bot !== view.thread?.assistant.id) return;
  const { sources, work, requests } = panel.data;
  if (view.kind === "broker") {
    if (view.thread.business.broker?.status !== "approved") return;
    broker(view, work);
    previousService(view, panel.data.history);
    const market = panel.data.market || [];
    if (market.length) view.heading("同城卖家开放的房源");
    for (const [index, home] of market.entries())
      view.rows.push({
        key: "market-" + index,
        kind: "record",
        label: mandateSummary(home),
        badge: "仅供查看",
        caption:
          "卖家已开放同城查看，是否接收推荐由卖家另行选择。可推荐的组合见经纪服务对话中的匹配建议。",
      });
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
