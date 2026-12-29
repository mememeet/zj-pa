import type {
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
export const uuid = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const fixtureIds = {
  buyer: uuid(1),
  seller: uuid(2),
  broker: uuid(3),
  second: uuid(4),
  case: uuid(20),
};
export const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
export const isIntake = (scenario: string) =>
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
          model: "kimi-k3.2-flash",
          webSearch: true,
          contextWindow: 1000000,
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
