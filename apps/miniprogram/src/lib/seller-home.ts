import type { Listing, SellerHome, Thread } from "@rakazo/contracts/soulmate-client";
import { homeSummary, privateHomes, submitHome } from "@rakazo/contracts/soulmate-client";
import type { SellerDetailKey } from "@rakazo/contracts/soulmate-property";
import {
  canonicalFromSellerHome,
  computePropertyCompleteness,
  deleteAtPath,
  extractSellerStructuredPatch,
  formatPropertySections,
} from "@rakazo/contracts/soulmate-property";
import { fields, status } from "./detail-values";
import type { Action, Details, Field, Row } from "./details";
import { hasContact } from "./intake-form";
import { loadMandates } from "./mandates";
import { parseSellerVoiceText, SELLER_VOICE_GUIDE } from "./seller-voice";

const showingPath = "transaction.transactionTermsAndShowing.showingAvailability";

const SELLER_DETAIL_FORM_FIELDS: Array<{ key: SellerDetailKey; label: string }> = [
  { key: "orientation", label: "朝向与通透（如南北通透、三开间朝南）" },
  { key: "floor", label: "楼层与总高（如中楼层、共16层）" },
  { key: "elevator", label: "电梯与梯户比（如两梯两户）" },
  { key: "kitchen", label: "厨房（如U型明厨、通天然气）" },
  { key: "bathroom", label: "卫生间（如明卫、干湿分离）" },
  { key: "balcony", label: "阳台（如双阳台、已封窗、有上下水）" },
  { key: "decoration", label: "装修状况（如2022年精装）" },
  { key: "sunlight", label: "采光与窗外遮挡" },
  { key: "noise", label: "早晚噪声情况" },
  { key: "leakage", label: "渗漏与维修史（如无漏水记录）" },
  { key: "communityEnv", label: "小区环境与人车分流" },
  { key: "parking", label: "车位与充电桩（已装/预留）" },
  { key: "propertyFee", label: "物业公司与物业费" },
  { key: "ownership", label: "产权性质与满二/满五唯一" },
  { key: "hukouSchool", label: "户口与学区名额情况" },
  { key: "showingTime", label: "授权咨询时可见的看房时段（选填）" },
];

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
  if (t.assistant.role !== "seller") return;
  const homes = privateHomes(t.journeys.drafts).filter((d) => homeSummary(d).visible);
  const history = (t.business.list || []).filter((l: MarketListing) => !l.corrected);
  const current = history.filter((l) => l.status !== "withdrawn");
  const listings = current.length || homes.length ? current : history;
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
      note: [
        layout,
        home.body.features?.slice(0, 36),
        "下一步：语音补细节 / 上传产权证挂牌或选经纪人",
      ]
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
type MarketListing = Listing & {
  brokerVisible?: boolean;
  consentVersion?: number;
  canCorrect?: boolean;
  corrected?: boolean;
  review_note?: string;
  photoCount?: number;
  videoCount?: number;
};

const photoKey = (id: string) => `photo-${id}`;
const videoKey = (id: string) => `video-${id}`;

export function sellerPreview(action: Action | undefined, values: Record<string, string>) {
  if (action?.label !== "准备挂牌") return "";
  const photos = action.fields
    ?.filter((f) => f.key.startsWith("photo-") && values[f.key] === "public")
    .map((f) => f.label.replace(/^照片 · /, ""));
  const videos = action.fields
    ?.filter((f) => f.key.startsWith("video-") && values[f.key] === "public")
    .map((f) => f.label.replace(/^视频 · /, ""));
  const modeLine =
    values.sellMode === "broker_designated"
      ? "出售方式：挂牌审核通过后指定经纪人代卖（支持委托同城已审核经纪人）"
      : values.sellMode === "broker_open"
        ? "出售方式：审核通过后公开，并可向同城已审核经纪人开放查看"
        : "审核通过后买家和同城卖家可见，经纪人不可见";
  return [
    modeLine,
    values.title,
    [values.city, values.area, values.rooms].filter(Boolean).join(" · "),
    values.price && `挂牌价 ${values.price} 万元`,
    values.facts,
    photos?.length ? `公开照片 · ${photos.join("、")}` : "不公开照片",
    videos?.length ? `公开视频 · ${videos.join("、")}` : "不公开视频",
    "产权证核验资料和期望到手价不公开",
  ]
    .filter(Boolean)
    .join("\n");
}

function privateViewingTime(view: Details, home: SellerHome) {
  const value = home.body.viewingTime || "";
  if (value) view.row("fact", "可看时间 · 仅自己可见", value);
  const key = view.action(
    value ? "修改可看时间" : "填写可看时间",
    async ({ viewingTime }) => {
      const time = viewingTime.trim();
      if (time.length > 400) throw Error("可看时间请控制在 400 字以内");
      if (hasContact(time)) throw Error("请勿填写证件号码或联系方式");
      if (value === time) return;
      await view.business(
        "journey",
        "draftSave",
        { draft: home.id, revision: home.revision, data: { viewingTime: time } },
        "更新可看时间",
      );
    },
    [{ key: "viewingTime", type: "textarea", label: "可看时间与约看要求（仅自己可见）", value }],
  );
  const action = view.actions.get(key)!;
  action.formId = `${home.id}-${home.revision}-viewing`;
  action.submitLabel = "保存可看时间";
}

export function renderPrivateHomes(view: Details, t: Thread) {
  if (t.assistant.role !== "seller") return;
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
      caption: [layout, "仅自己可见"].filter(Boolean).join(" · "),
      price: prices(home),
      body: [b.features, b.facts, b.plan].filter(Boolean).join(" · "),
    });
    privateViewingTime(view, home);
    const features = [b.orientation, b.floor, b.decoration, b.transport, b.surroundings].filter(
      Boolean,
    );
    if (features.length) view.text(features.join(" · "));
    const canonical = canonicalFromSellerHome(home);
    const showingTime = canonical.transaction?.transactionTermsAndShowing?.showingAvailability;
    const sections = formatPropertySections(canonical, "private");
    const hasDetails = Boolean(
      sections.length || b.features || b.photoAssetIds?.length || b.videoAssetIds?.length,
    );
    view.rows.push({
      key: `seller-steps-${home.id}`,
      kind: "timeline",
      label: "卖房步骤",
      steps: [
        { label: "1. 登记房屋基本信息", done: true },
        { label: "2. 语音补充细节 / 上传实拍图（选填）", done: hasDetails },
        { label: "3. 上传产权证，自主挂牌或指定经纪人代卖", done: false },
      ],
    });
    for (const section of sections) {
      view.heading(section.title);
      for (const item of section.rows)
        view.row(
          "fact",
          section.key === "transaction" && item.label === "可看房时段"
            ? "授权咨询可见的时段"
            : item.label,
          item.value,
        );
    }
    const comp = computePropertyCompleteness(canonical);
    if (comp.missingR1Fields.length || comp.missingR2Fields.length || showingTime) {
      const enrichFields: Field[] = [
        {
          key: "voiceNote",
          label: "语音 / 一段话补充房屋细节",
          type: "voiceText",
          required: false,
          value: "",
        },
        ...SELLER_DETAIL_FORM_FIELDS.map((f) => ({
          key: f.key,
          label: f.label,
          required: false,
          type: f.key === "showingTime" ? "textarea" : "text",
          value: f.key === "showingTime" ? showingTime : "",
        })),
      ];
      const enrichKey = view.button(
        "完善房屋细节",
        async (values) => {
          const quotes: Partial<Record<SellerDetailKey, string>> = {};
          const voiceNote = (values.voiceNote || "").trim();
          let voiceSummary = "";
          if (voiceNote) {
            if (hasContact(voiceNote)) throw Error("语音描述中请勿包含联系方式或证件号码");
            const parsed = parseSellerVoiceText(voiceNote);
            Object.assign(quotes, parsed.quotes);
            voiceSummary = parsed.summary;
          }
          for (const f of SELLER_DETAIL_FORM_FIELDS) {
            const v = values[f.key]?.trim();
            if (f.key === "showingTime" && v === showingTime) continue;
            if (v) quotes[f.key] = v;
          }
          if (quotes.showingTime && hasContact(quotes.showingTime))
            throw Error("请移除看房时段中的联系方式");
          const clearTime = showingTime && values.showingTime?.trim() === "";
          const merged = extractSellerStructuredPatch(
            quotes,
            b.profile as Record<string, unknown> | undefined,
            b.fieldMeta,
          );
          if (clearTime) {
            deleteAtPath(merged.profile, showingPath);
            delete merged.fieldMeta[showingPath];
          }
          const nextFeatures =
            voiceSummary && !b.features?.includes(voiceSummary)
              ? [b.features, voiceSummary].filter(Boolean).join(" · ").slice(0, 380)
              : "";
          if (!merged.changedPaths.length && !clearTime && !nextFeatures) return;
          await view.business(
            "journey",
            "draftSave",
            {
              draft: home.id,
              revision: home.revision,
              data: {
                ...(merged.changedPaths.length || clearTime
                  ? { profile: merged.profile, fieldMeta: merged.fieldMeta }
                  : {}),
                ...(nextFeatures ? { features: nextFeatures } : {}),
              },
            },
            "完善房屋细节",
          );
        },
        enrichFields,
        undefined,
        "mic",
        "outline",
      );
      const enrichAction = view.actions.get(enrichKey)!;
      enrichAction.formId = `${home.id}-${home.revision}-details`;
      enrichAction.submitLabel = "保存细节";
      enrichAction.voiceGuide = {
        title: "语音说说房子情况，自动整理成档案",
        prompt: SELLER_VOICE_GUIDE,
        fieldKey: "voiceNote",
        collapseRest: true,
      };
    }
    for (const [label, ids] of [
      ["照片", b.photoAssetIds],
      ["视频", b.videoAssetIds],
      ["私人资料", b.documentAssetIds],
    ] as const) {
      for (const id of ids || []) {
        const asset = t.assets?.find((a) => a.id === id);
        if (asset)
          view.rows.push({
            key: id,
            kind: "action",
            label: `${label} · ${asset.name}`,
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
    const photos = (t.assets || []).filter(
      (a) =>
        b.photoAssetIds?.includes(a.id) &&
        !b.documentAssetIds?.includes(a.id) &&
        !b.videoAssetIds?.includes(a.id) &&
        !!a.file_id &&
        ["image/jpeg", "image/png", "image/webp"].includes(a.mime),
    );
    for (const photo of photos)
      form.push({
        key: photoKey(photo.id),
        label: `照片 · ${photo.name}`,
        value: "private",
        options: [
          { value: "private", label: "仅自己可见" },
          { value: "public", label: "随挂牌公开" },
        ],
      });
    const videos = (t.assets || []).filter(
      (a) =>
        b.videoAssetIds?.includes(a.id) &&
        !b.documentAssetIds?.includes(a.id) &&
        !!a.file_id &&
        a.mime === "video/mp4",
    );
    for (const video of videos)
      form.push({
        key: videoKey(video.id),
        label: `视频 · ${video.name}`,
        value: "private",
        options: [
          { value: "private", label: "仅自己可见" },
          { value: "public", label: "随挂牌公开" },
        ],
      });
    if (!b.evidence_ref)
      form.push({
        key: "evidence_ref",
        label: "不动产权证 / 房产证（照片或证号，仅核验不公开）",
        type: "sellerDocument",
        required: true,
        sensitive: true,
      });
    form.push({
      key: "sellMode",
      label: "出售方式",
      value: "direct",
      required: false,
      options: [
        { value: "direct", label: "自主直接挂牌（面向同城买家直售）" },
        { value: "broker_open", label: "挂牌并开放给同城已审核经纪人" },
        { value: "broker_designated", label: "挂牌并指定经纪人代卖" },
      ],
    });
    const key = view.button(
      "准备挂牌",
      async (values) => {
        const approvedPhotos = photos
          .filter((a) => values[photoKey(a.id)] === "public")
          .map((a) => a.id);
        if (approvedPhotos.length > 8) throw Error("最多公开 8 张房屋照片。");
        const approvedVideos = videos
          .filter((a) => values[videoKey(a.id)] === "public")
          .map((a) => a.id);
        if (approvedVideos.length > 3) throw Error("最多公开 3 段房屋视频。");
        const review = Object.fromEntries(
          form
            .filter(
              (f) =>
                !f.key.startsWith("photo-") && !f.key.startsWith("video-") && f.key !== "sellMode",
            )
            .map((f) => [f.key, values[f.key]]),
        );
        await view.business(
          "journey",
          "draftSubmit",
          {
            ...submitHome(home, review),
            ...(approvedPhotos.length ? { approvedPhotos } : {}),
            ...(approvedVideos.length ? { approvedVideos } : {}),
          },
          values.sellMode === "broker_designated"
            ? "已提交房屋核验（审核通过后即可指定经纪人代卖）"
            : "已提交房屋审核",
        );
      },
      form,
      (showingTime ? `我同意在授权咨询中展示看房时段「${showingTime}」。` : "") +
        "我确认本人身份、房屋发布权及预览内容，已检查所选照片与视频不含私人信息，同意提交产权核验与挂牌。",
      "building-2",
      "primary",
    );
    const action = view.actions.get(key)!;
    action.formId = `${home.id}-${home.revision}`;
    action.submitLabel = "提交产权核验并挂牌";
    view.stickyAction = {
      key,
      label: "上传产权证 · 挂牌或指定经纪人",
      icon: "building-2",
    };
    view.text(
      "完成产权核验后，可直接面向同城买家自主挂牌，也可选择同城已审核经纪人进行定向委托代卖。",
    );
    if (b.city && publicFields.price)
      renderComparison(view, t, { draft: home.id, revision: home.revision });
  }
}

interface Comparison {
  city: string;
  list: Pick<MarketListing, "title" | "city" | "area" | "rooms" | "price_wan" | "brokerPosted">[];
  catalog: {
    title: string;
    city: string;
    area: string;
    kind: string;
    bedrooms?: number;
    price_min_wan?: number;
    price_max_wan?: number;
    area_min_sqm?: number;
  }[];
}

// A reloaded thread or changed listing must not reuse old market cards.
const comparison = new WeakMap<Thread, { id: string; result: Comparison }>();

function renderComparison(
  view: Details,
  t: Thread,
  target: { listing: string; revision: number } | { draft: string; revision: number },
) {
  const id = "draft" in target ? target.draft : target.listing;
  const current = comparison.get(t);
  if (current?.id !== id) {
    view.action("查看同类房源", async () => {
      const result = await view.client.call<Comparison>("sellerMarket", {
        assistantId: t.assistant.id,
        action: "compare",
        ...target,
      });
      comparison.set(t, { id, result });
    });
    return;
  }
  const { city, list, catalog } = current.result;
  view.heading(`${city} · 同类房源`);
  if (!list.length && !catalog.length) view.text("暂无同城公开房源。");
  for (const [index, l] of list.entries()) {
    view.rows.push({
      kind: "record",
      key: `peer-${index}`,
      label: l.title,
      caption: [l.area, l.rooms].filter(Boolean).join(" · "),
      badge: l.brokerPosted ? "经纪人代发" : "在售挂牌",
      price: `${l.price_wan} 万元`,
    });
  }
  if (catalog.length) view.heading("市场参考 · 在售情况待核实");
  catalog.forEach((c, index) => {
    const low = c.price_min_wan,
      high = c.price_max_wan;
    const price =
      low && high && low !== high
        ? `${low}–${high} 万元`
        : low
          ? `${low} 万元${low === high ? "" : "起"}`
          : "价格待核实";
    view.rows.push({
      kind: "record",
      key: `catalog-${index}`,
      label: c.title,
      caption: [c.area, c.bedrooms && `${c.bedrooms}室`, c.area_min_sqm && `${c.area_min_sqm}㎡`]
        .filter(Boolean)
        .join(" · "),
      badge: c.kind === "new_home_product" ? "新房参考" : "二手房参考",
      price,
    });
  });
  view.action("收起同类房源", async () => {
    comparison.delete(t);
  });
}

export function renderListingPhotos(view: Details, l: MarketListing) {
  const count = l.photoCount || 0;
  const videoCount = l.videoCount || 0;
  const t = view.thread;
  if (!t || !["buyer", "broker"].includes(t.assistant.role)) return;
  if (count) {
    view.action(`查看房屋照片 · ${count} 张`, async () => {
      const urls = await Promise.all(
        Array.from({ length: count }, async (_, index) => {
          const { url } = await view.client.call<{ url: string }>("sellerMarket", {
            action: "photo",
            assistantId: t.assistant.id,
            listing: l.id,
            revision: l.revision,
            index,
          });
          if (!url?.startsWith("https://")) throw Error("照片暂时无法打开，请稍后重试。");
          return url;
        }),
      );
      if (view.thread === t && view.published?.id === l.id)
        await wx.previewImage({ current: urls[0], urls });
    });
  }
  if (videoCount) {
    view.action(`查看房屋视频 · ${videoCount} 段`, async () => {
      const urls = await Promise.all(
        Array.from({ length: videoCount }, async (_, index) => {
          const { url } = await view.client.call<{ url: string }>("sellerMarket", {
            action: "video",
            assistantId: t.assistant.id,
            listing: l.id,
            revision: l.revision,
            index,
          });
          if (!url?.startsWith("https://")) throw Error("视频暂时无法打开，请稍后重试。");
          return url;
        }),
      );
      if (view.thread === t && view.published?.id === l.id && typeof wx.previewMedia === "function")
        await wx.previewMedia({
          sources: urls.map((url) => ({ url, type: "video" as const })),
          current: 0,
        });
    });
  }
}

function listingRow(view: Details, t: Thread, l: MarketListing, changed?: (state: Thread) => void) {
  const actions: NonNullable<Row["actions"]> = [];
  const target = { listing: l.id, revision: l.revision };
  const active = l.status === "published",
    pending = l.status === "pending";
  if (active) {
    const label = l.brokerVisible ? "撤回经纪人可见授权" : "允许经纪人查看";
    const brokerVisible = !l.brokerVisible;
    actions.push({
      label,
      key: view.command(
        label,
        async () => {
          if (view.thread !== t) throw Error("房屋资料已变化，请重新打开。");
          const result = await view.client.call<{ brokerVisible: boolean; consentVersion: number }>(
            "sellerMarket",
            {
              assistantId: t.assistant.id,
              action: "visibility",
              ...target,
              consentVersion: l.consentVersion ?? 0,
              brokerVisible,
            },
          );
          if (view.thread !== t) return;
          Object.assign(l, {
            brokerVisible: result.brokerVisible,
            consentVersion: result.consentVersion,
          });
          if (!result.brokerVisible) l.brokerPosted = false;
          changed?.(t);
          await loadMandates(view);
        },
        [],
        brokerVisible
          ? `我同意同城已审核经纪人查看「${l.title}」的挂牌摘要。代卖需另行委托。`
          : `我确认撤回「${l.title}」的经纪人可见授权，原授权下的委托将失效。`,
      ),
    });
  }
  if (active || pending) {
    const label = pending ? "撤回审核" : "下架";
    actions.push({
      label,
      destructive: true,
      key: view.command(
        label,
        async () => {
          await view.business("business", "unlist", target, pending ? "撤回审核" : "下架房屋");
        },
        [],
        pending
          ? `我确认撤回「${l.title}」的审核申请。`
          : `我确认下架「${l.title}」，停止新推荐和新约看。`,
      ),
    });
  } else if (l.canCorrect) {
    const label = l.status === "rejected" ? "补正并重新准备挂牌" : "重新准备挂牌";
    actions.push({
      label,
      key: view.command(
        label,
        async () => {
          await view.client.call("sellerMarket", {
            assistantId: t.assistant.id,
            action: "correct",
            ...target,
          });
          const updated = await view.client.call<Thread>("state", { assistantId: t.assistant.id });
          if (view.thread === t) {
            view.thread = updated;
            changed?.(updated);
          }
        },
        [],
        `将「${l.title}」复制为私人草稿。修改后请重新确认并送审。`,
      ),
    });
  }
  const audience = active
    ? l.brokerVisible
      ? "同城已审核经纪人可见"
      : "经纪人不可见"
    : pending
      ? "审核通过后公开，经纪人不可见"
      : l.status === "withdrawn"
        ? "已停止推荐和新约看"
        : "未公开";
  view.rows.push({
    key: `listing-${l.id}`,
    kind: "record",
    label: l.title,
    caption: [l.city, l.area, l.rooms, l.brokerPosted && "经纪人代发"].filter(Boolean).join(" · "),
    price: `${l.price_wan} 万元`,
    badge: status(l.status || "pending"),
    body: [
      l.facts,
      l.review_note && `审核意见 · ${l.review_note}`,
      [
        audience,
        (pending || active) && l.photoCount ? `照片 ${l.photoCount} 张` : "",
        (pending || active) && l.videoCount ? `视频 ${l.videoCount} 段` : "",
      ]
        .filter(Boolean)
        .join(" · "),
    ]
      .filter(Boolean)
      .join("\n"),
    actions,
  });
  const time = t.journeys.drafts?.find((d) => d.listing_id === l.id)?.body.viewingTime;
  if (time) view.row("fact", "可看时间 · 仅自己可见", time);
  if (active || pending) renderComparison(view, t, target);
}

export function renderSeller(view: Details, t: Thread, changed?: (state: Thread) => void) {
  if (t.assistant.role !== "seller") return;
  renderPrivateHomes(view, t);
  for (const l of t.business.list || []) listingRow(view, t, l, changed);
  for (const q of t.business.questions || []) {
    const actions: NonNullable<Row["actions"]> = [];
    if (!q.answer)
      actions.push({
        key: view.command(
          "回复咨询",
          async (v) => {
            await view.business(
              "business",
              "answer",
              { id: q.id, answer: v.answer },
              "提交核实答复",
            );
          },
          fields(["answer"]),
        ),
        label: "回复咨询",
      });
    view.rows.push({
      key: `question-${q.id}`,
      kind: "record",
      label: q.title,
      body: [q.question, q.answer].filter(Boolean).join("\n"),
      actions,
    });
  }
  if (sellerCard(t))
    view.rows.push(
      {
        key: "seller-photos",
        kind: "checklist",
        label: "拍哪些照片，怎么选封面？",
        body: "先拍客厅全景，再拍卧室、厨房、卫生间和阳台。白天取景，保持画面水平，保留真实采光。\n\n公开前请遮挡人脸、门牌、证件和私人照片。",
      },
      {
        kind: "checklist",
        key: "seller-check",
        label: "带看前准备什么",
        body: "核对挂牌价和到手价，单列车位、家具和家电。\n\n按房间准备近期实拍，遮挡证件和私人信息。\n\n整理朝向、采光、噪声、维修记录与每月费用，留出可带看时段。",
      },
    );
}
