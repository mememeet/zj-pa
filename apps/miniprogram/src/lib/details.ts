import type {
  Bootstrap,
  BrokerBoardItem,
  CatalogItem,
  CreditFeedback,
  CreditFeedbackResult,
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
import { COMMUNITY_CHARTER, creditAppealAction, formatCreditScore } from "./credit";
import type { CaseSnapshot } from "./detail-case";
import { caseStatus, renderCase, renderSellerCases } from "./detail-case";
import {
  createConnectionForm,
  renderAccount,
  renderAppearance,
  renderMemories,
  renderModels,
  renderNotifications,
  renderOverviewPermissions,
} from "./detail-settings";
import { beijingTime, names, status } from "./detail-values";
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
  showCharter = false;
  showFeedback = false;
  feedbackMessage = "";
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
    return createConnectionForm(this, id);
  }
  showMandates() {
    renderMandates(this);
  }
  private setInbox(box: SystemMessagesResponse) {
    this.systemMessages = box;
    const summary = {
      unread_count: box.unread_count,
      latest_unread: box.latest_unread ?? box.items.find((m) => !m.read_at) ?? null,
    };
    this.boot.system_messages = summary;
    if (this.thread) this.thread.system_messages = summary;
    this.changed(undefined, this.boot);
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
      this.showFeedback = !!id;
      this.feedbackMessage = "";
      this.creditProfile = await this.client.call<CreditProfile>("creditProfile");
      this.boot = { ...this.boot, credit: this.creditProfile.summary };
      this.changed(undefined, this.boot);
    }
    if (kind === "systemMessages") {
      this.setInbox(await this.client.call<SystemMessagesResponse>("systemMessages"));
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
    if (["message", "brokerMessage", "humanAnswer"].includes(op))
      this.actions.get(key)!.submitLabel = "发送消息";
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
    if (this.kind === "overviewPermissions") return renderOverviewPermissions(this);
    if (this.kind === "brokerReviews") {
      if (b.brokerReviewer) renderBrokerReviews(this);
      else this.text("当前账号没有审核权限。");
      return;
    }
    if (this.kind === "systemMessages") {
      const box = this.systemMessages;
      if (!box?.items.length) {
        this.text("暂无系统消息。");
        return;
      }
      const mark = async (id?: string) => {
        const next = await this.client.call<SystemMessagesResponse>(
          "markSystemMessagesRead",
          id ? { id } : { all: true },
        );
        this.setInbox(next);
        return next.opened === undefined ? next.items.find((m) => m.id === id) : next.opened;
      };
      if (box.unread_count > 0) {
        this.button(
          "全部标为已读",
          async () => {
            await mark();
          },
          [],
          undefined,
          "check",
          "outline",
        );
      }
      for (const msg of box.items) {
        const actions: NonNullable<Row["actions"]> = [];
        const credit = msg.category === "credit" || msg.category === "charter";
        const appeal =
          credit &&
          msg.meta?.can_appeal &&
          (!msg.meta.appeal_deadline || Date.now() < Date.parse(msg.meta.appeal_deadline));
        const label = credit
          ? appeal
            ? "去申诉"
            : "信用明细"
          : msg.target?.appointmentId
            ? "查看预约"
            : msg.event_code.startsWith("deal_")
              ? "查看交易"
              : msg.target?.kind === "properties"
                ? "查看房源"
                : "查看事项";
        if (credit || msg.target) {
          actions.push({
            label,
            key: this.command(label, async () => {
              const current = await mark(msg.id);
              if (!current) {
                this.notice = "事项已处理或授权已失效。";
                return;
              }
              if (current.category === "credit" || current.category === "charter") {
                await this.navigate("credit");
                return;
              }
              const target = current.target;
              if (!target || target.kind === "credit") return;
              const { assistantId, id, kind } = target;
              if (kind === "direct_connect" || kind === "broker_match") {
                if (!assistantId || !id) return;
                const ref = kind === "direct_connect" ? "mode=direct&connectId" : "matchId";
                await wx.navigateTo({
                  url: `/pages/group/index?assistantId=${encodeURIComponent(assistantId)}&${ref}=${encodeURIComponent(id)}`,
                });
              } else if (
                assistantId &&
                (kind === "chat" || assistantId !== this.thread?.assistant.id)
              ) {
                await wx.navigateTo({
                  url: `/pages/chat/index?id=${encodeURIComponent(assistantId)}`,
                });
              } else if (kind !== "chat") {
                if (kind === "case" && assistantId)
                  this.thread = await this.client.call("state", { assistantId });
                await this.navigate(kind, id);
              }
            }),
          });
        }
        if (!msg.read_at) {
          actions.push({
            key: this.command("标为已读", async () => {
              await mark(msg.id);
            }),
            label: "标为已读",
          });
        }
        this.rows.push({
          key: `sysmsg-${msg.id}`,
          kind: "record",
          label: msg.title,
          caption: `${msg.read_at ? "已读" : "未读"} · ${beijingTime(msg.created_at)}`,
          badge: msg.read_at
            ? ""
            : msg.priority === "urgent"
              ? "优先处理"
              : msg.priority === "action"
                ? "待我处理"
                : "动态",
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
      this.row("fact", "累计履约", `${summary?.fulfillment_count ?? 0} 次`);
      this.row("fact", "近 12 个月单方反悔", `${summary?.regret_count_12m ?? 0} 次`);
      if (summary?.status === "expelled") {
        this.text("账号已清退。仍可查账、退款或申请复核。");
      } else if (summary?.status === "restricted") {
        this.text("仅暂停新的收费对接。结清或纠错后解除，原有事项仍可办理。");
      }
      this.heading(COMMUNITY_CHARTER.title);
      if (summary && !summary.charter_accepted) this.text(COMMUNITY_CHARTER.shortText);
      this.button(
        this.showCharter ? "收起公约" : "查看完整公约",
        async () => {
          this.showCharter = !this.showCharter;
          this.render();
        },
        [],
        undefined,
        "shield-check",
        "outline",
      );
      if (this.showCharter) {
        for (const rule of COMMUNITY_CHARTER.rules) {
          this.row("fact", `${rule.index}. ${rule.title}`, rule.detail);
        }
      }
      if (summary && !summary.charter_accepted) {
        this.button(
          "我已阅读并同意",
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
          "我已阅读并同意《知己社区公约》。",
          "shield-check",
          "primary",
        );
      }
      const feedbackCases = (this.creditProfile?.feedback_cases || []).filter(
        (item) => !this.id || item.case_id === this.id,
      );
      if (feedbackCases.length) {
        this.button(
          this.showFeedback ? "收起履约反馈" : "履约反馈（自愿）",
          async () => {
            this.showFeedback = !this.showFeedback;
            this.render();
          },
          [],
          undefined,
          undefined,
          "outline",
        );
        if (this.showFeedback) {
          if (this.feedbackMessage) this.text(this.feedbackMessage);
          this.text("仅供核实，无需评分。反馈不会直接改变信用分。");
          for (const item of feedbackCases) {
            this.row(
              "fact",
              item.title,
              item.submitted_at
                ? `上次提交 ${beijingTime(item.submitted_at)}`
                : `开始对接 ${beijingTime(item.occurred_at)}`,
            );
            this.button(
              `${item.submitted_at ? "补充反馈" : "反馈履约事实"} · ${item.title}`,
              async (values) => {
                const reason = values.reason.trim();
                if (!reason || reason.length > 500)
                  throw new Error("请填写 500 字以内的履约事实。");
                const input = {
                  kind: "fulfillment",
                  caseId: item.case_id,
                  reason,
                } satisfies CreditFeedback;
                const result = await this.client.call<CreditFeedbackResult>(
                  "creditFeedback",
                  input,
                );
                this.creditProfile = result.profile;
                this.boot = { ...this.boot, credit: result.profile.summary };
                this.feedbackMessage = result.recorded
                  ? "已收到履约反馈"
                  : "已收到相同内容，无需重复提交";
                this.changed(undefined, this.boot);
              },
              [
                {
                  key: "reason",
                  label: "履约事实（限 500 字）",
                  type: "textarea",
                  required: true,
                  sensitive: true,
                },
              ],
              undefined,
              undefined,
              "outline",
            );
          }
        }
      }
      this.heading("信用明细");
      const ledger = this.creditProfile?.ledger || [];
      if (!ledger.length) this.text("暂无信用记录。");
      for (const item of ledger) {
        const delta = item.effective_delta ?? item.delta;
        const sign = delta > 0 ? `+${delta}` : String(delta);
        const appeal = creditAppealAction(item);
        const deadline =
          item.appeal_deadline && item.can_appeal
            ? `复核截止 ${beijingTime(item.appeal_deadline)}`
            : "";
        this.row(
          "fact",
          `${item.label}（${sign}分）`,
          [
            item.counted && "计入次数",
            delta === item.delta
              ? `${formatCreditScore(item.score_before)} → ${formatCreditScore(item.score_after)}`
              : `原记录 ${item.delta} 分，已重算`,
            item.reason,
            item.recovery,
            deadline,
            {
              none: "",
              pending: "已受理，复核中",
              approved: "复核已撤销原处理",
              rejected: "复核维持原判",
            }[item.appeal_status],
            item.review_reason,
          ]
            .filter(Boolean)
            .join(" · "),
        );
        if (appeal) {
          this.button(
            `${appeal.label} · ${item.label}`,
            async (values) => {
              this.creditProfile = await this.client.call<CreditProfile>("submitCreditAppeal", {
                ledgerId: item.id,
                reason: values.reason,
                newEvidence: appeal.newEvidence,
              });
              this.boot = { ...this.boot, credit: this.creditProfile.summary };
              this.changed(undefined, this.boot);
            },
            [
              {
                key: "reason",
                label: appeal.newEvidence ? "重大新证据" : "事实与依据",
                type: "textarea",
                required: true,
              },
            ],
            "由其他工作人员复核，目标在 2 个工作日内首次回应。",
            undefined,
            "outline",
          );
        }
      }
      return;
    }
    if (this.kind === "my") return renderAccount(this);
    if (this.kind === "appearance") return renderAppearance(this);
    if (this.kind === "notifications") return renderNotifications(this);
    if (this.kind === "connections" || this.kind === "connector") return renderConnectors(this);
    if (this.kind === "models") return renderModels(this);
    if (this.kind === "memories") return renderMemories(this);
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
      const cases = t.journeys.cases;
      for (const archived of [false, true]) {
        const group = cases.filter((c) => ["completed", "closed"].includes(c.status) === archived);
        if (!group.length) continue;
        this.heading(archived ? "已结束的事项" : "进行中的事项");
        for (const c of group) this.link(`${c.title} · ${caseStatus(c)}`, "case", c.id);
      }
      if (!cases.length)
        this.text(
          t.assistant.role === "broker"
            ? "还没有已接手的事项。查看经纪服务，核对客户授权。"
            : "新的安家进展会整理在这里。",
        );
      this.button(
        "另开买房或卖房事项",
        async () => {
          await wx.navigateTo({ url: "/pages/create/index" });
        },
        [],
        undefined,
        "plus",
        "outline",
      );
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
        if (broker.status === "approved") {
          const empty = !this.board.length && !hasMandateWork(this);
          const howToAssign =
            "买家可从找房条件中选择「委托代买」，卖家可从在售房源中选择「委托代卖」，再指定你并确认委托范围。";
          this.rows.push({
            kind: "checklist",
            key: "service-check",
            label: "接待与带看核对单",
            body: [
              "先核对客户授权、预算上限、意向区域和必要条件。授权撤回后，停止相应的分享和代办。",
              "二手房带看\n核对小区、具体房源、挂牌总价和实际房况，向业主核实产权、抵押租赁情况和可入户时段。",
              "新房接待\n核对报备授权、项目、分期、楼栋和房号。分清起价与单套报价、样板间与合同交付标准、规划与现状。",
              "可用时段仅供协商。参加人确认时间和地点后，约看才成立。记下待核实事项和下次反馈日期。",
              ...(empty ? [] : [howToAssign]),
            ].join("\n\n"),
          });
          if (empty) this.text(`暂时没有可跟进的授权需求。${howToAssign}`);
        }
      } else if (info.started)
        this.text(
          [info.serviceLocation, info.service.name, info.service.organization]
            .filter(Boolean)
            .join(" · "),
        );
      if (info.editable || broker?.status === "approved") {
        const applyKey = this.button(
          broker?.status === "approved"
            ? "变更服务城市"
            : broker
              ? "补正并重新提交"
              : "开始实名入驻认证",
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
          const badge = item.assigned ? "已接手" : item.offered ? "已申请，等买家选择" : "";
          const apply = badge
            ? undefined
            : this.command(
                "申请跟进需求",
                async () => {
                  await this.business("business", "offer", { handoff: item.id }, "申请跟进需求");
                  item.offered = true;
                },
                [],
                "我确认申请跟进这条需求，等待买家选择。申请不会发出房源推荐。",
              );
          this.rows.push({
            key: `board-${item.id}`,
            kind: "record",
            label: "客户找房需求",
            body: Object.values(item.summary || {}).join(" · "),
            badge,
            actions: apply ? [{ key: apply, label: "申请跟进" }] : [],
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
