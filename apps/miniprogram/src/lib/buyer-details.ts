import type { CatalogItem, Thread } from "@rakazo/contracts/soulmate-client";
import { confirmedSummary } from "./assistant-summary";
import { fields } from "./detail-values";
import type { Details } from "./details";
import { intakeSummary } from "./intake";
import { describeFit, photoLabel, propertyView, unitArea } from "./property-cards";

export function renderBuyer(panel: Details, t: Thread) {
  const d = t.business.demand;
  if (panel.kind === "demand") {
    const info = intakeSummary(t);
    if (!d) {
      if (confirmedSummary(t.assistant)) panel.facts(t.assistant.facts);
      else panel.text("告诉小安你想在哪儿买房。");
      return;
    }
    if (info.change) panel.text("新条件仅自己可见。撤回共享后可按新条件重新共享。");
    panel.facts(info.change || d.fields);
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
    } else {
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
    if (d) {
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
          "我同意向审核通过的本城经纪人共享这份条件摘要，不含私人对话。",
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
    }
    return;
  }
  if (panel.kind === "properties") {
    if (d) panel.link("查看或修改购房需求", "demand");
    if (panel.filters && panel.total) panel.text(`基础匹配 · ${panel.total} 条`);
    panel.text(panel.notice);
    for (const item of [...panel.catalog, ...panel.pending, ...panel.similar]) {
      if (item === panel.similar[0]) panel.heading("相近推荐");
      if (item === panel.pending[0]) panel.heading("条件待核实");
      const view = propertyView(item);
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
    )
      panel.text("当前没有符合这些条件的参考资料，可以调整条件继续找。");
    if (panel.catalog.length < panel.total)
      panel.button(
        "加载更多房源",
        async () => panel.search(panel.filters || { city: t.assistant.facts.city || "" }, true),
        [],
        undefined,
        undefined,
        "outline",
      );
    if (panel.listings.length) panel.heading("已审核挂牌");
    for (const listing of panel.listings) {
      const { tier, note, basis } = describeFit(listing.fit);
      panel.link(
        [listing.title, listing.price_wan + " 万元", tier, note || basis]
          .filter(Boolean)
          .join(" · "),
        "listing",
        `published:${listing.id}`,
      );
    }
    return;
  }
  if (panel.kind === "listing") {
    const published = panel.id.startsWith("published:")
      ? panel.listings.find((l) => l.id === panel.id.slice(10))
      : null;
    if (published) {
      panel.title = published.title;
      const { tier, note, basis } = describeFit(published.fit);
      if (tier) panel.text([tier, basis, note].filter(Boolean).join(" · "));
      panel.text([published.city, published.area, published.rooms].filter(Boolean).join(" · "));
      panel.row("price", String(published.price_wan), "万元");
      panel.text(published.facts);
      if (d)
        panel.button(
          "请小安帮我咨询",
          async (v) => {
            const result = await panel.business(
              "journey",
              "open",
              {
                listing: published.id,
                demand: d.id,
                demand_revision: d.revision,
                data: { consult_consent: true, question: v.question },
              },
              "发起房源咨询",
            );
            await panel.navigate("case", result.id);
          },
          fields(["question"]),
          "我同意为本次咨询共享当前找房条件摘要，不含私人对话。",
        );
      else panel.link("先确认找房条件", "demand");
    } else if (panel.detail) {
      const item = panel.detail;
      panel.title = item.title || "房源详情";
      const previous = [
        ...panel.catalog,
        ...panel.pending,
        ...panel.similar,
        ...(t.propertyCards?.items || []),
      ].find((x) => x.key === panel.id);
      const { tier, note, basis } = describeFit(previous?.fit);
      const info = propertyView(item as CatalogItem);
      panel.text([info.kind, item.city, info.address].filter(Boolean).join(" · "));
      panel.row("price", info.price);
      panel.text(`${info.area} · ${info.rooms}`);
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
      const guide = (item as CatalogItem).guide;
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
      panel.rows.push({
        kind: "checklist",
        key: "buyer-check",
        label: "看房时问什么",
        body: [
          item.kind === "resale_listing"
            ? "实际房况与照片一致吗？有过漏水或维修吗？"
            : "目标户型还有哪些楼层？这套总价含哪些装修和设备？",
          "窗外是道路、坡道还是空地？早晚噪声和遮挡怎么样？",
          "从小区门口走到地铁站要多久？车位已装充电桩还是仅预留？",
          "物业、停车每月分别多少钱？交付时间写进合同了吗？",
        ].join("\n\n"),
      });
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
      panel.link("房贷试算", "mortgage");
    } else panel.text("房源暂时无法访问。");
    return;
  }
  if (panel.kind === "compare") {
    const compare = panel.compared();
    if (!compare.length) panel.text("本次房源资料已更新，请返回重新查询。");
    for (const item of compare) {
      const info = propertyView(item);
      panel.heading(info.title);
      panel.text(
        [info.kind, info.address, info.tier || (info.pending ? "条件待核实" : ""), info.note]
          .filter(Boolean)
          .join(" · "),
      );
      panel.row("fact", "参考总价", info.price);
      panel.row("fact", "面积与户型", `${info.area} · ${info.rooms}`);
      if (info.station) panel.row("fact", "交通参考", info.station);
      panel.link("查看详情", "listing", item.key);
    }
    if (compare.length) panel.link("房贷试算", "mortgage");
    return;
  }
  if (panel.kind === "mortgage") {
    panel.action(
      "计算月供",
      async (v) => {
        const amount = Number(v.amount) * 10000,
          months = Number(v.years) * 12,
          rate = Number(v.rate) / 1200;
        if (
          !Number.isFinite(amount + months + rate) ||
          amount < 0 ||
          months < 12 ||
          months > 480 ||
          rate < 0
        )
          throw Error("请核对金额、年限和利率。");
        const monthly =
          rate === 0
            ? amount / months
            : (amount * rate * (1 + rate) ** months) / ((1 + rate) ** months - 1);
        panel.detail = { mortgage: `预计每月 ${monthly.toFixed(2)} 元` };
      },
      [
        {
          key: "amount",
          label: "贷款金额（万元）",
          type: "number",
          value: "200",
          required: true,
        },
        {
          key: "years",
          label: "贷款年限",
          type: "number",
          value: "30",
          required: true,
        },
        {
          key: "rate",
          label: "年利率（%）",
          type: "number",
          value: "3",
          required: true,
        },
      ],
    );
    panel.text(panel.detail?.mortgage || "按输入的固定利率进行等额本息试算。");
    return;
  }
}
