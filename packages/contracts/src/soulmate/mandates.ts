type Summary = Record<string, string | number>;
type Reference = { source: string; revision: number };
type Item = Reference & { kind: "buyer" | "seller"; summary: Summary };
type Exclusive = {
  version: number;
  status: "none" | "awaitingBroker" | "awaitingPrincipal" | "active" | "expired" | "released";
  startedAt?: string | null;
  expiresAt?: string | null;
  endedAt?: string | null;
  endReason?: string | null;
};
type Assignment = {
  exclusive?: Exclusive;
  id: string;
  scope: "prepare" | "post";
  status: "granted" | "prepared" | "posted";
  focus?: string;
};
type Source = Item & {
  consentVersion: number;
  recommendations?: boolean;
  recommendationVersion?: number;
  recommendationSummary?: Summary | null;
  brokers: { id: string; name: string; organization?: string }[];
  inactiveId?: string;
  assignment?: Assignment & { name: string };
  responses: (Reference & { summary: Summary; brokerPosted?: boolean })[];
};
export type MandatePanel = {
  market?: Summary[];
  history?: (Reference & { id: string; kind: Item["kind"]; exclusive: Exclusive })[];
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

const names: Record<string, string> = {
  city: "城市",
  area: "区域",
  rooms: "户型",
  budget: "预算",
  size: "面积",
  price: "挂牌价",
  title: "房源",
};
export function mandateFacts(data: Summary, focus?: string) {
  const keys = Object.keys(names).filter((k) => data[k] !== undefined);
  if (focus && keys.includes(focus)) keys.unshift(...keys.splice(keys.indexOf(focus), 1));
  return keys.map((k) => (k === "price" ? `${data[k]} 万元` : String(data[k])));
}
export function mandateSummary(data: Summary, focus?: string) {
  return mandateFacts(data, focus).join("，");
}
function audience(kind: Item["kind"]) {
  return kind === "buyer" ? "同城有在售房源的卖家" : "查看此挂牌的买家";
}
export function mandateStatus(item: Assignment) {
  if (item.status === "posted") return "经纪人代发";
  if (item.status === "prepared")
    return item.scope === "prepare" ? "已整理 · 待客户确认" : "已整理 · 待发布";
  return item.scope === "prepare" ? "需客户确认发布" : "可直接代发";
}

export interface MandateCommand {
  key: string;
  action: string;
  label: string;
  consent: string;
  fields: {
    key: string;
    label: string;
    value?: string;
    required: boolean;
    options: { value: string; label: string }[];
  }[];
  destructive?: boolean;
  input: (assistantId: string, values: Record<string, string>) => Record<string, unknown>;
}

function command(
  label: string,
  consent: string,
  action: string,
  base: Record<string, unknown>,
  fields: MandateCommand["fields"] = [],
  select?: (values: Record<string, string>) => Record<string, unknown>,
): MandateCommand {
  return {
    key: [
      "mandates",
      action,
      base.id || base.source,
      base.revision,
      base.consentVersion ?? base.exclusiveVersion ?? base.recommendationVersion,
    ].join(":"),
    label,
    consent,
    action,
    fields,
    input(assistantId, values) {
      for (const field of fields) {
        const chosen = values[field.key] ?? field.value;
        if (!field.options.some((option) => option.value === chosen))
          throw Error(`请重新选择${field.label}。`);
      }
      return { assistantId, action, agreed: true, ...base, ...select?.(values) };
    },
  };
}

function serviceTime(value?: string | null) {
  if (!value) return "";
  const local = new Date(Date.parse(value) + 8 * 3600000);
  if (!Number.isFinite(local.getTime())) return "";
  return local.toISOString().slice(0, 19).replace("T", " ");
}

export function exclusiveFacts(e?: Exclusive) {
  if (!e || e.status === "none") return [];
  if (e.status === "awaitingBroker") return ["待经纪人接单"];
  if (e.status === "awaitingPrincipal") return ["已接单", "待客户确认独家委托"];
  const period = [serviceTime(e.startedAt), serviceTime(e.endedAt || e.expiresAt)]
    .filter(Boolean)
    .join(" 至 ");
  const reasons: Record<string, string> = {
    released: "已取消独家委托",
    resigned: "经纪人已放弃",
    revoked: "已撤回委托",
    suspended: "经纪服务已暂停",
    visibility: "已撤回可见授权",
    changed: "需求已更新",
    withdrawn: "挂牌已下架",
    completed: "已成交",
    expired: "独家委托已到期",
  };
  const state =
    e.status === "active" ? "72 小时独家跟进中" : reasons[e.endReason || ""] || "独家委托已结束";
  return [state, period && `${period}（北京时间）`].filter(Boolean);
}

export function exclusiveCaption(e?: Exclusive) {
  return exclusiveFacts(e).join(" · ");
}

function exclusiveActions(
  a: Assignment,
  revision: number,
  preview: string,
  name?: string,
): MandateCommand[] {
  const e = a.exclusive;
  if (!e) return [];
  const ref = { id: a.id, revision, exclusiveVersion: e.version };
  if (name) {
    if (e.status === "active" || e.status === "awaitingBroker")
      return [
        command(
          "撤回专属",
          `我确认撤回${name}对「${preview}」的专属服务。普通委托仍有效，其他经纪人只能按现有授权联系。`,
          "releaseExclusive",
          ref,
        ),
      ];
    const renew = e.status === "expired" || e.status === "released";
    return [
      command(
        renew ? "重新授权专属" : "确认专属服务",
        `我同意由${name}专属跟进「${preview}」。我确认且经纪人接单后，这条信息将隐藏 72 小时，期间仅由该经纪人跟进。可随时撤回，到期不自动续期。`,
        renew ? "renewExclusive" : "confirmExclusive",
        ref,
      ),
    ];
  }
  const actions: MandateCommand[] = [];
  if (e.status === "none" || e.status === "awaitingBroker")
    actions.push(
      command(
        "接单",
        `我确认接单「${preview}」。${e.status === "awaitingBroker" ? "委托人已确认专属，接单后生效 72 小时。" : "专属服务仍需委托人单独确认。"}`,
        "accept",
        ref,
      ),
    );
  actions.push({
    ...command(
      "放弃委托",
      `我确认放弃「${preview}」的委托，同时结束专属服务。已有约看记录保留。`,
      "resign",
      ref,
    ),
    destructive: true,
  });
  return actions;
}

export function principalMandate(s: Source) {
  const seller = s.kind === "seller";
  const a = s.assignment;
  const preview = mandateSummary(s.summary, a?.focus);
  const actions: MandateCommand[] = [];
  if (a) {
    const ref = { id: a.id, revision: s.revision };
    actions.push(...exclusiveActions(a, s.revision, preview, a.name));
    if (a.status === "prepared" && a.scope === "prepare")
      actions.push(
        command(
          "确认代发",
          `我同意将${a.name}整理的摘要（${preview}）展示给${audience(s.kind)}，标注“经纪人代发”。`,
          "confirm",
          ref,
        ),
      );
    actions.push({
      ...command(
        "撤回委托",
        `我确认撤回对${a.name}的委托（${preview}），停止代发。已有咨询另行处理。`,
        "revoke",
        ref,
      ),
      destructive: true,
    });
  } else if (s.inactiveId) {
    actions.push({
      ...command("撤回委托", `我确认撤回当前暂停的委托（${preview}）。`, "revoke", {
        id: s.inactiveId,
        revision: s.revision,
      }),
      destructive: true,
    });
  } else if (s.brokers.length && (!seller || s.consentVersion)) {
    const offerRecommendation = !!s.recommendationVersion && !s.recommendations;
    actions.push(
      command(
        seller ? "委托代卖" : "委托代买",
        offerRecommendation
          ? `我同意向所选经纪人提供本版摘要（${preview}）。如同时开启匹配推荐，同城经纪人可在已授权可见范围内为你发起撮合匹配。代发后仅向${audience(s.kind)}展示，标注“经纪人代发”。咨询和预约另行确认。`
          : `我同意向所选经纪人提供本版摘要（${preview}）。代发后仅向${audience(s.kind)}展示，标注“经纪人代发”。咨询和预约另行确认。`,
        "grant",
        { source: s.source, revision: s.revision, consentVersion: s.consentVersion },
        [
          {
            key: "broker",
            label: "同城经纪人",
            required: true,
            options: s.brokers.map((b) => ({
              value: b.id,
              label: b.organization ? `${b.name}（${b.organization}）` : b.name,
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
          ...(offerRecommendation
            ? [
                {
                  key: "enableRecommendations",
                  label: "经纪人匹配推荐",
                  value: "yes",
                  required: false,
                  options: [
                    { value: "yes", label: "同时开启经纪人匹配推荐（推荐）" },
                    { value: "no", label: "暂不开启，仅本次委托" },
                  ],
                },
              ]
            : []),
        ],
        (v) => ({
          broker: v.broker,
          scope: v.scope,
          ...(offerRecommendation
            ? {
                enableRecommendations: v.enableRecommendations !== "no",
                recommendationVersion: s.recommendationVersion,
              }
            : {}),
        }),
      ),
    );
  }
  if (s.recommendationVersion) {
    const enabled = !s.recommendations;
    const recommendation = mandateSummary(s.recommendationSummary ?? s.summary, a?.focus);
    actions.push(
      command(
        enabled ? "接收经纪推荐" : "停止经纪推荐",
        enabled
          ? `我同意接收有关「${recommendation}」的同城经纪推荐。仅在已授权可见的范围内生效，不授予代发或专属权限。`
          : `我确认停止接收「${recommendation}」的经纪推荐。可见范围不变，已有委托、买卖直连和群聊记录保留。`,
        "recommendations",
        {
          source: s.source,
          revision: s.revision,
          recommendationVersion: s.recommendationVersion,
          enabled,
        },
      ),
    );
  }
  const caption = a
    ? [a.name, mandateStatus(a), exclusiveCaption(a.exclusive)].filter(Boolean).join(" · ")
    : s.inactiveId
      ? "委托已暂停"
      : "";
  return { actions, caption, preview };
}

export function brokerMandate(item: MandatePanel["work"][number]) {
  const ref = { id: item.id, revision: item.revision };
  const preview = mandateSummary(item.summary, item.focus);
  const actions: MandateCommand[] = [];
  if (item.status === "granted") {
    actions.push(
      command(
        item.kind === "buyer" ? "整理找房卡片" : "整理房源推介",
        `我确认按委托内容整理（${preview}）。${item.scope === "prepare" ? "整理后提交给客户确认，经确认再公开展示。" : "整理后可按授权直接公开发布。"}`,
        "prepare",
        ref,
        [
          {
            key: "focus",
            label: "优先突出亮点",
            required: true,
            options: ["city", "area", "rooms", "price", "budget"]
              .filter((k) => item.summary[k] !== undefined)
              .map((k) => ({ value: k, label: `${names[k]} ${item.summary[k]}` })),
          },
        ],
        (v) => ({ focus: v.focus }),
      ),
    );
  } else if (item.status === "prepared" && item.scope === "post") {
    actions.push(
      command(
        "确认公开发布",
        `我确认向${audience(item.kind)}公开发布本版摘要（${preview}），标注“经纪人代发”。`,
        "post",
        ref,
      ),
    );
  }
  const service = exclusiveActions(item, item.revision, preview);
  if (service.length) {
    actions.unshift(...service.slice(0, -1));
    actions.push(service[service.length - 1]!);
  }
  return { actions, preview };
}

export function pastMandate(
  item: NonNullable<MandatePanel["history"]>[number],
  broker: boolean,
  label: string,
) {
  const e = item.exclusive;
  const actions: MandateCommand[] = [];
  if (e.status === "active" || e.status === "awaitingBroker") {
    actions.push(
      command(
        broker ? "放弃委托" : "撤回专属",
        `我确认结束「${label}」原版本的专属服务。`,
        broker ? "resign" : "releaseExclusive",
        { id: item.id, revision: item.revision, exclusiveVersion: e.version },
      ),
    );
  }
  return actions;
}

export function respondToMandate(request: MandatePanel["requests"][number]) {
  const preview = mandateSummary(request.summary, request.focus);
  const respond = command(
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
  return { preview, respond };
}

export function mandateListing(
  panel: MandatePanel | undefined,
  demand: { id: string; revision: number },
  key: string,
) {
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
