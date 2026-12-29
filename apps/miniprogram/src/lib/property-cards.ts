import type {
  CatalogItem,
  CatalogUnit,
  PropertyFit,
  Thread,
} from "@rakazo/contracts/soulmate-client";

const mediaNames: Record<string, string> = {
  location: "区位与周边",
  public_area: "公区",
  interior: "室内参考",
  exterior: "外观参考",
  site: "楼栋分布",
  floorplan: "户型图",
  showroom: "样板间",
  project_reference: "项目资料图",
  rendering: "效果图",
  actual: "实景图",
};
export function photoLabel(kind?: string) {
  return mediaNames[kind || ""] || "参考图";
}
export function unitArea(u: CatalogUnit) {
  return u.min === u.max ? String(u.min) : u.min + "–" + u.max;
}
export function describeFit(fit?: PropertyFit) {
  if (!fit) return { tier: "", note: "", basis: "" };
  const tier = { match: "基础匹配", pending: "供参考", similar: "相近推荐" }[fit.tier];
  const missing = [...new Set([...(fit.missing || []), ...(fit.checks || [])])];
  const note = [fit.reason, missing.length ? missing.join("、") + "待核实" : ""]
    .filter(Boolean)
    .join(" · ");
  return { tier, note, basis: (fit.basis || []).join(" · ") };
}
export function propertyView(item: CatalogItem) {
  const a = item.attributes || {};
  const min = item.area_min_sqm,
    max = item.area_max_sqm;
  const area = min
    ? max && max !== min
      ? `${min}–${max}㎡`
      : `${min}㎡${!max && item.kind === "new_home_product" ? "起" : ""}`
    : max
      ? `最大${max}㎡`
      : "面积待核实";
  const price =
    item.availability || item.guide?.facts.供应
      ? "有售完提示"
      : item.price_min_wan
        ? `${item.price_min_wan}万${item.kind === "resale_listing" ? "" : "起"}`
        : "价格待核实";
  const units = item.units || item.guide?.units || [];
  const layouts = [...new Set(units.map((u) => u.rooms))]
    .sort((a, b) => a - b)
    .map((n) => ({
      n,
      area: [...new Set(units.filter((u) => u.rooms === n).map(unitArea))].join(" / ") + "㎡",
    }));
  const rooms = item.bedrooms
    ? item.bedrooms + "房"
    : layouts.length
      ? layouts.map((g) => g.n + "房").join("、")
      : "户型待核实";
  const block = item.block || a.subdistrict;
  const station = item.station || a.station;
  const kind =
    item.kind === "new_home_product"
      ? "新房项目"
      : item.kind === "resale_listing"
        ? "二手房参考"
        : "房源参考";
  const title = item.title || item.name || block || "房源详情";
  const address = [item.district, block].filter(Boolean).join(" · ");
  const pin = a.gcj02;
  const marker =
    pin &&
    typeof pin.latitude === "number" &&
    typeof pin.longitude === "number" &&
    pin.latitude > 0 &&
    pin.latitude < 90 &&
    pin.longitude > 0 &&
    pin.longitude <= 180 &&
    pin.verified === true
      ? { latitude: pin.latitude, longitude: pin.longitude }
      : undefined;
  const photos = (item.media || [])
    .filter((x) => x.url)
    .map((x) => ({ ...x, caption: x.caption || photoLabel(x.kind) }));
  if (!photos.length && item.cover_url)
    photos.push({
      url: item.cover_url,
      caption: photoLabel(item.cover_kind),
      kind: item.cover_kind,
    });
  const fit = describeFit(item.fit);
  if ([price, area, rooms].includes(fit.note)) fit.note = "";
  return {
    key: item.key,
    ord: item.ord,
    title,
    kind,
    price,
    area,
    rooms,
    layouts,
    address,
    station,
    marker,
    caption: [address, area, rooms].filter(Boolean).join(" · "),
    pending: item.pending,
    ...fit,
    image: photos[0]?.url,
    photos,
    count: item.photoCount || photos.length,
    imageLabel: photos[0]?.caption || photoLabel(item.cover_kind),
  };
}
export function searchPresentation(thread: Thread) {
  const deck = thread.propertyCards;
  if (thread.assistant.role !== "buyer" || !deck?.items?.length) return;
  const from = thread.messages.findIndex((m) => m.kind === "user" && m.id === deck.messageId);
  if (from < 0) return;
  const message = thread.messages.slice(from + 1).find((m) => m.kind !== "event");
  if (message?.kind !== "assistant") return;
  const items = deck.items.map((item) => {
    const view = propertyView(item);
    const match = view.layouts.find((g) => g.n === (item.fit?.rooms ?? deck.applied?.bedrooms));
    if (match && item.fit?.area) {
      const { area, largest } = item.fit;
      return {
        ...view,
        match: `${match.n}房 · ${area}${largest && largest !== area ? "–" + largest : ""}㎡`,
      };
    }
    return { ...view, match: match ? match.n + "房 · " + match.area : "" };
  });
  // Place cards with cover photos ahead of imageless cards so the lead item never looks broken.
  const ordered = [
    ...items.filter((x) => x.image || x.photos.length > 0),
    ...items.filter((x) => !x.image && x.photos.length === 0),
  ];
  return {
    anchor: message.id,
    items: ordered,
  };
}
export function visualReplies(thread: Thread) {
  const replies = new Map<
    string,
    {
      title?: string;
      key: string;
      photos: {
        url?: string;
        original?: string;
        caption: string;
        note?: string;
      }[];
    }
  >();
  if (thread.assistant.role !== "buyer") return replies;
  for (const item of [...(thread.propertyHistory || []), ...(thread.propertyCards?.items || [])]) {
    if (!item.focus_id) continue;
    const from = thread.messages.findIndex((m) => m.id === item.focus_id && m.kind === "user");
    if (from < 0) continue;
    const reply = thread.messages.slice(from + 1).find((m) => m.kind !== "event");
    if (reply?.kind !== "assistant") continue;
    const photos = (item.focusMedia || [])
      .filter((x) => x.url)
      .map((x) => ({ ...x, caption: x.caption || photoLabel(x.kind) }));
    replies.set(reply.id, { title: item.title, key: item.key, photos });
  }
  return replies;
}
