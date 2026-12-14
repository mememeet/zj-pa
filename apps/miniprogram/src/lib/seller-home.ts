import type { SellerHome, Thread } from "@rakazo/contracts/soulmate-client";
import { homeSummary, privateHomes, submitHome } from "@rakazo/contracts/soulmate-client";
import { fields, status } from "./detail-values";
import type { Details } from "./details";

function prices({ body: b }: SellerHome) {
  const asking = b.askingWan ?? (b.intake ? undefined : b.price);
  return [
    b.netWan && `期望到手价 ${b.netWan}万`,
    asking && `挂牌价 ${asking}万`,
    b.unclassifiedWan && `期望价格 ${b.unclassifiedWan}万`,
  ]
    .filter(Boolean)
    .join(" · ");
}
export function sellerCard(t: Thread) {
  const homes = privateHomes(t.journeys.drafts).filter((d) => homeSummary(d).visible);
  const listings = t.business.list || [];
  const count = homes.length + listings.length;
  if (!count && !t.business.questions?.length) return;
  const card = { kind: "seller", label: "我的房屋", icon: "building-2" };
  if (count > 1) return { ...card, title: `${count} 套房屋` };
  const home = homes[0];
  if (home) {
    const { title, layout } = homeSummary(home);
    return {
      ...card,
      label: "我的房屋 · 仅自己可见",
      title: title || "查看房屋",
      note: [layout, home.body.features?.slice(0, 48), home.body.plan?.slice(0, 32)]
        .filter(Boolean)
        .join(" · "),
      price: prices(home),
    };
  }
  const l = listings[0];
  return {
    ...card,
    title: l?.title || "房屋咨询",
    price: l?.price_wan ? `挂牌价 ${l.price_wan}万` : "",
    note: l
      ? [
          status(l.status || "pending"),
          t.business.questions?.some((q) => !q.answer) ? "有待回复咨询" : "",
        ]
          .filter(Boolean)
          .join(" · ")
      : "",
  };
}
export function renderPrivateHomes(view: Details, t: Thread) {
  const homes = privateHomes(t.journeys.drafts);
  if (!homes.length && !t.business.list?.length && !t.business.questions?.length)
    view.text("告诉小安你想卖的房子在哪里，房屋信息会保存在这里。");
  for (const home of homes) {
    const { title, layout, publicFields } = homeSummary(home);
    const b = home.body;
    view.rows.push({
      key: home.id,
      kind: "record",
      label: title || "我的房屋",
      caption: layout,
      price: prices(home),
      body: [b.features, b.facts, b.plan].filter(Boolean).join(" · "),
    });
    const features = [
      b.orientation,
      b.floor,
      b.decoration,
      b.transport,
      b.surroundings,
      b.viewingTime && "可看时间 " + b.viewingTime,
    ].filter(Boolean);
    if (features.length) view.text(features.join(" · "));
    for (const [label, ids] of [
      ["照片", b.photoAssetIds],
      ["视频", b.videoAssetIds],
      ["私人资料", b.documentAssetIds],
    ] as const) {
      for (const id of ids || []) {
        const asset = t.assets.find((a) => a.id === id);
        if (asset)
          view.rows.push({
            key: id,
            kind: "record",
            label: label + " · " + asset.name,
            value: "打开素材",
            icon: label === "照片" ? "image" : "file-text",
          });
      }
    }
    const form = fields(["title", "city", "area", "rooms", "price", "facts"], publicFields);
    for (const field of form) {
      if (field.key === "price") field.label = "对外挂牌价（万元）";
      if (field.key === "facts") field.label = "公开展示的房屋情况";
    }
    if (!b.evidence_ref)
      form.push({
        key: "evidence_ref",
        label: "产权核验资料凭据",
        required: true,
        sensitive: true,
      });
    const key = view.button(
      "准备挂牌",
      async (values) => {
        await view.business("journey", "draftSubmit", submitHome(home, values), "已提交房屋审核");
      },
      form,
      "我确认本人身份、房屋发布权和以上公开展示内容，同意提交审核。",
      undefined,
      "outline",
    );
    const action = view.actions.get(key)!;
    action.formId = `${home.id}-${home.revision}`;
    action.submitLabel = "提交房屋审核";
  }
}
