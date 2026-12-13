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
import { allowed, available } from "../../lib/connectors";
import { clearNotice, showNotice } from "../../lib/domain-notice";
import { feedback } from "../../lib/feedback";
import { intakeCard } from "../../lib/intake";
import { motion } from "../../lib/motion";
import { clearOverview, overviewState } from "../../lib/overview";
import { searchPresentation, visualReplies } from "../../lib/property-cards";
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
type UploadFile = { path: string; name: string; size: number; mime: string };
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
  },
  onResize() {
    this.setData({ shellStyle: shellStyle() });
  },
  onLoad(query: { id?: string; returning?: string }) {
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
      await this.receiveHandoff();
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
        note: "填写服务信息 · 补充核验凭据 · 提交审核",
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
    this.setData({
      ...patch,
      thread,
      messages,
      cards,
      confirmed,
      roleLabel: roleName(thread.assistant.role),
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
  bottom() {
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
  async send() {
    if (
      this.data.busy ||
      this.data.voiceOpen ||
      (!this.data.text.trim() && !this.data.attachments.length)
    )
      return;
    const previous = this.data.thread as Thread | null;
    const id = this.data.id;
    const text = this.data.text,
      assets = this.data.attachments.map((a: Asset) => a.id);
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
      this.update(thread, true, { partialReply: "", sendingText: "" });
      this.setData({
        ...(this.data.text === text ? { text: "" } : {}),
        attachments: [],
      });
      if (this.data.text === "") {
        wx.removeStorageSync(`soulmate:draft:${id}`);
        this._savedDraft = "";
      }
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
        choices.push({ name: "拍照", source: "camera" as const });
      }
      if (photosOnly !== true && available("chooseMessageFile") && allowed("wechat", target))
        choices.push({ name: "微信文件", source: "wechat" as const });
      if (!choices.length) return toast(Error("当前没有可用的素材来源，请检查连接器设置。"));
      const choice = await wx.showActionSheet({
        itemList: choices.map((c) => c.name),
      });
      const source = choices[choice.tapIndex]?.source;
      if (!source || !this._alive || target !== this.data.id) return;
      if (source !== "wechat") {
        const result = await wx.chooseMedia({
          count: Math.min(8 - this.data.attachments.length, 3),
          mediaType: ["image"],
          sourceType: [source],
        });
        files = result.tempFiles.map((f, i) => ({
          path: f.tempFilePath,
          name: `图片${i + 1}${/\.png$/i.test(f.tempFilePath) ? ".png" : ".jpg"}`,
          size: f.size,
          mime: /\.png$/i.test(f.tempFilePath) ? "image/png" : "image/jpeg",
        }));
      } else {
        const result = await wx.chooseMessageFile({
          count: Math.min(8 - this.data.attachments.length, 3),
          type: "file",
          extension: ["pdf", "txt", "jpg", "jpeg", "png", "webp"],
        });
        files = result.tempFiles.map((f) => ({
          path: f.path,
          name: f.name,
          size: f.size,
          mime: /\.pdf$/i.test(f.name)
            ? "application/pdf"
            : /\.txt$/i.test(f.name)
              ? "text/plain"
              : /\.png$/i.test(f.name)
                ? "image/png"
                : /\.webp$/i.test(f.name)
                  ? "image/webp"
                  : "image/jpeg",
        }));
      }
    } catch (e) {
      if (!String((e as { errMsg?: string })?.errMsg || "").includes("cancel"))
        toast(Error("暂时无法选择素材，请检查授权后重试。"));
      return;
    }
    if (!this._alive || target !== this.data.id || !files.length) return;
    this._uploadFiles = files;
    await this.uploadFiles();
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
    this.setData({ sheet: "", sheetId: "" });
  },
  threadchange(e: WechatMiniprogram.CustomEvent<Thread>) {
    this.update(e.detail);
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
  onShareAppMessage() {
    return { title: "知己 · 和小安一起安家", path: "/pages/home/index" };
  },
});
