import { buyerNames, buyerView } from "../buyer-details";
import { caseStatus } from "../detail-case";
import type { Details } from "../details";
import { propertyView } from "../property-cards";
export function detailShareText(view: Details) {
  if (view.kind === "demand" && view.thread?.business.demand)
    return (
      "找房条件\n" +
      Object.entries(view.thread.business.demand.fields)
        .map(([k, v]) => `${buyerNames[k] || "条件"}：${v}`)
        .join("\n")
    );
  if (view.kind === "listing" && view.detail)
    return [
      view.detail.title,
      view.detail.city,
      view.detail.district,
      propertyView(view.detail).price,
      "来源资料，具体信息需核实。",
    ]
      .filter(Boolean)
      .join("\n");
  if (view.kind === "case") {
    const c = view.thread?.journeys.cases.find((c) => c.id === view.id);
    if (c) return `${c.title}\n参考总价：${c.price_wan}万元\n进展：${caseStatus(c)}`;
  }
  if (view.kind === "compare")
    return (
      "房源对比\n" +
      view
        .compared()
        .map(buyerView)
        .map((item) =>
          [
            item.title,
            item.price,
            item.caption,
            item.tier || (item.pending ? "条件待核实" : ""),
            item.note,
          ]
            .filter(Boolean)
            .join(" · "),
        )
        .join("\n")
    );
  return "";
}
