import type { Asset, Bootstrap, Role, Thread } from "@rakazo/contracts/soulmate-client";

declare const __METRO_PREVIEW__: {
  stations: string[];
  target: string;
  plan: unknown;
  map: unknown;
} | null;

import { clone, fixtureIds, fixtureState, isIntake, uuid } from "./fixture-state";

export { fixtureIds, fixtureState };

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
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
    { id: "play", label: "休闲娱乐", short: "休闲娱乐", icon: "compass", available: true },
    {
      id: "work",
      label: "求职招聘",
      short: "求职招聘",
      icon: "briefcase-business",
      available: true,
    },
    { id: "friends", label: "交个朋友", short: "交个朋友", icon: "heart", available: true },
    { id: "food", label: "美食空间", short: "美食空间", icon: "utensils", available: true },
  ];
  const spaceItems: {
    id: string;
    domain: string;
    kind: "offer" | "need";
    title: string;
    summary: string;
    city: string;
    tags: string[];
    visibility: "private" | "published";
    status: "active" | "paused" | "archived";
    updatedAt: string;
  }[] = [
    {
      id: uuid(701),
      domain: "play",
      kind: "need",
      title: "周末找西岸户外咖啡露营搭子",
      summary: "计划周末去上海西岸梦中心逛市集、户外喝咖啡轻露营。",
      city: "上海",
      tags: ["西岸梦中心", "户外咖啡", "周末搭子"],
      visibility: "private",
      status: "active",
      updatedAt: "2026-12-28T10:00:00Z",
    },
  ];
  const spaceMessagesByDomain: Record<
    string,
    { id: string; kind: "user" | "assistant"; body: string; createdAt: string }[]
  > = {
    play: [],
    work: [],
    friends: [],
    food: [],
  };
  const spaceRooms: {
    id: string;
    domain: string;
    status: "open" | "closed";
    myTitle: string;
    peerTitle: string;
    peerSummary: string;
    peerCity: string;
    messages: { id: string; mine: boolean; body: string; createdAt: string }[];
    updatedAt: string;
  }[] = [
    {
      id: uuid(720),
      domain: "play",
      status: "open",
      myTitle: "周末找西岸户外咖啡露营搭子",
      peerTitle: "周六徐汇滨江手冲咖啡露营局（可带装备）",
      peerSummary: "有天幕与手冲咖啡器具，欢迎同城搭子一起聊。",
      peerCity: "上海",
      messages: [
        {
          id: uuid(721),
          mine: false,
          body: "你好，我周六下午也在西岸滨江带手冲装备，欢迎一起喝一杯。",
          createdAt: "2026-12-28T10:10:00Z",
        },
      ],
      updatedAt: "2026-12-28T10:10:00Z",
    },
  ];
  const spaceMatches = () =>
    spaceItems
      .filter((i) => i.visibility === "published")
      .map((i) => ({
        myItemId: i.id,
        myTitle: i.title,
        myKind: i.kind,
        peerItemId: uuid(710),
        peerTitle: "周六徐汇滨江手冲咖啡露营局（可带装备）",
        peerSummary: "同城周末轻露营，有天幕与手冲咖啡器具。",
        peerCity: i.city || "上海",
        peerTags: ["西岸", "露营", "手冲咖啡"],
        peerKind: i.kind === "need" ? "offer" : "need",
        domain: i.domain,
        updatedAt: "2026-12-28T10:05:00Z",
        roomId: spaceRooms[0]?.id || null,
        roomStatus: spaceRooms[0]?.status || null,
        score: 92,
        reason: "同城互补供需，时间与兴趣标签高度吻合",
      }));
  const spaceListPayload = (domain?: string) => ({
    items: domain ? spaceItems.filter((i) => i.domain === domain) : spaceItems,
    matches: domain ? spaceMatches().filter((m) => m.domain === domain) : spaceMatches(),
    rooms: (domain ? spaceRooms.filter((r) => r.domain === domain) : spaceRooms).map((r) => ({
      id: r.id,
      domain: r.domain,
      status: r.status,
      myTitle: r.myTitle,
      peerTitle: r.peerTitle,
      peerSummary: r.peerSummary,
      peerCity: r.peerCity,
      lastMessage: r.messages[r.messages.length - 1]?.body || null,
      messageCount: r.messages.length,
      updatedAt: r.updatedAt,
    })),
    messages: domain ? spaceMessagesByDomain[domain] || [] : [],
  });
  let directSellerVisible = false;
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
      !(op === "space" && ["list", "roomMessages"].includes(String(input.action || ""))) &&
      !(op === "sellerMarket" && ["compare", "video"].includes(String(input.action || ""))) &&
      !(
        op === "directConnect" &&
        ["overview", "inspectListing"].includes(String(input.action || ""))
      ) &&
      !(op === "brokerMatch" && input.action === "overview") &&
      !(op === "billing" && input.action === "status") &&
      ![
        "metroRoutes",
        "bootstrap",
        "state",
        "businessRead",
        "assetUrl",
        "identityStatus",
        "systemMessages",
        "newHome",
        "discoveryResolve",
      ].includes(op);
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
    else if (op === "space") {
      const action = String(input.action || "list");
      const domain = typeof input.domain === "string" ? input.domain : undefined;
      if (action === "list") {
        result = spaceListPayload(domain);
      } else if (action === "chat") {
        const d = domain || "play";
        const text = String(input.text || "").trim();
        spaceMessagesByDomain[d] ||= [];
        const list = spaceMessagesByDomain[d];
        const now = new Date().toISOString();
        const reply = "已记录你的想法并同步整理到「真我空间」，确认后即可发布去匹配互补供需。";
        list.push(
          { id: uuid(next++), kind: "user", body: text, createdAt: now },
          { id: uuid(next++), kind: "assistant", body: reply, createdAt: now },
        );
        result = { domain: d, reply, extractedItem: spaceItems[0] || null, ...spaceListPayload(d) };
      } else if (action === "upsertItem") {
        const now = new Date().toISOString();
        const existing = spaceItems.find((i) => i.id === input.id);
        const item = {
          id: existing?.id || uuid(next++),
          domain: String(input.domain || existing?.domain || "play"),
          kind: (input.kind === "offer" ? "offer" : "need") as "offer" | "need",
          title: String(input.title || existing?.title || "未命名供需"),
          summary: String(input.summary ?? existing?.summary ?? ""),
          city: String(input.city ?? existing?.city ?? "上海"),
          tags: Array.isArray(input.tags) ? (input.tags as string[]) : existing?.tags || [],
          visibility: (input.visibility === "published"
            ? "published"
            : existing?.visibility || "private") as "private" | "published",
          status: "active" as const,
          updatedAt: now,
        };
        if (existing) Object.assign(existing, item);
        else spaceItems.unshift(item);
        result = { item };
      } else if (action === "setVisibility") {
        const item = spaceItems.find((i) => i.id === input.id);
        if (item) {
          item.visibility = input.visibility === "published" ? "published" : "private";
          item.updatedAt = new Date().toISOString();
        }
        result = { item };
      } else if (action === "deleteItem") {
        const idx = spaceItems.findIndex((i) => i.id === input.id);
        if (idx >= 0) spaceItems.splice(idx, 1);
        result = { deleted: true };
      } else if (action === "connect") {
        result = { roomId: spaceRooms[0]?.id || uuid(720) };
      } else if (action === "roomMessages") {
        const room = spaceRooms.find((r) => r.id === input.roomId) || spaceRooms[0];
        result = room
          ? {
              room: { id: room.id, domain: room.domain, status: room.status },
              messages: room.messages,
            }
          : null;
      } else if (action === "sendMessage") {
        const room = spaceRooms.find((r) => r.id === input.roomId) || spaceRooms[0];
        if (room) {
          room.messages.push({
            id: uuid(next++),
            mine: true,
            body: String(input.body || ""),
            createdAt: new Date().toISOString(),
          });
        }
        result = { sent: true };
      } else if (action === "closeRoom") {
        const room = spaceRooms.find((r) => r.id === input.roomId);
        if (room) room.status = "closed";
        result = { closed: true };
      } else {
        result = spaceListPayload(domain);
      }
    } else if (op === "sellerMarket") {
      const action = String(input.action || "");
      if (action === "compare") {
        result = {
          list: [
            {
              title: "宝山阳光里两居（同区同室）",
              city: "上海",
              area: "宝山",
              rooms: "两居",
              price_wan: 455,
            },
            {
              title: "宝山公园里南向两居",
              city: "上海",
              area: "宝山",
              rooms: "两居",
              price_wan: 465,
            },
            {
              title: "宝山新苑精装两居",
              city: "上海",
              area: "宝山",
              rooms: "两居",
              price_wan: 478,
            },
          ],
          catalog: [
            {
              key: "ref-new-1",
              kind: "new_home_product",
              title: "宝山新城示范盘 · 起价参考",
              city: "上海",
              district: "宝山",
              bedrooms: 2,
              price_min_wan: 520,
            },
          ],
        };
      } else if (action === "visibility") {
        result = {
          brokerVisible: Boolean(input.brokerVisible),
          consentVersion: Number(input.consentVersion || 0) + 1,
        };
      } else if (action === "deed") {
        result = { deedVerified: true };
      } else if (action === "correct") {
        result = { ok: true };
      } else {
        result = {};
      }
    } else if (op === "directConnect") {
      const action = String(input.action || "overview");
      const role = thread?.assistant.role || "buyer";
      if (action === "overview") {
        result = {
          role,
          demandId: thread?.business.demand?.id || "",
          demandRevision: thread?.business.demand?.revision || 0,
          demandSummary: thread?.business.demand?.fields || {},
          searchPaused: false,
          sellerVisible: directSellerVisible,
          exactListings:
            role === "buyer"
              ? [
                  {
                    id: state.listing.id,
                    revision: state.listing.revision,
                    title: state.listing.title,
                    city: state.listing.city,
                    area: state.listing.area,
                    rooms: state.listing.rooms,
                    price_wan: state.listing.price_wan,
                    facts: state.listing.facts,
                    reasons: ["同区两居", "预算内"],
                    relaxHints: [],
                  },
                ]
              : [],
          relaxedListings: [],
          relaxAdvice: [],
          myListings: role === "seller" ? thread?.business.list || [] : [],
          buyerLeads: [],
          connects: [],
        };
      } else if (action === "toggleSellerShare") {
        directSellerVisible = Boolean(input.sellerVisible);
        result = { sellerVisible: directSellerVisible };
      } else if (action === "inspectListing") {
        result = {
          listing: state.listing,
          report: {
            criteriaScope: "按已保存公开条件核对 · 私人预算不外传",
            safetyReminder:
              "安全提醒：该房源暂未核验产权证。双方匹配开聊前需完成实名认证；进入看房或交易前，请先确认对方出示不动产权证原件并核验权属。",
            conclusion: "与已保存硬条件较贴合，可核对价格分组与待核项后再决定是否联系卖家。",
            budgetPrivateHint:
              "仅自己可见：挂牌价 450 万位于你的私人预算上限以内，默认提问草稿不会带出你的预算。",
            priceAssessment:
              "同区同室挂牌中位数 465 万（3 条），本套挂牌 450 万；参考目录/新房起价 1 条已单列不混算。",
            priceEvidence: {
              sameCohort: [{ priceWan: 455 }, { priceWan: 465 }, { priceWan: 478 }],
              otherListings: [],
              catalogItems: [{ title: "宝山新城示范盘", priceWan: 520 }],
            },
            verified: ["区域与户型匹配：上海宝山 · 两居", "公开挂牌 450 万元"],
            gaps: ["是否满五唯一及税费归属", "产权抵押与户口迁出情况", "具体可看房时段"],
            preViewingChecklist: [
              "现场核验不动产权证原件与产权人身份一致",
              "核实实际采光、通风与周边噪音情况",
              "确认车位配比、物业费及房屋维修记录",
            ],
            privacyNotice: "发送给卖家的草稿仅含公开核实问题，不包含你的私人预算与聊天记录。",
            suggestedQuestion: "你好，想核实一下这套两居是否满五唯一、产权清晰，周末方便看房吗？",
          },
        };
      } else {
        result = { ok: true };
      }
    } else if (op === "brokerMatch") {
      result = { approved: true, listings: [], demands: [], matchNotice: "" };
    } else if (op === "billing") {
      result = { active: false, canSubscribe: true };
    } else if (op === "identityStatus") {
      result = { realName: "unverified", authorized: false, isolated: false };
    } else if (op === "systemMessages" || op === "markSystemMessagesRead") {
      result = { unread_count: 0, latest_unread: null, items: [] };
    } else if (op === "newHome" || op === "contactFeedback" || op === "discoveryResolve") {
      result = { ok: true, items: [], submitted: true };
    } else throw Error(`Unsupported local fixture operation: ${op}`);
    if (writing && requestId) receipts.set(requestId, clone(result));
    return clone(result) as T;
  }
  return { call, bootstrap: () => call<Bootstrap>("bootstrap"), state, ledger };
}
