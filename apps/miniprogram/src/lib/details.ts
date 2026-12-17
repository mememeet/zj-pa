import type {
  Bootstrap,
  BrokerBoardItem,
  CatalogItem,
  CreditProfile,
  CreditSummary,
  Listing,
  OverviewState,
  SystemMessagesResponse,
  Thread,
} from "@rakazo/contracts/soulmate-client";
import { confirmedSummary } from "./assistant-summary";
import { loadBrokerReviews, renderBrokerReviews } from "./broker-intake";
import { brokerRoleLabel, certTypeLabel, returnFieldLabels } from "./broker-onboarding";
import type { BuyerCard, propertyChoice } from "./buyer-details";
import { buyerNames, buyerView, listingCard, renderBuyer } from "./buyer-details";
import { available, calendarPermission, renderConnectors } from "./connectors";
import { COMMUNITY_CHARTER, formatCreditScore } from "./credit";
import type { CaseSnapshot } from "./detail-case";
import { caseStatus, renderCase, renderSellerCases } from "./detail-case";
import { names, status } from "./detail-values";
import { intakeSummary } from "./intake";
import { findMandateListing, hasMandateWork, loadMandates, renderMandates } from "./mandates";
import { propertyView } from "./property-cards";
import { renderSeller, sellerCard } from "./seller-home";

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
  credit: "我的信用分与社区公约",
  systemMessages: "系统消息",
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
  brokerReviews: "经纪人入驻审核",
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
  brokerSeed?: Partial<Record<"name" | "city" | "organization" | "area", string>>;
  notice = "";
  overview: OverviewState | undefined;
  creditProfile: CreditProfile | undefined;
  systemMessages: SystemMessagesResponse | undefined;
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
      credit: "shield-check",
      systemMessages: "bell",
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
          (this.kind === "demand" ? buyerNames[key] : names[key]) ||
            (/[\u4e00-\u9fff]/.test(key) ? key : "其他"),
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
    if (this.kind === "demand" && action === "save") await loadMandates(this);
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
  showMandates() {
    renderMandates(this);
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
    if (kind === "brokerReviews" && this.boot.brokerReviewer) await loadBrokerReviews(this);
    if (this.thread && ["broker", "seller", "demand"].includes(kind)) await loadMandates(this);
    if (kind === "overviewPermissions")
      this.overview = await this.client.call<OverviewState>("overviewState");
    if (kind === "credit") {
      this.creditProfile = await this.client.call<CreditProfile>("creditProfile");
      this.boot = { ...this.boot, credit: this.creditProfile.summary };
      this.changed(undefined, this.boot);
    }
    if (kind === "systemMessages") {
      this.systemMessages = await this.client.call<SystemMessagesResponse>("systemMessages");
      this.boot = {
        ...this.boot,
        system_messages: {
          unread_count: this.systemMessages.unread_count,
          latest_unread: this.systemMessages.items.find((x) => !x.read_at) || null,
        },
      };
      this.changed(undefined, this.boot);
    }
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
    return listings.find((l) => `published:${l.id}` === key) ?? findMandateListing(this, key);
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
        if (op === "close") {
          if (!payload.reason && typeof payload.text === "string") payload.reason = payload.text;
          if (payload.mutual_release === "true") payload.mutual_release = true;
          else if (payload.mutual_release === "false") payload.mutual_release = false;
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
    if (this.kind === "brokerReviews") {
      if (b.brokerReviewer) renderBrokerReviews(this);
      else this.text("当前账号没有审核权限。");
      return;
    }
    if (this.kind === "systemMessages") {
      const box = this.systemMessages;
      const items = box?.items || [];
      const unread = box?.unread_count || 0;
      this.rows.push({
        key: "sysmsg-summary",
        kind: "summary",
        label: unread > 0 ? `${unread} 条未读` : "全部已读",
        caption: "系统消息（信用变动 · 违约提醒 · 申诉结果）",
        value: b.credit
          ? `当前主账号信用分 ${b.credit.score_text}（${b.credit.tier_label}）`
          : "主账号实时推送",
      });
      if (unread > 0) {
        this.button(
          "全部标为已读",
          async () => {
            this.systemMessages = await this.client.call<SystemMessagesResponse>(
              "markSystemMessagesRead",
              { all: true },
            );
            this.boot = {
              ...this.boot,
              system_messages: { unread_count: 0, latest_unread: null },
            };
            this.changed(undefined, this.boot);
          },
          [],
          undefined,
          "check",
          "outline",
        );
      }
      this.link("查看我的信用分与完整公约", "credit");
      this.heading("消息列表");
      if (!items.length) {
        this.text(
          "暂无系统消息。当账号发生信用加分、扣分、反悔、限权、清出或申诉结果时，将实时推送到这里。",
        );
        return;
      }
      for (const msg of items) {
        const actions: NonNullable<Row["actions"]> = [];
        if (!msg.read_at) {
          actions.push({
            key: this.command("标为已读", async () => {
              this.systemMessages = await this.client.call<SystemMessagesResponse>(
                "markSystemMessagesRead",
                { id: msg.id },
              );
              this.boot = {
                ...this.boot,
                system_messages: {
                  unread_count: this.systemMessages.unread_count,
                  latest_unread: this.systemMessages.items.find((x) => !x.read_at) || null,
                },
              };
              this.changed(undefined, this.boot);
            }),
            label: "标为已读",
          });
        }
        actions.push({
          key: this.command(msg.meta?.can_appeal ? "查看并申诉" : "查看信用明细", async () => {
            await this.navigate("credit");
          }),
          label: msg.meta?.can_appeal ? "去申诉" : "信用明细",
          destructive: msg.severity === "danger",
        });
        this.rows.push({
          key: `sysmsg-${msg.id}`,
          kind: "record",
          label: msg.title,
          caption: `${msg.read_at ? "已读" : "未读"} · ${msg.created_at.slice(0, 16).replace("T", " ")}`,
          badge:
            msg.severity === "danger"
              ? "严重提醒"
              : msg.severity === "warning"
                ? "扣分提醒"
                : msg.severity === "positive"
                  ? "加分/恢复"
                  : "通知",
          body: msg.body,
          actions,
        });
      }
      return;
    }
    if (this.kind === "credit") {
      const summary = this.creditProfile?.summary || b.credit;
      const scoreText = summary ? summary.score_text : formatCreditScore(80);
      const tierLabel = summary?.tier_label || "信用良好";
      this.rows.push({
        key: "credit-summary",
        kind: "summary",
        label: scoreText,
        caption: "个人主账号信用分（全角色共用）",
        value: `${tierLabel} · 满分 100 分（初始 80 分）`,
      });
      this.row(
        "fact",
        "终身反悔机会",
        summary?.regret_used ? "已使用（0 / 1 次）" : "剩余 1 / 1 次（首次毁约扣 5 分）",
      );
      this.row(
        "fact",
        "社区公约状态",
        summary?.charter_accepted ? `已签署（${summary.charter_version || "v1"}）` : "待签署",
      );
      if (summary?.status === "expelled") {
        this.text(
          "该账号因发布虚假信息等严重违约已被清出平台；如认为误判，可在下方记录 7 日内申诉。",
        );
      } else if (summary?.status === "restricted") {
        this.text("当前处于信用受限状态，暂时无法发起新发布、新对接或新成交。");
      }
      if (summary && !summary.charter_accepted) {
        this.button(
          "同意并签署《安家社区公约》",
          async () => {
            const res = await this.client.call<{ credit: CreditSummary }>("acceptCharter", {
              version: COMMUNITY_CHARTER.version,
              agreed: true,
            });
            this.boot = { ...this.boot, credit: res.credit };
            this.creditProfile = await this.client.call<CreditProfile>("creditProfile");
            this.changed(undefined, this.boot);
          },
          [],
          "我已阅读并承诺遵守《安家社区公约》（初始 80 分，全角色共用）。",
          "shield-check",
          "primary",
        );
      }
      if (this.creditProfile?.quiz_eligible) {
        this.button(
          "完成公约学习修复（+3 分）",
          async () => {
            this.creditProfile = await this.client.call<CreditProfile>("completeCharterQuiz", {});
            this.boot = { ...this.boot, credit: this.creditProfile.summary };
            this.changed(undefined, this.boot);
          },
          [],
          "我已完成《安家社区公约》守约学习，申请低分修复（封顶 75 分，每年限 1 次）。",
          "check",
          "outline",
        );
      }
      this.heading(COMMUNITY_CHARTER.title);
      for (const rule of COMMUNITY_CHARTER.rules) {
        this.row("fact", `${rule.index}. ${rule.title}`, rule.detail);
      }
      this.text(COMMUNITY_CHARTER.paymentRule);
      this.text(COMMUNITY_CHARTER.decaySummary);
      this.heading("信用变动明细");
      const ledger = this.creditProfile?.ledger || [];
      if (!ledger.length) {
        this.text("暂无加扣分记录。当前保持初始 80 分良好信用。");
      } else {
        for (const item of ledger) {
          const sign = item.delta >= 0 ? `+${item.delta}` : String(item.delta);
          const appealText =
            item.appeal_status === "pending"
              ? " · 申诉审核中"
              : item.appeal_status === "approved"
                ? " · 申诉已通过"
                : item.appeal_status === "rejected"
                  ? " · 申诉已驳回"
                  : "";
          this.row(
            "fact",
            `${item.label}（${sign}分）`,
            `${formatCreditScore(item.score_before)} → ${formatCreditScore(item.score_after)}${item.reason ? ` · ${item.reason}` : ""}${appealText}`,
          );
          const within7d = Date.now() - Date.parse(item.created_at) <= 7 * 86400 * 1000;
          if (item.delta < 0 && item.appeal_status === "none" && within7d) {
            this.button(
              `申诉：${item.label}`,
              async (values) => {
                this.creditProfile = await this.client.call<CreditProfile>("submitCreditAppeal", {
                  ledgerId: item.id,
                  reason: values.reason,
                });
                this.boot = { ...this.boot, credit: this.creditProfile.summary };
                this.changed(undefined, this.boot);
              },
              [{ key: "reason", label: "申诉说明", type: "textarea", required: true }],
              "提交后将由平台运营核实，7 日内可申诉一次。",
              undefined,
              "outline",
            );
          }
        }
      }
      return;
    }
    if (this.kind === "my") {
      const unreadCount = b.system_messages?.unread_count || 0;
      this.link(
        b.credit
          ? `我的信用分（${b.credit.score_text} · ${b.credit.tier_label}）`
          : "我的信用分（80分 · 信用良好）",
        "credit",
      );
      this.link(
        unreadCount > 0 ? `系统消息（${unreadCount} 条未读）` : "系统消息",
        "systemMessages",
      );
      if (b.brokerReviewer)
        this.action("经纪人入驻审核", async () => {
          await wx.navigateTo({ url: "/pages/admin/index" });
        });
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
      renderSeller(this, t, (state) => {
        this.thread = state;
        this.changed(state);
      });
      renderSellerCases(this, t);
      this.showMandates();
      return;
    }
    if (this.kind === "broker") {
      const broker = t.business.broker;
      const info = intakeSummary(t);
      if (broker) {
        const roleLabel = brokerRoleLabel(broker.broker_type);
        const locationText =
          [broker.city, broker.service_area].filter(Boolean).join(" · ") || info.serviceLocation;
        this.rows.push({
          key: "broker-summary",
          kind: "summary",
          caption: roleLabel,
          label: broker.name,
          value: [
            locationText,
            broker.broker_type === "agency"
              ? [broker.organization, broker.store_name].filter(Boolean).join(" · ")
              : broker.organization,
            status(broker.status),
          ]
            .filter(Boolean)
            .join(" · "),
        });
        if (broker.review_note) {
          this.rows.push({
            key: "broker-review-note",
            kind: "record",
            label:
              broker.status === "returned"
                ? "运营退回原因"
                : broker.status === "rejected"
                  ? "未通过原因"
                  : "审核说明",
            body: [
              broker.review_note,
              broker.return_fields?.length
                ? `需补正项：${returnFieldLabels(broker.return_fields).join("、")}`
                : "",
            ]
              .filter(Boolean)
              .join("\n"),
          });
        }
        const facts: Record<string, string> = {};
        if (broker.id_card_masked) facts["实名身份证"] = broker.id_card_masked;
        if (broker.cert_no)
          facts["行业资格证"] = `${certTypeLabel(broker.cert_type)} · ${broker.cert_no}`;
        if (broker.broker_type === "agency" && broker.license_credit_code)
          facts["机构信用代码"] = broker.license_credit_code;
        if (broker.verification?.overall_status) {
          const checkMap: Record<string, string> = {
            passed: "机审初核通过",
            warning: "机审初核通过（需人工重点复核）",
            failed: "机审初核存在拦截项",
          };
          facts["前台机审"] =
            checkMap[broker.verification.overall_status] || broker.verification.overall_status;
        }
        if (broker.submission_count && broker.submission_count > 1)
          facts["提交轮次"] = `第 ${broker.submission_count} 次提交`;
        if (Object.keys(facts).length) this.facts(facts);
        if (broker.status === "approved")
          this.rows.push({
            kind: "checklist",
            key: "service-check",
            label: "接待与带看核对单",
            body: "先问预算上限、可接受板块和不可妥协的条件。\n\n对齐项目、分期、楼栋和房号。分清参考起价与单套报价、样板间与合同交标、规划与现状。\n\n核对客户授权和时间，记录待确认事项及下次反馈日期。",
          });
        if (broker.status === "approved" && !this.board.length && !hasMandateWork(this))
          this.text("暂时没有可跟进的授权需求。");
      } else if (info.started)
        this.text(
          [info.serviceLocation, info.service.name, info.service.organization]
            .filter(Boolean)
            .join(" · "),
        );
      if (info.editable) {
        const applyKey = this.button(
          broker ? "补正并重新提交" : "开始实名入驻认证",
          async () => {},
          [],
          undefined,
          "shield-check",
        );
        const action = this.actions.get(applyKey);
        if (action) {
          action.formId = "broker-onboarding";
          action.submitLabel = broker ? "重新提交审核" : "提交审核";
        }
      }
      if (broker?.status === "approved") this.showMandates();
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
