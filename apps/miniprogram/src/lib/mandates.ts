import type { CaseSnapshot } from "./detail-case";
import type { Details, Field, Row } from "./details";

type Summary = Record<string, string | number>;
type Reference = { source: string; revision: number };
type Item = Reference & { kind: "buyer" | "seller"; summary: Summary };
type Assignment = {
  id: string;
  scope: "prepare" | "post";
  status: "granted" | "prepared" | "posted";
  focus?: string;
};
type Source = Item & {
  consentVersion: number;
  brokers: { id: string; name: string; organization?: string }[];
  inactiveId?: string;
  assignment?: Assignment & { name: string };
  responses: (Reference & { summary: Summary; brokerPosted?: boolean })[];
};
type Panel = {
  market?: Summary[];
  sources: Source[];
  work: (Item & Assignment & { client: number })[];
  requests: {
    id: string;
    revision: number;
    summary: Summary;
    focus: string;
    choices: (Reference & { title: string })[];
  }[];
};
type Button = NonNullable<Row["actions"]>[number];
const panels = new WeakMap<Details, { bot: string; data?: Panel }>();

export async function loadMandates(view: Details) {
  panels.delete(view);
  const thread = view.thread;
  if (!thread) return;
  const { role, id } = thread.assistant;
  if (
    !(role === "buyer" && view.kind === "demand" && thread.business.demand) &&
    !(
      role === "seller" &&
      view.kind === "seller" &&
      thread.business.list?.some((l) => l.status === "published")
    ) &&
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

const names: Record<string, string> = {
  city: "城市",
  area: "区域",
  rooms: "户型",
  budget: "预算",
  size: "面积",
  price: "挂牌价",
  title: "房源",
};
function summary(data: Summary, focus?: string) {
  const keys = Object.keys(names).filter((k) => data[k] !== undefined);
  if (focus && keys.includes(focus)) keys.unshift(...keys.splice(keys.indexOf(focus), 1));
  return keys.map((k) => (k === "price" ? `${data[k]} 万元` : String(data[k]))).join(" · ");
}
function audience(kind: Item["kind"]) {
  return kind === "buyer" ? "同城有在售房源的卖家" : "查看此挂牌的买家";
}
function status(item: Assignment) {
  if (item.status === "posted") return "经纪人代发";
  if (item.status === "prepared") return item.scope === "prepare" ? "待委托人确认" : "待经纪人代发";
  return item.scope === "prepare" ? "仅代拟" : "可代发";
}
function command(
  view: Details,
  label: string,
  consent: string,
  action: string,
  base: Record<string, unknown>,
  fields: Field[] = [],
  select?: (values: Record<string, string>) => Record<string, unknown>,
): Button {
  const assistantId = view.thread!.assistant.id;
  const key = view.command(
    label,
    async (values) => {
      if (view.thread?.assistant.id !== assistantId) throw Error("当前知己已切换，请重新打开。");
      await view.client.call("mandates", {
        assistantId,
        action,
        agreed: true,
        ...base,
        ...select?.(values),
      });
      await loadMandates(view);
    },
    fields,
    consent,
  );
  view.actions.get(key)!.formId = [
    "mandates",
    action,
    base.id || base.source,
    base.revision,
    base.consentVersion,
  ].join(":");
  return { key, label };
}

function principal(view: Details, s: Source) {
  const seller = s.kind === "seller";
  const row = seller ? view.rows.find((r) => r.key === `listing-${s.source}`) : undefined;
  const demand = view.thread!.business.demand;
  if (seller) {
    if (
      !row ||
      !s.consentVersion ||
      !view.thread!.business.list?.some(
        (l) => l.id === s.source && l.status === "published" && l.revision === s.revision,
      )
    )
      return;
  } else if (demand?.id !== s.source || demand.revision !== s.revision) return;
  const a = s.assignment;
  const preview = summary(s.summary, a?.focus);
  const actions: Button[] = [];
  if (a) {
    const ref = { id: a.id, revision: s.revision };
    if (a.status === "prepared" && a.scope === "prepare")
      actions.push(
        command(
          view,
          "确认代发",
          `我同意将${a.name}整理的摘要（${preview}）展示给${audience(s.kind)}，标注“经纪人代发”。`,
          "confirm",
          ref,
        ),
      );
    actions.push({
      ...command(
        view,
        "撤回委托",
        `我确认撤回对${a.name}的委托（${preview}），停止代发。已有咨询另行处理。`,
        "revoke",
        ref,
      ),
      destructive: true,
    });
  } else if (s.inactiveId) {
    actions.push({
      ...command(view, "撤回委托", `我确认撤回当前暂停的委托（${preview}）。`, "revoke", {
        id: s.inactiveId,
        revision: s.revision,
      }),
      destructive: true,
    });
  } else if (s.brokers.length) {
    actions.push(
      command(
        view,
        seller ? "委托代卖" : "委托代买",
        `我同意向所选经纪人提供本版摘要（${preview}）。代发后仅向${audience(s.kind)}展示，标注“经纪人代发”。咨询和预约另行确认。`,
        "grant",
        { source: s.source, revision: s.revision, consentVersion: s.consentVersion },
        [
          {
            key: "broker",
            label: "同城经纪人",
            required: true,
            options: s.brokers.map((b) => ({
              value: b.id,
              label: [b.name, b.organization].filter(Boolean).join(" · "),
            })),
          },
          {
            key: "scope",
            label: "委托范围",
            required: true,
            options: [
              { value: "prepare", label: "仅代拟，由我确认发布" },
              { value: "post", label: "允许经纪人直接代发本版摘要" },
            ],
          },
        ],
        (v) => {
          if (!s.brokers.some((b) => b.id === v.broker)) throw Error("请重新选择经纪人。");
          return { broker: v.broker, scope: v.scope };
        },
      ),
    );
  }
  const caption = a ? [a.name, status(a)].join(" · ") : s.inactiveId ? "委托已暂停" : "";
  if (row) {
    // The thread snapshot can predate a post or revoke on this sheet.
    row.caption = [row.caption?.replace(/ · 经纪人代发$/, ""), caption].filter(Boolean).join(" · ");
    row.actions = [...actions, ...(row.actions || [])];
  } else {
    view.rows.push({
      kind: "record",
      key: `mandate-${s.source}`,
      label: "定向委托",
      caption,
      body:
        a?.status === "prepared"
          ? preview
          : !a && !actions.length
            ? "暂无已审核的同城经纪人。"
            : undefined,
      actions,
    });
    for (const response of s.responses) {
      const label = "查看房源";
      const key = view.command(label, () =>
        view.navigate("listing", `published:${response.source}`),
      );
      view.rows.push({
        kind: "record",
        key: `response-${response.source}`,
        label: "卖家回应",
        body: summary(response.summary),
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
    const ref = { id: item.id, revision: item.revision };
    const preview = summary(item.summary, item.focus);
    const actions: Button[] = [];
    if (item.status === "granted") {
      actions.push(
        command(
          view,
          "整理代发摘要",
          `我确认按委托内容整理（${preview}）。${item.scope === "prepare" ? "提交给委托人确认。" : "整理后另行发布。"}`,
          "prepare",
          ref,
          [
            {
              key: "focus",
              label: "首要展示内容",
              required: true,
              options: ["city", "area", "rooms", "price", "budget"]
                .filter((k) => item.summary[k] !== undefined)
                .map((k) => ({ value: k, label: `${names[k]} · ${item.summary[k]}` })),
            },
          ],
          (v) => ({ focus: v.focus }),
        ),
      );
    } else if (item.status === "prepared" && item.scope === "post") {
      actions.push(
        command(
          view,
          "确认代发",
          `我确认向${audience(item.kind)}发布本版摘要（${preview}），标注“经纪人代发”。`,
          "post",
          ref,
        ),
      );
    }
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
      badge: status(item),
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
    const market = panel.data.market || [];
    if (market.length) view.heading("同城卖家开放的房源");
    for (const [index, home] of market.entries())
      view.rows.push({
        key: "market-" + index,
        kind: "record",
        label: summary(home),
        badge: "仅供查看",
      });
    return;
  }
  if (!["demand", "seller"].includes(view.kind)) return;
  for (const source of sources) principal(view, source);
  if (view.kind !== "seller" || !requests.length) return;
  view.heading("同城找房需求");
  for (const request of requests) {
    const preview = summary(request.summary, request.focus);
    const respond = command(
      view,
      "回应需求",
      `我同意向这位买家发送所选在售房源的公开摘要（需求为${preview}）。`,
      "respond",
      { id: request.id, revision: request.revision },
      [
        {
          key: "listing",
          label: "我的在售房源",
          required: true,
          options: request.choices.map((l) => ({ value: l.source, label: l.title })),
        },
      ],
      (v) => {
        const listing = request.choices.find((l) => l.source === v.listing);
        if (!listing) throw Error("请重新选择房源。");
        return { listing: listing.source, listingRevision: listing.revision };
      },
    );
    view.rows.push({
      key: `request-${request.id}`,
      kind: "record",
      label: preview,
      badge: "经纪人代发",
      actions: [respond],
    });
  }
}

export function hasMandateWork(view: Details): boolean {
  const panel = panels.get(view);
  return (
    !!(panel?.data?.work.length || panel?.data?.market?.length) &&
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
  const response = panel?.sources
    ?.find((s) => s.source === demand.id && s.revision === demand.revision)
    ?.responses.find((r) => `published:${r.source}` === key);
  if (!response) return;
  const { title, city, area, rooms, price } = response.summary;
  return {
    id: response.source,
    revision: response.revision,
    status: "published",
    title: String(title),
    city: String(city),
    area: String(area),
    rooms: String(rooms),
    price_wan: Number(price),
    facts: "",
    brokerPosted: response.brokerPosted === true,
  };
}
