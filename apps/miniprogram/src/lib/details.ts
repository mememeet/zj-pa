import type {
  Bootstrap,
  BrokerBoardItem,
  CatalogItem,
  CreditFeedback,
  CreditFeedbackResult,
  CreditProfile,
  Listing,
  OverviewState,
  SystemMessagesResponse,
  Thread,
} from "@rakazo/contracts/soulmate-client";
import { confirmedSummary } from "./assistant-summary";
import { loadBrokerReviews, renderBrokerReviews } from "./broker-intake";
import { brokerRoleLabel, certTypeLabel, returnFieldLabels } from "./broker-onboarding";
import type { BuyerCard, propertyChoice } from "./buyer-details";
import { buyerNames, listingCard, renderBuyer } from "./buyer-details";
import { available, calendarPermission, renderConnectors } from "./connectors";
import { creditAppealAction, formatCreditScore } from "./credit";
import type { CaseSnapshot } from "./detail-case";
import { caseStatus, renderCase, renderSellerCases } from "./detail-case";
import type { DirectInfo, IdentityInfo } from "./detail-settings";
import {
  createConnectionForm,
  renderAccount,
  renderAppearance,
  renderCharterSection,
  renderCommunity,
  renderIdentity,
  renderMemories,
  renderModels,
  renderNotifications,
  renderOverviewPermissions,
  renderProgressDirect,
} from "./detail-settings";
import { beijingTime, linkIcons, names, status, titles } from "./detail-values";
import { detailShareText } from "./details/share-text";
import type { Action, DetailClient, Field, Row } from "./details/types";
import { intakeSummary } from "./intake";
import {
  findMandateListing,
  hasMandateWork,
  loadMandates,
  renderBrokerHistoryAndMarket,
  renderMandates,
} from "./mandates";
import type { SellerCompareTarget, SellerComparison } from "./seller-home";
import { renderSeller, sellerCard, sellerCompareTargets } from "./seller-home";
import type { SpaceListResponse, SpaceRoomDetail } from "./space/true-self-space";
import { renderSpaceRoom, renderTrueSelfSpace } from "./space/true-self-space";

export type { Action, DetailClient, Field, Row } from "./details/types";

export class Details {
  kind = "";
  id = "";
  rows: Row[] = [];
  stickyAction: { key: string; label: string; icon?: string } | null = null;
  stickySecondaryAction: { key: string; label: string; icon?: string } | null = null;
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
  identityInfo: IdentityInfo | undefined;
  sellerComparison: SellerComparison | null = null;
  sellerSimulation: { key: string; summary: string } | null = null;
  spaceState: SpaceListResponse | null = null;
  spaceRoomState: SpaceRoomDetail | null = null;
  directInfo?: DirectInfo;
  sellerCompare?: (target?: SellerCompareTarget) => void;
  onDirectChange?: (sellerVisible: boolean) => void;
  showCharter = false;
  charterRule = 0;
  communityId = "";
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
  action(label: string, run: Action["run"], form: Field[] = [], consent?: string, icon?: string) {
    const key = this.command(label, run, form, consent);
    this.rows.push({ key, kind: "action", label, ...(icon ? { icon } : {}), variant: "row" });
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
  sticky(label: string, run: Action["run"], form: Field[] = [], consent?: string, icon?: string) {
    const key = this.command(label, run, form, consent);
    this.stickyAction = { key, label, icon };
    return key;
  }
  link(label: string, kind: string, id?: string) {
    const key = this.action(label, () => this.navigate(kind, id));
    const row = this.rows.find((r) => r.key === key);
    if (row) row.icon = linkIcons[kind];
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
  notifyBoot() {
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
    this.sellerComparison = null;
    this.sellerSimulation = null;
    if (this.thread && kind === "seller") {
      // Only auto-prefetch when there is a single unambiguous home with a confirmed public price.
      const targets = sellerCompareTargets(this.thread);
      const target = targets.length === 1 ? targets[0] : null;
      if (target) {
        try {
          const { meta: _meta, ...rpcTarget } = target;
          this.sellerComparison = await this.client.call<SellerComparison>("sellerMarket", {
            assistantId: this.thread.assistant.id,
            action: "compare",
            ...rpcTarget,
          });
        } catch {
          this.sellerComparison = null;
        }
      }
    }
    if (kind === "overviewPermissions")
      this.overview = await this.client.call<OverviewState>("overviewState");
    if (kind === "credit") {
      this.showFeedback = !!id;
      this.feedbackMessage = "";
      this.creditProfile = await this.client.call<CreditProfile>("creditProfile");
      this.boot = { ...this.boot, credit: this.creditProfile.summary };
      this.changed(undefined, this.boot);
    }
    if (kind === "identity") {
      this.identityInfo = await this.client.call<{
        realName: string;
        authorized?: boolean;
        isolated?: boolean;
      }>("identityStatus");
    }
    if (kind === "systemMessages") {
      this.setInbox(await this.client.call<SystemMessagesResponse>("systemMessages"));
    }
    if (kind === "trueSelfSpace") {
      this.spaceState = await this.client.call<SpaceListResponse>("space", { action: "list" });
    }
    if (kind === "spaceRoom" && id) {
      this.spaceRoomState = await this.client.call<SpaceRoomDetail>("space", {
        action: "roomMessages",
        roomId: id,
      });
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
    this.stickyAction = null;
    this.stickySecondaryAction = null;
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
    if (this.kind === "identity") {
      renderIdentity(this);
      return;
    }
    if (this.kind === "credit") {
      const summary = this.creditProfile?.summary || b.credit;
      const accepted = !!summary?.charter_accepted;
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
      this.row("fact", "本月单方反悔", `${summary?.regret_count_month ?? 0} 次`);
      this.row("fact", "社区公约状态", accepted ? "已同意" : "尚未同意");
      if (summary?.status === "expelled") {
        this.text("账号已停用。仍可查账、退款或申请复核。");
      } else if (summary?.status === "restricted") {
        this.text("仅暂停新的收费对接。结清或纠错后解除，原有事项仍可办理。");
      }
      renderCommunity(this);
      renderCharterSection(this, accepted);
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
          this.text("补充履约事实不会代替互评或直接改变信用分。");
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
        const stage = this.creditProfile?.appealStages?.[item.id];
        const appeal = stage ? null : creditAppealAction(item);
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
        if (stage === "eligible") {
          this.button(
            "申请陪审 · " + item.label,
            async () => {
              this.creditProfile = await this.client.call<CreditProfile>("requestJury", {
                ledgerId: item.id,
              });
              this.render();
            },
            [],
            "邀请 3 位信用不低于 90 分的用户查看匿名摘要，至少 2 人一致形成结果。",
            undefined,
            "outline",
          );
        } else if (stage === "waiting") this.text("已邀请 3 位陪审员，等待陪审意见。");
        else if (stage === "offline") this.text("如仍有异议，请整理证据向线下司法机关提出。");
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
    if (this.kind === "trueSelfSpace") return renderTrueSelfSpace(this);
    if (this.kind === "spaceRoom") return renderSpaceRoom(this);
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
      const summary = t.assistant.role === "buyer" ? confirmedSummary(t.assistant, d?.fields) : "";
      this.rows.push({
        key: "progress-hero",
        kind: "summary",
        caption: roleTitle,
        label: t.assistant.name || roleTitle,
        value:
          summary ||
          (t.assistant.role === "buyer" ? "可随时查看需求或浏览匹配房源" : "当前事项概览"),
      });
      if (t.assistant.role === "buyer") {
        if (summary || d) this.link("我的购房需求", "demand");
        this.link("查看房源", "properties");
        renderProgressDirect(this);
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
      if (!cases.length) {
        this.heading("事项进展");
        this.text(
          t.assistant.role === "broker"
            ? "还没有已接手的事项。查看经纪服务，核对客户授权。"
            : "暂无约看或对接记录，新的安家进展会整理在这里。",
        );
      }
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
        if (broker.review_note && broker.status !== "approved") {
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
        if (broker.status === "approved") {
          const empty = !this.board.length && !hasMandateWork(this);
          const howToAssign =
            "买家可在找房条件中选择「委托代买」，卖家可在在售房源中选择「委托代卖」并指定你服务。";
          if (empty) this.text(`当前暂无待处理委托或找房需求。${howToAssign}`);
          // Active mandates first so brokers immediately see actionable work on screen 1.
          renderMandates(this, { splitHistoryAndMarket: true });
          if (this.board.length) {
            this.heading("同城公开找房需求（可申请跟进）");
            for (const item of this.board) {
              const badge = item.assigned
                ? "已接手"
                : item.offered
                  ? "已申请，等待买家确认"
                  : "可申请";
              const summaryText = Object.values(item.summary || {}).join(" · ");
              const apply =
                item.assigned || item.offered
                  ? undefined
                  : this.command(
                      "申请跟进需求",
                      async () => {
                        await this.business(
                          "business",
                          "offer",
                          { handoff: item.id },
                          "申请跟进需求",
                        );
                        item.offered = true;
                      },
                      [],
                      "我确认申请跟进这条找房需求，待买家确认委托后提供一对一服务。",
                    );
              if (apply) {
                const action = this.actions.get(apply);
                if (action) {
                  action.note = `买家找房条件：${summaryText}\n\n提交申请后，买家会在找房页看到你的执业名片；待买家确认委托后，即可开展一对一跟进服务。`;
                  action.submitLabel = "确认申请跟进";
                }
              }
              this.rows.push({
                key: `board-${item.id}`,
                kind: "record",
                label: summaryText || "同城客户找房需求",
                badge,
                actions: apply ? [{ key: apply, label: "申请跟进", primary: true }] : [],
              });
            }
          }
          if (t.journeys.cases.length) {
            this.heading("跟进事项");
            for (const c of t.journeys.cases)
              this.link(`${c.title} · ${caseStatus(c)}`, "case", c.id);
          }
          renderBrokerHistoryAndMarket(this);
        }

        // Put static qualification archive & tools below active work for approved brokers.
        if (broker.status === "approved") this.heading("执业档案与工具");
        const facts: Record<string, string> = {};
        if (broker.id_card_masked) facts["实名身份证"] = broker.id_card_masked;
        if (broker.cert_no)
          facts["行业资格证"] = `${certTypeLabel(broker.cert_type)} · ${broker.cert_no}`;
        if (broker.broker_type === "agency" && broker.license_credit_code)
          facts["机构信用代码"] = broker.license_credit_code;
        if (broker.verification?.overall_status) {
          const autoApproved =
            (broker.verification as { auto_approved?: boolean })?.auto_approved === true;
          const checkMap: Record<string, string> = {
            passed: autoApproved ? "实名与执业自动核验通过" : "核验通过",
            warning: autoApproved ? "实名与执业核验通过" : "初核通过（人工复核）",
            failed: "初核存在拦截项",
          };
          facts["核验状态"] =
            checkMap[broker.verification.overall_status] || broker.verification.overall_status;
        }
        if (broker.review_note && broker.status === "approved")
          facts["审核说明"] = broker.review_note;
        if (broker.submission_count && broker.submission_count > 1)
          facts["提交轮次"] = `第 ${broker.submission_count} 次提交`;
        if (Object.keys(facts).length) this.facts(facts);
        if (broker.status === "approved") {
          this.rows.push({
            kind: "checklist",
            key: "service-check",
            label: "接待与带看核对单",
            body: [
              "先核对客户授权、预算上限、意向区域和必要条件。授权撤回后，停止相应的分享和代办。",
              "二手房带看\n核对小区、具体房源、挂牌总价和实际房况，向业主核实产权、抵押租赁情况和可入户时段。",
              "新房接待\n核对报备授权、项目、分期、楼栋和房号。分清起价与单套报价、样板间与合同交付标准、规划与现状。",
              "可用时段仅供协商。双方确认时间和地点后，约看才成立。记下待核实事项和下次反馈日期。",
            ].join("\n\n"),
          });
        }
      } else {
        const draftLine = [info.serviceLocation, info.service.name, info.service.organization]
          .filter(Boolean)
          .join(" · ");
        this.rows.push({
          key: "broker-onboarding-guide",
          kind: "summary",
          caption: "个人经纪人入驻",
          label: "2 步开通接单资格",
          value: draftLine
            ? `已填草稿：${draftLine}。完成实名与执业资格证提交，经平台审核通过后即可承接买家代买与卖家代卖委托。`
            : "完成个人实名与执业资格证提交，经平台审核通过后，即可承接买家代买与卖家代卖委托。",
        });
        this.facts({
          "第 1 步": "个人实名认证（全角色通用，无需重复认证）",
          "第 2 步": "选择服务城市并上传房地产经纪执业资格证",
          开通后可做: "接收买家代买委托、卖家代卖委托及跟进同城公开找房需求",
        });
      }
      if (info.editable || broker?.status === "approved") {
        const isApproved = broker?.status === "approved";
        const applyKey = this.button(
          isApproved ? "变更服务城市" : broker ? "补正并重新提交" : "开始入驻认证",
          async () => {},
          [],
          undefined,
          isApproved ? undefined : "shield-check",
          isApproved ? "outline" : "primary",
        );
        const action = this.actions.get(applyKey);
        if (action) {
          action.formId = "broker-onboarding";
          action.submitLabel = broker ? "重新提交审核" : "提交审核";
        }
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
    const sortImagesFirst = <T extends { cover_url?: string; media?: { url?: string }[] }>(
      list: T[],
    ) => [
      ...list.filter((x) => Boolean(x.cover_url || x.media?.some((m) => m.url))),
      ...list.filter((x) => !(x.cover_url || x.media?.some((m) => m.url))),
    ];
    return [
      ...sortImagesFirst(this.catalog),
      ...sortImagesFirst(this.pending),
      ...sortImagesFirst(this.similar),
      ...this.listings.map(listingCard),
    ];
  }
  compared() {
    return this.id === "chat"
      ? this.thread?.propertyCards?.items || []
      : this.candidates().filter((x) => this.selection.has(x.key));
  }
  shareText() {
    return detailShareText(this);
  }
}
