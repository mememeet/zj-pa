import type {
  Asset,
  Bootstrap,
  CatalogItem,
  Journey,
  Role,
  Thread,
} from "@rakazo/contracts/soulmate-client";

declare const __METRO_PREVIEW__: {
  stations: string[];
  target: string;
  plan: unknown;
  map: unknown;
} | null;
const uuid = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const fixtureIds = {
  buyer: uuid(1),
  seller: uuid(2),
  broker: uuid(3),
  second: uuid(4),
  case: uuid(20),
};
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const isIntake = (scenario: string) =>
  scenario === "buyer-intake" || scenario === "route" || scenario.startsWith("tiers");
export function fixtureState(scenario = "buyer") {
  const intake = isIntake(scenario);
  const assistants: Bootstrap["assistants"] = [
    {
      id: fixtureIds.buyer,
      role: "buyer",
      name: "宝山的两居小家",
      facts: {
        city: "上海",
        budget: "500万元以内",
        rooms: "两居",
        area: "宝山",
        commute: "通勤约45分钟",
      },
      draft: "",
      updated_at: "2026-12-09T09:00:00Z",
    },
    {
      id: fixtureIds.seller,
      role: "seller",
      name: "整理我的房屋",
      facts: { city: "上海", area: "宝山" },
      draft: "",
      updated_at: "2026-12-09T08:00:00Z",
    },
    {
      id: fixtureIds.broker,
      role: "broker",
      name: "陪客户安心安家",
      facts: { city: "上海" },
      draft: "",
      updated_at: "2026-12-09T07:00:00Z",
    },
    {
      id: fixtureIds.second,
      role: "buyer",
      name: "另一段安家计划",
      facts: { city: "上海" },
      draft: "",
      updated_at: "2026-12-09T06:00:00Z",
    },
  ];
  const boot: Bootstrap = {
    overview: { name: scenario === "overview-first" ? "" : "小知" },
    ...(scenario.startsWith("charter")
      ? {
          credit: {
            account_id: uuid(98),
            score: 80,
            score_text: "80分",
            tier: "good" as const,
            tier_label: "信用良好",
            status: "active" as const,
            restricted_until: null,
            charter_version: "v2",
            charter_accepted: false,
            charter_accepted_at: null,
            regret_used: false,
            regret_remaining: 1,
            regret_used_at: null,
            next_fee_multiplier: 1,
          },
        }
      : {}),
    assistants: ["empty", "overview-new"].includes(scenario) ? [] : assistants,
    preferences: {
      appearance:
        scenario === "charter-dark" ||
        scenario === "dark" ||
        scenario === "seller-dark" ||
        scenario === "tiers-dark"
          ? "dark"
          : "light",
      lastAssistant: fixtureIds.buyer,
      notifications: false,
    },
    memories:
      scenario === "empty"
        ? []
        : [
            {
              id: uuid(10),
              assistant_id: fixtureIds.buyer,
              body: "喜欢采光好、安静的房子，希望有一间书房。",
            },
            {
              id: uuid(11),
              assistant_id: null,
              body: "涉及共享资料和办理事项，先给我核对，再由我确认。",
            },
          ],
    connections: [
      {
        id: uuid(12),
        label: "Kimi",
        settings: {
          execution: "cloud",
          baseUrl: "https://model.example/v1",
          model: "kimi-k3",
          contextWindow: 131072,
          reasoningEffort: "low",
          maxTokens: 8192,
        },
        assistant_ids: assistants.map((a) => a.id),
      },
    ],
  };
  const listing = {
    id: uuid(30),
    title: "阳光里的两居小家",
    city: "上海",
    area: "宝山",
    rooms: "两居",
    price_wan: 450,
    facts: "南向采光，户型方正。具体房屋状况以核实结果为准。",
    revision: 2,
    status: "published",
  };
  const sharedCase: Journey = {
    id: fixtureIds.case,
    title: "阳光里的两居小家",
    revision: 7,
    side: "buyer",
    status: scenario === "completed" ? "completed" : "active",
    price_wan: 450,
    data: {
      conversation_open: true,
      appointment: { time: "2026-12-12T02:00:00Z", place: "小区南门", status: "confirmed" },
      terms: { version: 3, price: 450, conditions: "核实房屋情况后确认具体交割安排。" },
      terms_buyer: true,
      terms_seller: false,
      handling_buyer: { mode: "self", status: "active" },
    },
    messages: [
      { id: uuid(40), kind: "human", body: "你好，想先确认一下房子的采光和维护情况。" },
      { id: uuid(41), kind: "human", body: "可以，我们约周六上午一起看看。" },
    ],
    evidence:
      scenario === "completed"
        ? [
            { kind: "contract", reference: "本地验收合同凭据" },
            { kind: "registration", reference: "本地验收登记凭据" },
            { kind: "funds", reference: "本地验收资金凭据" },
            { kind: "handover", reference: "本地验收交接凭据" },
          ]
        : [],
  };
  const threads: Record<string, Thread> = {};
  for (const assistant of assistants) {
    const buyer = assistant.role === "buyer";
    threads[assistant.id] = {
      assistant: clone(assistant),
      messages: [
        {
          id: uuid(50 + assistants.indexOf(assistant)),
          kind: "assistant",
          body: buyer
            ? "我们可以先从你的期待开始。\n\n你想在哪个城市买房？对预算、户型和通勤，有什么想法？"
            : assistant.role === "seller"
              ? "你好，我是小安。我们先把房子的情况聊清楚，再一起核对每次对接。"
              : "你好，我是小安。我们一起整理客户的授权和事项进展，照顾好每一步。",
          parts: [],
        },
      ],
      runs: [],
      jobs: [],
      steps: [],
      assets: [],
      proposals: [],
      business: buyer
        ? {
            demand: {
              id: uuid(60 + assistants.indexOf(assistant)),
              revision: 2,
              fields: {
                budget: "500万元以内",
                rooms: "两居",
                area: "宝山",
                commute: "通勤约45分钟",
              },
              offers: [{ id: uuid(80), name: "本地验收经纪人" }],
              handoff: { id: uuid(81), city: "上海" },
            },
          }
        : assistant.role === "seller"
          ? {
              list: [listing],
              questions: [
                { id: uuid(82), title: listing.title, question: "可以补充一下房屋的维护情况吗？" },
              ],
            }
          : {
              broker: {
                name: "本地验收经纪人",
                city: "上海",
                status: scenario === "broker-pending" ? "pending" : "approved",
              },
            },
      journeys: {
        cases:
          assistant.id === fixtureIds.second
            ? []
            : [{ ...clone(sharedCase), side: assistant.role }],
        brokers: [{ id: uuid(80), name: "本地验收经纪人", city: "上海" }],
      },
    };
  }
  if (scenario.startsWith("seller-")) {
    const seller = threads[fixtureIds.seller];
    seller.business = { list: [] };
    seller.journeys.cases = [];
    seller.messages = [
      {
        kind: "assistant",
        id: uuid(900),
        body: "你好，我是小安。我们先把房子的情况聊清楚。这套房在哪个城市？",
        parts: [],
      },
    ];
    if (scenario !== "seller-empty") {
      const full = scenario !== "seller-first" && scenario !== "seller-failed";
      seller.assistant.name = full ? "奉贤南桥三房" : "上海奉贤三房";
      seller.messages.push(
        { id: uuid(901), kind: "user", body: "上海奉贤的三房，450万", parts: [] },
        { id: uuid(902), kind: "assistant", body: "奉贤哪个小区或板块？大概多少平？", parts: [] },
      );
      if (full)
        seller.messages.push(
          { id: uuid(903), kind: "user", body: "南桥、100平、三房2厅2卫，到手价", parts: [] },
          {
            id: uuid(904),
            kind: "assistant",
            body: "这套房有什么你觉得特别值得介绍的地方？",
            parts: [],
          },
        );
      seller.journeys.drafts = [
        {
          id: uuid(905),
          revision: full ? 2 : 1,
          body: {
            intake: true,
            city: "上海",
            area: "奉贤",
            rooms: "三房",
            ...(full
              ? {
                  title: "上海 · 奉贤 · 南桥",
                  rooms: "三房2厅2卫",
                  size: "100平",
                  netWan: 450,
                  block: "南桥",
                }
              : { unclassifiedWan: 450 }),
          },
        },
      ];
      if (scenario === "seller-failed") {
        seller.messages.push({
          id: uuid(903),
          kind: "user",
          body: "南桥、100平、三房2厅2卫，到手价",
          parts: [],
        });
        seller.runs = [{ id: uuid(906), status: "failed", error: "这次补充未保存，请重试。" }];
      }
      if (scenario === "seller-pending") {
        seller.journeys.drafts[0].listing_id = listing.id;
        seller.business.list = [
          {
            ...listing,
            title: "上海 · 奉贤 · 南桥",
            city: "上海",
            area: "奉贤",
            rooms: "三房2厅2卫",
            facts: "100平，南北通透",
            price_wan: 470,
            status: "pending",
          },
        ];
      }
    }
  }
  if (scenario === "broker-new") threads[fixtureIds.broker].business = {};
  const buyer = threads[fixtureIds.buyer];
  if (!["empty", "new"].includes(scenario))
    buyer.messages.push(
      {
        id: uuid(90),
        kind: "user",
        body: "我想在上海宝山找一套两居，预算500万元以内，最好采光好一些。",
        parts: [],
      },
      {
        id: uuid(91),
        kind: "assistant",
        body: "好的，我们先把这几项期待记下来：\n\n- **位置**：上海宝山\n- **预算**：500万元以内\n- **户型**：两居，关注采光\n\n接下来可以一起核对**通勤范围**和房屋情况。涉及共享需求或联系经纪人，我会先整理给你确认。",
        parts: [],
      },
    );
  if (intake) {
    buyer.assistant.facts = {};
    buyer.assistant.name = "宝山三房约100平";
    buyer.business.demand = {
      id: uuid(61),
      revision: 3,
      offers: [],
      fields: {
        city: "上海",
        area: "宝山",
        rooms: "三房",
        size: "100平",
        budget: "483万",
        commute: "不考虑通勤",
      },
    };
    buyer.journeys.cases = [];
    buyer.messages = [
      "你好，我是小安，会陪你一起找房。你想在哪个城市买房？",
      "上海宝山",
      "想要几房？面积大概多大？",
      "三房，100平",
      "预算大概多少？",
      "483万，不考虑通勤",
      "宝山有 3 条预算内的三房参考资料，已按面积接近 100 平排序。",
    ].map((body, i) => ({
      id: uuid(910 + i),
      kind: i % 2 ? "user" : "assistant",
      body,
      parts: [],
    }));
  }
  if (scenario.startsWith("service-")) {
    const broker = threads[fixtureIds.broker];
    broker.journeys.cases = [];
    broker.assistant.name = "宝山经纪服务";
    const status = scenario.slice(8);
    const profile = { city: "上海", name: "林小安", organization: "示例房产" };
    broker.business =
      status === "new"
        ? {}
        : status === "draft"
          ? { brokerDraft: { ...profile, area: "宝山" } }
          : {
              brokerDraft: { area: "宝山" },
              broker: {
                ...profile,
                status,
                review_note: status === "returned" ? "请补充有效的机构核验凭据。" : "",
              },
            };
    broker.messages = [
      "你好，我是小安。你主要在哪个城市、哪些区域提供经纪服务？",
      "上海宝山",
      "登记服务资料还需要姓名、所属机构和核验凭据。你的姓名和所属机构是？",
      "林小安，示例房产",
      "请核对服务资料，补上核验凭据后提交审核。",
    ]
      .slice(0, status === "new" ? 1 : 5)
      .map((body, i) => ({
        id: uuid(920 + i),
        kind: i % 2 ? "user" : "assistant",
        body,
        parts: [],
      }));
  }
  if (scenario === "long")
    for (let i = 0; i < 24; i++)
      buyer.messages.push({
        id: uuid(200 + i),
        kind: i % 2 ? "assistant" : "user",
        body:
          i % 2 ? "我们继续核对已保存的条件，具体信息需要以实际核实为准。" : "我想接着看看这一项。",
        parts: [],
      });
  if (scenario === "proposal")
    buyer.proposals = [
      {
        id: uuid(100),
        label: "保存这条私人记忆",
        status: "pending",
        summary: [{ label: "仅当前知己可见", value: "我偏好采光好、安静的两居住宅。" }],
      },
    ];
  if (scenario === "running") {
    buyer.jobs = [{ id: uuid(101), kind: "chat", status: "running" }];
    buyer.runs = [{ id: uuid(101), status: "running" }];
    buyer.steps = [
      {
        job_id: uuid(101),
        execution_id: "fixture-call",
        tool_name: "find_properties",
        status: "running",
      },
    ];
  }
  if (scenario === "failed") {
    buyer.jobs = [
      {
        id: uuid(102),
        kind: "buyer_demand",
        status: "failed",
        error: "事项整理暂未完成，请重试。",
      },
    ];
    buyer.runs = [{ id: uuid(103), status: "failed", error: "网络连接中断，输入已为你保留。" }];
  }
  if (scenario === "markdown")
    buyer.messages.push({
      id: uuid(104),
      kind: "assistant",
      body: "## 一起核对\n\n这是一份**已保存条件**的整理，包含 `预算` 与通勤。\n\n| 项目 | 期待 |\n| --- | --- |\n| 户型 | 两居 |\n| 采光 | 南向优先 |\n\n> 信息仍需核实，由你确认下一步。\n\n```text\n预算：500万元以内\n范围：上海宝山\n```\n\n[查看来源](https://example.com/source)",
      parts: [],
    });
  const catalog: CatalogItem[] = Array.from({ length: scenario === "long" ? 35 : 3 }, (_, i) => ({
    key: `reference-${i + 1}`,
    ...(typeof __METRO_PREVIEW__ !== "undefined" && __METRO_PREVIEW__
      ? { station: __METRO_PREVIEW__.stations[i % 3] }
      : {}),
    title: intake
      ? ["宝山花园 · 南向三房", "公园里 · 三房", "新苑 · 三房"][i]
      : ["阳光里的两居小家", "近公园的安静住宅", "通勤方便的南向两居"][i % 3],
    city: "上海",
    district: "宝山",
    bedrooms: intake ? 3 : 2,
    price_min_wan: 430 + i * 12,
    area_min_sqm: intake ? 100 + i * 3 : 82 + i * 3,
    source_as_of: "2026-11-25",
    source: { url: "https://example.com/source" },
  }));
  if (scenario.startsWith("tiers")) {
    buyer.messages[5].body = "483万左右，不考虑通勤";
    if (buyer.business.demand?.fields) buyer.business.demand.fields.budget = "483万左右";
    buyer.messages[6].body =
      "1 套符合条件，1 套户型待核实。还有 1 套比目标高 12 万，已单列为相近房源。";
    for (const item of catalog) {
      item.kind = "resale_listing";
      item.price_min_wan = 483;
      item.area_max_sqm = item.area_min_sqm;
    }
    catalog[0].fit = { tier: "match", basis: ["3房面积接近目标", "挂牌价符合目标"] };
    catalog[1].title = "公园里 · 高层";
    delete catalog[1].bedrooms;
    catalog[1].fit = {
      tier: "pending",
      basis: ["面积接近目标", "挂牌价符合目标"],
      missing: ["户型"],
    };
    catalog[2].price_min_wan = 495;
    catalog[2].fit = {
      tier: "similar",
      basis: ["3房面积接近目标"],
      reason: "挂牌价比目标高 12 万",
    };
  }
  if (intake) {
    buyer.propertyCards = {
      messageId: buyer.messages[5].id,
      applied: { city: "上海", district: "宝山" },
      items: catalog.map((x, i) => ({ ...x, ord: i + 1 })),
    };
  }
  if (
    scenario === "route" &&
    buyer.propertyCards &&
    typeof __METRO_PREVIEW__ !== "undefined" &&
    __METRO_PREVIEW__
  ) {
    const target = __METRO_PREVIEW__.target;
    buyer.propertyCards.metroMessageId = uuid(901);
    buyer.propertyCards.metroTarget = target;
    buyer.messages.push(
      { id: uuid(901), kind: "user", body: "这几套到" + target + "怎么走？", parts: [] },
      { id: uuid(902), kind: "assistant", body: "可以按换乘次数和站数对比这三条路线。", parts: [] },
    );
  }
  return { boot, threads, catalog, listing };
}
export function createFixtureClient(scenario = "buyer", latency = 120) {
  const state = fixtureState(scenario),
    ledger: { op: string; action?: string }[] = [],
    receipts = new Map<string, unknown>();
  let next = 500,
    errorUsed = false;
  const overviewMessages: {
    id: string;
    kind: string;
    body: string;
    payload: Record<string, unknown>;
  }[] = [];
  const grants: {
    id: string;
    assistantId: string;
    scopes: string[];
    duration: string;
    sessionId: string;
    active: boolean;
    revoked: boolean;
    expiresAt: string;
  }[] = [];
  const domains = [
    { id: "anjia", label: "我的安家知己", short: "安家", icon: "house", available: true },
    { id: "play", label: "我要去玩", short: "游玩", icon: "compass", available: false },
    {
      id: "work",
      label: "我要找工作",
      short: "工作",
      icon: "briefcase-business",
      available: false,
    },
    { id: "friends", label: "我要交友", short: "交友", icon: "heart", available: false },
    { id: "food", label: "我要吃好吃的", short: "美食", icon: "utensils", available: false },
  ];
  const sources = () =>
    state.boot.assistants.map((a) => ({
      ...a,
      domain: "anjia",
      topic: a.role === "buyer" ? "commute" : a.role === "seller" ? "properties" : "service",
      city: a.facts.city || "",
      updatedAt: a.updated_at,
      messageCount: state.threads[a.id]?.messages.length || 0,
      pending: 0,
      failed: 0,
    }));
  const overview = () => ({
    name: state.boot.overview?.name || "",
    sources: sources(),
    messages: overviewMessages,
    grants,
    domains,
  });
  async function call<T = Thread>(
    op: string,
    input: Record<string, unknown> = {},
    requestId?: string,
  ): Promise<T> {
    const writing =
      !(op === "mandates" && input.action === "list") &&
      !["metroRoutes", "bootstrap", "state", "businessRead", "assetUrl"].includes(op);
    if (writing)
      ledger.push({ op, ...(typeof input.action === "string" ? { action: input.action } : {}) });
    await pause(scenario === "loading" ? 4000 : writing ? latency * 3 : latency);
    if (
      (scenario === "error" && op === "state" && !errorUsed) ||
      (scenario === "save-error" && op === "saveMemory" && !errorUsed)
    ) {
      errorUsed = true;
      throw Error("网络暂时不可用，内容已保留，请重试。");
    }
    if (writing && requestId && receipts.has(requestId)) return clone(receipts.get(requestId)) as T;
    const thread = state.threads[String(input.assistantId)];
    let result: unknown = thread;
    if (op === "mandates" && input.action === "list")
      return { sources: [], requests: [], work: [] } as T;
    if (op === "brokerIntake") throw Error("本地演示不接收真实证件。");
    if (op === "metroRoutes") {
      if (typeof __METRO_PREVIEW__ === "undefined" || !__METRO_PREVIEW__)
        throw Error("无本地线路资料");
      const preview = __METRO_PREVIEW__;
      const value = input.destination === preview.target ? preview.plan : preview.map;
      const data = clone(value) as { rows: unknown[] };
      data.rows = (input.stations as string[]).map((s, index) => ({
        ...(data.rows[preview.stations.indexOf(s)] as object),
        index,
      }));
      return data as T;
    }
    if (op === "overviewState") {
      if (input.useDefaultName && !state.boot.overview?.name)
        state.boot.overview = { name: "小安" };
      result = { ...overview(), draftScope: "review" };
    } else if (op === "overviewName") {
      state.boot.overview = { name: String(input.name) };
      result = overview();
    } else if (op === "overviewSend") {
      if (scenario === "overview-error" && !errorUsed) {
        errorUsed = true;
        throw Error("网络暂时不可用，想法已保留，请重试。");
      }
      const text = String(input.text),
        first = state.boot.assistants[0];
      let outcome: Record<string, unknown>;
      if (scenario === "overview-food") outcome = { kind: "notice", reply: "美食领域暂未开通。" };
      else if (scenario === "overview-summary")
        outcome = { kind: "summary", reply: "这是目前可以继续的进展。", sources: sources() };
      else if (scenario === "overview-private")
        outcome = {
          kind: "permission",
          assistantId: first.id,
          sourceName: first.name,
          scopes: ["messages"],
          reply: "查看具体内容前，请确认来源和读取范围。",
        };
      else if (scenario === "overview-multi" && input.entry !== "home")
        outcome = {
          kind: "choice",
          purpose: "route",
          choices: sources().filter((a) => a.role === "buyer"),
          reply: "想接着哪位安家知己聊？",
        };
      else {
        const created = !first || (input.entry === "home" && scenario !== "overview-history"),
          thread = !created
            ? state.threads[first.id]
            : await call<Thread>("createAssistant", { role: "buyer" }, uuid(next++));
        outcome = {
          kind: "route",
          assistantId: thread.assistant.id,
          text: scenario === "overview-history" ? "" : text,
          created,
          forwardId: uuid(next++),
        };
      }
      outcome.turnId = requestId || uuid(next++);
      overviewMessages.push(
        { id: uuid(next++), kind: "user", body: text, payload: {} },
        {
          id: uuid(next++),
          kind: "assistant",
          body: String(outcome.reply || ""),
          payload: outcome,
        },
      );
      result = outcome;
    } else if (op === "overviewChoose") {
      const msg = overviewMessages.find((m) => m.payload.turnId === input.turnId),
        original = overviewMessages.find(
          (m) =>
            m.kind === "user" && overviewMessages.indexOf(m) === overviewMessages.indexOf(msg!) - 1,
        );
      result = {
        kind: "route",
        assistantId: String(input.assistantId),
        text: original?.body || "",
        forwardId: uuid(next++),
        turnId: requestId,
      };
    } else if (op === "overviewGrant") {
      if (input.agreed !== true) throw Error("请确认读取范围。");
      const grant = {
        id: uuid(next++),
        assistantId: String(input.assistantId),
        scopes: input.scopes as string[],
        duration: String(input.duration),
        sessionId: String(input.sessionId),
        active: true,
        revoked: false,
        expiresAt: "2026-12-12T00:00:00Z",
      };
      grants.push(grant);
      result = { grantId: grant.id };
    } else if (op === "overviewRead") {
      const grant = grants.find(
        (g) => g.id === input.grantId && g.sessionId === input.sessionId && g.active,
      );
      if (!grant) throw Error("授权已失效，请重新确认。");
      const target = state.threads[grant.assistantId];
      result = {
        source: sources().find((s) => s.id === grant.assistantId),
        scopes: grant.scopes,
        ...(grant.scopes.includes("messages") ? { messages: target.messages } : {}),
        ...(grant.scopes.includes("memory")
          ? { memories: state.boot.memories.filter((m) => m.assistant_id === grant.assistantId) }
          : {}),
      };
      if (grant.duration === "once") grant.active = false;
    } else if (op === "overviewRevoke") {
      const grant = grants.find((g) => g.id === input.grantId);
      if (grant) {
        grant.active = false;
        grant.revoked = true;
      }
      result = overview();
    } else if (op === "acceptCharter" && state.boot.credit) {
      if (!input.agreed || input.version !== "v3") throw Error("请同意最新版本。");
      Object.assign(state.boot.credit, {
        charter_version: "v3",
        charter_accepted: true,
        charter_accepted_at: new Date().toISOString(),
      });
      result = { credit: state.boot.credit };
    } else if (op === "creditProfile") {
      result = {
        summary: state.boot.credit || {
          score: 80,
          score_text: "80",
          tier: "good",
          tier_label: "良好",
          status: "active",
          fulfillment_count: 0,
          charter_accepted: false,
          regret_used: false,
          regret_remaining: 1,
          next_fee_multiplier: 1,
        },
        ledger: [],
        quiz_eligible: false,
      };
    } else if (op === "bootstrap") result = state.boot;
    else if (op === "state") {
      if (!thread) throw Error("暂时无法打开这位知己。");
      result = thread;
    } else if (op === "createAssistant") {
      const role = (input.role || "buyer") as Role,
        id = uuid(next++),
        assistant = {
          id,
          role,
          name: { buyer: "买房知己", seller: "卖房知己", broker: "经纪服务" }[role],
          facts: {},
          draft: "",
          updated_at: new Date().toISOString(),
        };
      const created = fixtureState("new").threads[fixtureIds[role]];
      created.assistant = assistant;
      created.business = {};
      created.journeys = { cases: [], brokers: [] };
      created.messages = created.messages.slice(0, 1);
      state.threads[id] = created;
      state.boot.assistants.unshift(assistant);
      state.boot.connections[0]?.assistant_ids.push(id);
      state.boot.preferences.lastAssistant = id;
      result = created;
    } else if (op === "preferences") {
      Object.assign(state.boot.preferences, input);
      result = state.boot;
    } else if (op === "draft") {
      thread.assistant.draft = String(input.text || "");
      result = { saved: true };
    } else if (op === "saveMemory") {
      const existing = state.boot.memories.find((m) => m.id === input.id);
      if (existing) existing.body = String(input.text);
      else
        state.boot.memories.push({
          id: uuid(next++),
          body: String(input.text),
          assistant_id: input.assistantId ? String(input.assistantId) : null,
        });
      result = state.boot;
    } else if (op === "deleteMemory") {
      state.boot.memories = state.boot.memories.filter((m) => m.id !== input.id);
      result = state.boot;
    } else if (op === "saveConnection") {
      const settings = input.settings as Bootstrap["connections"][number]["settings"],
        assistant_ids = input.assistantIds as string[];
      const existing = state.boot.connections.find((c) => c.id === input.id);
      const value = {
        id: existing?.id || uuid(next++),
        label: String(input.label),
        settings,
        assistant_ids,
      };
      if (existing) Object.assign(existing, value);
      else state.boot.connections.push(value);
      result = state.boot;
    } else if (op === "deleteConnection") {
      state.boot.connections = state.boot.connections.filter((c) => c.id !== input.id);
      result = state.boot;
    } else if (op === "send") {
      thread.messages.push({
        id: uuid(next++),
        kind: "user",
        body: String(input.text),
        parts: (input.assets || []) as string[],
      });
      thread.messages.push({
        id: uuid(next++),
        kind: "assistant",
        body: "我已把你的期待整理好了。你可以先核对这条私人记忆建议，再决定是否保存。",
        parts: [],
      });
      thread.proposals = [
        ...(thread.proposals || []),
        {
          id: uuid(next++),
          label: "保存这条私人记忆",
          status: "pending",
          summary: [{ label: "仅当前知己可见", value: "偏好采光好、安静的房子。" }],
        },
      ];
      result = thread;
    } else if (op === "approveProposal" || op === "rejectProposal") {
      const p = thread.proposals?.find((p) => p.id === input.id);
      if (!p) throw Error("建议暂时不可用。");
      if (op === "approveProposal" && input.agreed !== true)
        throw Error("请核对内容并确认本次操作。");
      if (p.status === "pending") {
        p.status = op === "approveProposal" ? "confirmed" : "rejected";
        if (p.status === "confirmed")
          state.boot.memories.push({
            id: uuid(next++),
            body: p.summary[0].value,
            assistant_id: thread.assistant.id,
          });
      }
      result = state.boot;
    } else if (op === "retryRun" || op === "cancelRun" || op === "retryJob") {
      if (op === "retryJob")
        thread.jobs = (thread.jobs || []).map((j) =>
          j.id === input.jobId ? { ...j, status: "completed", error: undefined } : j,
        );
      else
        thread.runs = thread.runs.map((r) =>
          r.id === input.runId
            ? { ...r, status: op === "cancelRun" ? "cancelled" : "completed", error: undefined }
            : r,
        );
      result = thread;
    } else if (op === "businessRead") {
      const data = (input.input || {}) as Record<string, unknown>;
      if (input.action === "catalogSearch")
        result = {
          result: {
            pending: state.catalog.filter((x) => x.fit?.tier === "pending"),
            similar: state.catalog.filter((x) => x.fit?.tier === "similar"),
            list: state.catalog
              .filter((x) => !x.fit || x.fit.tier === "match")
              .slice(Number(data.offset || 0), Number(data.offset || 0) + Number(data.limit || 30)),
            total: state.catalog.filter((x) => !x.fit || x.fit.tier === "match").length,
            notice: "新房资料表示项目产品，二手房资料表示来源挂牌；具体信息需进一步核实。",
          },
        };
      else if (input.action === "catalogDetail")
        result = { result: state.catalog.find((c) => c.key === data.key) };
      else if (input.action === "listings")
        result = { result: { list: isIntake(scenario) ? [] : [state.listing] } };
      else if (input.action === "board")
        result = {
          result: [
            {
              id: uuid(81),
              demand_id: uuid(60),
              revision: 2,
              summary: { area: "宝山", rooms: "两居", budget: "500万元以内" },
            },
          ],
        };
      else result = { result: {} };
    } else if (op === "business") {
      const data = (input.input || {}) as Record<string, unknown>,
        action = String(input.action);
      if (action === "create")
        thread.business.demand = {
          id: uuid(next++),
          revision: 1,
          fields: { budget: "待确认", area: String(data.text) },
          offers: [],
        };
      else if (action === "save" && thread.business.demand) {
        thread.business.demand.fields = data.fields as Record<string, string>;
        thread.business.demand.revision++;
      } else if (action === "publish")
        thread.business.list = [
          ...(thread.business.list || []),
          { ...state.listing, id: uuid(next++), title: String(data.title), status: "pending" },
        ];
      else if (action === "unlist")
        thread.business.list = thread.business.list?.map((l) =>
          l.id === data.listing ? { ...l, status: "withdrawn" } : l,
        );
      else if (action === "applyBroker")
        thread.business.broker = {
          name: String(data.name),
          city: String(data.city),
          status: "pending",
        };
      else if (action === "answer")
        thread.business.questions = thread.business.questions?.map((q) =>
          q.id === data.id ? { ...q, answer: String(data.answer) } : q,
        );
      else if (input.channel === "journey") {
        const c = thread.journeys.cases.find((c) => c.id === data.case);
        if (c) {
          c.revision++;
          c.messages.push({
            id: uuid(next++),
            kind: "human",
            body: String((data.data as Record<string, unknown>)?.text || input.label),
          });
        }
      }
      thread.messages.push({
        id: uuid(next++),
        kind: "event",
        body: String(input.label),
        parts: [],
      });
      result = { state: thread, result: { id: thread.journeys.cases[0]?.id } };
    } else if (op === "assetIntent") {
      const asset: Asset = {
        id: uuid(next++),
        name: String(input.name),
        mime: String(input.mime),
        size_bytes: Number(input.size),
        file_id: "",
        cloud_path: "fixture/private",
      };
      thread.assets.push(asset);
      result = { ...asset, upload: { fullSignedURL: "https://fixture.invalid/upload" } };
    } else if (op === "assetCommit") {
      const asset = thread.assets.find((a) => a.id === input.id);
      if (asset) asset.file_id = "fixture/private";
      result = asset;
    } else if (op === "assetUrl") result = { url: "fixture://private-material" };
    else throw Error(`Unsupported local fixture operation: ${op}`);
    if (writing && requestId) receipts.set(requestId, clone(result));
    return clone(result) as T;
  }
  return { call, bootstrap: () => call<Bootstrap>("bootstrap"), state, ledger };
}
