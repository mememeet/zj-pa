import { appearance, call, requestId, submitContactFeedback, toast } from "../../lib/api";
import type { BillingStatus } from "../../lib/billing";
import {
  billingModeLabel,
  checkCommissionReceipt,
  estimateFee,
  formatYuan,
  parseDealPrice,
  dealView as presentDeal,
  simulatePayment,
} from "../../lib/billing";
import type { GroupState, MatchRole, MeetupCombination, MeetupItem } from "../../lib/broker-match";
import {
  addMeetupToCalendar,
  alreadyConfirmedMeetup,
  canReplyMeetup,
  combinationLabel,
  combinationOptionsForRole,
  demandText,
  listingText,
  meetupParticipantSummary,
  meetupStatusLabel,
  meetupSummary,
  openMeetupLocation,
  openPublicListingMedia,
  pickMeetupLocation,
  roleSpeakerLabel,
} from "../../lib/broker-match";
import { followAccount } from "../../lib/changes";
import { beijingTime } from "../../lib/detail-values";
import type { DirectChatState, DirectConnectCard } from "../../lib/direct-connect";
import { clearNotice, showNotice } from "../../lib/domain-notice";
import { feedback } from "../../lib/feedback";
import { shareAppMessage } from "../../lib/space/share";
import { shellStyle } from "../../lib/theme";

function defaultDateParts() {
  const target = new Date(Date.now() + 24 * 3600 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    date: `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}`,
    time: "14:00",
  };
}

function toBeijingIso(date: string, time: string): string {
  if (!date || !time) return "";
  return `${date}T${time}:00+08:00`;
}

Page({
  data: {
    appearance: "system",
    shellStyle: "",
    assistantId: "",
    mode: "broker" as "broker" | "direct",
    matchId: "",
    connectId: "",
    loading: true,
    busy: false,
    error: "",
    notice: "",
    noticeLeaving: false,
    keyboard: 0,
    text: "",
    contactBlockId: "",
    editDraft: false,
    scrollInto: "",
    match: null as (GroupState["match"] | DirectConnectCard) | null,
    summaryLine: "",
    listingLine: "",
    demandLine: "",
    reasonsText: "",
    messages: [] as {
      id: string;
      body: string;
      kind: string;
      senderRole: MatchRole;
      author: string;
      mine: boolean;
      timeText: string;
    }[],
    meetups: [] as (MeetupItem & {
      combinationText: string;
      statusText: string;
      timeText: string;
      participantsText: string;
      canReply: boolean;
      alreadyConfirmed: boolean;
      canConfirm: boolean;
      isConfirmed: boolean;
      isEnded: boolean;
    })[],
    infoOpen: false,
    meetupSheetOpen: false,
    canScheduleMeetup: false,
    rescheduleId: "",
    rescheduleRevision: 0,
    rescheduleChanged: false,
    comboOptions: [] as { value: MeetupCombination; label: string }[],
    comboIndex: 0,
    formDate: "",
    formTime: "",
    formPlace: "",
    formAddress: "",
    formLat: null as number | null,
    formLng: null as number | null,
    formTitle: "",
    formNote: "",
    billingSummaryLine: "",
    canReportDeal: false,
    sandboxBilling: false,
    cardsExpanded: false,
    cardsSummary: "",
    dealView: null as ReturnType<typeof presentDeal> | null,
    reportVersion: 0,
    dealError: "",
    dealSheetOpen: false,
    dealPriceInput: "",
    dealPreviewFee: "",
  },
  onLoad(query: { mode?: string; assistantId?: string; matchId?: string; connectId?: string }) {
    this._alive = true;
    const defaults = defaultDateParts();
    const mode =
      query.mode === "direct" || (!!query.connectId && !query.matchId) ? "direct" : "broker";
    this.setData({
      mode,
      assistantId: query.assistantId || "",
      matchId: query.matchId || "",
      connectId: query.connectId || "",
      appearance: appearance(),
      shellStyle: shellStyle(),
      formDate: defaults.date,
      formTime: defaults.time,
    });
  },
  onShow() {
    this.setData({ appearance: appearance() });
    void this.refresh();
    void this.loadPaymentMode();
    this._stopChanges?.();
    this._stopChanges = followAccount(() => this.refresh(true));
  },
  async loadPaymentMode() {
    try {
      const status = await call<BillingStatus>("billing", {
        assistantId: this.data.assistantId,
        action: "status",
      });
      if (this._alive) this.setData({ sandboxBilling: status.payMode === "local_sandbox" });
    } catch {
      if (this._alive) this.setData({ sandboxBilling: false });
    }
  },
  onHide() {
    this._stopChanges?.();
    this._stopChanges = undefined;
    this._read = undefined;
    clearNotice(this);
    this.setData({ keyboard: 0 });
  },
  onUnload() {
    this._stopChanges?.();
    this._alive = false;
    clearNotice(this, true);
  },
  onResize() {
    this.setData({ shellStyle: shellStyle() });
  },
  back() {
    wx.navigateBack({ fail: () => wx.reLaunch({ url: "/pages/home/index" }) });
  },
  keyboard(e: WechatMiniprogram.CustomEvent<{ height: number }>) {
    this.setData({ keyboard: e.detail.height || 0 });
  },
  inputText(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    this.setData({ text: e.detail.value, contactBlockId: "" });
  },
  editBlockedMessage() {
    this.setData({ contactBlockId: "", editDraft: true });
  },
  blurDraft() {
    this.setData({ editDraft: false });
  },
  async reportContactBlock() {
    const { assistantId, contactBlockId, busy } = this.data;
    if (!contactBlockId || busy) return;
    this.setData({ busy: true });
    try {
      await submitContactFeedback(assistantId, contactBlockId);
      if (!this._alive) return;
      this.setData({ contactBlockId: "" });
      feedback("已交运营核对，原消息未发送", "success");
    } catch (err) {
      if (this._alive) toast(err);
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  toggleCards() {
    this._userToggledCards = true;
    this.setData({ cardsExpanded: !this.data.cardsExpanded }, () => {
      if (this.data.cardsExpanded && this._alive) this.setData({ scrollInto: "group-bottom" });
    });
  },
  applyState(state: GroupState | DirectChatState, scrollBottom = false) {
    this._read = undefined;
    const isDirect = this.data.mode === "direct" || "connect" in state;
    const record = "connect" in state ? state.connect : state.match;
    const myRole = record.myRole;
    const canScheduleMeetup = state.canScheduleMeetup !== false;
    const brokerName = "broker" in record ? record.broker?.name : "";
    const comboOptions = isDirect
      ? [{ value: "buyer_seller" as MeetupCombination, label: "买卖双方实地看房" }]
      : combinationOptionsForRole(myRole).map(({ value, label }) => ({
          value,
          label,
        }));
    const messages = (state.messages || []).map((m) => ({
      ...m,
      author: roleSpeakerLabel(m.senderRole, brokerName),
      mine: m.senderRole === myRole && m.kind !== "meetup_notice",
      timeText: m.createdAt ? beijingTime(m.createdAt).slice(5, 16) : "",
    }));
    const meetups = (state.meetups || [])
      .slice()
      .reverse()
      .map((stored) => {
        // During a rolling upgrade an earlier service can still report a
        // confirmation even though the broker did not agree to the new time.
        const item: MeetupItem =
          stored.status === "confirmed" &&
          stored.combination === "all_three" &&
          Date.parse(stored.scheduledAt) > Date.now() &&
          !(stored.brokerConfirmed && stored.buyerConfirmed && stored.sellerConfirmed)
            ? { ...stored, status: "proposed" }
            : stored;
        const canReply = !item.followup && canReplyMeetup(item, myRole);
        const attended =
          myRole === "buyer" &&
          item.buyerConfirmed &&
          item.status === "confirmed" &&
          item.combination !== "broker_seller" &&
          Date.parse(item.scheduledAt) <= Date.now();
        const response = item.followup
          ? {
              discuss: "继续谈",
              skip: "不合适，继续找",
              pause: "暂时停找",
              report: "已反馈，成交另行核价",
              finish: "已结束寻找",
            }[item.followup]
          : "";
        const confirmedByMe = alreadyConfirmedMeetup(item, myRole);
        return {
          ...item,
          combinationText: isDirect ? "买卖双方看房" : combinationLabel(item.combination),
          statusText: meetupStatusLabel(item.status, item.endedBy),
          timeText: beijingTime(item.scheduledAt),
          participantsText: meetupParticipantSummary(item),
          canReply,
          canFollowUp: attended && !item.followup,
          canResume:
            attended &&
            !item.resumedAt &&
            (item.followup === "pause" || item.followup === "finish"),
          response: item.resumedAt ? "已恢复找房" : response,
          alreadyConfirmed: confirmedByMe,
          canConfirm:
            canScheduleMeetup && canReply && !confirmedByMe && item.status !== "confirmed",
          isConfirmed: item.status === "confirmed",
          isEnded: item.status === "declined" || item.status === "canceled",
        };
      });
    const reasons = "reasons" in record && Array.isArray(record.reasons) ? record.reasons : [];
    const summaryLine = isDirect
      ? `买家 · 卖家 · 无经纪人直聊${record.listing.price ? ` · ${record.listing.price}万` : ""}`
      : `买家 · 卖家 · 经纪人 ${brokerName}${record.listing.price ? ` · ${record.listing.price}万` : ""}`;
    const billingSummaryLine = myRole === "broker" ? "" : billingModeLabel(record.myBillingMode);
    const dealView = record.deal ? presentDeal(record.deal, myRole) : null;
    const canReportDeal =
      (myRole === "buyer" || myRole === "seller") &&
      record.status === "open" &&
      (dealView ? dealView.canReport : !!record.billingLocked && !!record.myBillingMode);
    const summaryParts: string[] = [];
    if (meetups.length) summaryParts.push(meetupSummary(meetups));
    if (dealView) summaryParts.push(`${dealView.dealPriceWan} 万 · ${dealView.badgeText}`);
    else if (canReportDeal) summaryParts.push(billingSummaryLine);
    const cardsSummary = summaryParts.join(" · ");
    const cardsExpanded = this._userToggledCards
      ? this.data.cardsExpanded
      : messages.length === 0 ||
        (!!dealView && (dealView.canConfirmDeal || dealView.canPayCommission));
    this.setData(
      {
        loading: false,
        error: "",
        match: record,
        canScheduleMeetup,
        meetupSheetOpen: canScheduleMeetup && this.data.meetupSheetOpen,
        summaryLine,
        listingLine: listingText(record.listing),
        demandLine: demandText(record.demand?.summary),
        reasonsText: reasons.join("；"),
        billingSummaryLine,
        canReportDeal,
        cardsSummary,
        cardsExpanded,
        dealView,
        messages,
        meetups,
        rescheduleChanged:
          !!this.data.rescheduleId &&
          !meetups.some(
            (m) => m.id === this.data.rescheduleId && m.revision === this.data.rescheduleRevision,
          ),
        comboOptions,
        scrollInto: "",
      },
      () => {
        if (scrollBottom && this._alive) this.setData({ scrollInto: "group-bottom" });
      },
    );
  },
  async refresh(background = false) {
    const read = {};
    this._read = read;
    const access = background === true ? "background" : "interactive";
    const isDirect = this.data.mode === "direct";
    const targetId = isDirect ? this.data.connectId : this.data.matchId;
    if (!this.data.assistantId || !targetId) {
      this.setData({
        loading: false,
        error: isDirect ? "缺少买卖直聊参数。" : "缺少三方群聊参数。",
      });
      return;
    }
    try {
      const state = isDirect
        ? await call<DirectChatState>(
            "directConnect",
            {
              assistantId: this.data.assistantId,
              action: "chatState",
              connectId: this.data.connectId,
            },
            undefined,
            undefined,
            access,
          )
        : await call<GroupState>(
            "brokerMatch",
            {
              assistantId: this.data.assistantId,
              action: "groupState",
              matchId: this.data.matchId,
            },
            undefined,
            undefined,
            access,
          );
      if (!this._alive || this._read !== read) return;
      const first = !this.data.match;
      this.applyState(state, first);
    } catch (err) {
      if (!this._alive || this._read !== read) return;
      this.setData({
        loading: false,
        error:
          err instanceof Error
            ? err.message
            : isDirect
              ? "暂时无法加载买卖直聊。"
              : "暂时无法加载三方群聊。",
      });
    }
  },
  async send() {
    const draft = this.data.text || "";
    const text = draft.trim();
    if (!text || this.data.busy) return;
    this.setData({ busy: true });
    try {
      const isDirect = this.data.mode === "direct";
      const state = isDirect
        ? await call<DirectChatState>("directConnect", {
            assistantId: this.data.assistantId,
            action: "sendMessage",
            connectId: this.data.connectId,
            text,
          })
        : await call<GroupState>("brokerMatch", {
            assistantId: this.data.assistantId,
            action: "sendMessage",
            matchId: this.data.matchId,
            text,
          });
      if (!this._alive) return;
      if (this.data.text === draft) this.setData({ text: "", contactBlockId: "" });
      this.applyState(state, true);
    } catch (err) {
      if (!this._alive) return;
      const contactBlockId = (err as { contactBlockId?: string })?.contactBlockId;
      if (contactBlockId && this.data.text === draft) this.setData({ contactBlockId });
      else toast(err);
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  openInfo() {
    this.setData({ infoOpen: true });
  },
  closeInfo() {
    this.setData({ infoOpen: false });
  },
  async viewMedia(e: WechatMiniprogram.CustomEvent) {
    const kind = e.currentTarget.dataset.kind as "photo" | "video";
    const listing = this.data.match?.listing;
    if (!listing || this.data.busy) return;
    this.setData({ busy: true });
    try {
      const count = kind === "video" ? listing.videoCount || 0 : listing.photoCount || 0;
      await openPublicListingMedia(
        call,
        this.data.assistantId,
        listing.id,
        listing.revision,
        kind,
        count,
      );
    } catch (err) {
      toast(err);
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  openCreateMeetup() {
    if (!this.data.canScheduleMeetup) return;
    const defaults = defaultDateParts();
    const listing = this.data.match?.listing;
    this.setData({
      infoOpen: false,
      meetupSheetOpen: true,
      rescheduleId: "",
      rescheduleRevision: 0,
      rescheduleChanged: false,
      comboIndex: 0,
      formDate: defaults.date,
      formTime: defaults.time,
      formPlace: listing?.title || "",
      formAddress: listing ? `${listing.city || ""}${listing.area || ""}` : "",
      formLat: null,
      formLng: null,
      formTitle: "",
      formNote: "",
    });
  },
  openReschedule(e: WechatMiniprogram.CustomEvent) {
    if (!this.data.canScheduleMeetup) return;
    const id = e.currentTarget.dataset.id as string;
    const item = (this.data.meetups as MeetupItem[]).find((m) => m.id === id);
    if (!item) return;
    const parts = beijingTime(item.scheduledAt).split(" ");
    this.setData({
      meetupSheetOpen: true,
      rescheduleId: item.id,
      rescheduleRevision: item.revision,
      rescheduleChanged: false,
      formDate: parts[0] || defaultDateParts().date,
      formTime: (parts[1] || "14:00").slice(0, 5),
      formPlace: item.place,
      formAddress: item.address || "",
      formLat: item.latitude ?? null,
      formLng: item.longitude ?? null,
      formTitle: item.title,
      formNote: item.note || "",
    });
  },
  reviewMeetupChange() {
    this._userToggledCards = true;
    this.setData({
      meetupSheetOpen: false,
      rescheduleId: "",
      rescheduleChanged: false,
      cardsExpanded: true,
    });
  },
  closeMeetupSheet() {
    this.setData({ meetupSheetOpen: false, rescheduleId: "" });
  },
  pickCombo(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    this.setData({ comboIndex: Number(e.detail.value) || 0 });
  },
  pickDate(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    this.setData({ formDate: e.detail.value });
  },
  pickTime(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    this.setData({ formTime: e.detail.value });
  },
  inputField(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    const key = e.currentTarget.dataset.key as string;
    this.setData({ [key]: e.detail.value });
  },
  async chooseLocation() {
    const picked = await pickMeetupLocation();
    if (!picked) {
      showNotice(this, "未选择地图位置，也可直接输入地点");
      return;
    }
    this.setData({
      formPlace: picked.place,
      formAddress: picked.address,
      formLat: picked.latitude,
      formLng: picked.longitude,
    });
  },
  async submitMeetup() {
    if (!this.data.canScheduleMeetup) return;
    if (this.data.busy) return;
    const { rescheduleId, rescheduleRevision, meetups } = this.data;
    if (
      rescheduleId &&
      !meetups.some(
        (item: MeetupItem) => item.id === rescheduleId && item.revision === rescheduleRevision,
      )
    ) {
      showNotice(this, "看房安排已更新，请核对最新时间后再改期");
      return;
    }
    const scheduledAt = toBeijingIso(this.data.formDate, this.data.formTime);
    const place = (this.data.formPlace || "").trim();
    if (!scheduledAt || Date.parse(scheduledAt) <= Date.now()) {
      showNotice(this, "请选择未来的见面日期和时间");
      return;
    }
    if (!place) {
      showNotice(this, "请填写或选择见面地点");
      return;
    }
    this.setData({ busy: true });
    try {
      const isDirect = this.data.mode === "direct";
      const idPayload = isDirect
        ? { connectId: this.data.connectId }
        : { matchId: this.data.matchId };
      const payload: Record<string, unknown> = this.data.rescheduleId
        ? {
            assistantId: this.data.assistantId,
            action: "replyMeetup",
            ...idPayload,
            meetupId: this.data.rescheduleId,
            revision: this.data.rescheduleRevision,
            decision: "counter",
            scheduledAt,
            place,
            address: (this.data.formAddress || "").trim(),
            ...(this.data.formLat !== null && this.data.formLng !== null
              ? { latitude: this.data.formLat, longitude: this.data.formLng }
              : {}),
          }
        : {
            assistantId: this.data.assistantId,
            action: "createMeetup",
            ...idPayload,
            ...(isDirect
              ? {}
              : {
                  combination: this.data.comboOptions[this.data.comboIndex]?.value || "all_three",
                }),
            scheduledAt,
            place,
            address: (this.data.formAddress || "").trim(),
            title: (this.data.formTitle || "").trim(),
            note: (this.data.formNote || "").trim(),
            ...(this.data.formLat !== null && this.data.formLng !== null
              ? { latitude: this.data.formLat, longitude: this.data.formLng }
              : {}),
          };
      const state = await call<GroupState | DirectChatState>(
        isDirect ? "directConnect" : "brokerMatch",
        payload,
      );
      if (!this._alive) return;
      const wasReschedule = !!this.data.rescheduleId;
      this.setData({ meetupSheetOpen: false, rescheduleId: "" });
      this.applyState(state, true);
      feedback(wasReschedule ? "已发起改期确认" : "已发送看房确认单", "success");
    } catch (err) {
      toast(err);
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  async replyMeetup(e: WechatMiniprogram.CustomEvent) {
    if (this.data.busy) return;
    const id = e.currentTarget.dataset.id as string;
    const decision = e.currentTarget.dataset.decision as "confirm" | "decline" | "cancel";
    if (!this.data.canScheduleMeetup && decision === "confirm") return;
    const item = (this.data.meetups as MeetupItem[]).find((m) => m.id === id);
    if (!item) return;
    if (decision === "decline" || decision === "cancel") {
      const modal = await wx.showModal({
        title: decision === "decline" ? "婉拒本次见面" : "取消本次见面",
        content: `确认${decision === "decline" ? "婉拒" : "取消"}「${item.title}」（${beijingTime(item.scheduledAt)}）？`,
        confirmText: decision === "decline" ? "确认婉拒" : "确认取消",
      });
      if (!modal.confirm) return;
      if (!this._alive || this.data.busy) return;
      if (
        !this.data.meetups.some((m: MeetupItem) => m.id === item.id && m.revision === item.revision)
      ) {
        showNotice(this, "看房安排已更新，请重新核对");
        return;
      }
    }
    this.setData({ busy: true });
    try {
      const isDirect = this.data.mode === "direct";
      const state = await call<GroupState | DirectChatState>(
        isDirect ? "directConnect" : "brokerMatch",
        {
          assistantId: this.data.assistantId,
          action: "replyMeetup",
          ...(isDirect ? { connectId: this.data.connectId } : { matchId: this.data.matchId }),
          meetupId: item.id,
          revision: item.revision,
          decision,
        },
      );
      if (!this._alive) return;
      this.applyState(state, true);
      feedback(
        decision === "confirm"
          ? "已确认见面"
          : decision === "decline"
            ? "已婉拒见面"
            : "已取消见面",
        "success",
      );
    } catch (err) {
      toast(err);
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  async openMap(e: WechatMiniprogram.CustomEvent) {
    const id = e.currentTarget.dataset.id as string;
    const item = (this.data.meetups as MeetupItem[]).find((m) => m.id === id);
    if (!item) return;
    try {
      await openMeetupLocation(item);
    } catch (err) {
      toast(err);
    }
  },
  async addCalendar(e: WechatMiniprogram.CustomEvent) {
    const id = e.currentTarget.dataset.id as string;
    const item = (this.data.meetups as MeetupItem[]).find((m) => m.id === id);
    if (!item) return;
    try {
      const added = await addMeetupToCalendar(this.data.assistantId, item);
      if (added) feedback("已写入手机日历", "success");
    } catch (err) {
      toast(err);
    }
  },
  async viewingFeedback(e: WechatMiniprogram.CustomEvent) {
    if (this.data.busy) return;
    const { id, choice } = e.currentTarget.dataset;
    const item = (this.data.meetups as MeetupItem[]).find((m) => m.id === id);
    if (!item || this.data.match?.myRole !== "buyer") return;
    if (choice === "finish") {
      const answer = await wx.showModal({
        title: "结束这条需求的推荐？",
        content: "保留其他预约。可以在这里重新开始找房。",
        confirmText: "结束寻找",
      });
      if (!answer.confirm) return;
    }
    const direct = this.data.mode === "direct";
    this.setData({ busy: true });
    try {
      const state = await call<GroupState | DirectChatState>(
        direct ? "directConnect" : "brokerMatch",
        {
          assistantId: this.data.assistantId,
          action: "viewingFeedback",
          ...(direct ? { connectId: this.data.connectId } : { matchId: this.data.matchId }),
          meetupId: item.id,
          revision: item.revision,
          choice,
          confirmed: choice === "finish",
        },
      );
      if (!this._alive) return;
      this.applyState(state);
      this.setData({ busy: false });
      if (choice === "report" && this.data.canReportDeal) this.openDealSheet();
      else feedback(choice === "resume" ? "已恢复找房" : "已保存本次进展", "success");
    } catch (error) {
      toast(error);
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  openDealSheet() {
    if (this.data.busy || !this.data.canReportDeal) return;
    this.setData({
      infoOpen: false,
      dealSheetOpen: true,
      reportVersion: this.data.dealView?.version || 0,
      dealPriceInput: "",
      dealPreviewFee: "",
      dealError: "",
    });
  },
  closeDealSheet() {
    if (!this.data.busy) this.setData({ dealSheetOpen: false });
  },
  inputDealPrice(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    const value = e.detail.value;
    const price = parseDealPrice(value);
    this.setData({
      dealPriceInput: value,
      dealPreviewFee:
        price && this.data.match?.myBillingMode === "commission_1pm" ? estimateFee(price) : "",
      dealError: "",
    });
  },
  async submitDealReport() {
    if (this.data.busy || !this.data.canReportDeal || !this.data.dealSheetOpen) return;
    const price = parseDealPrice(this.data.dealPriceInput);
    if (!price) {
      this.setData({ dealError: "请填写有效的签约总价（万元），最多两位小数。" });
      return;
    }
    const version = this.data.reportVersion;
    if (version !== (this.data.dealView?.version || 0)) {
      this.setData({ dealError: "成交记录已变化，请关闭后重新核对。" });
      return;
    }
    this.setData({ busy: true });
    try {
      const isDirect = this.data.mode === "direct";
      await call("billing", {
        assistantId: this.data.assistantId,
        action: "reportDeal",
        targetKind: isDirect ? "direct_connect" : "broker_match",
        targetId: isDirect ? this.data.connectId : this.data.matchId,
        dealPriceWan: price,
        ...(version ? { version } : {}),
      });
      if (!this._alive) return;
      this.setData({ dealSheetOpen: false, cardsExpanded: true });
      await this.refresh();
      feedback("已提交本人签约总价，等待双方核对", "success");
    } catch (err) {
      if (this._alive) {
        this.setData({
          dealError: err instanceof Error ? err.message : "提交失败，请核对当前版本。",
        });
        await this.refresh();
      }
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  async replyDeal(e: WechatMiniprogram.CustomEvent) {
    const deal = this.data.dealView;
    if (!deal?.version || this.data.busy) return;
    const decision = e.currentTarget.dataset.decision as
      | "confirm"
      | "no_deal"
      | "dispute"
      | "payment_dispute";
    const allowed = {
      confirm: deal.canConfirmDeal,
      no_deal: deal.canDeny,
      dispute: deal.canDispute,
      payment_dispute: deal.canDisputePayment,
    };
    if (!allowed[decision]) return;
    const title = {
      confirm: "确认已签约和总价",
      no_deal: "反馈尚未成交",
      dispute: "申请核对成交记录",
      payment_dispute: "申请核对本人账单",
    }[decision];
    const explain = decision === "dispute" || decision === "payment_dispute";
    this.setData({ busy: true });
    try {
      const modal = await wx.showModal({
        title,
        content: explain
          ? ""
          : decision === "confirm"
            ? `${this.data.match?.listing.title} · 第 ${deal.version} 版，总价 ${deal.dealPriceWan} 万元。确认已在线下签约？`
            : "仅提交你的意见，成交结果仍待双方核对。",
        editable: explain,
        placeholderText: explain ? "可补充核对原因或凭证说明（300 字内）" : "",
        confirmText: decision === "confirm" ? "确认签约" : "提交",
      });
      if (!modal.confirm || !this._alive) return;
      const reason = explain ? modal.content?.trim() : "";
      if (reason && reason.length > 300) throw Error("核对说明最多 300 字。");
      await call("billing", {
        assistantId: this.data.assistantId,
        action: "confirmDeal",
        dealId: deal.id,
        version: deal.version,
        decision,
        ...(decision === "confirm" ? { dealPriceWan: deal.dealPriceWan } : {}),
        ...(reason ? { reason } : {}),
      });
      if (this._alive)
        feedback(decision === "confirm" ? "已确认本人签约总价" : "已提交核对意见", "success");
    } catch (err) {
      toast(err);
    } finally {
      if (this._alive) await this.refresh();
      if (this._alive) this.setData({ busy: false });
    }
  },
  async verifyDealReceipt() {
    const deal = this.data.dealView;
    if (!deal?.canCheckReceipt || this.data.busy) return;
    this.setData({ busy: true });
    try {
      const result = await checkCommissionReceipt(call, this.data.assistantId, deal);
      feedback(result.paid ? "回执已确认" : "回执待核对，请勿重复支付", "info");
    } catch (err) {
      toast(err);
    } finally {
      if (this._alive) await this.refresh();
      if (this._alive) this.setData({ busy: false });
    }
  },
  async payDealCommission() {
    const deal = this.data.dealView;
    if (!deal?.canPayCommission || !this.data.sandboxBilling || this.data.busy) return;
    this.setData({ busy: true });
    try {
      const modal = await wx.showModal({
        title: "模拟支付本人服务费",
        content: `${this.data.match?.listing.title} · 第 ${deal.version} 版，模拟支付 ¥${formatYuan(deal.myDueCents)}，不会实际扣款。`,
        confirmText: "模拟支付",
      });
      if (!modal.confirm || !this._alive) return;
      const assistantId = this.data.assistantId;
      const status = await call<BillingStatus>("billing", { assistantId, action: "status" });
      const receipt = await simulatePayment(call, requestId, assistantId, status, deal);
      if (!this._alive) return;
      if (receipt.paid) feedback("模拟支付回执已确认", "success");
      else feedback("回执核对中，请勿重复支付", "info");
    } catch (err) {
      toast(err);
    } finally {
      if (this._alive) await this.refresh();
      if (this._alive) this.setData({ busy: false });
    }
  },
  onShareAppMessage: shareAppMessage,
});
