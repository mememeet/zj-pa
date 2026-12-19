import { call, toast } from "../../lib/api";
import { planActions } from "../../lib/billing";
import type { MatchCard, MatchOverview, MatchSuggestion } from "../../lib/broker-match";
import {
  demandText,
  listingText,
  matchStatusLabel,
  openPublicListingMedia,
} from "../../lib/broker-match";
import { feedback } from "../../lib/feedback";
import type { ChatPage } from "./index";

export const matchActions = {
  async loadMatches(
    this: ChatPage,
    assistantId: string = this.data.id,
    generation: number = this._generation,
  ) {
    if (!assistantId) return;
    try {
      const overview = await call<MatchOverview>("brokerMatch", {
        assistantId,
        action: "overview",
      });
      if (!this._alive || this.data.id !== assistantId || generation !== this._generation) return;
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
      }));
      const matchCards = (overview.matches || [])
        .filter((m) => m.status !== "closed")
        .slice()
        .reverse()
        .map((m) => {
          const isParty = m.myRole === "buyer" || m.myRole === "seller";
          const actions = planActions(m);
          const canDecline =
            isParty &&
            m.status === "invited" &&
            !m.billingLocked &&
            !m.myOrderId &&
            !actions.canWithdraw;
          const waitingPeer = isParty && m.status === "invited" && !!m.myIntentAccepted;
          const canOpenGroup = m.status === "open";
          const isEnded = m.status === "declined" || m.status === "closed";
          const statusLabel = matchStatusLabel(m);
          return {
            ...m,
            listingLine: listingText(m.listing),
            demandLine: demandText(m.demand?.summary),
            reasonsText: (m.reasons || []).join(" · "),
            statusLabel,
            ...actions,
            canDecline,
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
      });
    } catch {
      // Optional matching deck must never interrupt the primary chat thread.
    }
  },
  openInviteSheet(this: ChatPage, e: WechatMiniprogram.CustomEvent) {
    const key = e.currentTarget.dataset.key as string;
    const target = (this.data.matchSuggestions as { key: string }[]).find((x) => x.key === key);
    if (!target) return;
    this.setData({ selectedSuggestion: target, inviteNote: "" });
  },
  closeInviteSheet(this: ChatPage) {
    this.setData({ selectedSuggestion: null, inviteNote: "" });
  },
  inputInviteNote(this: ChatPage, e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    this.setData({ inviteNote: e.detail.value });
  },
  async confirmInvite(this: ChatPage) {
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
  async declineMatch(this: ChatPage, e: WechatMiniprogram.CustomEvent) {
    if (this.data.busy) return;
    const id = e.currentTarget.dataset.id as string;
    const modal = await wx.showModal({
      title: "婉拒本次撮合",
      content: "本次不会加入三方群，也不会产生本笔成交服务费。",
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
  async checkMatchStatus(this: ChatPage) {
    if (this.data.busy) return;
    this.setData({ busy: true });
    try {
      await this.loadMatches();
      feedback("已更新撮合状态", "info");
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  openGroupChat(this: ChatPage, e: WechatMiniprogram.CustomEvent) {
    const id = e.currentTarget.dataset.id as string;
    if (!id) return;
    wx.navigateTo({ url: `/pages/group/index?assistantId=${this.data.id}&matchId=${id}` });
  },
  async openMatchMedia(this: ChatPage, e: WechatMiniprogram.CustomEvent) {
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
};
