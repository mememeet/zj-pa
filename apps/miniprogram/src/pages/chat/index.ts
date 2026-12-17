import type { Asset, Thread } from "../../lib/api";
import {
  acknowledgeSend,
  appearance,
  boot,
  bootstrap,
  call,
  observe,
  openAsset,
  reset,
  toast,
  upload,
} from "../../lib/api";
import { confirmedSummary, roleName } from "../../lib/assistant-summary";
import type {
  BillingMode,
  BillingTargetKind,
  ConsentPlanResult,
  RoleSubscription,
} from "../../lib/billing";
import {
  DEFAULT_SUBSCRIPTION_FEE_CENTS,
  formatSubscriptionExpiry,
  payForSubscription,
  roleTitle,
} from "../../lib/billing";
import type { MatchCard, MatchOverview, MatchSuggestion } from "../../lib/broker-match";
import {
  demandText,
  formatYuan,
  listingText,
  matchStatusLabel,
  openPublicListingMedia,
} from "../../lib/broker-match";
import type { UploadFile } from "../../lib/chat-files";
import { pickFiles } from "../../lib/chat-files";
import { allowed, available } from "../../lib/connectors";
import type {
  BuyerListingReport,
  DirectBuyerLead,
  DirectConnectCard,
  DirectListingItem,
  DirectOverview,
  SellerBuyerEvaluation,
} from "../../lib/direct-connect";
import { directStatusLabel } from "../../lib/direct-connect";
import { clearNotice, showNotice } from "../../lib/domain-notice";
import { feedback } from "../../lib/feedback";
import { intakeCard } from "../../lib/intake";
import { greetings, intakeForm, prepareIntake } from "../../lib/intake-form";
import { motion } from "../../lib/motion";
import { clearOverview, overviewState } from "../../lib/overview";
import { searchPresentation, visualReplies } from "../../lib/property-cards";
import type { Choice } from "../../lib/property-choice";
import { choiceAction } from "../../lib/property-choice";
import { sellerCard } from "../../lib/seller-home";
import { shellStyle } from "../../lib/theme";

const threads = new Map<string, Thread>();
observe(() => {
  if (!boot()) threads.clear();
});
const tools: Record<string, string> = {
  inspect_anjia: "核对安家进展",
  read_case: "查看事项",
  describe_action: "核对操作要求",
  find_properties: "查找房源",
  read_property: "查看房源资料",
  read_material: "读取素材",
  propose_action: "整理待确认事项",
  propose_memory: "整理私人记忆",
  read_authorized_context: "核对已授权资料",
  search_authorized_candidates: "查看授权候选",
};

Page({
  data: {
    appearance: "system",
    switching: false,
    entering: false,
    shellStyle: "",
    id: "",
    thread: null,
    messages: [],
    proposals: [],
    jobs: [],
    activity: "",
    text: "",
    attachments: [],
    busy: false,
    operation: "",
    loading: true,
    error: "",
    sheet: "",
    sheetId: "",
    returning: false,
    summary: "",
    confirmed: "",
    progressSummary: "",
    roleLabel: "",
    scrollInto: "",
    scrollTop: 0,
    keyboard: 0,
    voiceOpen: false,
    focusInput: false,
    notice: "",
    noticeLeaving: false,
    sidebar: false,
    selectedProposal: null,
    proposalConsent: false,
    proposalError: "",
    cards: [],
    uploadingName: "",
    uploadCount: "",
    uploadError: "",
    openingAsset: "",
    sendingText: "",
    partialReply: "",
    handoffError: "",
    systemUnread: 0,
    systemBannerTitle: "",
    systemBannerSeverity: "",
    intake: null,
    intakeOpen: false,
    propertyTypes: ["不限", "新房", "二手房"],
    extraFields: false,
    brokerSeed: {},
    chosen: null,
    viewingNote: "",
    matchLeads: null as {
      listings: NonNullable<MatchOverview["listings"]>;
      demands: NonNullable<MatchOverview["demands"]>;
      summary: string;
    } | null,
    matchSuggestions: [] as (MatchSuggestion & {
      listingLine: string;
      demandLine: string;
      reasonsText: string;
      feeText: string;
    })[],
    matchCards: [] as (MatchCard & {
      listingLine: string;
      demandLine: string;
      reasonsText: string;
      feeText: string;
      statusLabel: string;
      canAgree: boolean;
      waitingPeer: boolean;
      canOpenGroup: boolean;
      canViewMedia: boolean;
      isEnded: boolean;
    })[],
    selectedSuggestion: null as
      | (MatchSuggestion & {
          listingLine: string;
          demandLine: string;
          reasonsText: string;
          feeText: string;
        })
      | null,
    inviteNote: "",
    roleSubscription: null as {
      role: "buyer" | "seller";
      roleLabel: string;
      active: boolean;
      expiresText: string;
      daysLeft: number;
      feeCents: number;
      feeText: string;
    } | null,
    billingSheet: null as {
      kind: BillingTargetKind | "subscribe_only";
      targetId: string;
      title: string;
      listingTitle: string;
      listingLine: string;
      demandLine: string;
      brokerLine: string;
      role: "buyer" | "seller";
      roleLabel: string;
      subActive: boolean;
      subExpiresText: string;
      subDaysLeft: number;
      feeCents: number;
      feeText: string;
    } | null,
    billingPlan: "subscription" as BillingMode,
    billingConsent: false,
    billingError: "",
    directRole: "" as "" | "buyer" | "seller",
    directFeeText: "9.90",
    directHasDemand: false,
    directSellerVisible: false,
    directExact: [] as (DirectListingItem & {
      listingLine: string;
      reasonsText: string;
      relaxHintsText: string;
    })[],
    directRelaxed: [] as (DirectListingItem & {
      listingLine: string;
      reasonsText: string;
      relaxHintsText: string;
    })[],
    directRelaxAdvice: [] as string[],
    directShowRelaxed: false,
    directSellerPrimary: null as {
      id: string;
      revision: number;
      title: string;
      brokerVisible: boolean;
      listingLine: string;
    } | null,
    directBuyerLeads: [] as (DirectBuyerLead & {
      demandLine: string;
      scoreText: string;
      budgetFit: string;
    })[],
    directCards: [] as (DirectConnectCard & {
      listingLine: string;
      demandLine: string;
      feeText: string;
      statusLabel: string;
      canPay: boolean;
      canDecline: boolean;
      waitingPeer: boolean;
      canOpenGroup: boolean;
      canViewMedia: boolean;
      isEnded: boolean;
      evalScoreText: string;
    })[],
    inspectSheet: null as {
      listing: DirectListingItem | DirectConnectCard["listing"];
      listingLine: string;
      report: BuyerListingReport;
      canRequest: boolean;
    } | null,
    directQuestion: "",
    buyerEvalSheet: null as {
      title: string;
      demandLine: string;
      question: string;
      evaluation: SellerBuyerEvaluation;
    } | null,
    pitchSheet: null as {
      lead: DirectBuyerLead & { demandLine: string };
      listing: { id: string; revision: number; title: string; listingLine: string };
    } | null,
    pitchText: "",
  },
  onResize() {
    this.setData({ shellStyle: shellStyle() });
  },
  onLoad(query: { id?: string; returning?: string; ref?: string }) {
    this._discovery = query.ref;
    this._alive = true;
    this._generation = 0;
    const id = query.id || "";
    this._scrollTop = Number(wx.getStorageSync(`soulmate:scroll:${id}`) || 0);
    this._nearBottom = !this._scrollTop;
    this.setData({
      id,
      returning: query.returning === "1",
      shellStyle: shellStyle(),
      scrollTop: this._scrollTop,
    });
    const cached = threads.get(id);
    if (cached) {
      this.update(cached, false);
      this.setData({ loading: false });
    }
  },
  onShow() {
    this.setData({ appearance: appearance() });
    void this.refresh();
  },
  onHide() {
    this.closeVoice();
    clearNotice(this);
    this.setData({ focusInput: false, keyboard: 0 });
    this.savePosition();
    this.saveDraft();
  },
  onUnload() {
    this._alive = false;
    clearNotice(this, true);
    this._generation++;
    if (this._switchTimer) clearTimeout(this._switchTimer);
    this.savePosition();
    this.saveDraft();
  },
  savePosition() {
    if (this.data.id) wx.setStorageSync(`soulmate:scroll:${this.data.id}`, this._scrollTop || 0);
  },
  saveDraft() {
    if (!this.data.id || !this.data.thread || this.data.thread.assistant.id !== this.data.id)
      return;
    wx.setStorageSync(`soulmate:draft:${this.data.id}`, this.data.text);
    if (this.data.operation !== "send" && this._savedDraft !== this.data.text) {
      this._savedDraft = this.data.text;
      void call("draft", {
        assistantId: this.data.id,
        text: this.data.text,
      }).catch(() => {});
    }
  },
  async refresh() {
    if (!this.data.id) return;
    this.setData({ error: "" });
    const generation = ++this._generation,
      id = this.data.id;
    try {
      await bootstrap();
      void overviewState().catch(() => undefined);
      const thread = await call("state", { assistantId: id });
      if (!this._alive || generation !== this._generation) return;
      const first = !this.data.thread;
      this.update(thread, first && !this._scrollTop);
      this.setData({
        text: wx.getStorageSync(`soulmate:draft:${this.data.id}`) ?? thread.assistant.draft ?? "",
        loading: false,
        appearance: appearance(),
      });
      this._savedDraft = thread.assistant.draft;
      if (boot()?.preferences.lastAssistant !== id)
        void call("preferences", { lastAssistant: id }).catch(() => undefined);
      if (this._discovery && thread.assistant.role === "buyer") {
        const { items } = await call<{ items: { key: string }[] }>("discoveryResolve", {
          ref: this._discovery,
        });
        if (!this._alive || generation !== this._generation || id !== this.data.id) return;
        this._discovery = undefined;
        if (items[0]) this.setData({ sheet: "listing", sheetId: items[0].key });
        else this.setData({ error: "项目资料已更新或链接已失效。" });
      }
      await this.receiveHandoff();
      void this.loadMatches(id, generation);
      void this.loadDirectConnect(id, generation);
    } catch (e) {
      if (this._alive)
        this.setData({
          loading: false,
          error: e instanceof Error ? e.message : "暂时无法打开对话。",
        });
    }
  },
  update(thread: Thread, forceScroll = false, patch: Record<string, unknown> = {}) {
    const previous = this.data.thread as Thread | null;
    threads.set(thread.assistant.id, thread);
    wx.setNavigationBarTitle({ title: thread.assistant.name });
    // The run references the user's request. Never infer filters from free text.
    const searches = new Set(
      thread.steps
        ?.filter((s) => s.tool_name === "find_properties" && s.status === "completed")
        .map((s) => s.job_id),
    );
    const queried = new Set(
      thread.runs.flatMap((run) =>
        run.status === "completed" &&
        searches.has(run.id) &&
        "message_id" in run &&
        typeof run.message_id === "string"
          ? [run.message_id]
          : [],
      ),
    );
    const id = thread.assistant.id;
    const same = previous?.assistant.id === id;
    if (!same || previous?.propertyCards?.messageId !== thread.propertyCards?.messageId)
      this._comparison = undefined;
    if (!same) {
      this._intakeEdits = wx.getStorageSync?.(`soulmate:form:${id}`) || {};
      this._intakeOpen = undefined;
    } else if (previous && Object.keys(this._intakeEdits || {}).length) {
      const old = intakeForm(previous).values,
        next = intakeForm(thread).values;
      for (const key of Object.keys(this._intakeEdits))
        if (next[key] !== old[key]) delete this._intakeEdits[key];
      wx.setStorageSync(`soulmate:form:${id}`, this._intakeEdits);
    }
    const intake = intakeForm(thread, this._intakeEdits);
    const autoOpen = intake.fresh && !wx.getStorageSync?.(`soulmate:handoff:${id}`)?.text;
    const intakeOpen = intake.available && (this._intakeOpen ?? autoOpen);
    const presentation = searchPresentation(thread);
    const replies = visualReplies(thread);
    const deck = thread.propertyCards;
    const pos = deck?.metroMessageId
      ? thread.messages.findIndex((m) => m.id === deck.metroMessageId)
      : -1;
    const metroReply =
      pos >= 0 ? thread.messages.slice(pos + 1).find((m) => m.kind !== "event") : undefined;
    const messages = thread.messages.map((m) => ({
      queried: m.kind === "user" && queried.has(m.id),
      ...m,
      body:
        intake.fresh &&
        m.kind === "assistant" &&
        thread.messages.length === 1 &&
        /哪个城市|我们可以先从你的期待|先把房子的情况聊清楚|我们一起整理客户的授权/.test(m.body)
          ? greetings[intake.role]
          : m.body,
      anchor: `message-${m.id}`,
      focus: replies.get(m.id) || null,
      metro: m.kind === "assistant" && m.id === metroReply?.id ? deck?.metroTarget : "",
      hasMap:
        m.id === presentation?.anchor && presentation.items.some((x) => x.marker || x.station),
      properties: m.id === presentation?.anchor ? presentation.items : [],
      assets: m.kind === "user" ? thread.assets.filter((a) => m.parts.includes(a.id)) : [],
    }));
    const active = thread.jobs?.find((j) => ["pending", "running"].includes(j.status));
    const step = thread.steps?.filter((s) => s.job_id === active?.id).slice(-1)[0];
    const cards: {
      kind: string;
      id?: string;
      label: string;
      title: string;
      note?: string;
      price?: string;
      icon?: string;
    }[] = [];
    const confirmed = thread.business.demand?.fields.city
      ? ""
      : confirmedSummary(thread.assistant, thread.business.demand?.fields);
    const card =
      thread.assistant.role === "seller" ? sellerCard(thread) : intakeCard(thread, confirmed);
    if (!presentation && thread.lastSearch?.hasPublished)
      cards.push({
        kind: "properties",
        id: "chat",
        icon: "house",
        label: "本次查询",
        title: "查看授权挂牌房源",
      });
    else if (card && !presentation) cards.push(card);
    else if (
      !card &&
      thread.assistant.role === "broker" &&
      thread.messages.some((m) => m.kind === "user" && /入驻|服务资料|提交审核/.test(m.body))
    )
      cards.push({
        kind: "broker",
        icon: "briefcase-business",
        label: "经纪服务",
        title: "完善服务资料",
        note: "填写服务信息 · 上传证件照片 · 提交审核",
      });
    for (const c of thread.journeys.cases)
      cards.push({
        kind: "case",
        id: c.id,
        label: c.status === "completed" ? "已完成" : "安家事项",
        title: c.title,
        note: c.messages.slice(-1)[0]?.body.slice(0, 140),
      });
    const seller = thread.assistant.role === "seller";
    const runs = (seller ? thread.runs.slice(0, 1) : thread.runs || [])
      .filter((r) => ["failed", "cancelled", "queued", "pending", "running"].includes(r.status))
      .map((r) => ({
        ...r,
        job: false,
        canRetry:
          ["failed", "cancelled"].includes(r.status) ||
          (!!r.lease_until && Date.parse(r.lease_until) < Date.now()),
        label: ["failed", "cancelled"].includes(r.status)
          ? r.error || "上次回复暂未完成"
          : "小安正在整理这次事项",
      }));
    const jobs = (thread.jobs || [])
      .filter((j) => j.kind !== "chat" && j.status === "failed")
      .map((j) => ({
        ...j,
        job: true,
        canRetry: true,
        label: j.error || "事项整理暂未完成",
      }));
    const sysMsg = thread.system_messages || boot()?.system_messages;
    this.setData({
      ...patch,
      thread,
      messages,
      intake,
      intakeOpen,
      extraFields: same && this.data.extraFields && intakeOpen,
      brokerSeed: null,
      chosen: same ? this.data.chosen : wx.getStorageSync?.(`soulmate:choice:${id}`) || null,
      viewingNote: same ? this.data.viewingNote : "",
      cards,
      confirmed,
      roleLabel: roleName(thread.assistant.role),
      systemUnread: sysMsg?.unread_count || 0,
      systemBannerTitle: sysMsg?.latest_unread?.title || "",
      systemBannerSeverity: sysMsg?.latest_unread?.severity || "",
      proposals: (thread.proposals || [])
        .filter(
          (p) =>
            thread.assistant.role !== "buyer" ||
            p.status === "pending" ||
            !["create", "save"].includes(p.action || ""),
        )
        .filter(
          (p) =>
            !seller ||
            p.status === "pending" ||
            !["draftCreate", "draftSave", "draftSubmit"].includes(p.action || ""),
        )
        .map((p) => ({
          ...p,
          statusLabel: {
            pending: "请你核对",
            confirmed: "已确认",
            rejected: "已取消",
            expired: "已过期",
          }[p.status],
          preview: p.status === "pending" ? p.summary.slice(0, 2) : [],
        })),
      jobs: [...runs, ...jobs],
      activity:
        active && !(seller && active.kind === "chat")
          ? step
            ? tools[step.tool_name] || "核对资料"
            : "小安正在整理这次事项"
          : "",
      summary:
        confirmed ||
        (seller && cards.find((c) => c.kind === "seller")?.title) ||
        thread.journeys.cases[0]?.title ||
        thread.business.list?.[0]?.title ||
        "还在了解你的安家期待",
      progressSummary: thread.journeys.cases.length
        ? `有 ${thread.journeys.cases.length} 件事项可以继续查看`
        : "从上次的对话继续",
    });
    if (forceScroll || (previous && messages.length > previous.messages.length && this._nearBottom))
      this.bottom();
  },
  toggleIntake() {
    this._intakeOpen = !this.data.intakeOpen;
    this.setData({ intakeOpen: this._intakeOpen, extraFields: false, scrollInto: "" }, () => {
      if (this._intakeOpen) this.setData({ scrollInto: "intake-form" });
    });
  },
  editIntake() {
    this.close();
    this._intakeOpen = true;
    this.setData({ intakeOpen: true, scrollInto: "" }, () =>
      this.setData({ scrollInto: "intake-form" }),
    );
  },
  toggleExtras() {
    this.setData({ extraFields: !this.data.extraFields });
  },
  fillIntake(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    const key = e.currentTarget.dataset.key;
    const value = key === "kind" ? this.data.propertyTypes[Number(e.detail.value)] : e.detail.value;
    this._intakeEdits[key] = value;
    wx.setStorageSync(`soulmate:form:${this.data.id}`, this._intakeEdits);
    this.setData({ [`intake.values.${key}`]: value });
  },
  async submitIntake() {
    if (
      this.data.busy ||
      this.data.voiceOpen ||
      this.data.switching ||
      !this.data.intake?.available
    )
      return;
    const { role, values } = this.data.intake;
    const { text, error } = prepareIntake(role, values, this.data.attachments.length);
    if (error) return showNotice(this, error);
    if (this.data.uploadError) return showNotice(this, "请先重试上传，也可以取消本次上传");
    const id = this.data.id;
    const sent = await this.send(text);
    if (!sent || !this._alive || id !== this.data.id) return;
    if (role === "broker") this.setData({ sheet: "broker", sheetId: "", brokerSeed: values });
  },
  compareOrder(e: WechatMiniprogram.CustomEvent<{ items: Choice[] }>) {
    this._comparison = e.detail.items;
  },
  rememberChoice(target: Choice, note = "") {
    this.setData({ chosen: target, viewingNote: note });
    wx.setStorageSync(`soulmate:choice:${this.data.id}`, target);
  },
  chooseProperty(e: WechatMiniprogram.CustomEvent<Choice>) {
    this.rememberChoice(
      e.detail,
      this.data.chosen?.key === e.detail.key ? this.data.viewingNote : "",
    );
  },
  clearChoice() {
    this.setData({ chosen: null, viewingNote: "" });
    wx.removeStorageSync(`soulmate:choice:${this.data.id}`);
  },
  bottom() {
    if (this.data.intakeOpen && this.data.intake?.fresh && !this.data.busy) return;
    const last = this.data.messages.slice(-1)[0] as
      | { properties?: { photos?: unknown[] }[]; anchor: string }
      | undefined;
    if (!last) return;
    this.setData({ scrollInto: "" });
    wx.nextTick(() => {
      if (this._alive)
        this.setData({
          scrollInto:
            last.properties?.length && last.properties[0].photos?.length
              ? last.anchor
              : "thread-bottom",
        });
    });
  },
  scroll(e: WechatMiniprogram.ScrollViewScroll) {
    this._scrollTop = e.detail.scrollTop;
    const height = wx.getSystemInfoSync().windowHeight - this.data.keyboard - 210;
    this._nearBottom = e.detail.scrollHeight - e.detail.scrollTop - height < 120;
  },
  input(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    this.editDraft(e.detail.value);
  },
  editDraft(text: string) {
    clearNotice(this);
    this.setData({ text });
    wx.setStorageSync(`soulmate:draft:${this.data.id}`, text);
  },
  voice() {
    const { id, loading, busy, switching, voiceOpen } = this.data;
    if (!id || loading || busy || switching || voiceOpen) return;
    clearNotice(this);
    this._voiceId = id;
    this.selectComponent("#voice").start();
  },
  listening() {
    this.setData({ voiceOpen: true, focusInput: false, keyboard: 0 });
  },
  closeVoice() {
    this._voiceId = undefined;
    if (this.data.voiceOpen) this.setData({ voiceOpen: false });
  },
  voiceResult(
    e: WechatMiniprogram.CustomEvent<{
      text: string;
      hint?: string;
      keyboard?: boolean;
    }>,
  ) {
    if (!this._alive || this._voiceId !== this.data.id) return;
    this._voiceId = undefined;
    const { text, hint, keyboard } = e.detail;
    this.setData({ voiceOpen: false, focusInput: !!keyboard });
    const draft = this.data.text + text;
    if (draft.length > 6000) {
      showNotice(this, "文字过长，已保留原草稿");
      return;
    }
    if (text) this.editDraft(draft);
    if (hint) showNotice(this, hint);
  },
  keyboard(e: WechatMiniprogram.CustomEvent<{ height: number }>) {
    this.setData({
      keyboard: this.data.voiceOpen ? 0 : e.detail.height || 0,
      ...(!e.detail.height ? { focusInput: false } : {}),
    });
    if (this._nearBottom) this.bottom();
  },
  previewFor(id: string) {
    const generation = this._generation;
    return (partialReply: string) => {
      if (
        !this._alive ||
        this.data.id !== id ||
        this._generation !== generation ||
        this.data.operation !== "send"
      )
        return;
      this.setData({ partialReply });
      if (this._nearBottom) this.bottom();
    };
  },
  async send(formText?: string | WechatMiniprogram.BaseEvent) {
    const fromForm = typeof formText === "string";
    if (
      this.data.busy ||
      this.data.voiceOpen ||
      (!fromForm && !this.data.text.trim() && !this.data.attachments.length)
    )
      return;
    const previous = this.data.thread as Thread | null;
    const id = this.data.id;
    const text = fromForm ? formText : this.data.text,
      assets = this.data.attachments.map((a: Asset) => a.id);
    if (!fromForm && !assets.length) {
      const choice = choiceAction(previous, text.trim(), this.data.chosen, this._comparison);
      if (choice?.error) return showNotice(this, choice.error);
      if (choice?.target) {
        this.rememberChoice(
          choice.target,
          choice.contact
            ? text.trim()
            : this.data.chosen?.key === choice.target.key
              ? this.data.viewingNote
              : "",
        );
        this.editDraft("");
        this.saveDraft();
        this.setData({ sheet: choice.kind, sheetId: choice.target.key });
        return;
      }
    }
    const input = { assistantId: id, text, assets };
    this.setData({
      busy: true,
      operation: "send",
      error: "",
      sendingText: text,
    });
    this.bottom();
    try {
      let thread: Thread;
      try {
        thread = await call("send", input, undefined, this.previewFor(id));
      } catch (err) {
        if (!this._alive || this.data.id !== id) return;
        const latest = await call("state", { assistantId: id });
        // A timeout may arrive after the server accepted this exact turn.
        const accepted = latest.messages.some(
          (m) =>
            m.kind === "user" &&
            m.body === text &&
            m.parts.length === assets.length &&
            assets.every((v: string) => m.parts.includes(v)) &&
            !previous?.messages.some((old) => old.id === m.id),
        );
        if (!accepted) {
          this.update(latest);
          if (!latest.runs.some((r) => ["running", "pending"].includes(r.status))) toast(err);
          return;
        }
        acknowledgeSend(input);
        thread = latest;
      }
      if (!this._alive || this.data.id !== id) return;
      const failed = thread.runs.some(
        (r) => r.status === "failed" && !previous?.runs.some((old) => old.id === r.id),
      );
      if (fromForm && !failed) {
        this._intakeEdits = {};
        wx.removeStorageSync(`soulmate:form:${id}`);
      }
      this._intakeOpen = fromForm && failed;
      this.update(thread, true, { partialReply: "", sendingText: "" });
      this.setData({
        ...(!fromForm && this.data.text === text ? { text: "" } : {}),
        attachments: [],
      });
      if (this.data.text === "") {
        wx.removeStorageSync(`soulmate:draft:${id}`);
        this._savedDraft = "";
      }
      if (fromForm && !failed) {
        void this.loadMatches(id);
        void this.loadDirectConnect(id);
      }
      return !failed;
    } catch {
      if (this._alive && this.data.id === id)
        this.setData({ error: "暂时无法核对发送结果，请重新加载。" });
    } finally {
      if (this._alive)
        this.setData({
          busy: false,
          operation: "",
          sendingText: "",
          partialReply: "",
        });
    }
  },
  proposal(e: WechatMiniprogram.BaseEvent) {
    if (this.data.busy) return;
    const proposal = this.data.proposals.find(
      (p: { id: string; status: string }) =>
        p.id === e.currentTarget.dataset.id && p.status === "pending",
    );
    if (proposal)
      this.setData({
        selectedProposal: proposal,
        proposalConsent: false,
        proposalError: "",
      });
  },
  proposalConsent(e: WechatMiniprogram.CustomEvent<{ value: string[] }>) {
    this.setData({ proposalConsent: e.detail.value.includes("yes") });
  },
  closeProposal() {
    if (!this.data.busy)
      this.setData({
        selectedProposal: null,
        proposalConsent: false,
        proposalError: "",
      });
  },
  async decideProposal(e: WechatMiniprogram.BaseEvent) {
    if (this.data.busy || !this.data.selectedProposal) return;
    const accept =
      e.currentTarget.dataset.accept === true || e.currentTarget.dataset.accept === "true";
    if (accept && !this.data.proposalConsent) {
      this.setData({ proposalError: "请先核对并确认本次操作。" });
      return;
    }
    this.setData({ busy: true, operation: "proposal", proposalError: "" });
    try {
      await call(accept ? "approveProposal" : "rejectProposal", {
        assistantId: this.data.id,
        id: this.data.selectedProposal.id,
        agreed: accept,
      });
      await bootstrap();
      const thread = await call("state", { assistantId: this.data.id });
      if (!this._alive) return;
      this.update(thread);
      this.setData({ selectedProposal: null, proposalConsent: false });
      feedback(accept ? "操作成功" : "已取消这条建议", "success");
    } catch (e) {
      if (this._alive)
        this.setData({
          proposalError: e instanceof Error ? e.message : "暂时无法完成，请重试。",
        });
    } finally {
      if (this._alive) this.setData({ busy: false, operation: "" });
    }
  },
  async runAction(e: WechatMiniprogram.BaseEvent) {
    if (this.data.busy) return;
    this.setData({ busy: true, operation: "run" });
    try {
      const thread = await call(e.currentTarget.dataset.action, {
        assistantId: this.data.id,
        ...(e.currentTarget.dataset.action === "retryJob"
          ? { jobId: e.currentTarget.dataset.id }
          : { runId: e.currentTarget.dataset.id }),
      });
      if (this._alive) this.update(thread);
    } catch (e) {
      toast(e);
    } finally {
      if (this._alive) this.setData({ busy: false, operation: "" });
    }
  },
  async sellerPhotos() {
    if (
      this.data.busy ||
      this.data.thread?.assistant.role !== "seller" ||
      this.data.sheet !== "seller"
    )
      return;
    this.close();
    await this.attach(true);
  },
  async attach(photosOnly?: boolean | WechatMiniprogram.BaseEvent) {
    const target = this.data.id;
    if (this.data.busy) return;
    if (this.data.attachments.length >= 8) return toast(Error("每条消息最多添加8份素材。"));
    let files: UploadFile[];
    try {
      const choices = [];
      if (available("chooseMedia")) {
        if (allowed("album", target)) choices.push({ name: "相册", source: "album" as const });
        choices.push({
          name:
            this.data.thread?.assistant.role === "seller" && photosOnly !== true
              ? "拍照或录像"
              : "拍照",
          source: "camera" as const,
        });
      }
      if (photosOnly !== true && available("chooseMessageFile") && allowed("wechat", target))
        choices.push({ name: "微信文件", source: "wechat" as const });
      if (!choices.length) return toast(Error("当前没有可用的素材来源，请检查连接器设置。"));
      const choice = await wx.showActionSheet({
        itemList: choices.map((c) => c.name),
      });
      const source = choices[choice.tapIndex]?.source;
      if (!source || !this._alive || target !== this.data.id) return;
      files = await pickFiles(
        source,
        Math.min(8 - this.data.attachments.length, 3),
        this.data.thread?.assistant.role === "seller" && photosOnly !== true,
      );
    } catch (e) {
      if (!String((e as { errMsg?: string })?.errMsg || "").includes("cancel"))
        toast(Error("暂时无法选择素材，请检查授权后重试。"));
      return;
    }
    if (!this._alive || target !== this.data.id || !files.length) return;
    this._uploadFiles = files;
    await this.uploadFiles();
  },
  cancelUpload() {
    this._uploadFiles = [];
    this.setData({ uploadError: "" });
  },
  async uploadFiles() {
    if (this.data.busy) return;
    this.setData({ busy: true, operation: "upload", uploadError: "" });
    const files = this._uploadFiles || [];
    try {
      while (files.length) {
        const file = files[0];
        if (file.size > 10485760) throw Error("单份素材需要在10MB以内。");
        this.setData({
          uploadingName: file.name,
          uploadCount: `${this.data.attachments.length + 1} / ${this.data.attachments.length + files.length}`,
        });
        const asset = await upload(this.data.id, file);
        files.shift();
        if (!this._alive) return;
        this.setData({ attachments: [...this.data.attachments, asset] });
      }
      if (this._alive) this.update(await call("state", { assistantId: this.data.id }));
    } catch (e) {
      if (this._alive)
        this.setData({
          uploadError: e instanceof Error ? e.message : "素材上传中断，请重试。",
        });
    } finally {
      if (this._alive) this.setData({ busy: false, operation: "", uploadingName: "" });
    }
  },
  removeAttachment(e: WechatMiniprogram.BaseEvent) {
    this.setData({
      attachments: this.data.attachments.filter((a: Asset) => a.id !== e.currentTarget.dataset.id),
    });
  },
  async asset(e: WechatMiniprogram.BaseEvent) {
    const asset = this.data.thread?.assets.find((a: Asset) => a.id === e.currentTarget.dataset.id);
    if (!asset || this.data.openingAsset) return;
    this.setData({ openingAsset: asset.id });
    try {
      await openAsset(this.data.id, asset);
    } catch (e) {
      toast(e);
    } finally {
      if (this._alive) this.setData({ openingAsset: "" });
    }
  },
  previewPhoto(e: WechatMiniprogram.BaseEvent) {
    const { id, url, key } = e.currentTarget.dataset;
    type Photo = { url: string; original?: string };
    const message = this.data.messages.find((m: { id: string }) => m.id === id) as
      | { focus?: { key: string; photos: Photo[] }; properties: { key: string; photos: Photo[] }[] }
      | undefined;
    const cards = message?.properties || [];
    const chosen = key ? cards.find((x) => x.key === key) : cards[0];
    const photos =
      (message?.focus &&
      (!key || message.focus.key === key) &&
      message.focus.photos.some((p) => p.url === url)
        ? message.focus.photos
        : chosen?.photos) || [];
    const i = photos.findIndex((p) => p.url === url);
    const urls = photos.map((p) => p.original || p.url);
    if (i >= 0)
      wx.previewImage({
        current: urls[i],
        urls,
        fail: () => toast(Error("原图暂时无法打开，请稍后再试。")),
      });
  },
  hideCover(e: WechatMiniprogram.BaseEvent) {
    const { key, url } = e.currentTarget.dataset;
    type Photos = { url?: string; original?: string; caption?: string }[];
    const without = (photos?: Photos) =>
      (photos || []).flatMap((x) =>
        x.url !== url
          ? [x]
          : x.original && x.original !== url
            ? [{ ...x, url: x.original, original: undefined }]
            : [],
      );
    const messages = this.data.messages.map(
      (m: {
        focus?: { key: string; photos: Photos };
        properties: { key: string; image?: string; photos?: Photos }[];
      }) => ({
        ...m,
        focus:
          m.focus && m.focus.key === key
            ? { ...m.focus, photos: without(m.focus.photos) }
            : m.focus || null,
        properties: m.properties.map((x) => {
          if (x.key !== key) return x;
          const photos = without(x.photos);
          return {
            ...x,
            photos,
            image: x.image === url ? photos[0]?.url || "" : x.image,
            imageLabel: photos[0]?.caption || "参考图",
          };
        }),
      }),
    );
    this.setData({ messages });
  },
  open(e: WechatMiniprogram.BaseEvent) {
    this.savePosition();
    this.saveDraft();
    this.setData({
      sheet: e.currentTarget.dataset.kind,
      sheetId: e.currentTarget.dataset.id || "",
    });
  },
  close() {
    const sysMsg = boot()?.system_messages;
    this.setData({
      sheet: "",
      sheetId: "",
      systemUnread: sysMsg?.unread_count || 0,
      systemBannerTitle: sysMsg?.latest_unread?.title || "",
      systemBannerSeverity: sysMsg?.latest_unread?.severity || "",
    });
  },
  threadchange(e: WechatMiniprogram.CustomEvent<Thread>) {
    this.update(e.detail);
    void this.loadMatches();
    void this.loadDirectConnect();
  },
  continue() {
    this.setData({ returning: false, scrollTop: this._scrollTop || 0 }, () => {
      if (!this._scrollTop) this.bottom();
    });
  },
  menu() {
    this.closeVoice();
    clearNotice(this);
    this.savePosition();
    this.saveDraft();
    this.setData({ sidebar: true });
  },
  closeSidebar() {
    this.setData({ sidebar: false });
  },
  home() {
    this.saveDraft();
    wx.reLaunch({ url: "/pages/home/index" });
  },
  create() {
    this.closeSidebar();
    this.saveDraft();
    wx.navigateTo({ url: "/pages/create/index" });
  },
  async selectAssistant(e: WechatMiniprogram.CustomEvent<{ id: string }>) {
    if (this.data.busy || this.data.switching) return;
    this.closeVoice();
    this.closeSidebar();
    this.saveDraft();
    this.savePosition();
    const id = e.detail.id;
    if (id === this.data.id) {
      this.setData({ returning: false });
      return;
    }
    const generation = ++this._generation;
    this.setData({ switching: true, error: "" });
    try {
      const thread = threads.get(id) || (await call<Thread>("state", { assistantId: id }));
      if (!this._alive || generation !== this._generation) return;
      this._scrollTop = Number(wx.getStorageSync(`soulmate:scroll:${id}`) || 0);
      this._nearBottom = !this._scrollTop;
      this._uploadFiles = [];
      this.update(thread, false, {
        id,
        returning: false,
        selectedProposal: null,
        sheet: "",
        sheetId: "",
        attachments: [],
        uploadError: "",
        text: wx.getStorageSync(`soulmate:draft:${id}`) ?? thread.assistant.draft ?? "",
        scrollTop: this._scrollTop,
        scrollInto: "",
        switching: false,
        entering: true,
      });
      this._savedDraft = thread.assistant.draft;
      wx.nextTick(() => {
        if (!this._scrollTop) this.bottom();
      });
      if (this._switchTimer) clearTimeout(this._switchTimer);
      this._switchTimer = setTimeout(() => {
        if (this._alive) this.setData({ entering: false });
      }, motion.panel);
      void call("preferences", { lastAssistant: id }).catch(() => undefined);
      void this.loadMatches(id, generation);
      void this.loadDirectConnect(id, generation);
    } catch (e) {
      toast(e);
    } finally {
      if (this._alive && generation === this._generation) this.setData({ switching: false });
    }
  },
  async receiveHandoff() {
    const id = this.data.id,
      pending = wx.getStorageSync(`soulmate:handoff:${id}`);
    if (!pending?.text || this.data.busy) return;
    this.setData({
      busy: true,
      operation: "send",
      sendingText: pending.text,
      handoffError: "",
    });
    try {
      const thread = await call(
        "send",
        { assistantId: id, text: pending.text, assets: [] },
        pending.requestId,
        this.previewFor(id),
      );
      if (this._alive && this.data.id === id)
        this.update(thread, true, { partialReply: "", sendingText: "" });
      wx.removeStorageSync(`soulmate:handoff:${id}`);
    } catch (e) {
      if (this._alive)
        this.setData({
          handoffError: e instanceof Error ? e.message : "消息还没发送成功，请重试。",
        });
    } finally {
      if (this._alive)
        this.setData({
          busy: false,
          operation: "",
          sendingText: "",
          partialReply: "",
        });
    }
  },
  total() {
    if (this.data.busy || this.data.switching) return;
    this.saveDraft();
    this.savePosition();
    this.closeSidebar();
    wx.redirectTo({ url: "/pages/overview/index" });
  },
  panel(e: WechatMiniprogram.CustomEvent<{ kind: string }>) {
    this.setData({ sidebar: false, sheet: e.detail.kind, sheetId: "" });
  },
  appearance(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    this.setData({ appearance: appearance(e.detail.value) });
  },
  logout() {
    reset();
    clearOverview();
    threads.clear();
    wx.removeStorageSync("soulmate:entered");
    wx.reLaunch({ url: "/pages/home/index" });
  },
  async loadMatches(assistantId = this.data.id, generation = this._generation) {
    if (!assistantId) return;
    try {
      const overview = await call<MatchOverview>("brokerMatch", {
        assistantId,
        action: "overview",
      });
      if (!this._alive || this.data.id !== assistantId || generation !== this._generation) return;
      const subFeeCents = overview.subscriptionFeeCents || DEFAULT_SUBSCRIPTION_FEE_CENTS;
      const feeText = formatYuan(subFeeCents);
      const roleSub = this.formatRoleSub(overview.subscription, subFeeCents);
      const listings = overview.listings || [];
      const demands = overview.demands || [];
      const matchLeads =
        overview.approved && (listings.length || demands.length)
          ? {
              listings,
              demands,
              summary: `同城卖家房源 ${listings.length} 套 · 同城买家需求 ${demands.length} 条`,
            }
          : null;
      const matchSuggestions = (overview.suggestions || []).map((item) => ({
        ...item,
        listingLine: listingText(item.listing),
        demandLine: demandText(item.demand.summary),
        reasonsText: item.reasons.join(" · "),
        feeText,
      }));
      const matchCards = (overview.matches || [])
        .filter((m) => m.status !== "closed")
        .slice()
        .reverse()
        .map((m) => {
          const isParty = m.myRole === "buyer" || m.myRole === "seller";
          const ready = !!m.myReady || m.myPayment === "paid" || !!m.myBillingMode;
          const canAgree = isParty && m.status === "invited" && !ready;
          const waitingPeer = isParty && m.status === "invited" && ready;
          const canOpenGroup = m.status === "open";
          const isEnded = m.status === "declined" || m.status === "closed";
          const statusLabel = matchStatusLabel(m);
          return {
            ...m,
            listingLine: listingText(m.listing),
            demandLine: demandText(m.demand?.summary),
            reasonsText: (m.reasons || []).join(" · "),
            feeText: formatYuan(subFeeCents),
            statusLabel,
            canAgree,
            waitingPeer,
            canOpenGroup,
            isEnded,
            canViewMedia: m.myRole !== "seller" && !!(m.listing.photoCount || m.listing.videoCount),
          };
        });
      this.setData({
        matchLeads,
        matchSuggestions,
        matchCards,
        ...(roleSub ? { roleSubscription: roleSub } : {}),
      });
    } catch {
      // Optional matching deck must never interrupt the primary chat thread.
    }
  },
  formatRoleSub(sub?: RoleSubscription | null, feeCents = DEFAULT_SUBSCRIPTION_FEE_CENTS) {
    if (!sub || (sub.role !== "buyer" && sub.role !== "seller")) return null;
    return {
      role: sub.role,
      roleLabel: roleTitle(sub.role),
      active: !!sub.active,
      expiresText: formatSubscriptionExpiry(sub.expiresAt),
      daysLeft: sub.daysLeft || 0,
      feeCents,
      feeText: formatYuan(feeCents),
    };
  },
  openInviteSheet(e: WechatMiniprogram.CustomEvent) {
    const key = e.currentTarget.dataset.key as string;
    const target = (this.data.matchSuggestions as { key: string }[]).find((x) => x.key === key);
    if (!target) return;
    this.setData({ selectedSuggestion: target, inviteNote: "" });
  },
  closeInviteSheet() {
    this.setData({ selectedSuggestion: null, inviteNote: "" });
  },
  inputInviteNote(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    this.setData({ inviteNote: e.detail.value });
  },
  async confirmInvite() {
    const item = this.data.selectedSuggestion;
    if (!item || this.data.busy) return;
    this.setData({ busy: true });
    try {
      await call("brokerMatch", {
        assistantId: this.data.id,
        action: "invite",
        listingId: item.listing.id,
        listingRevision: item.listing.revision,
        demandId: item.demand.demandId,
        demandRevision: item.demand.revision,
        brokerNote: (this.data.inviteNote || "").trim(),
      });
      if (!this._alive) return;
      this.setData({ selectedSuggestion: null, inviteNote: "" });
      feedback("已向买卖双方发送撮合邀请", "success");
      await this.loadMatches();
    } catch (e) {
      toast(e);
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  openSubscribeSheet() {
    const sub = this.data.roleSubscription;
    const role = (sub?.role ||
      (this.data.thread?.assistant?.role === "seller" ? "seller" : "buyer")) as "buyer" | "seller";
    const feeCents = sub?.feeCents || DEFAULT_SUBSCRIPTION_FEE_CENTS;
    this.setData({
      billingSheet: {
        kind: "subscribe_only",
        targetId: "",
        title: sub?.active ? `续费${roleTitle(role)}月度订阅` : `开通${roleTitle(role)}月度订阅`,
        listingTitle: "",
        listingLine: "",
        demandLine: "",
        brokerLine: "",
        role,
        roleLabel: roleTitle(role),
        subActive: !!sub?.active,
        subExpiresText: sub?.expiresText || "",
        subDaysLeft: sub?.daysLeft || 0,
        feeCents,
        feeText: formatYuan(feeCents),
      },
      billingPlan: "subscription",
      billingConsent: false,
      billingError: "",
    });
  },
  openPaySheet(e: WechatMiniprogram.CustomEvent) {
    const id = e.currentTarget.dataset.id as string;
    const target = (
      this.data.matchCards as (MatchCard & { listingLine: string; demandLine: string })[]
    ).find((m) => m.id === id);
    if (!target) return;
    const sub = this.data.roleSubscription;
    const role = (target.myRole === "seller" ? "seller" : "buyer") as "buyer" | "seller";
    const feeCents = sub?.feeCents || DEFAULT_SUBSCRIPTION_FEE_CENTS;
    this.setData({
      billingSheet: {
        kind: "broker_match",
        targetId: target.id,
        title: sub?.active ? "使用有效订阅加入三方群" : "选择方案并加入三方群",
        listingTitle: target.listing.title,
        listingLine: target.listingLine,
        demandLine: target.demandLine,
        brokerLine: target.broker.organization
          ? `${target.broker.name} · ${target.broker.organization}`
          : target.broker.name,
        role,
        roleLabel: roleTitle(role),
        subActive: !!sub?.active,
        subExpiresText: sub?.expiresText || "",
        subDaysLeft: sub?.daysLeft || 0,
        feeCents,
        feeText: formatYuan(feeCents),
      },
      billingPlan: "subscription",
      billingConsent: false,
      billingError: "",
    });
  },
  closeBillingSheet() {
    if (this.data.busy) return;
    this.setData({ billingSheet: null, billingConsent: false, billingError: "" });
  },
  selectBillingPlan(e: WechatMiniprogram.CustomEvent) {
    const plan = e.currentTarget.dataset.plan as BillingMode;
    if (plan !== "subscription" && plan !== "commission_1pm") return;
    this.setData({ billingPlan: plan, billingConsent: false, billingError: "" });
  },
  toggleBillingConsent(e: WechatMiniprogram.CustomEvent<{ value: string[] }>) {
    this.setData({ billingConsent: e.detail.value.includes("yes"), billingError: "" });
  },
  async confirmBillingAction() {
    const sheet = this.data.billingSheet;
    if (!sheet || !this.data.billingConsent || this.data.busy) return;
    this.setData({ busy: true, billingError: "" });
    try {
      const needsSubPayment =
        sheet.kind === "subscribe_only" ||
        (!sheet.subActive && this.data.billingPlan === "subscription");
      if (needsSubPayment) {
        const res = await payForSubscription(call, this.data.id, {
          ...(sheet.kind !== "subscribe_only"
            ? { targetKind: sheet.kind, targetId: sheet.targetId }
            : {}),
          feeCents: sheet.feeCents,
          role: sheet.role,
        });
        if (!this._alive) return;
        this.setData({ billingSheet: null, billingConsent: false, billingError: "" });
        await Promise.all([this.loadMatches(), this.loadDirectConnect()]);
        if (sheet.kind === "subscribe_only") {
          feedback(`${sheet.roleLabel}月度订阅已开通（30天有效）`, "success");
        } else if (res.opened) {
          feedback("订阅已开通且双方已同意，沟通窗口已开启", "success");
          wx.navigateTo({
            url:
              sheet.kind === "direct_connect"
                ? `/pages/group/index?mode=direct&assistantId=${this.data.id}&connectId=${sheet.targetId}`
                : `/pages/group/index?assistantId=${this.data.id}&matchId=${sheet.targetId}`,
          });
        } else if (res.paid) {
          feedback("月度订阅已开通并确认本次对接，等待对方同意", "success");
        } else {
          feedback("支付结果待核对，请稍后刷新查看", "info");
        }
        return;
      }

      const mode: BillingMode = sheet.subActive ? "subscription" : this.data.billingPlan;
      const res = await call<ConsentPlanResult>("billing", {
        assistantId: this.data.id,
        action: "consentWithPlan",
        targetKind: sheet.kind,
        targetId: sheet.targetId,
        mode,
        agreed: true,
      });
      if (!this._alive) return;
      this.setData({ billingSheet: null, billingConsent: false, billingError: "" });
      await Promise.all([this.loadMatches(), this.loadDirectConnect()]);
      if (res.opened) {
        feedback(
          sheet.kind === "direct_connect"
            ? "双方已同意，买卖直聊已开通"
            : "双方已同意，三方群聊已开通",
          "success",
        );
        wx.navigateTo({
          url:
            sheet.kind === "direct_connect"
              ? `/pages/group/index?mode=direct&assistantId=${this.data.id}&connectId=${sheet.targetId}`
              : `/pages/group/index?assistantId=${this.data.id}&matchId=${sheet.targetId}`,
        });
      } else {
        feedback(
          mode === "commission_1pm"
            ? "已确认（成交前 ¥0，成交后付 1‰），等待对方同意"
            : "已使用有效订阅确认，等待对方同意",
          "success",
        );
      }
    } catch (err) {
      if (this._alive)
        this.setData({
          billingError: err instanceof Error ? err.message : "操作未完成，请重试。",
        });
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  async declineMatch(e: WechatMiniprogram.CustomEvent) {
    if (this.data.busy) return;
    const id = e.currentTarget.dataset.id as string;
    const modal = await wx.showModal({
      title: "婉拒本次撮合",
      content: "婉拒后不会加入本次三方群聊，对方如已付款将自动进入退费核查。",
      confirmText: "确认婉拒",
    });
    if (!modal.confirm) return;
    this.setData({ busy: true });
    try {
      await call("brokerMatch", { assistantId: this.data.id, action: "decline", matchId: id });
      if (!this._alive) return;
      feedback("已婉拒本次撮合", "info");
      await this.loadMatches();
    } catch (err) {
      toast(err);
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  async checkMatchStatus() {
    if (this.data.busy) return;
    this.setData({ busy: true });
    try {
      await this.loadMatches();
      feedback("已更新撮合状态", "info");
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  openGroupChat(e: WechatMiniprogram.CustomEvent) {
    const id = e.currentTarget.dataset.id as string;
    if (!id) return;
    wx.navigateTo({ url: `/pages/group/index?assistantId=${this.data.id}&matchId=${id}` });
  },
  async openMatchMedia(e: WechatMiniprogram.CustomEvent) {
    if (this.data.busy) return;
    const id = e.currentTarget.dataset.id as string;
    const kind = e.currentTarget.dataset.kind as "photo" | "video";
    const card = (this.data.matchCards as MatchCard[]).find((m) => m.id === id);
    const suggestion = !card
      ? (this.data.matchSuggestions as MatchSuggestion[]).find((s) => s.key === id)
      : undefined;
    const listing = card?.listing || suggestion?.listing;
    if (!listing) return;
    this.setData({ busy: true });
    try {
      const count = kind === "video" ? listing.videoCount || 0 : listing.photoCount || 0;
      await openPublicListingMedia(call, this.data.id, listing.id, listing.revision, kind, count);
    } catch (err) {
      toast(err);
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  async loadDirectConnect(assistantId = this.data.id, generation = this._generation) {
    if (!assistantId) return;
    const role = this.data.thread?.assistant?.role;
    if (role && role !== "buyer" && role !== "seller") {
      this.setData({
        directRole: "",
        directExact: [],
        directRelaxed: [],
        directRelaxAdvice: [],
        directSellerPrimary: null,
        directBuyerLeads: [],
        directCards: [],
      });
      return;
    }
    try {
      const overview = await call<DirectOverview>("directConnect", {
        assistantId,
        action: "overview",
      });
      if (!this._alive || this.data.id !== assistantId || generation !== this._generation) return;
      const formatListing = (item: DirectListingItem) => ({
        ...item,
        listingLine: listingText(item),
        reasonsText: (item.reasons || []).join(" · "),
        relaxHintsText: (item.relaxHints || []).join(" · "),
      });
      const directExact = (overview.exactListings || []).map(formatListing);
      const directRelaxed = (overview.relaxedListings || []).map(formatListing);
      const primary = (overview.myListings || [])[0];
      const directSellerPrimary = primary
        ? {
            id: primary.id,
            revision: primary.revision,
            title: primary.title,
            brokerVisible: !!primary.brokerVisible,
            listingLine: listingText(primary),
          }
        : null;
      const directBuyerLeads = (overview.buyerLeads || []).map((lead) => ({
        ...lead,
        demandLine: demandText(lead.summary),
        scoreText: lead.evaluation ? `匹配度 ${lead.evaluation.score}%` : "",
        budgetFit: lead.evaluation?.budgetFit || "",
      }));
      const subFeeCents = overview.subscriptionFeeCents || DEFAULT_SUBSCRIPTION_FEE_CENTS;
      const roleSub = this.formatRoleSub(overview.subscription, subFeeCents);
      const directCards = (overview.connects || [])
        .filter((c) => c.status !== "closed")
        .slice()
        .reverse()
        .map((c) => {
          const ready = !!c.myReady || c.myPayment === "paid" || !!c.myBillingMode;
          const canPay = c.status === "pending" && !ready;
          const canDecline = c.status === "pending" && !ready && c.myDecision !== "declined";
          const waitingPeer = c.status === "pending" && ready;
          const canOpenGroup = c.status === "open";
          const isEnded = c.status === "declined" || c.status === "closed";
          return {
            ...c,
            listingLine: listingText(c.listing),
            demandLine: demandText(c.demand?.summary),
            feeText: formatYuan(subFeeCents),
            statusLabel: directStatusLabel(c),
            canPay,
            canDecline,
            waitingPeer,
            canOpenGroup,
            isEnded,
            canViewMedia: c.myRole === "buyer" && !!(c.listing.photoCount || c.listing.videoCount),
            evalScoreText: c.buyerEvaluation ? `小安评估 ${c.buyerEvaluation.score}%` : "",
          };
        });
      this.setData({
        directRole: overview.role,
        directFeeText: formatYuan(subFeeCents),
        directHasDemand: !!overview.demandId,
        directSellerVisible: !!overview.sellerVisible,
        directExact,
        directRelaxed,
        directRelaxAdvice: overview.relaxAdvice || [],
        directSellerPrimary,
        directBuyerLeads,
        directCards,
        ...(roleSub ? { roleSubscription: roleSub } : {}),
      });
    } catch {
      // Optional direct-connect deck must never interrupt primary chat.
    }
  },
  toggleDirectRelaxed() {
    this.setData({ directShowRelaxed: !this.data.directShowRelaxed });
  },
  async toggleDirectSellerShare(e: WechatMiniprogram.CustomEvent<{ value: boolean }>) {
    if (this.data.busy) return;
    const next = !!e.detail.value;
    this.setData({ busy: true });
    try {
      const res = await call<{ sellerVisible: boolean }>("directConnect", {
        assistantId: this.data.id,
        action: "toggleSellerShare",
        sellerVisible: next,
      });
      if (!this._alive) return;
      this.setData({ directSellerVisible: !!res.sellerVisible });
      feedback(
        res.sellerVisible
          ? "已允许同城在售卖家查看你的公开需求摘要"
          : "已关闭对同城卖家的公开需求展示",
        "success",
      );
    } catch (err) {
      if (this._alive) this.setData({ directSellerVisible: !next });
      toast(err);
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  async openInspectListing(e: WechatMiniprogram.CustomEvent) {
    if (this.data.busy) return;
    const listingId = e.currentTarget.dataset.id as string;
    const canRequest = e.currentTarget.dataset.request !== "0";
    if (!listingId) return;
    this.setData({ busy: true });
    try {
      const res = await call<{ listing: DirectListingItem; report: BuyerListingReport }>(
        "directConnect",
        {
          assistantId: this.data.id,
          action: "inspectListing",
          listingId,
        },
      );
      if (!this._alive) return;
      this.setData({
        inspectSheet: {
          listing: res.listing,
          listingLine: listingText(res.listing),
          report: res.report,
          canRequest,
        },
        directQuestion: res.report.suggestedQuestion || "",
      });
    } catch (err) {
      toast(err);
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  closeInspectSheet() {
    if (this.data.busy) return;
    this.setData({ inspectSheet: null, directQuestion: "" });
  },
  inputDirectQuestion(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    this.setData({ directQuestion: e.detail.value });
  },
  async submitDirectRequest() {
    const sheet = this.data.inspectSheet;
    if (!sheet || this.data.busy) return;
    const question = (this.data.directQuestion || "").trim();
    if (!question) return toast(Error("请填写想向卖家核实的问题或直连说明。"));
    this.setData({ busy: true });
    try {
      await call("directConnect", {
        assistantId: this.data.id,
        action: "requestFromBuyer",
        listingId: sheet.listing.id,
        listingRevision: sheet.listing.revision,
        question,
      });
      if (!this._alive) return;
      this.setData({ inspectSheet: null, directQuestion: "" });
      feedback("已免费向卖家发出直连请求", "success");
      await this.loadDirectConnect();
    } catch (err) {
      toast(err);
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  openBuyerEvalSheet(e: WechatMiniprogram.CustomEvent) {
    const kind = e.currentTarget.dataset.kind as "lead" | "connect";
    const id = e.currentTarget.dataset.id as string;
    if (kind === "lead") {
      const lead = (
        this.data.directBuyerLeads as (DirectBuyerLead & { demandLine: string })[]
      ).find((x) => x.demandId === id);
      if (!lead?.evaluation) return;
      this.setData({
        buyerEvalSheet: {
          title: "小安核查同城买家",
          demandLine: lead.demandLine,
          question: "",
          evaluation: lead.evaluation,
        },
      });
      return;
    }
    const card = (this.data.directCards as (DirectConnectCard & { demandLine: string })[]).find(
      (x) => x.id === id,
    );
    if (!card?.buyerEvaluation) return;
    this.setData({
      buyerEvalSheet: {
        title: "小安核查直连买家",
        demandLine: card.demandLine,
        question: card.question || "",
        evaluation: card.buyerEvaluation,
      },
    });
  },
  closeBuyerEvalSheet() {
    this.setData({ buyerEvalSheet: null });
  },
  openPitchSheet(e: WechatMiniprogram.CustomEvent) {
    const demandId = e.currentTarget.dataset.id as string;
    const lead = (this.data.directBuyerLeads as (DirectBuyerLead & { demandLine: string })[]).find(
      (x) => x.demandId === demandId,
    );
    const listing = this.data.directSellerPrimary;
    if (!lead || !listing) return;
    this.setData({
      pitchSheet: { lead, listing },
      pitchText: `你好，我是「${listing.title}」的房东，房源已通过平台核验并公开实拍，与你的找房条件较匹配，欢迎进一步了解或约看。`,
    });
  },
  closePitchSheet() {
    if (this.data.busy) return;
    this.setData({ pitchSheet: null, pitchText: "" });
  },
  inputPitchText(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    this.setData({ pitchText: e.detail.value });
  },
  async confirmPitchToBuyer() {
    const sheet = this.data.pitchSheet;
    if (!sheet || this.data.busy) return;
    const pitch = (this.data.pitchText || "").trim();
    if (!pitch) return toast(Error("请填写给买家的简短房源介绍。"));
    this.setData({ busy: true });
    try {
      await call("directConnect", {
        assistantId: this.data.id,
        action: "pitchFromSeller",
        listingId: sheet.listing.id,
        listingRevision: sheet.listing.revision,
        demandId: sheet.lead.demandId,
        demandRevision: sheet.lead.revision,
        pitch,
      });
      if (!this._alive) return;
      this.setData({ pitchSheet: null, pitchText: "" });
      feedback("已免费向该买家投递房源", "success");
      await this.loadDirectConnect();
    } catch (err) {
      toast(err);
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  openDirectPaySheet(e: WechatMiniprogram.CustomEvent) {
    const id = e.currentTarget.dataset.id as string;
    const target = (
      this.data.directCards as (DirectConnectCard & { listingLine: string; demandLine: string })[]
    ).find((c) => c.id === id);
    if (!target) return;
    const sub = this.data.roleSubscription;
    const role = target.myRole;
    const feeCents = sub?.feeCents || DEFAULT_SUBSCRIPTION_FEE_CENTS;
    this.setData({
      billingSheet: {
        kind: "direct_connect",
        targetId: target.id,
        title: sub?.active ? "使用有效订阅开通直聊" : "选择方案并开通买卖直聊",
        listingTitle: target.listing.title,
        listingLine: target.listingLine,
        demandLine: target.demandLine,
        brokerLine: "",
        role,
        roleLabel: roleTitle(role),
        subActive: !!sub?.active,
        subExpiresText: sub?.expiresText || "",
        subDaysLeft: sub?.daysLeft || 0,
        feeCents,
        feeText: formatYuan(feeCents),
      },
      billingPlan: "subscription",
      billingConsent: false,
      billingError: "",
    });
  },
  async declineDirectConnect(e: WechatMiniprogram.CustomEvent) {
    if (this.data.busy) return;
    const id = e.currentTarget.dataset.id as string;
    const modal = await wx.showModal({
      title: "婉拒本次直连",
      content:
        "婉拒后对方将收到明确提醒；对方若使用月度订阅则仍可用于其他对接，若选成交后 1‰ 则未产生费用。",
      confirmText: "确认婉拒",
    });
    if (!modal.confirm) return;
    this.setData({ busy: true });
    try {
      await call("directConnect", { assistantId: this.data.id, action: "decline", connectId: id });
      if (!this._alive) return;
      feedback("已婉拒本次直连", "info");
      await this.loadDirectConnect();
    } catch (err) {
      toast(err);
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  async checkDirectStatus() {
    if (this.data.busy) return;
    this.setData({ busy: true });
    try {
      await this.loadDirectConnect();
      feedback("已更新直连状态", "info");
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  openDirectChat(e: WechatMiniprogram.CustomEvent) {
    const id = e.currentTarget.dataset.id as string;
    if (!id) return;
    wx.navigateTo({
      url: `/pages/group/index?mode=direct&assistantId=${this.data.id}&connectId=${id}`,
    });
  },
  async openDirectMedia(e: WechatMiniprogram.CustomEvent) {
    if (this.data.busy) return;
    const id = e.currentTarget.dataset.id as string;
    const kind = e.currentTarget.dataset.kind as "photo" | "video";
    const listing =
      (this.data.directExact as DirectListingItem[]).find((x) => x.id === id) ||
      (this.data.directRelaxed as DirectListingItem[]).find((x) => x.id === id) ||
      (this.data.directCards as DirectConnectCard[]).find((x) => x.listing.id === id)?.listing;
    if (!listing) return;
    this.setData({ busy: true });
    try {
      const count = kind === "video" ? listing.videoCount || 0 : listing.photoCount || 0;
      await openPublicListingMedia(call, this.data.id, listing.id, listing.revision, kind, count);
    } catch (err) {
      toast(err);
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  onShareAppMessage() {
    return { title: "知己 · 和小安一起安家", path: "/pages/home/index" };
  },
});
