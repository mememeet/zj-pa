import type {
  Bootstrap,
  BrokerBoardItem,
  CatalogItem,
  Listing,
  OverviewState,
  Thread,
} from "@rakazo/contracts/soulmate-client";
import { confirmedSummary } from "./assistant-summary";
import type { BuyerCard, propertyChoice } from "./buyer-details";
import { buyerNames, buyerView, listingCard, renderBuyer } from "./buyer-details";
import { available, calendarPermission, renderConnectors } from "./connectors";
import type { CaseSnapshot } from "./detail-case";
import { caseStatus, renderCase } from "./detail-case";
import { fields, names, status } from "./detail-values";
import { intakeSummary } from "./intake";
import { propertyView } from "./property-cards";
import { renderPrivateHomes, sellerCard } from "./seller-home";

export interface Field {
  key: string;
  label: string;
  type?: string;
  value?: string;
  required?: boolean;
  options?: { value: string; label: string }[];
  when?: { key: string; value: string };
  sensitive?: boolean;
}
export interface Action {
  formId?: string;
  note?: string;
  submitLabel?: string;
  label: string;
  fields?: Field[];
  consent?: string;
  run: (values: Record<string, string>) => Promise<void>;
}
export interface Row {
  propertyKey?: string;
  key: string;
  kind:
    | "text"
    | "heading"
    | "action"
    | "transit"
    | "map"
    | "checklist"
    | "image"
    | "fact"
    | "record"
    | "property"
    | "radio"
    | "connector"
    | "toggle"
    | "summary"
    | "timeline"
    | "quote"
    | "price";
  label: string;
  value?: string;
  image?: string;
  original?: string;
  group?: string;
  marker?: { latitude: number; longitude: number; id: number; title: string };
  selectable?: boolean;
  selected?: boolean;
  icon?: string;
  caption?: string;
  body?: string;
  price?: string;
  badge?: string;
  actionKey?: string;
  selectionKey?: string;
  actions?: { key: string; label: string; destructive?: boolean }[];
  steps?: { label: string; done: boolean }[];
  variant?: "primary" | "outline" | "text" | "row";
}
export interface DetailClient {
  call<T = Thread>(op: string, input?: Record<string, unknown>): Promise<T>;
}
const titles: Record<string, string> = {
  my: "我的",
  overviewPermissions: "数据与授权",
  memories: "我的记忆",
  connections: "连接器",
  models: "模型服务",
  connector: "连接器",
  appearance: "外观",
  notifications: "通知",
  progress: "安家事项",
  demand: "找房条件",
  properties: "匹配房源",
  propertyMap: "地图看房",
  listing: "房源详情",
  selected: "已选房源",
  verify: "核实在售情况",
  compare: "房源对比",
  mortgage: "房贷试算",
  seller: "我的房屋",
  broker: "经纪服务",
  case: "事项详情",
  assets: "我的素材",
};

export class Details {
  kind = "";
  id = "";
  rows: Row[] = [];
  title = "";
  calendarAccess: boolean | undefined;
  actions = new Map<string, Action>();
  catalog: CatalogItem[] = [];
  pending: CatalogItem[] = [];
  similar: CatalogItem[] = [];
  listings: Listing[] = [];
  selection = new Set<string>();
  board: BrokerBoardItem[] = [];
  detail: CatalogItem | null = null;
  published?: Listing;
  loading = false;
  editIntake?: () => void;
  chooseProperty?: (property: ReturnType<typeof propertyChoice>) => void;
  viewing?: { key: string; text: string };
  brokerSeed?: Partial<Record<"name" | "city" | "organization", string>>;
  notice = "";
  overview: OverviewState | undefined;
  total = 0;
  offset = 0;
  filters: Record<string, string> | null = null;
  constructor(
    public client: DetailClient,
    public boot: Bootstrap,
    public thread: Thread | undefined,
    private changed: (thread?: Thread, boot?: Bootstrap) => void,
    public navigate: (kind: string, id?: string) => Promise<void>,
    public preference: (value: string) => void,
    public logout: () => void,
  ) {}
  row(kind: Row["kind"], label: string, value?: string) {
    this.rows.push({
      key: `row-${this.rows.length}`,
      kind,
      label,
      ...(value ? { value } : {}),
    });
  }
  action(label: string, run: Action["run"], form: Field[] = [], consent?: string) {
    const key = this.command(label, run, form, consent);
    this.rows.push({ key, kind: "action", label, variant: "row" });
    return key;
  }
  command(label: string, run: Action["run"], form: Field[] = [], consent?: string) {
    const key = `action-${this.actions.size}`;
    this.actions.set(key, { label, run, fields: form, consent });
    return key;
  }
  button(
    label: string,
    run: Action["run"],
    form: Field[] = [],
    consent?: string,
    icon?: string,
    variant: Row["variant"] = "primary",
  ) {
    const key = this.command(label, run, form, consent);
    this.rows.push({ key, kind: "action", label, icon, variant });
    return key;
  }
  link(label: string, kind: string, id?: string) {
    const key = this.action(label, () => this.navigate(kind, id));
    const icons: Record<string, string> = {
      memories: "brain",
      appearance: "palette",
      notifications: "bell",
      connections: "grid-2x2",
      models: "plug",

      assets: "file-text",
      overviewPermissions: "shield-check",
      demand: "house",
      properties: "grid-2x2",
      seller: "building-2",
      broker: "briefcase-business",
      mortgage: "house",
    };
    const row = this.rows.find((r) => r.key === key);
    if (row) row.icon = icons[kind];
  }
  heading(text: string) {
    this.row("heading", text);
  }
  text(text: string) {
    if (text) this.row("text", text);
  }
  facts(value: Record<string, unknown>) {
    for (const [key, val] of Object.entries(value))
      if (val !== null && val !== undefined && val !== "")
        this.row(
          "fact",
          (this.kind === "demand" ? buyerNames[key] : names[key]) || "其他",
          String(val),
        );
  }
  async read<T>(channel: string, action: string, input: Record<string, unknown> = {}) {
    return (
      await this.client.call<{ result: T }>("businessRead", {
        assistantId: this.thread!.assistant.id,
        channel,
        action,
        input,
      })
    ).result;
  }
  async business(channel: string, action: string, input: Record<string, unknown>, label: string) {
    const value = await this.client.call<{
      state: Thread;
      result: { id?: string };
    }>("business", {
      assistantId: this.thread!.assistant.id,
      channel,
      action,
      input,
      label,
    });
    this.thread = value.state;
    this.changed(value.state);
    return value.result;
  }
  async refreshBoot(op: string, input: Record<string, unknown>) {
    this.boot = await this.client.call<Bootstrap>(op, input);
    this.changed(undefined, this.boot);
  }
  connectionForm(id?: string) {
    const c = this.boot.connections.find((c) => c.id === id),
      local = c?.settings.execution === "local";
    const form: Field[] = [
      { key: "label", label: "连接名称", value: c?.label, required: true },
      ...(!local
        ? [
            {
              key: "baseUrl",
              label: "服务地址",
              value: c?.settings.baseUrl,
              required: true,
              type: "url",
            },
          ]
        : []),
      {
        key: "model",
        label: "模型名称",
        value: c?.settings.model,
        required: true,
      },
      ...(!local
        ? [
            {
              key: "contextWindow",
              label: "上下文容量（按模型支持填写）",
              value: String(c?.settings.contextWindow || 16384),
              type: "number",
            },
            ...(c?.settings.reasoningEffort
              ? [
                  {
                    key: "reasoningEffort",
                    label: "思考强度（需模型支持）",
                    value: c.settings.reasoningEffort,
                    options: [
                      { value: "low", label: "低" },
                      { value: "high", label: "高" },
                      { value: "max", label: "最高" },
                    ],
                  },
                ]
              : [
                  {
                    key: "thinkingMode",
                    label: "思考模式（需模型支持）",
                    value: c?.settings.thinkingMode || "default",
                    options: [
                      { value: "default", label: "使用模型默认值" },
                      { value: "disabled", label: "关闭思考" },
                      { value: "enabled", label: "开启思考" },
                    ],
                  },
                ]),
            {
              key: "secret",
              label: c ? "新密钥（留空保留）" : "连接密钥",
              type: "password",
              required: !c,
              sensitive: true,
            },
          ]
        : []),
      {
        key: "scope",
        label: "允许使用的知己",
        value: c ? "current" : "all",
        required: true,
        options: [
          ...(c ? [{ value: "current", label: "保留当前授权范围" }] : []),
          { value: "all", label: "当前所有知己" },
          ...this.boot.assistants.map((a) => ({ value: a.id, label: a.name })),
        ],
      },
    ];
    return this.command(
      c ? "编辑连接" : "添加模型连接",
      async (values) => {
        const settings = {
          ...c?.settings,
          execution: local ? "local" : "cloud",
          baseUrl: values.baseUrl || c?.settings.baseUrl,
          model: values.model,
          contextWindow: Number(values.contextWindow) || c?.settings.contextWindow,
        } as Bootstrap["connections"][number]["settings"];
        delete settings.thinkingMode;
        delete settings.reasoningEffort;
        if (values.thinkingMode && values.thinkingMode !== "default")
          settings.thinkingMode = values.thinkingMode as "enabled" | "disabled";
        if (values.reasoningEffort)
          settings.reasoningEffort = values.reasoningEffort as "low" | "high" | "max";
        await this.refreshBoot("saveConnection", {
          ...(c ? { id: c.id } : {}),
          label: values.label,
          settings,
          secret: values.secret || "",
          assistantIds:
            values.scope === "current"
              ? c?.assistant_ids || []
              : values.scope === "all"
                ? this.boot.assistants.map((a) => a.id)
                : [values.scope],
        });
      },
      form,
    );
  }
  async load(kind: string, id = "") {
    this.kind = kind;
    this.id = id;
    this.actions.clear();
    this.rows = [];
    if (
      (kind === "connections" || (kind === "connector" && id === "calendar")) &&
      available("addPhoneCalendar")
    )
      this.calendarAccess = await calendarPermission();
    if (this.thread && kind === "properties" && !this.filters) {
      const { city, area } = intakeSummary(this.thread).fields;
      const search = id === "chat" ? this.thread.propertyCards : undefined;
      const current = id === "chat" ? this.thread.lastSearch : undefined;
      const searchCity = search?.applied?.city || current?.fields?.city || city;
      if (searchCity)
        await this.search({
          city: searchCity,
          district:
            search?.applied?.district ?? (current ? current.fields?.area || "" : area || ""),
          ...(current && (!search || current.messageId === search.messageId)
            ? { searchMessageId: current.messageId }
            : {}),
          query: search?.query || "",
        });
    }
    this.detail = null;
    this.published = undefined;
    if (this.thread && id && ["listing", "selected", "verify", "mortgage"].includes(kind)) {
      if (id.startsWith("published:")) {
        this.published = await this.findListing(id);
      } else {
        const item = await this.read<CatalogItem>("catalog", "catalogDetail", {
          key: id,
          ...(this.thread.business.demand ? { demand: this.thread.business.demand.id } : {}),
        });
        if (item?.key === id) this.detail = item;
      }
    }
    if (this.thread && kind === "broker" && this.thread.business.broker?.status === "approved")
      this.board = await this.read<BrokerBoardItem[]>("business", "board");
    if (kind === "overviewPermissions")
      this.overview = await this.client.call<OverviewState>("overviewState");
    this.render();
  }
  private async readListings(values: Record<string, string>) {
    const demand = this.thread?.business.demand;
    const result = await this.read<{ list: Listing[]; pending?: Listing[]; similar?: Listing[] }>(
      "business",
      "listings",
      {
        city: values.city,
        district: values.district || "",
        query: values.query || "",
        overrideLocation: values.overrideLocation || "",
        ...(values.searchMessageId ? { searchMessageId: values.searchMessageId } : {}),
        ...(demand ? { demand: demand.id } : {}),
      },
    );
    return [...(result.list || []), ...(result.pending || []), ...(result.similar || [])].filter(
      (l) => !l.status || l.status === "published",
    );
  }
  async findListing(key: string) {
    const thread = this.thread!;
    const city = thread.lastSearch?.fields?.city || intakeSummary(thread).fields.city || "";
    const listings = await this.readListings(
      this.filters || {
        city,
        ...(thread.lastSearch ? { searchMessageId: thread.lastSearch.messageId } : {}),
      },
    );
    return listings.find((l) => `published:${l.id}` === key);
  }
  async search(values: Record<string, string>, more = false) {
    const offset = more ? this.offset + 30 : 0;
    const demand = this.thread?.business.demand;
    const [catalog, published] = await Promise.all([
      this.read<{
        list: CatalogItem[];
        pending?: CatalogItem[];
        similar?: CatalogItem[];
        total?: number;
        notice?: string;
      }>("catalog", "catalogSearch", {
        ...values,
        ...(demand ? { demand: demand.id, revision: demand.revision } : {}),
        limit: 30,
        offset,
      }),
      this.readListings(values),
    ]);
    if (!more) this.selection.clear();
    this.offset = offset;
    this.filters = { ...values };
    this.catalog = more ? [...this.catalog, ...catalog.list] : catalog.list;
    if (!more)
      this.pending = (catalog.pending || []).map((x) => ({
        ...x,
        pending: true,
      }));
    if (!more) this.similar = catalog.similar || [];
    this.listings = published;
    this.total = catalog.total || 0;
    this.notice = catalog.notice || "";
  }
  caseAction(
    c: CaseSnapshot,
    label: string,
    op: string,
    data: Record<string, unknown> = {},
    form: Field[] = [],
    consent?: string,
  ) {
    const key = this.action(
      label,
      async (values) => {
        const payload: Record<string, unknown> = { ...data, ...values };
        for (const key of ["price", "fee", "version", "appointment_revision", "terms_version"])
          if (payload[key] !== undefined && payload[key] !== "")
            payload[key] = Number(payload[key]);
        if (op === "bookingAccept") {
          if (!["true", "false"].includes(values.accept)) throw Error("请选择是否接受新时间。");
          payload.accept = values.accept === "true";
        }
        if (typeof payload.time === "string" && payload.time) {
          const parsed = new Date(`${payload.time.replace(" ", "T")}+08:00`);
          if (!Number.isFinite(parsed.getTime())) throw Error("请填写有效的北京时间。");
          if (parsed.getTime() <= Date.now()) throw Error("请选择未来的看房时间。");
          payload.time = parsed.toISOString();
        }
        await this.business(
          "journey",
          op,
          { case: c.id, revision: c.revision, data: payload },
          label,
        );
      },
      form,
      consent,
    );
    if (["book", "bookingReply", "bookingAccept"].includes(op)) {
      const action = this.actions.get(key)!;
      action.formId = `${op}:${c.id}:${c.revision}`;
      const listing = c.listing_id;
      if (op === "book" && listing && this.viewing?.key === `published:${listing}`)
        action.note = this.viewing.text;
    }
  }
  render() {
    this.rows = [];
    this.actions.clear();
    this.title = titles[this.kind] || "详情";
    const t = this.thread,
      b = this.boot,
      d = t?.business.demand;
    if (this.kind === "overviewPermissions") {
      this.heading("默认可读");
      this.text("本人各领域的已确认信息与会话状态。");
      this.heading("按需授权");
      this.text("聊天原文与私人记忆，仅按你确认的来源、范围和时效读取。");
      for (const grant of this.overview?.grants || []) {
        const source = b.assistants.find((a) => a.id === grant.assistantId);
        this.row(
          "fact",
          source?.name || "安家知己",
          `${grant.scopes.map((s) => (s === "memory" ? "私人记忆" : "聊天原文")).join("、")} · ${grant.active ? "授权中" : grant.revoked ? "已撤销" : "已失效"}`,
        );
        if (grant.active)
          this.button(
            "撤销这条授权",
            async () => {
              this.overview = await this.client.call<OverviewState>("overviewRevoke", {
                grantId: grant.id,
              });
            },
            [],
            undefined,
            "shield-check",
            "outline",
          );
      }
      if (!this.overview?.grants.length) this.text("还没有额外授权记录。");
      return;
    }
    if (this.kind === "my") {
      this.action(
        "修改总览知己名称",
        async (values) => {
          await this.client.call("overviewName", { name: values.name });
          await this.refreshBoot("bootstrap", {});
        },
        [
          {
            key: "name",
            label: "知己的名字",
            value: b.overview?.name || "",
            required: true,
          },
        ],
      );
      this.link("数据与授权", "overviewPermissions");
      for (const [label, kind] of [
        ["我的记忆", "memories"],
        ["我的素材", "assets"],
        ["外观", "appearance"],
        ["通知", "notifications"],
      ])
        this.link(label, kind);
      this.button(
        "退出当前工作区",
        async () => this.logout(),
        [],
        "退出后将返回首页。",
        "log-out",
        "text",
      );
      return;
    }
    if (this.kind === "appearance") {
      this.text("选择外观");
      for (const [value, label] of [
        ["light", "白色"],
        ["dark", "深色"],
        ["system", "跟随系统"],
      ]) {
        const key = this.command(label, async () => {
          await this.refreshBoot("preferences", { appearance: value });
          this.preference(value);
        });
        this.rows.push({
          key,
          kind: "radio",
          label,
          selected: (b.preferences.appearance || "light") === value,
          icon: { light: "sun", dark: "moon", system: "monitor" }[value],
        });
      }
      return;
    }
    if (this.kind === "notifications") {
      this.text("重新进入或切回小程序时，自动更新事项进展。");
      const key = this.command("保存事项通知偏好", async () =>
        this.refreshBoot("preferences", {
          notifications: !b.preferences.notifications,
        }),
      );
      this.rows.push({
        key,
        kind: "toggle",
        label: "保存事项通知偏好",
        selected: !!b.preferences.notifications,
      });
      this.text("微信订阅通知尚未开通。");
      return;
    }
    if (this.kind === "connections" || this.kind === "connector") return renderConnectors(this);
    if (this.kind === "models") {
      this.text("选择可使用连接的知己。保存配置不会发起模型请求。");
      for (const c of b.connections) {
        const edit = this.connectionForm(c.id);
        const remove = this.command(
          "移除连接",
          () => this.refreshBoot("deleteConnection", { id: c.id }),
          [],
          "我确认移除此连接，已授权的知己将不能继续使用它。",
        );
        this.rows.push({
          key: `connection-${c.id}`,
          kind: "record",
          label: c.label,
          caption: c.settings.model,
          body:
            c.assistant_ids
              .map((id) => b.assistants.find((a) => a.id === id)?.name)
              .filter(Boolean)
              .join(" · ") || "尚未授权知己",
          actions: [
            { key: edit, label: "编辑" },
            { key: remove, label: "移除", destructive: true },
          ],
        });
      }
      const add = this.connectionForm();
      this.rows.push({
        key: add,
        kind: "action",
        label: "添加连接",
        icon: "plus",
        variant: "outline",
      });
      return;
    }
    if (this.kind === "memories") {
      this.text("小安只使用你允许的全局记忆和当前知己的记忆。");
      for (const m of b.memories) {
        const edit = this.command(
          "编辑记忆",
          async (v) =>
            this.refreshBoot("saveMemory", {
              id: m.id,
              text: v.text,
              ...(m.assistant_id ? { assistantId: m.assistant_id } : {}),
            }),
          [
            {
              key: "text",
              label: "记忆内容",
              type: "textarea",
              required: true,
              value: m.body,
            },
          ],
        );
        const remove = this.command(
          "删除记忆",
          async () => this.refreshBoot("deleteMemory", { id: m.id }),
          [],
          "删除后，小安将不再使用这条记忆。",
        );
        this.rows.push({
          key: `memory-${m.id}`,
          kind: "record",
          label: "",
          caption: m.assistant_id
            ? b.assistants.find((a) => a.id === m.assistant_id)?.name || "知己"
            : "所有知己",
          body: m.body,
          actions: [
            { key: edit, label: "编辑" },
            { key: remove, label: "删除", destructive: true },
          ],
        });
      }
      this.button(
        "添加记忆",
        async (v) =>
          this.refreshBoot("saveMemory", {
            text: v.text,
            ...(v.scope !== "all" ? { assistantId: v.scope } : {}),
          }),
        [
          { key: "text", label: "记忆内容", type: "textarea", required: true },
          {
            key: "scope",
            label: "使用范围",
            value: t?.assistant.id || "all",
            required: true,
            options: [
              { value: "all", label: "所有知己" },
              ...b.assistants.map((a) => ({ value: a.id, label: a.name })),
            ],
          },
        ],
        undefined,
        "plus",
        "outline",
      );
      return;
    }
    if (!t) {
      this.text("请先选择一位知己。");
      return;
    }
    if (this.kind === "assets") {
      for (const asset of t.assets)
        this.rows.push({
          key: asset.id,
          kind: "action",
          label: asset.name,
          value: "打开素材",
          icon: asset.mime.startsWith("image/") ? "image" : "file-text",
          variant: "row",
        });
      if (!t.assets.length) this.text("在对话中添加图片、视频、PDF 或文本素材。");
      return;
    }
    if (this.kind === "progress") {
      const roleTitle = { buyer: "买房知己", seller: "卖房知己", broker: "经纪服务" }[
        t.assistant.role
      ];
      this.heading(t.assistant.name || roleTitle);
      if (t.assistant.name && t.assistant.name !== roleTitle) this.text(roleTitle);
      if (t.assistant.role === "buyer") {
        const summary = confirmedSummary(t.assistant, d?.fields);
        if (summary) this.row("fact", "已确认条件", summary);
        if (summary || d) this.link("我的购房需求", "demand");
        this.link("查看房源", "properties");
      } else if (t.assistant.role === "seller") {
        if (sellerCard(t)) this.link("我的房屋", "seller");
      } else this.link("经纪服务", "broker");
      if (t.journeys.cases.length) this.heading("事项进展");
      for (const c of t.journeys.cases) this.link(`${c.title} · ${caseStatus(c)}`, "case", c.id);
      if (!t.journeys.cases.length) this.text("新的安家进展会整理在这里。");
      return;
    }
    if (this.kind === "propertyMap") return;
    if (
      ["demand", "properties", "listing", "selected", "verify", "compare", "mortgage"].includes(
        this.kind,
      )
    )
      return renderBuyer(this, t);
    if (this.kind === "seller") {
      renderPrivateHomes(this, t);
      for (const row of this.rows) {
        if (row.kind === "record" && t.assets?.some((asset) => asset.id === row.key))
          row.kind = "action";
      }
      if (sellerCard(t))
        this.rows.push({
          key: "seller-photos",
          kind: "checklist",
          label: "拍哪些照片，怎么选封面？",
          body: "先拍客厅全景，再拍卧室、厨房、卫生间和阳台。白天取景，保持画面水平，保留真实采光。\n\n封面优先选能看清空间布局的横图。发送前请遮挡人脸、门牌、证件和私人照片。",
        });
      if (sellerCard(t))
        this.rows.push({
          kind: "checklist",
          key: "seller-check",
          label: "带看前准备什么",
          body: "核对挂牌价和到手价，单列车位、家具和家电。\n\n按房间准备近期实拍，遮挡证件和私人信息。\n\n整理朝向、采光、噪声、维修记录与每月费用，留出可带看时段。",
        });
      for (const l of t.business.list || []) {
        const actions: NonNullable<Row["actions"]> = [];
        const pending = l.status === "pending";
        if (l.status !== "withdrawn")
          actions.push({
            key: this.command(
              pending ? "撤回审核" : "下架房屋",
              async () => {
                await this.business(
                  "business",
                  "unlist",
                  { listing: l.id, revision: l.revision },
                  pending ? "撤回审核" : "下架房屋",
                );
              },
              [],
              pending ? "我确认撤回本次房屋审核申请。" : "我确认下架该房屋，相关对接按原规则处理。",
            ),
            label: pending ? "撤回审核" : "下架",
            destructive: true,
          });
        this.rows.push({
          key: `listing-${l.id}`,
          kind: "record",
          label: l.title,
          caption: [l.city, l.area, l.rooms].filter(Boolean).join(" · "),
          price: `${l.price_wan} 万元`,
          badge: status(l.status || "pending"),
          body: l.facts,
          actions,
        });
      }
      for (const q of t.business.questions || []) {
        const actions: NonNullable<Row["actions"]> = [];
        if (!q.answer)
          actions.push({
            key: this.command(
              "回复咨询",
              async (v) => {
                await this.business(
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
        this.rows.push({
          key: `question-${q.id}`,
          kind: "record",
          label: q.title,
          body: [q.question, q.answer].filter(Boolean).join("\n"),
          actions,
        });
      }
      return;
    }
    if (this.kind === "broker") {
      const broker = t.business.broker;
      const info = intakeSummary(t);
      if (broker) {
        this.rows.push({
          key: "broker-summary",
          kind: "summary",
          label: broker.name,
          value: [info.serviceLocation, broker.organization, status(broker.status)]
            .filter(Boolean)
            .join(" · "),
        });
        if (broker.review_note) this.text(broker.review_note);
        if (broker.status === "approved")
          this.rows.push({
            kind: "checklist",
            key: "service-check",
            label: "接待与带看核对单",
            body: "先问预算上限、可接受板块和不可妥协的条件。\n\n对齐项目、分期、楼栋和房号。分清参考起价与单套报价、样板间与合同交标、规划与现状。\n\n核对客户授权和时间，记录待确认事项及下次反馈日期。",
          });
        if (broker.status === "approved" && !this.board.length)
          this.text("暂时没有可跟进的授权需求。");
      } else if (info.started)
        this.text(
          [info.serviceLocation, info.service.name, info.service.organization]
            .filter(Boolean)
            .join(" · "),
        );
      if (info.editable) {
        const applyKey = this.button(
          broker ? "补正并重新提交" : "提交服务资料",
          async (v) => {
            await this.business(
              "business",
              "applyBroker",
              { ...v, agreed: true },
              "提交经纪服务资料",
            );
          },
          fields(["name", "city", "organization", "verificationRef"], {
            name: this.brokerSeed?.name?.trim() || info.service.name,
            city: this.brokerSeed?.city?.trim() || info.service.city,
            organization: this.brokerSeed?.organization?.trim() || info.service.organization,
          }).map((f) =>
            f.key === "verificationRef"
              ? {
                  ...f,
                  sensitive: true,
                  label: "核验资料凭据（请勿填写证件号码）",
                }
              : f,
          ),
          "我同意服务约定，确认提交真实资料并等待审核。",
        );
        const action = this.actions.get(applyKey);
        if (action) action.submitLabel = broker ? "重新提交审核" : "提交审核";
      }
      if (broker?.status === "approved")
        for (const item of this.board) {
          const apply = this.command(
            "申请跟进需求",
            async () => {
              await this.business("business", "offer", { handoff: item.id }, "申请跟进需求");
            },
            [],
            "我确认可在授权范围内为该需求提供服务。",
          );
          this.rows.push({
            key: `board-${item.id}`,
            kind: "record",
            label: "客户找房需求",
            body: Object.values(item.summary || {}).join(" · "),
            actions: [{ key: apply, label: "申请跟进" }],
          });
        }
      if (broker?.status === "approved" && t.journeys.cases.length) {
        this.heading("跟进事项");
        for (const c of t.journeys.cases) this.link(`${c.title} · ${caseStatus(c)}`, "case", c.id);
      }
      return;
    }
    if (this.kind === "case") {
      const c = t.journeys.cases.find((item) => item.id === this.id);
      if (c) renderCase(this, c);
      else this.text("这项事项暂时无法访问。");
    }
  }
  candidates(): BuyerCard[] {
    return [...this.catalog, ...this.pending, ...this.similar, ...this.listings.map(listingCard)];
  }
  compared() {
    return this.id === "chat"
      ? this.thread?.propertyCards?.items || []
      : this.candidates().filter((x) => this.selection.has(x.key));
  }
  shareText() {
    if (this.kind === "demand" && this.thread?.business.demand)
      return (
        "找房条件\n" +
        Object.entries(this.thread.business.demand.fields)
          .map(([k, v]) => `${buyerNames[k] || "条件"}：${v}`)
          .join("\n")
      );
    if (this.kind === "listing" && this.detail)
      return [
        this.detail.title,
        this.detail.city,
        this.detail.district,
        propertyView(this.detail).price,
        "来源资料，具体信息需核实。",
      ]
        .filter(Boolean)
        .join("\n");
    if (this.kind === "case") {
      const c = this.thread?.journeys.cases.find((c) => c.id === this.id);
      if (c) return `${c.title}\n参考总价：${c.price_wan}万元\n进展：${caseStatus(c)}`;
    }
    if (this.kind === "compare")
      return (
        "房源对比\n" +
        this.compared()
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
}
