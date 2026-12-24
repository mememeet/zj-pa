import type { CatalogItem, Listing, Thread } from "@rakazo/contracts/soulmate-client";
import {
  buyerDemandFromFields,
  canonicalFromListing,
  detectPropertyGaps,
  formatPropertySections,
  projectPropertyByVisibility,
} from "@rakazo/contracts/soulmate-property";
import { confirmedSummary } from "./assistant-summary";
import { feePreview } from "./billing";
import type { CaseSnapshot } from "./detail-case";
import { renderAppointment } from "./detail-case";
import { fields, names } from "./detail-values";
import type { Details } from "./details";
import { intakeSummary } from "./intake";
import { buyerSummaryFields, hasContact } from "./intake-form";
import { getBuyerMandateSource, loadMandates } from "./mandates";
import { describeFit, photoLabel, propertyView, unitArea } from "./property-cards";
import { renderListingPhotos } from "./seller-home";

export const buyerNames: Record<string, string> = {
  ...names,
  commute: "交通要求",
  kind: "房源类型",
  workArea: "工作片区",
  commuteTime: "可接受通勤",
  family: "家庭居住需要",
  priority: "优先考虑",
  school: "学校",
};

export type BuyerCard = CatalogItem & { listing?: Listing };

export function listingCard(listing: Listing): BuyerCard {
  return {
    key: `published:${listing.id}`,
    title: listing.title,
    city: listing.city,
    district: listing.area,
    fit: listing.fit,
    listing,
  };
}

function metroDistance(value: unknown) {
  if (typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value)) value = Number(value);
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? `${value} 米`
    : "距离待核实";
}

function metroReference(item: BuyerCard, station?: string) {
  if (!item.listing)
    return [station, metroDistance(item.attributes?.metro_distance_m)].filter(Boolean).join(" · ");
  if (!item.listing.profile?.community?.surroundingsAndLocation?.transitMetro) return "距离待核实";
  const record = projectPropertyByVisibility(canonicalFromListing(item.listing), "public");
  const stops = record.community?.surroundingsAndLocation?.transitMetro;
  const meta = record.fieldMeta?.["community.surroundingsAndLocation.transitMetro"];
  if (!Array.isArray(stops) || !stops.length || (meta && meta.status !== "known"))
    return "距离待核实";
  return stops
    .map((stop) => {
      if (typeof stop === "string") return `${stop} · 距离待核实`;
      const status =
        stop.status === "planned" ? "规划中" : stop.status === "under_construction" ? "在建" : "";
      return [stop.name, status, metroDistance(stop.distanceMeters)].filter(Boolean).join(" · ");
    })
    .join("、");
}

export function buyerView(item: BuyerCard) {
  const property = propertyView(item);
  const info = { ...property, metro: metroReference(item, property.station) };
  const l = item.listing;
  if (!l) return info;
  return {
    ...info,
    kind: l.brokerPosted === true ? "经纪人代发" : "已审核挂牌",
    rooms: l.rooms || info.rooms,
    price: l.price_wan > 0 ? `${l.price_wan}万` : "价格待核实",
    caption: [l.city, l.area, l.rooms].filter(Boolean).join(" · "),
  };
}

export function propertyChoice(item: BuyerCard) {
  return {
    key: item.key,
    title: buyerView(item).title,
    kind: item.listing ? "published" : item.kind || "",
    revision: item.listing?.revision ?? item.source_as_of ?? "",
  };
}

function choose(panel: Details, key: string) {
  return async () => {
    await panel.navigate("selected", key);
    const item = panel.published ? listingCard(panel.published) : panel.detail;
    if (panel.kind === "selected" && item?.key === key)
      panel.chooseProperty?.(propertyChoice(item));
  };
}

function demandSummary(values: Record<string, string>, separator = " · ") {
  return Object.entries(buyerSummaryFields(values))
    .map(([key, value]) => `${buyerNames[key]}：${value}`)
    .join(separator);
}

export interface ShareDocument {
  title: string;
  subtitle: string;
  price: string;
  images: { url: string; original?: string; caption: string }[];
  units: string[];
  facts: { label: string; value: string }[];
  disclaimer: string;
  text: string;
}

export function shareDocument(panel: Details): ShareDocument | null {
  if (panel.kind === "listing" && panel.detail) {
    const item = panel.detail;
    const info = propertyView(item);
    const guide = item.guide;
    const images: { url: string; original?: string; caption: string }[] = [];
    const seen = new Set<string>();
    const album = item.media?.length
      ? item.media
      : [{ url: item.cover_url, kind: item.cover_kind }];
    for (const pic of album) {
      const url = pic.url;
      if (url && !seen.has(url) && images.length < 6) {
        seen.add(url);
        images.push({
          url,
          ...("original" in pic && pic.original ? { original: pic.original } : {}),
          caption: pic.caption || photoLabel(pic.kind),
        });
      }
    }
    const units = (guide?.units || []).map(
      (u) => `${u.code} · ${unitArea(u)}㎡ · ${u.rooms}房${u.halls}厅${u.baths}卫`,
    );
    const facts: { label: string; value: string }[] = [];
    const pushFact = (label: string, value?: string) => {
      const v = String(value || "").trim();
      if (v && !facts.some((f) => f.label === label)) facts.push({ label, value: v });
    };
    pushFact("区域", [item.city, item.district, info.address].filter(Boolean).join(" · "));
    pushFact("户型与面积", [info.area, info.rooms].filter(Boolean).join(" · "));
    pushFact("地铁参考", metroReference(item, info.station));
    if (guide?.facts) {
      for (const label of [
        "地址",
        "交通",
        "交付",
        "装修",
        "物业费",
        "物业公司",
        "车位",
        "容积率",
        "绿化",
        "开发商",
      ]) {
        pushFact(label, guide.facts[label]);
      }
    }
    const disclaimer = "来源参考资料，具体在售房源、价格及交付标准需进一步核实。不含私人对话。";
    const text = [
      info.title,
      info.price,
      [info.area, info.rooms].filter(Boolean).join(" · "),
      ...units.map((u) => `户型：${u}`),
      ...facts.map((f) => `${f.label}：${f.value}`),
      disclaimer,
    ]
      .filter(Boolean)
      .join("\n");
    return {
      title: info.title,
      subtitle: [info.kind, item.city, item.district].filter(Boolean).join(" · "),
      price: info.price,
      images,
      units,
      facts,
      disclaimer,
      text,
    };
  }
  if (panel.kind === "listing" && panel.published) {
    const l = panel.published;
    const facts = [
      { label: "区域", value: [l.city, l.area].filter(Boolean).join(" · ") },
      { label: "户型", value: l.rooms },
      { label: "房源情况", value: l.facts },
    ].filter((x) => x.value);
    const disclaimer = "仅分享已保存公开房源信息，不含私人对话。";
    const text = [
      l.title,
      `${l.price_wan}万元`,
      ...facts.map((f) => `${f.label}：${f.value}`),
      disclaimer,
    ].join("\n");
    return {
      title: l.title,
      subtitle: [l.city, l.area, l.rooms].filter(Boolean).join(" · "),
      price: l.price_wan > 0 ? `${l.price_wan}万` : "价格待核实",
      images: [],
      units: [],
      facts,
      disclaimer,
      text,
    };
  }
  const text = sharePreview(panel);
  if (!text) return null;
  const lines = text.split("\n").filter(Boolean);
  return {
    title: lines[0] || panel.title || "安家详情",
    subtitle: "",
    price: "",
    images: [],
    units: [],
    facts: lines.slice(1).map((line, i) => {
      const idx = line.indexOf("：");
      return idx > 0
        ? { label: line.slice(0, idx), value: line.slice(idx + 1) }
        : { label: `说明 ${i + 1}`, value: line };
    }),
    disclaimer:
      panel.kind === "demand"
        ? "仅分享已保存的公开条件，不含私人偏好和对话。"
        : "仅分享已保存的内容，不含私人对话。",
    text,
  };
}

export function sharePreview(panel: Details) {
  if (panel.kind !== "demand") return panel.shareText();
  const fields = panel.thread?.business.demand?.fields;
  const summary = fields && demandSummary(fields, "\n");
  return summary ? `找房条件\n${summary}` : "";
}

// The service sends the saved revision, not the local preview. Do not authorize a
// legacy revision containing private fields just because the preview omits them.
function canSendDemand(values: Record<string, string>) {
  const summary = buyerSummaryFields(values);
  return Object.entries(values).every(([key, value]) => !value || typeof summary[key] === "string");
}

function listingCase(thread: Thread, listing: Listing) {
  const demand = thread.business.demand;
  return (thread.journeys.cases as CaseSnapshot[]).find(
    (c) =>
      c.side === "buyer" && c.listing_id === listing.id && !!demand && c.demand_id === demand.id,
  );
}

function viewingAvailability(thread: Thread, listing?: Listing) {
  if (!listing) return "参考房源，时段待核实";
  const current = listingCase(thread, listing);
  if (
    thread.assistant.role !== "buyer" ||
    current?.data?.conversation_open !== true ||
    current.data.conditions_changed ||
    current.listing_revision !== listing.revision ||
    current.demand_revision !== thread.business.demand?.revision ||
    (listing.status && listing.status !== "published") ||
    (current.listing_status && current.listing_status !== "published") ||
    ["closed", "completed", "withdrawal_review", "dispute"].includes(current.status)
  )
    return "未公开，需卖家授权后确认";
  const record = projectPropertyByVisibility(canonicalFromListing(listing), "consult_authorized");
  const time = record.transaction?.transactionTermsAndShowing?.showingAvailability;
  const meta = record.fieldMeta?.["transaction.transactionTermsAndShowing.showingAvailability"];
  return time && !hasContact(time) && (!meta || meta.status === "known")
    ? `${time}（每次预约仍需双方确认）`
    : "时段待核实，可在共同会话中询问卖家";
}

function contact(panel: Details, thread: Thread, listing: Listing) {
  const demand = thread.business.demand;
  const current = listingCase(thread, listing);
  if (!current?.data?.conversation_open)
    panel.rows.push({
      kind: "checklist",
      key: "fee-preview",
      label: "咨询免费，正式开聊怎么收费？",
      body: feePreview(listing.price_wan),
    });
  if (current) {
    const changed =
      (current.listing_revision && current.listing_revision !== listing.revision) ||
      (current.demand_revision && current.demand_revision !== demand?.revision);
    if (changed) panel.text("挂牌或找房条件已变更，请先核对原对接事项。");
    else renderAppointment(panel, current);
    panel.link("查看对接与共同会话", "case", current.id);
    return;
  }
  if (!demand) {
    panel.text("保存找房条件后可向卖家发起咨询。");
    panel.link("先确认找房条件", "demand");
    return;
  }
  if (!canSendDemand(demand.fields)) {
    panel.text("已保存的条件中有私人信息。请核对并重新保存，再发起咨询。");
    panel.link("核对找房条件", "demand");
    return;
  }
  const summary = demandSummary(demand.fields);
  const revision = listing.revision;
  const demandRevision = demand.revision;
  const key = panel.button(
    "联系卖家",
    async (v) => {
      if (hasContact(v.question)) throw Error("请移除联系方式，在平台内咨询。");
      const latest = await panel.findListing(`published:${listing.id}`);
      if (!latest || latest.revision !== revision)
        throw Error("挂牌已更新或不可见，请重新查看房源。");
      const result = await panel.business(
        "journey",
        "open",
        {
          listing: listing.id,
          listing_revision: revision,
          demand: demand.id,
          demand_revision: demandRevision,
          data: { consult_consent: true, question: v.question },
        },
        "发起房源咨询",
      );
      if (!result?.id) throw Error("暂未取得对接结果，请重新查看事项进展。");
      await panel.navigate("case", result.id);
    },
    fields(["question"]),
    `我同意向「${listing.title}」的卖家发送本次问题和已保存的需求摘要（${summary}），不含私人偏好和对话。请勿填写联系方式。`,
  );
  const action = panel.actions.get(key)!;
  action.submitLabel = "发送咨询";
  action.formId = `contact:${listing.id}:${listing.revision}:${demand.id}:${demand.revision}`;
  panel.text("共同会话开通后，可提出看房时间。");
}

export function renderBuyer(panel: Details, t: Thread) {
  const d = t.business.demand;
  if (panel.kind === "demand") {
    const info = intakeSummary(t);
    if (!d) {
      if (confirmedSummary(t.assistant)) panel.facts(t.assistant.facts);
      else panel.text("告诉小安你想在哪儿买房。");
      if (panel.editIntake) panel.button("填写找房条件", async () => panel.editIntake?.());
      return;
    }
    panel.heading(info.change ? "已保存的修改 · 仅自己可见" : "已保存的找房条件");
    if (info.change) panel.text("已共享的仍是旧版。撤回后可按新条件重新共享。");
    panel.facts(info.change || d.fields);
    const personal = t.assistant.buyer_private;
    if (personal?.id === d.id && Object.values(personal.fields).some(Boolean)) {
      panel.heading("私人偏好 · 仅自己可见");
      panel.facts(personal.fields);
    }
    if (panel.editIntake) panel.button("编辑条件", async () => panel.editIntake?.());
    else if (!d.handoff) {
      panel.button(
        "编辑条件",
        async (v) => {
          if (Object.values(v).some(hasContact)) throw Error("请移除联系方式再保存。");
          await panel.business(
            "business",
            "save",
            { demand: d.id, revision: d.revision, fields: v },
            "更新找房条件",
          );
          panel.filters = null;
        },
        fields(["city", "area", "rooms", "size", "budget", "commute", "kind"], info.fields).map(
          (f) => ({
            ...f,
            label: buyerNames[f.key],
            required: f.key === "city",
            ...(f.key === "kind"
              ? { options: ["不限", "新房", "二手房"].map((value) => ({ value, label: value })) }
              : {}),
          }),
        ),
      );
    }
    const source = getBuyerMandateSource(panel);
    const shared = !!d.handoff;
    const hasRec = !!source?.recommendationVersion;
    const recEnabled = hasRec ? !!source.recommendations : false;
    const allEnabled = shared && (!hasRec || recEnabled);
    const anyEnabled = shared || recEnabled;
    const targetCity = d.handoff?.city || d.fields.city || info.fields.city || "";
    const summaryText = demandSummary(d.fields);
    const registerStop = () => {
      const stopKey = panel.command(
        "停止共享与推荐",
        async () => {
          const latest = getBuyerMandateSource(panel);
          if (latest?.recommendationVersion && latest.recommendations) {
            await panel.client.call("mandates", {
              assistantId: t.assistant.id,
              action: "recommendations",
              agreed: true,
              source: d.id,
              revision: d.revision,
              recommendationVersion: latest.recommendationVersion,
              enabled: false,
            });
          }
          if (d.handoff) {
            await panel.business(
              "business",
              "withdraw",
              { demand: d.id, revision: d.revision, handoff: d.handoff.id },
              "撤回共享",
            );
          }
          await loadMandates(panel);
        },
        [],
        "确认停止向同城经纪人共享此版需求并关闭经纪人推荐。",
      );
      const stopAction = panel.actions.get(stopKey)!;
      stopAction.inline = true;
      stopAction.destructive = true;
      return stopKey;
    };
    if (!shared && !canSendDemand(d.fields)) {
      panel.rows.push({
        key: "broker-share-inline",
        kind: "brokerShare",
        label: "同城经纪人共享与推荐",
        caption: "暂不可开启",
        body: "此版含无法共享的内容。请先编辑并保存条件，再开启共享并接收经纪推荐。",
        selected: false,
        actions: [],
      });
    } else if (!allEnabled) {
      const consentText = `我同意向${targetCity || "所选城市"}审核通过的经纪人共享上述已保存条件摘要，并接收同城经纪推荐（不含私人偏好和对话）。`;
      const enableKey = panel.command(
        "开启共享并接收推荐",
        async () => {
          const city = d.handoff?.city || d.fields.city || info.fields.city || "";
          if (!city) throw Error("请先在找房条件中填写城市。");
          if (!d.handoff) {
            await panel.business(
              "business",
              "confirm",
              {
                demand: d.id,
                revision: d.revision,
                city,
                audience: "approved_city_brokers",
              },
              "共享当前版本需求摘要",
            );
          }
          const latest = getBuyerMandateSource(panel);
          if (latest?.recommendationVersion && !latest.recommendations) {
            await panel.client.call("mandates", {
              assistantId: t.assistant.id,
              action: "recommendations",
              agreed: true,
              source: d.id,
              revision: d.revision,
              recommendationVersion: latest.recommendationVersion,
              enabled: true,
            });
          }
          await loadMandates(panel);
        },
        [],
        consentText,
      );
      const enableAction = panel.actions.get(enableKey)!;
      enableAction.inline = true;
      const rowActions: NonNullable<import("./details").Row["actions"]> = [
        {
          key: enableKey,
          label: anyEnabled ? "同步开启共享与推荐" : "开启共享并接收推荐",
        },
      ];
      if (anyEnabled) {
        rowActions.push({ key: registerStop(), label: "停止共享与推荐", destructive: true });
      }
      panel.rows.push({
        key: "broker-share-inline",
        kind: "brokerShare",
        label: "同城经纪人共享与推荐",
        caption: shared
          ? "已共享需求 · 尚未开启经纪推荐"
          : recEnabled
            ? "已开启推荐 · 需求尚未共享"
            : "",
        body: summaryText ? `共享摘要：${summaryText}` : "",
        value: consentText,
        selected: false,
        actionKey: enableKey,
        actions: rowActions,
      });
    } else {
      const stopKey = registerStop();
      panel.rows.push({
        key: "broker-share-inline",
        kind: "brokerShare",
        label: "同城经纪人共享与推荐",
        caption: targetCity
          ? `已向${targetCity}审核通过的经纪人共享并接收推荐`
          : "已开启共享与接收推荐",
        body: summaryText ? `共享摘要：${summaryText}` : "",
        selected: true,
        actions: [{ key: stopKey, label: "停止共享与推荐", destructive: true }],
      });
    }
    for (const offer of d.offers || [])
      panel.action(
        `选择 ${offer.name} 跟进`,
        async () => {
          await panel.business(
            "business",
            "accept",
            {
              demand: d.id,
              revision: d.revision,
              handoff: d.handoff?.id,
              broker: offer.id,
            },
            "确认经纪人跟进",
          );
        },
        [],
        "我确认由这位经纪人跟进当前找房需求。",
      );
    panel.showMandates?.();
    return;
  }
  if (panel.kind === "properties") {
    if (d) panel.link("查看或修改购房需求", "demand");
    if (panel.filters && panel.total) panel.text(`基础匹配 · ${panel.total} 条`);
    panel.text(panel.notice);
    for (const item of panel.candidates()) {
      if (item.listing && item.listing === panel.listings[0]) panel.heading("已审核挂牌");
      if (item === panel.similar[0]) panel.heading("相近推荐");
      if (item === panel.pending[0]) panel.heading("条件待核实");
      const view = buyerView(item);
      const open = panel.command(item.title || item.name || "房源详情", () =>
        panel.navigate("listing", item.key),
      );
      const select = panel.command(
        panel.selection.has(item.key) ? "移出对比" : "加入对比",
        async () => {
          if (panel.selection.has(item.key)) panel.selection.delete(item.key);
          else {
            if (panel.selection.size >= 4) throw Error("最多对比4套房源。");
            panel.selection.add(item.key);
          }
        },
      );
      panel.rows.push({
        key: `property-${item.key}`,
        kind: "property",
        propertyKey: item.key,
        label: item.title || item.name || "房源详情",
        caption: [view.kind, view.caption, `地铁参考 · ${view.metro}`].filter(Boolean).join(" · "),
        value: view.note || view.basis,
        price: view.price,
        image: item.cover_url,
        actionKey: open,
        selectionKey: select,
        selected: panel.selection.has(item.key),
      });
    }
    if (
      panel.filters &&
      !panel.catalog.length &&
      !panel.pending.length &&
      !panel.similar.length &&
      !panel.listings.length
    ) {
      panel.text("当前严苛条件下没有完全匹配的房源，建议适当放宽预算或片区后再看。");
      if (panel.filters.district && panel.filters.city) {
        panel.button(
          `放宽片区，查看${panel.filters.city}全城房源`,
          async () =>
            panel.search({
              ...panel.filters,
              city: panel.filters?.city || "",
              district: "",
              query: "",
              overrideLocation: "1",
            }),
          [],
          undefined,
          undefined,
          "outline",
        );
      }
    }
    if (panel.catalog.length < panel.total)
      panel.button(
        "加载更多房源",
        async () => panel.search(panel.filters || { city: t.assistant.facts.city || "" }, true),
        [],
        undefined,
        undefined,
        "outline",
      );
    return;
  }
  if (panel.kind === "selected") {
    const item = panel.published ? listingCard(panel.published) : panel.detail;
    if (!item) {
      panel.text("房源已更新或暂不可见，请返回重新选择。");
      return;
    }
    const info = buyerView(item);
    panel.rows.push({
      kind: "summary",
      key: "selected",
      label: info.title,
      caption: info.kind,
      value: [info.caption, info.price].filter(Boolean).join(" · "),
    });
    panel.row("fact", "地铁参考", info.metro);
    panel.row("fact", "可看时间", viewingAvailability(t, panel.published));
    if (panel.viewing?.key === item.key) panel.row("fact", "我的看房意向", panel.viewing.text);
    if (panel.published) contact(panel, t, panel.published);
    else {
      panel.text(
        "点击下方按钮提交咨询意向，系统会立即通知项目售楼部与平台运营为你核实房源在售情况并对接看房。",
      );
      panel.sticky(
        "预约咨询 · 通知售楼部与运营",
        async (values) => {
          await panel.client.call("submitPropertyInquiry", {
            assistantId: t.assistant.id,
            itemKey: item.key,
            title: info.title,
            city: item.city || "",
            district: item.district || "",
            price: info.price,
            phone: values.phone || "",
            visitTime: values.visitTime || "",
            note: values.inquiryNote || "",
            agreed: true,
          });
        },
        [
          {
            key: "visitTime",
            label: "方便看房或沟通时间",
            value: "本周末方便",
            options: [
              { value: "尽快联系我", label: "尽快联系我" },
              { value: "工作日白天", label: "工作日白天" },
              { value: "工作日晚上", label: "工作日晚上" },
              { value: "本周末方便", label: "本周末方便" },
              { value: "先线上核实房源与价格", label: "先线上核实房源与价格" },
            ],
          },
          {
            key: "phone",
            label: "联系电话（选填，便于售楼部/运营回访）",
            type: "phone",
            required: false,
          },
          {
            key: "inquiryNote",
            label: "想咨询的具体问题（选填）",
            type: "textarea",
            required: false,
            value:
              panel.viewing?.key === item.key
                ? panel.viewing.text
                : `想了解 ${info.title} 目前在售房源、实付总价及看房安排。`,
          },
        ],
        `我确认提交对「${info.title}」的咨询意向，并同意通知项目售楼部与平台运营跟进。`,
        "calendar-days",
      );
      panel.link("核实在售情况", "verify", item.key);
    }
    panel.link("查看房源详情", "listing", item.key);
    panel.link("房贷试算", "mortgage", item.key);
    return;
  }
  if (panel.kind === "mortgage") {
    if (panel.detail || panel.published) {
      const label = panel.published ? "联系与约看" : "查看已选房源";
      if (panel.viewing?.key === panel.id) panel.link(label, "selected", panel.id);
      else panel.action("选定这套", choose(panel, panel.id));
    }
    return;
  }
  if (panel.kind === "verify") {
    const item = panel.detail;
    if (!item) return panel.text("房源资料已更新，请返回重新选择。");
    panel.heading(propertyView(item).title);
    panel.text(item.availability || item.guide?.facts.供应 || "在售情况待核实。");
    if (item.source_as_of) panel.text(`资料更新于 ${String(item.source_as_of).slice(0, 10)}`);
    if (item.source?.url && /^https:\/\//.test(item.source.url))
      panel.rows.push({
        key: "source-link",
        kind: "action",
        label: "查看原始来源",
        icon: "external-link",
      });
    panel.text("可从找房条件中选择是否向同城已审核经纪人共享需求。");
    panel.link("查看找房条件与授权", "demand");
    return;
  }
  if (panel.kind === "listing") {
    const published = panel.published;
    if (published) {
      panel.title = published.title;
      const { tier, note, basis } = describeFit(published.fit);
      if (tier) panel.text([tier, basis, note].filter(Boolean).join(" · "));
      panel.text(
        [
          published.brokerPosted === true && "经纪人代发",
          published.city,
          published.area,
          published.rooms,
        ]
          .filter(Boolean)
          .join(" · "),
      );
      panel.row("price", String(published.price_wan), "万元");
      panel.text(published.facts);
      panel.row("fact", "地铁参考", metroReference(listingCard(published)));
      panel.row("fact", "可看时间", viewingAvailability(t, published));
      const canonical = canonicalFromListing(published);
      for (const section of formatPropertySections(canonical, "public")) {
        panel.heading(section.title);
        for (const item of section.rows)
          panel.row(
            "fact",
            item.label,
            item.source ? `${item.value}（${item.source}）` : item.value,
          );
      }
      const demand = t.business.demand;
      if (demand) {
        const gaps = detectPropertyGaps(buyerDemandFromFields(demand.fields), canonical).slice(
          0,
          4,
        );
        if (gaps.length)
          panel.rows.push({
            kind: "checklist",
            key: `published-gaps-${published.id}`,
            label: "待向卖家核实",
            body: gaps.map((g) => g.suggestedQuestion).join("\n\n"),
          });
      }
      renderListingPhotos(panel, published);
      panel.link("房贷试算", "mortgage", panel.id);
      panel.sticky("选定这套", choose(panel, panel.id));
    } else if (panel.detail) {
      const item = panel.detail;
      const info = propertyView(item);
      panel.title = info.title;
      const previous = [
        ...panel.catalog,
        ...panel.pending,
        ...panel.similar,
        ...(t.propertyCards?.items || []),
      ].find((x) => x.key === panel.id);
      const { tier, note, basis } = describeFit(previous?.fit);
      panel.text([info.kind, item.city, info.address].filter(Boolean).join(" · "));
      panel.row("price", info.price);
      panel.text(`${info.area} · ${info.rooms}`);
      panel.sticky("选定这套", choose(panel, item.key));
      if (tier && (basis || note) && !item.availability && !item.guide?.facts.供应)
        panel.rows.push({
          key: "reasons",
          kind: "summary",
          label: tier,
          value: [basis, note].filter(Boolean).join("。"),
        });
      panel.rows.push({
        kind: info.marker ? "map" : "transit",
        key: "location",
        label: info.title,
        marker: info.marker ? { ...info.marker, title: info.title, id: 1 } : undefined,
      });
      const guide = item.guide;
      if (guide) {
        if (guide.facts.供应) panel.text(guide.facts.供应);
        if (!guide.units.length && guide.facts.户型)
          panel.row("fact", "户型参考", guide.facts.户型);
        if (guide.units.length) {
          panel.rows.push({
            key: "plans",
            kind: "checklist",
            label: "户型资料 · " + guide.units.length + " 种",
            body:
              guide.units
                .map(
                  (u) =>
                    u.code +
                    "　" +
                    unitArea(u) +
                    "㎡　" +
                    u.rooms +
                    "房" +
                    u.halls +
                    "厅" +
                    u.baths +
                    "卫",
                )
                .join("\n") + (guide.facts.面积差异 ? "\n" + guide.facts.面积差异 : ""),
          });
        }
        for (const label of [
          "地址",
          "交通",
          "交付",
          "装修",
          "物业费",
          "物业公司",
          "车位",
          "楼栋",
          "容积率",
          "绿化",
          "开发商",
        ]) {
          if (guide.facts[label]) panel.row("fact", label, guide.facts[label]);
        }
        panel.text("来源 · " + guide.citation);
      }
      panel.row("fact", "地铁参考", metroReference(item, info.station));
      panel.row("fact", "可看时间", viewingAvailability(t));
      const labels: Record<string, string> = {
        decoration: "装修",
        delivery: "交付资料",
        orientation: "朝向",
        floor_description: "楼层",
        layout: "户型说明",
        物业费: "物业费",
        物业公司: "物业公司",
        交房时间: "交付资料",
        容积率: "容积率",
        绿化率: "绿化率",
      };
      for (const [key, label] of Object.entries(labels)) {
        if (guide?.facts[label] || (key === "delivery" && guide?.facts.交付)) continue;
        const value = item.attributes?.[key];
        if (typeof value === "string" && value.trim() && value.length < 90)
          panel.row("fact", label, value);
      }
      panel.text("参考资料，实际在售、对应户型价格及交付情况需核实。");
      const album = item.media?.length
        ? item.media
        : [{ url: item.cover_url, kind: item.cover_kind }];
      const first = panel.rows.findIndex((x) => x.kind === "price");
      const albumStart = panel.rows.length;
      for (const image of album)
        if (image.url)
          panel.rows.push({
            key: `image-${panel.rows.length}`,
            kind: "image",
            label: image.caption || photoLabel(image.kind),
            group: photoLabel(image.kind),
            body: image.note,
            image: image.url,
            original: image.original,
          });
      if (panel.rows.length > albumStart)
        panel.rows.splice(Math.max(0, first), 0, ...panel.rows.splice(albumStart));
      else if (!guide?.link) panel.text("暂无可展示的对应图片。");
      if (item.source_as_of) panel.text(`来源更新：${String(item.source_as_of).slice(0, 10)}`);
      panel.link("房贷试算", "mortgage", item.key);
      if (item.source?.url && /^https:\/\//.test(item.source.url))
        panel.rows.push({
          key: "source-link",
          kind: "action",
          label: "查看原始来源",
          icon: "external-link",
          value: item.source.url,
        });
    } else panel.text("房源暂时无法访问。");
    return;
  }
  if (panel.kind === "compare") {
    const compare = panel.compared();
    if (!compare.length) panel.text("本次房源资料已更新，请返回重新查询。");
    for (const item of compare) {
      const info = buyerView(item);
      panel.rows.push({
        key: item.key,
        kind: "property",
        label: info.title,
        image: info.image,
        actionKey: panel.command("查看详情", () => panel.navigate("listing", item.key)),
        selectionKey: panel.command("选定这套", choose(panel, item.key)),
      });
    }
  }
}
