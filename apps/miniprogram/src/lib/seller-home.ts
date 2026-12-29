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
import type { ComparableTargetMeta } from "./details/market-evidence";
import { analyzeSellerComparison, simulateSellerPrice } from "./details/market-evidence";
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

export interface SellerCardView {
  kind: "seller";
  label: string;
  icon: string;
  title: string;
  note?: string;
  price?: string;
  secondaryPrice?: string;
  meta?: string;
  badge?: string;
  hasDraft?: boolean;
  isPublished?: boolean;
  canCompare?: boolean;
  photoCount?: number;
}

export function sellerCard(t: Thread): SellerCardView | undefined {
  if (t.assistant.role !== "seller") return;
  const homes = privateHomes(t.journeys.drafts).filter((d) => homeSummary(d).visible);
  const history = (t.business.list || []).filter((l: MarketListing) => !l.corrected);
  const current = history.filter((l) => l.status !== "withdrawn");
  const listings = current.length || homes.length ? current : history;
  const count = homes.length + listings.length;
  if (!count && !t.business.questions?.length) return;
  const card = { kind: "seller" as const, label: "我的房屋", icon: "building-2" };
  if (count > 1)
    return { ...card, title: `${count} 套房屋`, canCompare: sellerCompareTargets(t).length > 0 };
  const home = homes[0];
  if (home) {
    const { title, layout, publicFields } = homeSummary(home);
    const b = home.body;
    const asking = b.askingWan ?? (b.intake ? undefined : b.price);
    return {
      ...card,
      label: "我的房屋 · 仅自己可见",
      badge: "未上架",
      title: title || "查看房屋",
      meta: layout || "",
      note: b.features?.slice(0, 48) || "",
      price: asking
        ? `${asking}万`
        : b.unclassifiedWan
          ? `${b.unclassifiedWan}万`
          : b.netWan
            ? `到手 ${b.netWan}万`
            : "",
      secondaryPrice: b.netWan && asking ? `期望到手 ${b.netWan}万` : "",
      hasDraft: true,
      canCompare: Boolean(b.city && publicFields.price),
      photoCount: b.photoAssetIds?.length || 0,
    };
  }
  const l: MarketListing | undefined = listings[0];
  const active = l?.status === "published";
  return {
    ...card,
    badge: l ? status(l.status || "pending") : "",
    title: l?.title || "房屋咨询",
    meta: l ? [l.city, l.area, l.rooms].filter(Boolean).join(" · ") : "",
    price: l?.price_wan ? `${l.price_wan}万` : "",
    note: l
      ? [
          status(l.status || "pending"),
          t.business.questions?.some((q) => !q.answer) ? "有待回复咨询" : "",
        ]
          .filter(Boolean)
          .join(" · ")
      : "",
    isPublished: active,
    canCompare: Boolean(l && (active || l.status === "pending")),
    photoCount: l?.photoCount || 0,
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

export interface SellerComparison {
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

export type SellerCompareTarget = (
  | { draft: string; revision: number }
  | { listing: string; revision: number }
) & {
  meta?: ComparableTargetMeta;
};

export function sellerCompareTargets(t: Thread): SellerCompareTarget[] {
  if (t.assistant.role !== "seller") return [];
  const targets: SellerCompareTarget[] = [];
  for (const d of privateHomes(t.journeys.drafts)) {
    const { visible, title, publicFields } = homeSummary(d);
    const asking = d.body.askingWan ?? (d.body.intake ? undefined : d.body.price);
    if (visible && d.body.city && publicFields.price && Number(asking) > 0) {
      targets.push({
        draft: d.id,
        revision: d.revision,
        meta: {
          title,
          city: d.body.city,
          area: d.body.area,
          rooms: d.body.rooms,
          askingWan: Number(asking),
        },
      });
    }
  }
  for (const l of (t.business.list || []) as MarketListing[]) {
    if (!l.corrected && (l.status === "published" || l.status === "pending") && l.price_wan > 0) {
      targets.push({
        listing: l.id,
        revision: l.revision,
        meta: {
          title: l.title,
          city: l.city,
          area: l.area,
          rooms: l.rooms,
          askingWan: l.price_wan,
        },
      });
    }
  }
  return targets;
}

export function sellerCompareTarget(t: Thread): SellerCompareTarget | null {
  const all = sellerCompareTargets(t);
  return all.length === 1 ? all[0] : null;
}

export function sellerPreview(action: Action | undefined, values: Record<string, string>) {
  if (action?.label !== "准备挂牌") return "";
  const photos = action.publicPhotos || [];
  const videos = action.publicVideos || [];
  return [
    values.agentScope === "buyers"
      ? "仅向同城买家公开，不向经纪人推荐。"
      : "确认后向同城买家公开。匹配买家的受托经纪人可看挂牌摘要，其他经纪人默认不可见。",
    values.title,
    [values.city, values.area, values.rooms].filter(Boolean).join(" · "),
    values.price && `挂牌价 ${values.price} 万元`,
    values.facts,
    photos.length ? `公开照片 · ${photos.join("、")}` : "暂未上传照片",
    videos.length ? `公开视频 · ${videos.join("、")}` : "",
    "产权证无需先上传（可在双方对接或交易前补充核验），私人资料与期望到手价不公开",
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

export function formatReferencePrice(
  comp?: SellerComparison | null,
  target?: ComparableTargetMeta,
): string {
  const analysis = analyzeSellerComparison(comp, target);
  return analysis ? analysis.summary : "";
}

export function renderPrivateHomes(view: Details, t: Thread) {
  if (t.assistant.role !== "seller") return;
  const homes = privateHomes(t.journeys.drafts);
  if (!homes.length && !t.business.list?.length && !t.business.questions?.length)
    view.text("告诉小安你想卖的房子在哪里，房屋信息会保存在这里。");
  for (const home of homes) {
    const { title, layout, publicFields } = homeSummary(home);
    const b = home.body;
    const asking = b.askingWan ?? (b.intake ? undefined : b.price);
    view.heading(title || "我的房屋");
    if (asking || b.netWan || b.unclassifiedWan) {
      view.row(
        "price",
        asking
          ? `${asking}万`
          : b.unclassifiedWan
            ? `${b.unclassifiedWan}万`
            : `到手 ${b.netWan}万`,
        [b.netWan && asking ? `期望到手 ${b.netWan}万` : "", "仅自己可见"]
          .filter(Boolean)
          .join(" · "),
      );
    }
    const homeMeta: ComparableTargetMeta = {
      title,
      city: b.city,
      area: b.area,
      rooms: b.rooms,
      askingWan: asking ? Number(asking) : undefined,
    };
    const isSingleTarget = sellerCompareTargets(t).length === 1;
    const priceAnalysis = isSingleTarget
      ? analyzeSellerComparison(view.sellerComparison, homeMeta)
      : null;
    const refPrice = priceAnalysis ? priceAnalysis.summary : "";
    if (refPrice) view.row("fact", "同城挂牌参考", refPrice);
    if (view.sellerSimulation?.key === home.id) {
      view.rows.push({
        key: `seller-sim-${home.id}`,
        kind: "summary",
        caption: "调价试算预览 · 未修改草稿或挂牌",
        label: "试算结果（仅本地重算）",
        value: view.sellerSimulation.summary,
      });
    }
    if (priceAnalysis?.state === "ready" && asking) {
      const simKey = view.action(
        "试算调价影响（仅预览）",
        async ({ simulatedPrice }) => {
          const sim = simulateSellerPrice(priceAnalysis, Number(simulatedPrice));
          view.notice = sim.summary;
          view.sellerSimulation = { key: home.id, summary: sim.summary };
        },
        [
          {
            key: "simulatedPrice",
            type: "number",
            label: `输入试算挂牌价（万元，当前 ${asking} 万；仅本地重算，不修改挂牌）`,
            value: String(Math.max(10, Number(asking) - 10)),
            required: true,
          },
        ],
      );
      const simAction = view.actions.get(simKey);
      if (simAction) {
        simAction.formId = `${home.id}-${home.revision}-simulate`;
        simAction.submitLabel = "查看试算结果";
        simAction.note = `当前同口径中位数 ${priceAnalysis.medianWan} 万（${priceAnalysis.sameCohort.length} 条）。试算不会修改草稿或公开挂牌，退出即恢复。`;
      }
    }
    if (layout) view.row("fact", "面积与户型", layout);
    const overviewLine = [b.features, b.facts, b.plan].filter(Boolean).join(" · ");
    if (overviewLine) view.row("fact", "房屋概况", overviewLine);
    const features = [b.orientation, b.floor, b.decoration, b.transport, b.surroundings].filter(
      Boolean,
    );
    if (features.length) view.row("fact", "补充特征", features.join(" · "));
    privateViewingTime(view, home);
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
        { label: "1. 聊聊房屋基本信息", done: true },
        { label: "2. 补充房屋细节 / 上传实拍图（选填）", done: hasDetails },
        { label: "3. 核对并立即上架（产权证可在对接/交易前再补）", done: false },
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
    let enrichKey = "";
    if (comp.missingR1Fields.length || comp.missingR2Fields.length || showingTime) {
      const enrichFields: Field[] = [
        {
          key: "voiceNote",
          label: "一句话描述房屋亮点",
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
      enrichKey = view.command(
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
      );
      const enrichAction = view.actions.get(enrichKey)!;
      enrichAction.formId = `${home.id}-${home.revision}-details`;
      enrichAction.submitLabel = "保存细节";
      enrichAction.voiceGuide = {
        title: "补充房屋细节",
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
    const videos = (t.assets || []).filter(
      (a) =>
        b.videoAssetIds?.includes(a.id) &&
        !b.documentAssetIds?.includes(a.id) &&
        !!a.file_id &&
        a.mime === "video/mp4",
    );
    form.push({
      key: "agentScope",
      label: "挂牌摘要展示范围",
      required: true,
      value: "assigned",
      options: [
        { value: "assigned", label: "同城买家及匹配买家的受托经纪人" },
        { value: "buyers", label: "仅同城买家" },
      ],
    });
    if (!b.evidence_ref)
      form.push({
        key: "evidence_ref",
        label: "不动产权证 / 房产证（选填，可上架后再补，仅核验不公开）",
        type: "sellerDocument",
        required: false,
        sensitive: true,
      });
    const approvedPhotos = photos.slice(0, 8).map((a) => a.id);
    const approvedVideos = videos.slice(0, 3).map((a) => a.id);
    const key = view.command(
      "准备挂牌",
      async (values) => {
        const review = Object.fromEntries(
          form.filter((f) => f.key !== "agentScope").map((f) => [f.key, values[f.key]]),
        );
        const submission = submitHome(home, review);
        await view.business(
          "journey",
          "draftSubmit",
          {
            ...submission,
            data: { ...submission.data, buyer_agent_confirmed: values.agentScope === "assigned" },
            ...(approvedPhotos.length ? { approvedPhotos } : {}),
            ...(approvedVideos.length ? { approvedVideos } : {}),
          },
          "已上架房屋",
        );
      },
      form,
      (showingTime ? `我同意在授权咨询中展示看房时段「${showingTime}」。` : "") +
        "我确认本人身份、发布权和预览内容，同意立即上架并公开所选照片和视频。按所选范围展示挂牌摘要，产权证和私人资料不公开。",
    );
    const action = view.actions.get(key)!;
    action.formId = `${home.id}-${home.revision}`;
    action.submitLabel = "确认并立即上架";
    if (refPrice) action.note = `站内参考价：${refPrice}`;
    action.publicPhotos = photos.slice(0, 8).map((a) => a.name);
    action.publicVideos = videos.slice(0, 3).map((a) => a.name);
    view.stickyAction = {
      key,
      label: "核对并立即上架",
      icon: "building-2",
    };
    if (b.intake && view.editIntake) view.action("编辑房屋信息", async () => view.editIntake?.());
    if (b.city && publicFields.price && Number(asking) > 0 && view.sellerCompare) {
      const compareTarget: SellerCompareTarget = {
        draft: home.id,
        revision: home.revision,
        meta: homeMeta,
      };
      view.action("查同城参考", async () => view.sellerCompare?.(compareTarget));
    }
    if (enrichKey) {
      view.stickySecondaryAction = {
        key: enrichKey,
        label: "补充细节",
        icon: "mic",
      };
    }
  }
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
    const key = view.command(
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
    );
    const visAction = view.actions.get(key);
    if (visAction) {
      visAction.note = brokerVisible
        ? `房源：${l.title}（${l.price_wan} 万元）\n\n开启后，同城已通过认证的经纪人可看到此挂牌摘要；如需由经纪人代卖，仍需你另行发起定向委托。`
        : `房源：${l.title}（${l.price_wan} 万元）\n\n撤回后，同城经纪人将无法查看此挂牌摘要，已基于该授权建立的代卖委托也将同步停止。`;
      visAction.submitLabel = brokerVisible ? "确认允许经纪人查看" : "确认撤回可见授权";
    }
    actions.push({ label, key });
    if (!l.deedVerified) {
      const deedKey = view.command(
        "补充产权核验",
        async (values) => {
          const ref = (values.evidenceRef || "").trim();
          if (!ref) throw Error("请上传产权证照片或填写产权证号");
          const result = await view.client.call<{ deedVerified: boolean }>("sellerMarket", {
            assistantId: t.assistant.id,
            action: "deed",
            ...target,
            evidenceRef: ref,
          });
          if (view.thread !== t) return;
          Object.assign(l, { deedVerified: Boolean(result.deedVerified) });
          changed?.(t);
        },
        [
          {
            key: "evidenceRef",
            label: "不动产权证 / 房产证（照片或证号，仅核验不公开）",
            type: "sellerDocument",
            required: true,
            sensitive: true,
          },
        ],
        "我确认上传的产权核验资料真实有效（仅用于核验不对外公开）。",
      );
      const deedAction = view.actions.get(deedKey);
      if (deedAction) {
        deedAction.formId = `${l.id}-${l.revision}-deed`;
        deedAction.submitLabel = "提交产权核验";
      }
      actions.push({ label: "补充产权核验", primary: true, key: deedKey });
    }
  }
  if (active || pending) {
    const label = pending ? "撤回审核" : "下架";
    const key = view.command(
      label,
      async () => {
        await view.business("business", "unlist", target, pending ? "撤回审核" : "下架房屋");
      },
      [],
      pending
        ? `我确认撤回「${l.title}」的审核申请。`
        : `我确认下架「${l.title}」，停止新推荐和新约看。`,
    );
    const unlistAction = view.actions.get(key);
    if (unlistAction) {
      unlistAction.note = pending
        ? `房源：${l.title}\n\n撤回后将取消本次挂牌审核申请，房源不会对外公开。`
        : `房源：${l.title}（${l.price_wan} 万元）\n\n下架后将停止对外展示、新推荐与新约看，已确认的看房记录仍保留。`;
      unlistAction.submitLabel = pending ? "确认撤回审核" : "确认下架房源";
    }
    actions.push({ label, destructive: true, key });
  } else if (l.canCorrect) {
    const label = l.status === "rejected" ? "补正并重新准备挂牌" : "重新准备挂牌";
    const key = view.command(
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
    );
    const correctAction = view.actions.get(key);
    if (correctAction) {
      correctAction.note = `房源：${l.title}${l.review_note ? `\n退回原因：${l.review_note}` : ""}\n\n确认后会为你生成一份可编辑的私人草稿，补齐资料并重新提交核验即可上架。`;
      correctAction.submitLabel = "转为草稿去修改";
    }
    actions.push({ label, primary: true, key });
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
        active ? (l.deedVerified ? "产权已核验" : "产权待核验") : "",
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
  if (active || pending) {
    const listingMeta: ComparableTargetMeta = {
      title: l.title,
      city: l.city,
      area: l.area,
      rooms: l.rooms,
      askingWan: l.price_wan,
    };
    const isSingleTarget = sellerCompareTargets(t).length === 1;
    const priceAnalysis = isSingleTarget
      ? analyzeSellerComparison(view.sellerComparison, listingMeta)
      : null;
    if (priceAnalysis?.summary) view.row("fact", "同城挂牌参考", priceAnalysis.summary);
    if (view.sellerSimulation?.key === l.id) {
      view.rows.push({
        key: `seller-sim-${l.id}`,
        kind: "summary",
        caption: "调价试算预览 · 未修改公开挂牌",
        label: "试算结果（仅本地重算）",
        value: view.sellerSimulation.summary,
      });
    }
    if (priceAnalysis?.state === "ready" && l.price_wan > 0) {
      const simKey = view.action(
        "试算调价影响（仅预览）",
        async ({ simulatedPrice }) => {
          const sim = simulateSellerPrice(priceAnalysis, Number(simulatedPrice));
          view.notice = sim.summary;
          view.sellerSimulation = { key: l.id, summary: sim.summary };
        },
        [
          {
            key: "simulatedPrice",
            type: "number",
            label: `输入试算挂牌价（万元，当前 ${l.price_wan} 万；仅本地重算，不修改挂牌）`,
            value: String(Math.max(10, Math.round(l.price_wan - 10))),
            required: true,
          },
        ],
      );
      const simAction = view.actions.get(simKey);
      if (simAction) {
        simAction.formId = `${l.id}-${l.revision}-simulate`;
        simAction.submitLabel = "查看试算结果";
        simAction.note = `当前同口径中位数 ${priceAnalysis.medianWan} 万（${priceAnalysis.sameCohort.length} 条）。试算不会修改公开挂牌，退出即恢复。`;
      }
    }
    if (view.sellerCompare) {
      const compareTarget: SellerCompareTarget = {
        listing: l.id,
        revision: l.revision,
        meta: listingMeta,
      };
      view.action("查同城参考", async () => view.sellerCompare?.(compareTarget));
    }
  }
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
