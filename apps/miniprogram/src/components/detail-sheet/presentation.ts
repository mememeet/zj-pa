import { buyerView, sharePreview } from "../../lib/buyer-details";
import type { Details } from "../../lib/details";
import { summarizeComparison } from "../../lib/details/market-evidence";
import { intakeSummary } from "../../lib/intake";
import { districtsForCity } from "../../lib/regions";
import { galleryTabs } from "./property-media";
export function sheetPresentation(view: Details, mapFocus: number, canBack: boolean) {
  const galleryRaw = view.rows.filter((x) => x.kind === "image" && x.image);
  const seenGroups = new Set<string>();
  const gallery = galleryRaw.map((pic) => {
    const group = pic.group || "参考图";
    const isFirstInGroup = !seenGroups.has(group);
    seenGroups.add(group);
    const distinctCaption = Boolean(pic.label && pic.label !== group);
    return { ...pic, showLabel: distinctCaption || isFirstInGroup };
  });
  const photoTabs = galleryTabs(gallery);
  const rows = view.rows.filter((x) => x.kind !== "image" || x === galleryRaw[0]);
  const routeItems = (
    view.kind === "compare" || view.kind === "propertyMap"
      ? view.compared()
      : view.kind === "listing" && view.detail && !view.id.startsWith("published:")
        ? [view.detail]
        : []
  ).map((item: import("@rakazo/contracts/soulmate-client").CatalogItem) => {
    const v = buyerView(item);
    return {
      ord: v.ord,
      title: v.title,
      price: v.price,
      tier: v.tier,
      station: v.station || "",
      city: item.city || view.filters?.city || view.thread?.propertyCards?.applied?.city || "",
      marker: v.marker || null,
    };
  });
  const current = view.filters?.searchMessageId ? view.thread?.lastSearch : undefined;
  const fields = current?.fields;
  const base = {
    title: view.title,
    selectionCount: view.selection.size,
    canCompare: view.kind === "properties" && view.candidates().length > 1,
    routeItems,
    mapFocus,
    destination: view.thread?.propertyCards?.metroTarget || "",
    gallery,
    albumOpen: false,
    photoTabs,
    photoGroup: "全部",
    rows,
    stickyAction: view.stickyAction,
    stickySecondaryAction: view.stickySecondaryAction,
    currentKind: view.kind,
    currentCase:
      view.kind === "case" &&
      view.thread?.journeys.cases.some(
        (c) => c.id === view.id && c.status === "connected" && c.data.conversation_open,
      )
        ? view.id
        : "",
    newHomeItem:
      ["listing", "selected", "verify"].includes(view.kind) &&
      view.detail?.kind === "new_home_product"
        ? view.detail.key
        : "",
    newHomeInbox:
      (view.kind === "broker" && view.thread?.business.broker?.status === "approved") ||
      (["demand", "properties"].includes(view.kind) && view.thread?.assistant.role === "buyer"),
    canShare: !!sharePreview(view),
    loading: false,
    canBack,
    filtersOpen: !view.filters?.city,
    filterSummary: view.filters
      ? [
          view.filters.city +
            (view.filters.district ||
              (!view.filters.overrideLocation && current?.districts?.join("、")) ||
              ""),
          current?.kind === "new_home_product"
            ? "新房"
            : current?.kind === "resale_listing"
              ? "二手房"
              : "",
          view.filters.query,
          current
            ? [fields?.rooms, fields?.size, fields?.budget].filter(Boolean).join(" · ")
            : view.thread && intakeSummary(view.thread).criteria,
        ]
          .filter(Boolean)
          .join(" · ")
      : "",
    filter: view.filters || {
      city: view.thread?.assistant.facts?.city || "",
      district: "",
      query: "",
    },
    filterAreas: districtsForCity(
      view.filters?.city || view.thread?.assistant.facts?.city || "上海",
    ),
  };
  if (view.kind !== "compare") return base;
  const rawCards = view.compared();
  const items = rawCards.map(buyerView);
  const searchFields =
    view.thread?.lastSearch?.fields ||
    view.thread?.business.demand?.fields ||
    view.thread?.assistant.facts ||
    {};
  const compareSummary = summarizeComparison(rawCards, searchFields.budget, searchFields.rooms);
  const compareRows = [
    { label: "参考总价", values: items.map((x) => x.price) },
    ...(items.some((x) => x.tier)
      ? [
          {
            label: "匹配情况",
            values: items.map(
              (x) => [x.tier, x.note || x.basis].filter(Boolean).join(" · ") || "待核实",
            ),
          },
        ]
      : []),
    { label: "建筑面积", values: items.map((x) => x.area) },
    { label: "户型", values: items.map((x) => x.rooms) },
    { label: "位置", values: items.map((x) => x.address || "待核实") },
    {
      label: "地铁参考",
      values: items.map((x) => x.metro),
    },
    {
      label: "类型",
      values: items.map((x) => x.kind + (!x.tier && x.pending ? " · 条件待核实" : "")),
    },
  ];
  return {
    ...base,
    compareSummary,
    compareTitles: rows
      .filter((r) => r.kind === "property")
      .map((r) => ({
        title: r.label,
        key: r.actionKey,
        image: r.image || "",
        selectionKey: r.selectionKey,
      })),
    compareRows,
  };
}
