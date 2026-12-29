import { call, readChatOverview, toast } from "../../lib/api";
import { planActions } from "../../lib/billing";
import type { MatchCard, MatchOverview, MatchSuggestion } from "../../lib/broker-match";
import {
  demandText,
  listingText,
  matchStatusLabel,
  openPublicListingMedia,
  resaleCard,
} from "../../lib/broker-match";
import { feedback } from "../../lib/feedback";
import type { ChatPage } from "./index";

function groupUrl(assistantId: string, matchId: string) {
  return `/pages/group/index?assistantId=${encodeURIComponent(assistantId)}&matchId=${encodeURIComponent(matchId)}`;
}

export const matchActions = {
  async loadMatches(
    this: ChatPage,
    assistantId: string = this.data.id,
    generation: number = this._generation,
    manual = false,
  ) {
    if (!assistantId) return;
    const read = {};
    this._matchesRead = read;
    try {
      const overview = await readChatOverview<MatchOverview>("brokerMatch", assistantId, manual);
      if (
        !this._alive ||
        this._matchesRead !== read ||
        this.data.id !== assistantId ||
        generation !== this._generation
      )
        return;
      if (!overview) {
        this.setData({
          routeCards: [],
          assignedBuyer: false,
          routeBuyer: false,
          routeSeller: false,
          matchLeads: null,
          matchSuggestions: [],
          matchCards: [],
          caseGroups: {},
        });
        return;
      }
      const listings = overview.listings || [];
      const demands = overview.demands || [];
      const matchLeads =
        overview.approved && (listings.length || demands.length)
          ? {
              listings,
              demands,
              summary: `同城卖家房源 ${listings.length} 套 · 同城买家需求 ${demands.length} 条`,
              notice: overview.matchNotice,
            }
          : null;
      const leads = overview.leads || [];
      this.setData({
        assignedBuyer: !!overview.assigned,
        routeCards: leads.filter((lead) => lead.route === "agent").map(resaleCard),
        routeBuyer: leads.some((lead) => lead.route === "buyer"),
        routeSeller: leads.some((lead) => lead.route === "seller"),
        caseGroups: {},
        matchLeads,
        matchSuggestions: [],
        matchCards: [],
      });
      if (manual) feedback("已更新同城线索", "info");
    } catch (error) {
      if (
        manual &&
        this._matchesRead === read &&
        this._alive &&
        this.data.id === assistantId &&
        generation === this._generation
      )
        toast(error);
    }
  },
  async decideResale(this: ChatPage, e: WechatMiniprogram.CustomEvent) {
    const { id, choice } = e.currentTarget.dataset;
    const { id: assistantId, busy, routeCards } = this.data;
    const card = routeCards.find((item) => item.id === id);
    if (!card || busy) return;
    this.setData({ busy: true });
    try {
      await call("brokerMatch", {
        action: "leadDecision",
        assistantId,
        choice,
        leadId: id,
        version: card.version,
      });
      if (this._alive && assistantId === this.data.id) await this.loadMatches();
    } catch (error) {
      if (this._alive && assistantId === this.data.id) {
        toast(error);
        await this.loadMatches();
      }
    } finally {
      if (this._alive && assistantId === this.data.id) this.setData({ busy: false });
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
      await matchActions.loadMatches.call(this, this.data.id, this._generation, true);
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  openGroupChat(this: ChatPage, e: WechatMiniprogram.CustomEvent) {
    const id = e.currentTarget.dataset.id as string;
    if (!id) return;
    wx.navigateTo({ url: groupUrl(this.data.id, id) });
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
