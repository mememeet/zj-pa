import type { Outgoing } from "../../components/composer/outgoing";
import { accepted, composer } from "../../components/composer/outgoing";
import { reading, replyAnchor } from "../../components/composer/reading";
import type { Asset, Thread } from "../../lib/api";
import {
  acknowledgeSend,
  appearance,
  boot,
  call,
  observe,
  requestId,
  reset,
  sessionVersion,
  toast,
  UnconfirmedSend,
} from "../../lib/api";
import { confirmedSummary, roleName } from "../../lib/assistant-summary";
import { followAccount } from "../../lib/changes";
import { clearNotice, showNotice } from "../../lib/domain-notice";
import { isReturningFromEid } from "../../lib/eid-kyc";
import { intakeCard } from "../../lib/intake";
import { greetings, intakeForm, sellerCompletenessHint } from "../../lib/intake-form";
import { motion } from "../../lib/motion";
import { pageBootstrap } from "../../lib/opening";
import { clearOverview, overviewState } from "../../lib/overview";
import { searchPresentation, visualReplies } from "../../lib/property-cards";
import type { Choice } from "../../lib/property-choice";
import { choiceAction } from "../../lib/property-choice";
import type { SellerCompareTarget, SellerComparison } from "../../lib/seller-home";
import { sellerCard, sellerCompareTarget, sellerCompareTargets } from "../../lib/seller-home";
import { shareAppMessage } from "../../lib/space/share";
import { shellStyle } from "../../lib/theme";
import { billingActions } from "./billing";
import { matchActions } from "./broker-match";
import { charterActions } from "./charter";
import { directActions } from "./direct-connect";
import { businessLabel, eventBody, summarizeRevisit, tools } from "./history";
import { initialData } from "./initial-data";
import { hasInquiryFor, intakeActions } from "./intake-actions";
import { messageActions } from "./message-actions";

const threads = new Map<string, Thread>();
observe(() => {
  if (!boot()) threads.clear();
});

export type { ChatPage } from "./initial-data";

Page({
  data: initialData,
  ...composer,
  ...reading,
  ...charterActions,
  onResize() {
    this.setData({ shellStyle: shellStyle() });
    this.bottom();
  },
  onLoad(query: { id?: string; returning?: string; ref?: string }) {
    this._discovery = query.ref;
    this._alive = true;
    this._generation = 0;
    const id = query.id || "";
    this._scrollTop = 0;
    this._nearBottom = true;
    this._revisitDismissed = false;
    this.setData({
      id,
      returning: query.returning === "1",
      appearance: appearance(),
      shellStyle: shellStyle(),
      scrollTop: 0,
    });
    const cached = threads.get(id);
    if (cached) {
      this.update(cached, true);
      this.setData({ loading: false });
    }
  },
  onShow() {
    this.setData({ appearance: appearance() });
    if (isReturningFromEid()) return;
    this.resumeReading();
    this._stopChanges?.();
    this._stopChanges = followAccount(async () => {
      if (!this.data.thread || this.data.switching) return;
      await Promise.all([this.loadMatches(), this.loadDirectConnect(), this.refreshCases()]);
    });
    if (this.data.operation !== "send") void this.refresh();
  },
  onHide() {
    this.closeCharter();
    this._stopChanges?.();
    this._stopChanges = undefined;
    this._visible = false;
    this.closeVoice();
    clearNotice(this);
    this.setData({ focusInput: false, keyboard: 0 });
    this.savePosition();
    this.saveDraft();
  },
  onUnload() {
    this.closeCharter();
    this._stopChanges?.();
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
  async refreshCases() {
    const { id, thread, operation, switching } = this.data;
    if (!thread || operation || switching || !this._visible || thread.assistant.id !== id) return;
    const generation = this._generation,
      version = this._sendVersion;
    const latest = await call("state", { assistantId: id }, undefined, undefined, "background");
    if (
      !this._alive ||
      !this._visible ||
      this._generation !== generation ||
      this._sendVersion !== version ||
      this.data.thread !== thread ||
      this.data.id !== id ||
      this.data.operation ||
      this.data.switching
    )
      return;
    const inbox = latest.system_messages;
    if (inbox)
      this.setData({
        systemUnread: inbox.unread_count || 0,
        systemBannerTitle: inbox.latest_unread?.title || "",
        systemBannerSeverity: inbox.latest_unread?.severity || "",
      });
    const cases = latest.journeys.cases;
    if (JSON.stringify(cases) !== JSON.stringify(thread.journeys.cases)) {
      this.update({ ...thread, system_messages: inbox, journeys: { ...thread.journeys, cases } });
      if (this.data.sheet) this.selectComponent("#details")?.syncCases(id, cases);
    }
  },
  async refresh() {
    if (!this.data.id || this.data.operation === "send") return;
    this.setData({ error: "" });
    const generation = ++this._generation,
      sendVersion = this._sendVersion,
      id = this.data.id;
    try {
      const [, thread] = await Promise.all([pageBootstrap(), call("state", { assistantId: id })]);
      void overviewState().catch(() => undefined);
      if (!this._alive || generation !== this._generation || sendVersion !== this._sendVersion)
        return;
      const first = !this.data.thread;
      this.update(thread, first);
      this.setData({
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
      if (this._alive && generation === this._generation && sendVersion === this._sendVersion)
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
    const draftKey = `soulmate:draft:${id}`;
    if (!same) {
      this._aim = undefined;
      patch = {
        text: wx.getStorageSync?.(draftKey) ?? thread.assistant.draft ?? "",
        ...this.restoreSend(draftKey),
        ...patch,
      };
    }
    const pending = (same ? this.data.outgoing : patch.outgoing) as Outgoing | null;
    if (pending && !this.data.busy && accepted(thread, pending)) {
      acknowledgeSend({ assistantId: id, text: pending.text, assets: pending.assets });
      this.forgetSend();
      patch = { ...patch, outgoing: null, sendError: "", unreadAnchor: "" };
    }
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
    const intakeOpen = intake.available && Boolean(this._intakeOpen);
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
          : eventBody(m, thread),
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
    const sellerHome = thread.assistant.role === "seller" ? sellerCard(thread) : undefined;
    const sellerIntakeRe = /^房屋信息\r?\n(?:[\s\S]*\r?\n)?保存到我的房屋$/u;
    const userMessages = thread.messages.filter((m) => m.kind === "user");
    const lastUserMessage = userMessages[userMessages.length - 1];
    const sellerIntakeMessages = userMessages.filter((m) => sellerIntakeRe.test(m.body.trim()));
    const showInitialSellerCard =
      !!sellerHome &&
      !thread.business.list?.length &&
      ((sellerIntakeMessages.length === 1 && lastUserMessage === sellerIntakeMessages[0]) ||
        (sellerIntakeMessages.length === 0 && userMessages.length === 1));
    const card =
      thread.assistant.role === "seller"
        ? showInitialSellerCard
          ? {
              kind: sellerHome.kind,
              icon: sellerHome.icon,
              label: sellerHome.label,
              title: sellerHome.title,
              note: [sellerHome.meta, sellerHome.note].filter(Boolean).join(" · "),
              price: [sellerHome.price, sellerHome.secondaryPrice].filter(Boolean).join(" · "),
            }
          : undefined
        : intakeCard(thread, confirmed);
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
        label: c.status === "completed" ? "已完成" : c.status === "closed" ? "已结束" : "安家事项",
        title: c.title,
        note: c.messages.slice(-1)[0]?.body.slice(0, 140),
      });
    const seller = thread.assistant.role === "seller";
    const runs = (seller ? thread.runs.slice(0, 1) : thread.runs || [])
      .filter((r) => ["failed", "cancelled", "queued", "pending", "running"].includes(r.status))
      .map((r) => {
        const failed = ["failed", "cancelled"].includes(r.status);
        const earlier = failed && r.id !== thread.runs[0]?.id;
        const question =
          earlier && "message_id" in r
            ? thread.messages.find((m) => m.kind === "user" && m.id === r.message_id)?.body.trim()
            : undefined;
        const prefix = !earlier
          ? ""
          : question
            ? `较早的提问「${question.slice(0, 18)}${question.length > 18 ? "…" : ""}」\n`
            : "较早的提问\n";
        return {
          ...r,
          job: false,
          canRetry: failed || (!!r.lease_until && Date.parse(r.lease_until) < Date.now()),
          label: failed ? prefix + (r.error || "回复暂未完成") : "已发送，正在等待回复",
        };
      });
    const jobs = (thread.jobs || [])
      .filter((j) => j.kind !== "chat" && j.status === "failed")
      .map((j) => ({
        ...j,
        job: true,
        canRetry: true,
        label: j.error ? `后台整理未完成 · ${j.error}` : "事项整理暂未完成",
      }));
    const sysMsg = thread.system_messages || boot()?.system_messages;
    const lastUser = thread.messages.filter((m) => m.kind === "user").pop();
    const turn = thread.runs.find((r) => "message_id" in r && r.message_id === lastUser?.id);
    const newTurn = same && lastUser && !previous.messages.some((m) => m.id === lastUser.id);
    const earlier = new Set(
      (newTurn ? previous.proposals : same ? this.data.proposals : [])
        ?.filter((p: { earlier?: boolean }) => newTurn || p.earlier)
        .map((p: { id: string }) => p.id),
    );
    const nextChosen: Choice | null = same
      ? this.data.chosen
      : wx.getStorageSync?.(`soulmate:choice:${id}`) || null;
    if (!same) this._revisitDismissed = false;
    const revisitSummary =
      this._revisitDismissed ||
      intake.fresh ||
      active ||
      newTurn ||
      !userMessages.length ||
      this.data.returning
        ? null
        : summarizeRevisit(thread, confirmed, presentation, sellerHome);
    const sellerHint =
      intake.role === "seller"
        ? sellerCompletenessHint(intake.values, this.data.attachments.length)
        : "";
    this.setData({
      ...patch,
      thread,
      messages,
      intake,
      intakeOpen,
      sellerHint,
      revisitSummary,
      extraFields: same && this.data.extraFields && intakeOpen,
      brokerSeed: null,
      chosen: nextChosen,
      chosenInquired: hasInquiryFor(thread, nextChosen),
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
          earlier: "job_id" in p && turn ? p.job_id !== turn.id : earlier.has(p.id),
          label: businessLabel(p.label, p.action),
          statusLabel: {
            pending: "请你核对",
            confirmed: "已确认",
            rejected: "已取消",
            expired: "已过期",
          }[p.status],
          preview: p.status === "pending" ? p.summary.slice(0, 2) : [],
        }))
        .sort((a, b) => Number(a.earlier) - Number(b.earlier)),
      jobs: [...runs, ...jobs],
      activity:
        active && !(seller && active.kind === "chat")
          ? step
            ? tools[step.tool_name] || "核对资料"
            : "小安正在整理这次事项"
          : "",
      summary:
        confirmed ||
        sellerHome?.title ||
        thread.journeys.cases[0]?.title ||
        thread.business.list?.[0]?.title ||
        "还在了解你的安家期待",
      progressSummary: thread.journeys.cases.length
        ? `有 ${thread.journeys.cases.length} 件事项可以继续查看`
        : "从上次的对话继续",
    });
    const anchor = replyAnchor(messages, same ? previous.messages : undefined);
    if (same && anchor) this.reveal(anchor, true);
    else if (forceScroll) this.bottom();
  },
  ...intakeActions,
  bottom() {
    if (this.data.intakeOpen && this.data.intake?.fresh && !this.data.busy) return;
    if (this.data.outgoing) this.reveal(this.data.partialReply ? "reply-preview" : "sending-turn");
    else if (this.data.revisitSummary) this.reveal("thread-bottom", true);
    else this.reveal(replyAnchor(this.data.messages));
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
    this._voiceTarget = "chat";
    this.selectComponent("#voice").start();
  },
  listening() {
    this.setData({ voiceOpen: true, focusInput: false, keyboard: 0 });
  },
  closeVoice() {
    this._voiceId = undefined;
    this._voiceTarget = undefined;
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
    const target = this._voiceTarget;
    this._voiceId = undefined;
    this._voiceTarget = undefined;
    const { text, hint, keyboard } = e.detail;
    this.setData({ voiceOpen: false, focusInput: target === "intake" ? false : !!keyboard });
    if (target === "intake" && text) {
      const filled = this.applyVoiceIntake(text);
      if (filled) {
        if (hint) showNotice(this, hint);
        return;
      }
      showNotice(this, "未识别到表单项，已放入下方输入框可直接发给小安");
    }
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
    this.bottom();
  },
  previewFor(id: string) {
    const generation = this._generation;
    const sendVersion = this._sendVersion;
    return (partialReply: string) => {
      if (
        !this._alive ||
        this.data.id !== id ||
        this._generation !== generation ||
        this._sendVersion !== sendVersion ||
        this.data.operation !== "send"
      )
        return;
      this.setData({ partialReply });
      if (this._aim?.anchor !== "reply-preview" && this.data.scrollInto !== "reply-preview")
        this.reveal("reply-preview");
    };
  },
  send(formText?: string | WechatMiniprogram.BaseEvent) {
    const fromForm = typeof formText === "string";
    if (this.data.revisitSummary) {
      this._revisitDismissed = true;
      this.setData({ revisitSummary: null });
    }
    if (
      this.data.busy ||
      this.data.switching ||
      this.data.outgoing ||
      this.data.voiceOpen ||
      (!fromForm && !this.data.text.trim() && !this.data.attachments.length)
    )
      return;
    const previous = this.data.thread as Thread | null;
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
    return this.dispatchSend({
      text,
      assets,
      form: fromForm,
      after: previous?.messages.slice(-1)[0]?.id || "",
    });
  },
  beginSend(id: string) {
    const session = sessionVersion();
    const version = (this._sendVersion || 0) + 1;
    this._sendVersion = version;
    const owns = () => this._alive && this.data.id === id && this._sendVersion === version;
    return {
      current: () => owns() && sessionVersion() === session,
      finish: (handoff = false) => {
        if (!owns()) return;
        this.setData({
          busy: false,
          operation: "",
          partialReply: "",
          ...(handoff || sessionVersion() !== session ? { outgoing: null } : {}),
        });
      },
    };
  },
  async dispatchSend(turn: Outgoing, retry = false) {
    const { text, assets, form: fromForm } = turn;
    const id = this.data.id;
    const previous = this.data.thread as Thread | null;
    if (
      !this._alive ||
      !id ||
      this.data.busy ||
      this.data.switching ||
      (previous && previous.assistant.id !== id)
    )
      return;
    const input = { assistantId: id, text, assets };
    const draftKey = `soulmate:draft:${id}`;
    const { current, finish } = this.beginSend(id);
    this.setData({
      busy: true,
      operation: "send",
      error: "",
      outgoing: turn,
      sendError: "",
      ...(!retry && !fromForm ? { text: "" } : {}),
      ...(!retry ? { attachments: [] } : {}),
    });
    try {
      // Save text and file references before clearing the draft or awaiting a new id.
      if (!retry && this._draftKey) wx.setStorageSync?.(`${draftKey}:sending`, turn);
      if (!retry && !fromForm) wx.setStorageSync?.(draftKey, "");
      this.bottom();
      if (!turn.requestId && !this._editing) {
        turn.requestId = await requestId();
        if (!current()) return;
      }
      const key = await this.trackSend(turn);
      if (!current()) return;
      let thread: Thread;
      try {
        thread = await call("send", input, key, this.previewFor(id));
      } catch (err) {
        if (!current()) return;
        if (!(err instanceof UnconfirmedSend)) throw err;
        const latest = await call("state", { assistantId: id }).catch(() => undefined);
        if (!current()) return;
        if (!latest || latest.assistant?.id !== id) throw err;
        if (!accepted(latest, turn)) {
          this.update(latest);
          throw err;
        }
        acknowledgeSend(input, key);
        thread = latest;
      }
      if (!current()) return;
      if (thread.assistant?.id !== id) throw new UnconfirmedSend();
      const failed = thread.runs.some(
        (r) => r.status === "failed" && !previous?.runs.some((old) => old.id === r.id),
      );
      if (fromForm && !failed) {
        this._intakeEdits = {};
        wx.removeStorageSync(`soulmate:form:${id}`);
      }
      this._intakeOpen = fromForm && failed;
      this.forgetSend();
      this._savedDraft = "";
      this.update(thread, true, { partialReply: "", outgoing: null });
      if (fromForm && !failed) {
        void this.loadMatches(id);
        void this.loadDirectConnect(id);
      }
      return !failed;
    } catch (e) {
      if (current()) this.failSend(turn, e);
    } finally {
      finish();
    }
  },
  ...messageActions,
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
  async querySellerComparables(e?: WechatMiniprogram.CustomEvent<SellerCompareTarget>) {
    const thread = this.data.thread as Thread | null;
    if (!thread || this.data.busy || this.data.sellerCompareLoading) return;
    const explicit = e?.detail && ("draft" in e.detail || "listing" in e.detail) ? e.detail : null;
    const target = explicit || sellerCompareTarget(thread);
    if (!target) {
      this.close();
      const count = sellerCompareTargets(thread).length;
      return showNotice(
        this,
        count > 1
          ? "名下有多套房，请从「我的房屋」点选具体一套再查参考"
          : "请先填写房屋所在城市与明确挂牌价",
      );
    }
    const { meta, ...rpcTarget } = target;
    this.close();
    const id = this.data.id;
    const generation = this._generation;
    this.setData({ sellerCompareLoading: true });
    let checked = false;
    try {
      const result = await call<SellerComparison>("sellerMarket", {
        assistantId: id,
        action: "compare",
        ...rpcTarget,
      });
      if (!this._alive || this.data.id !== id || generation !== this._generation) return;
      checked = true;
      if (!result?.list?.length && !result?.catalog?.length)
        showNotice(this, "暂无同城参考房源，正在让小安为你进一步分析");
    } catch (e) {
      if (this._alive && this.data.id === id) toast(e);
    } finally {
      if (this._alive && this.data.id === id) this.setData({ sellerCompareLoading: false });
    }
    if (!checked || !this._alive || this.data.id !== id || generation !== this._generation) return;
    const label = meta?.title ? `「${meta.title}」` : "我这套房";
    await this.send(
      `请结合同城参考房源，按同口径对照${label}的公开报价与差异缺项，给我客观参考（不混算目录起价）。`,
    );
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
      const cached = threads.get(id);
      const summary = boot()?.assistants?.find((assistant) => assistant.id === id);
      const thread =
        cached &&
        summary &&
        cached.assistant.updated_at === summary.updated_at &&
        cached.assistant.name === summary.name
          ? cached
          : await call<Thread>("state", { assistantId: id });
      if (!this._alive || generation !== this._generation) return;
      this._scrollTop = Number(wx.getStorageSync(`soulmate:scroll:${id}`) || 0);
      this._nearBottom = !this._scrollTop;
      this._uploadFiles = [];
      this.update(thread, false, {
        id,
        returning: false,
        matchCards: [],
        directHomes: [],
        routeCards: [],
        assignedBuyer: false,
        showDirect: false,
        routeBuyer: false,
        routeSeller: false,
        matchLeads: null,
        matchSuggestions: [],
        caseGroups: {},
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
  async receiveHandoff(event?: WechatMiniprogram.BaseEvent) {
    const id = this.data.id,
      key = `soulmate:handoff:${id}`,
      pending = wx.getStorageSync(key);
    if (
      !this._alive ||
      !id ||
      !pending?.text ||
      (this.data.thread && this.data.thread.assistant.id !== id) ||
      this.data.busy ||
      this.data.switching ||
      this.data.outgoing
    )
      return;
    if (pending.manual && !event) {
      this.setData({ handoffError: "消息还没发送成功，请重试。" });
      return;
    }
    const { current, finish } = this.beginSend(id);
    this.setData({
      busy: true,
      operation: "send",
      outgoing: { text: pending.text, assets: [] },
      handoffError: "",
    });
    this.bottom();
    try {
      if (!pending.requestId) {
        const generated = await requestId();
        if (!current()) return;
        const stored = wx.getStorageSync(key);
        if (stored?.text !== pending.text) return;
        pending.requestId = stored.requestId || generated;
        wx.setStorageSync(key, pending);
      }
      const thread = await call(
        "send",
        { assistantId: id, text: pending.text, assets: [] },
        pending.requestId,
        this.previewFor(id),
      );
      if (!current()) return;
      if (thread.assistant?.id !== id) throw new UnconfirmedSend();
      this.update(thread, true, { partialReply: "", outgoing: null });
      if (wx.getStorageSync(key)?.requestId === pending.requestId) wx.removeStorageSync(key);
    } catch (e) {
      if (!current()) return;
      this.setData({
        handoffError: e instanceof Error ? e.message : "消息还没发送成功，请重试。",
      });
      // A later refresh must not resubmit a declined action after permissions change.
      if (
        !(e instanceof UnconfirmedSend) &&
        pending.requestId &&
        wx.getStorageSync(key)?.requestId === pending.requestId
      )
        wx.setStorageSync(key, { ...pending, manual: true });
    } finally {
      finish(true);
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
  ...matchActions,
  ...billingActions,
  ...directActions,
  onShareAppMessage: shareAppMessage,
});
