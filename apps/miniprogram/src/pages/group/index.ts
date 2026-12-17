import { appearance, call, toast } from "../../lib/api";
import type { DealCommission } from "../../lib/billing";
import { billingModeLabel, dealStatusLabel, payForCommission } from "../../lib/billing";
import type { GroupState, MatchRole, MeetupCombination, MeetupItem } from "../../lib/broker-match";
import {
  addMeetupToCalendar,
  alreadyConfirmedMeetup,
  canReplyMeetup,
  combinationLabel,
  combinationOptionsForRole,
  demandText,
  formatYuan,
  listingText,
  meetupParticipantSummary,
  meetupStatusLabel,
  openMeetupLocation,
  openPublicListingMedia,
  pickMeetupLocation,
  roleSpeakerLabel,
} from "../../lib/broker-match";
import { beijingTime } from "../../lib/detail-values";
import type { DirectChatState, DirectConnectCard } from "../../lib/direct-connect";
import { clearNotice, showNotice } from "../../lib/domain-notice";
import { feedback } from "../../lib/feedback";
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
    rescheduleId: "",
    rescheduleRevision: 0,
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
    hasCommissionPlan: false,
    cardsExpanded: false,
    cardsSummary: "",
    dealView: null as
      | (DealCommission & {
          feeText: string;
          statusLabel: string;
          badgeText: string;
          canConfirmDeal: boolean;
          canPayCommission: boolean;
          isPaid: boolean;
          isNoDeal: boolean;
        })
      | null,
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
  },
  onHide() {
    clearNotice(this);
    this.setData({ keyboard: 0 });
  },
  onUnload() {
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
    this.setData({ text: e.detail.value });
  },
  toggleCards() {
    this._userToggledCards = true;
    this.setData({ cardsExpanded: !this.data.cardsExpanded }, () => {
      if (this.data.cardsExpanded && this._alive) this.setData({ scrollInto: "group-bottom" });
    });
  },
  applyState(state: GroupState | DirectChatState, scrollBottom = false) {
    const isDirect = this.data.mode === "direct" || "connect" in state;
    const record = "connect" in state ? state.connect : state.match;
    const myRole = record.myRole;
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
      .map((item) => {
        const canReply = canReplyMeetup(item, myRole);
        const confirmedByMe = alreadyConfirmedMeetup(item, myRole);
        return {
          ...item,
          combinationText: isDirect ? "买卖双方看房" : combinationLabel(item.combination),
          statusText: meetupStatusLabel(item.status, item.endedBy),
          timeText: beijingTime(item.scheduledAt),
          participantsText: meetupParticipantSummary(item),
          canReply,
          alreadyConfirmed: confirmedByMe,
          canConfirm: canReply && !confirmedByMe && item.status !== "confirmed",
          isConfirmed: item.status === "confirmed",
          isEnded: item.status === "declined" || item.status === "canceled",
        };
      });
    const reasons = "reasons" in record && Array.isArray(record.reasons) ? record.reasons : [];
    const summaryLine = isDirect
      ? `买家 · 卖家 · 无经纪人直聊${record.listing.price ? ` · ${record.listing.price}万` : ""}`
      : `买家 · 卖家 · 经纪人 ${brokerName}${record.listing.price ? ` · ${record.listing.price}万` : ""}`;
    const bModeText = billingModeLabel(record.buyerBillingMode) || "已完成准入";
    const sModeText = billingModeLabel(record.sellerBillingMode) || "已完成准入";
    const billingSummaryLine = `买家：${bModeText} · 卖家：${sModeText}`;
    const hasCommissionPlan =
      record.buyerBillingMode === "commission_1pm" || record.sellerBillingMode === "commission_1pm";
    const rawDeal = record.deal || null;
    const dealView = rawDeal
      ? {
          ...rawDeal,
          feeText: formatYuan(rawDeal.commissionCents),
          statusLabel: dealStatusLabel(rawDeal, myRole),
          badgeText:
            rawDeal.status === "paid"
              ? "已结清"
              : rawDeal.status === "no_deal"
                ? "未成交 · ¥0"
                : rawDeal.status === "confirmed_unpaid"
                  ? "待支付 1‰"
                  : "待核价",
          canConfirmDeal:
            rawDeal.status === "proposed" &&
            ((myRole === "buyer" && !rawDeal.buyerConfirmed) ||
              (myRole === "seller" && !rawDeal.sellerConfirmed)),
          canPayCommission:
            rawDeal.status === "confirmed_unpaid" &&
            rawDeal.myApplies &&
            rawDeal.myPaymentStatus !== "paid",
          isPaid: rawDeal.status === "paid",
          isNoDeal: rawDeal.status === "no_deal",
        }
      : null;
    const confirmedMeetups = meetups.filter((m) => m.isConfirmed).length;
    const summaryParts: string[] = [];
    if (meetups.length) {
      summaryParts.push(
        confirmedMeetups ? `看房已确认 ${confirmedMeetups}/${meetups.length}` : `看房待确认 ${meetups.length}`,
      );
    }
    if (hasCommissionPlan) {
      summaryParts.push(
        dealView ? `成交 ${dealView.dealPriceWan}万 · ${dealView.badgeText}` : "成交后 1‰（未成交 ¥0）",
      );
    }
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
        summaryLine,
        listingLine: listingText(record.listing),
        demandLine: demandText(record.demand?.summary),
        reasonsText: reasons.join("；"),
        billingSummaryLine,
        hasCommissionPlan,
        cardsSummary,
        cardsExpanded,
        dealView,
        messages,
        meetups,
        comboOptions,
        scrollInto: "",
      },
      () => {
        if (scrollBottom && this._alive) this.setData({ scrollInto: "group-bottom" });
      },
    );
  },
  async refresh() {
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
        ? await call<DirectChatState>("directConnect", {
            assistantId: this.data.assistantId,
            action: "chatState",
            connectId: this.data.connectId,
          })
        : await call<GroupState>("brokerMatch", {
            assistantId: this.data.assistantId,
            action: "groupState",
            matchId: this.data.matchId,
          });
      if (!this._alive) return;
      const first = !this.data.match;
      this.applyState(state, first);
    } catch (err) {
      if (!this._alive) return;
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
    const text = (this.data.text || "").trim();
    if (!text || this.data.busy) return;
    this.setData({ busy: true, text: "" });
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
      this.applyState(state, true);
    } catch (err) {
      if (this._alive) this.setData({ text });
      toast(err);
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
    const defaults = defaultDateParts();
    const listing = this.data.match?.listing;
    this.setData({
      infoOpen: false,
      meetupSheetOpen: true,
      rescheduleId: "",
      rescheduleRevision: 0,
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
    const id = e.currentTarget.dataset.id as string;
    const item = (this.data.meetups as MeetupItem[]).find((m) => m.id === id);
    if (!item) return;
    const parts = beijingTime(item.scheduledAt).split(" ");
    this.setData({
      meetupSheetOpen: true,
      rescheduleId: item.id,
      rescheduleRevision: item.revision,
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
    if (this.data.busy) return;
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
    const item = (this.data.meetups as MeetupItem[]).find((m) => m.id === id);
    if (!item) return;
    if (decision === "decline" || decision === "cancel") {
      const modal = await wx.showModal({
        title: decision === "decline" ? "婉拒本次见面" : "取消本次见面",
        content: `确认${decision === "decline" ? "婉拒" : "取消"}「${item.title}」（${beijingTime(item.scheduledAt)}）？`,
        confirmText: decision === "decline" ? "确认婉拒" : "确认取消",
      });
      if (!modal.confirm) return;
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
  openDealSheet() {
    const price = this.data.dealView?.dealPriceWan || this.data.match?.listing?.price || "";
    const num = Number(price);
    this.setData({
      infoOpen: false,
      dealSheetOpen: true,
      dealPriceInput: price ? String(price) : "",
      dealPreviewFee: Number.isFinite(num) && num > 0 ? formatYuan(Math.round(num * 1000)) : "",
    });
  },
  closeDealSheet() {
    if (this.data.busy) return;
    this.setData({ dealSheetOpen: false });
  },
  inputDealPrice(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    const val = e.detail.value;
    const num = Number(val);
    this.setData({
      dealPriceInput: val,
      dealPreviewFee: Number.isFinite(num) && num > 0 ? formatYuan(Math.round(num * 1000)) : "",
    });
  },
  async submitDealReport() {
    if (this.data.busy) return;
    const price = Number(this.data.dealPriceInput);
    if (!Number.isFinite(price) || price <= 0 || price > 1000000) {
      showNotice(this, "请填写有效的成交总价（万元）");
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
      });
      if (!this._alive) return;
      this.setData({ dealSheetOpen: false });
      await this.refresh();
      feedback("已发起成交价确认", "success");
    } catch (err) {
      toast(err);
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  async replyDeal(e: WechatMiniprogram.CustomEvent) {
    const deal = this.data.dealView;
    if (!deal || this.data.busy) return;
    const decision = e.currentTarget.dataset.decision as "confirm" | "no_deal";
    if (decision === "no_deal") {
      const modal = await wx.showModal({
        title: "标记暂未成交",
        content: "标记未成交后，千分之一手续费为 ¥0，后续若实际成交可重新登记。",
        confirmText: "确认未成交",
      });
      if (!modal.confirm) return;
    }
    this.setData({ busy: true });
    try {
      await call("billing", {
        assistantId: this.data.assistantId,
        action: "confirmDeal",
        dealId: deal.id,
        decision,
      });
      if (!this._alive) return;
      await this.refresh();
      feedback(decision === "confirm" ? "已确认成交价" : "已标记未成交（¥0）", "success");
    } catch (err) {
      toast(err);
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  async payDealCommission() {
    const deal = this.data.dealView;
    if (!deal || this.data.busy) return;
    this.setData({ busy: true });
    try {
      const res = await payForCommission(
        call,
        this.data.assistantId,
        deal.id,
        deal.commissionCents,
      );
      if (!this._alive) return;
      await this.refresh();
      if (res.paid) feedback("千分之一成交手续费已付清", "success");
      else feedback("支付结果待核对，请稍后刷新", "info");
    } catch (err) {
      toast(err);
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
});
