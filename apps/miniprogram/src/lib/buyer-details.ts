import type { CatalogItem, Listing, Thread } from "@rakazo/contracts/soulmate-client";
import {
  buyerDemandFromFields,
  canonicalFromListing,
  detectPropertyGaps,
  formatPropertySections,
} from "@rakazo/contracts/soulmate-property";
import { confirmedSummary } from "./assistant-summary";
import type { CaseSnapshot } from "./detail-case";
import { renderAppointment } from "./detail-case";
import { fields, names } from "./detail-values";
import type { Details } from "./details";
import { intakeSummary } from "./intake";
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

export function buyerView(item: BuyerCard) {
  const info = propertyView(item);
  const l = item.listing;
  if (!l) return info;
  return {
    ...info,
    kind: "已审核挂牌",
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

function demandSummary(values: Record<string, string>) {
  return Object.entries(values)
    .filter(([, value]) => value)
    .map(([key, value]) => `${buyerNames[key] || "条件"}：${value}`)
    .join(" · ");
}

function contact(panel: Details, thread: Thread, listing: Listing) {
  const demand = thread.business.demand;
  const current = (thread.journeys.cases as CaseSnapshot[]).find(
    (c) =>
      c.side === "buyer" && c.listing_id === listing.id && !!demand && c.demand_id === demand.id,
  );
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
  const summary = demandSummary(demand.fields);
  const revision = listing.revision;
  const demandRevision = demand.revision;
  const key = panel.button(
    "联系卖家",
    async (v) => {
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
    `我同意向「${listing.title}」的卖家发送本次问题和已保存的需求摘要（${summary}），不含私人对话。`,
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
    if (info.change) panel.text("新条件仅自己可见。撤回共享后可按新条件重新共享。");
    panel.facts(info.change || d.fields);
    const personal = t.assistant.buyer_private;
    if (personal?.id === d.id && Object.values(personal.fields).some(Boolean)) {
      panel.heading("仅自己可见");
      panel.facts(personal.fields);
    }
    if (panel.editIntake) panel.button("编辑条件", async () => panel.editIntake?.());
    if (d.handoff) {
      panel.action(
        "撤回共享",
        async () => {
          await panel.business(
            "business",
            "withdraw",
            { demand: d.id, revision: d.revision, handoff: d.handoff?.id },
            "撤回共享",
          );
        },
        [],
        "确认停止共享这份需求。",
      );
    } else if (!panel.editIntake) {
      panel.button(
        "编辑条件",
        async (v) => {
          await panel.business(
            "business",
            "save",
            { demand: d.id, revision: d.revision, fields: v },
            "更新找房条件",
          );
          panel.filters = null;
        },
        fields(
          ["city", "area", "rooms", "size", "budget", "commute", "preferences"],
          info.fields,
        ).map((f) => ({ ...f, required: f.key === "city" })),
      );
    }
    if (!d.handoff)
      panel.action(
        "共享找房需求",
        async (v) => {
          await panel.business(
            "business",
            "confirm",
            {
              demand: d.id,
              revision: d.revision,
              city: v.city,
              audience: "approved_city_brokers",
            },
            "共享当前版本需求摘要",
          );
        },
        fields(["city"], info.fields),
        `我同意向所选城市审核通过的经纪人共享这份条件摘要（${demandSummary(d.fields)}），不含私人对话。`,
      );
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
        caption: [view.kind, view.caption, view.station].filter(Boolean).join(" · "),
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
          async () => panel.search({ city: panel.filters?.city || "", district: "", query: "" }),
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
    panel.link("房贷试算", "mortgage", item.key);
    if (panel.viewing?.key === item.key) panel.row("fact", "我的看房意向", panel.viewing.text);
    if (panel.published) contact(panel, t, panel.published);
    else {
      panel.text("仅有参考资料，暂无可直接联系的卖家或经纪人。");
      panel.link("核实在售情况", "verify", item.key);
    }
    panel.link("查看房源详情", "listing", item.key);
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
      panel.text([published.city, published.area, published.rooms].filter(Boolean).join(" · "));
      panel.row("price", String(published.price_wan), "万元");
      panel.text(published.facts);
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
      panel.button("选定这套", choose(panel, panel.id));
      panel.link("房贷试算", "mortgage", panel.id);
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
      panel.button("选定这套", choose(panel, item.key));
      panel.link("房贷试算", "mortgage", item.key);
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
        if (guide.link && /^https:\/\//.test(guide.link))
          panel.rows.push({
            key: "guide-link",
            kind: "action",
            label: "查看户型图来源",
            icon: "external-link",
          });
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
      if (!guide?.facts.交通 && info.station) panel.row("fact", "交通参考", info.station);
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
