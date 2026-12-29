import { call, readChatOverview, toast } from "../../lib/api";
import { planActions } from "../../lib/billing";
import { demandText, listingText, openPublicListingMedia } from "../../lib/broker-match";
import type {
  BuyerListingReport,
  DirectBuyerLead,
  DirectConnectCard,
  DirectListingItem,
  DirectOverview,
} from "../../lib/direct-connect";
import { directStatusLabel } from "../../lib/direct-connect";
import { feedback } from "../../lib/feedback";
import type { ChatPage } from "./index";

function clearDirect(page: ChatPage) {
  page.setData({
    directRole: "",
    directHasDemand: false,
    directIsNewHome: false,
    directPaused: false,
    directDemandId: "",
    directDemandRevision: 0,
    directSellerVisible: false,
    directExact: [],
    directRelaxed: [],
    directRelaxAdvice: [],
    directSellerPrimary: null,
    directHomes: [],
    directBuyerLeads: [],
    directCards: [],
  });
}

export const directActions = {
  toggleDirectList(this: ChatPage) {
    this.setData({ showDirect: !this.data.showDirect });
  },
  async loadDirectConnect(
    this: ChatPage,
    assistantId: string = this.data.id,
    generation: number = this._generation,
    manual = false,
  ) {
    if (!assistantId) return;
    const read = {};
    this._directRead = read;
    const role = this.data.thread?.assistant?.role;
    if (role && role !== "buyer" && role !== "seller") {
      this.setData({ accountPlan: null });
      clearDirect(this);
      return;
    }
    void this.loadBillingStatus(assistantId, generation);
    try {
      const overview = await readChatOverview<DirectOverview>("directConnect", assistantId, manual);
      if (
        !this._alive ||
        this._directRead !== read ||
        this.data.id !== assistantId ||
        generation !== this._generation
      )
        return;
      if (!overview) return clearDirect(this);
      const formatListing = (item: DirectListingItem) => ({
        ...item,
        listingLine: listingText(item),
        reasonsText: (item.reasons || []).join(" · "),
        relaxHintsText: (item.relaxHints || []).join(" · "),
      });
      const demand = this.data.thread?.business?.demand;
      const changes = this.data.thread?.assistant?.buyer_changes;
      const activeKind = String(
        (demand?.id && changes?.id === demand.id ? changes.fields?.kind : undefined) ??
          demand?.fields?.kind ??
          (overview.demandSummary as { kind?: string } | undefined)?.kind ??
          "",
      ).trim();
      const directIsNewHome =
        overview.role === "buyer" &&
        (activeKind === "新房" ||
          (!activeKind && this.data.thread?.lastSearch?.kind === "new_home_product"));
      const directExact = directIsNewHome ? [] : (overview.exactListings || []).map(formatListing);
      const directRelaxed = directIsNewHome
        ? []
        : (overview.relaxedListings || []).map(formatListing);
      const directHomes = (overview.myListings || []).map((primary) => ({
        id: primary.id,
        revision: primary.revision,
        title: primary.title,
        brokerVisible: !!primary.brokerVisible,
        listingLine: listingText(primary),
      }));
      const directSellerPrimary = directHomes[0] || null;
      const directBuyerLeads = (overview.buyerLeads || []).map((lead) => ({
        ...lead,
        demandLine: demandText(lead.summary),
        budgetFit: lead.evaluation?.budgetFit || "",
      }));
      const directCards = (overview.connects || [])
        .filter((c) => c.status !== "closed")
        .slice()
        .reverse()
        .map((c) => {
          const actions = planActions(c);
          const canDecline =
            c.status === "pending" &&
            !c.billingLocked &&
            !c.myOrderId &&
            !actions.canWithdraw &&
            c.myDecision !== "declined";
          const waitingPeer = c.status === "pending" && !!c.myIntentAccepted;
          const canOpenGroup = c.status === "open";
          const isEnded = c.status === "declined" || c.status === "closed";
          return {
            ...c,
            listingLine: listingText(c.listing),
            demandLine: demandText(c.demand?.summary),
            statusLabel: directStatusLabel(c),
            ...actions,
            canDecline,
            waitingPeer,
            canOpenGroup,
            isEnded,
            canViewMedia: c.myRole === "buyer" && !!(c.listing.photoCount || c.listing.videoCount),
          };
        });
      this.setData({
        directRole: overview.role,
        directHasDemand: !!overview.demandId,
        directIsNewHome,
        directPaused: !!overview.searchPaused,
        directDemandId: overview.demandId || "",
        directDemandRevision: overview.demandRevision || 0,
        directSellerVisible: !!overview.sellerVisible,
        directExact,
        directRelaxed,
        directRelaxAdvice: directIsNewHome ? [] : overview.relaxAdvice || [],
        directHomes,
        directSellerPrimary,
        directBuyerLeads,
        directCards,
      });
      if (manual) feedback("已更新直连状态", "info");
    } catch (error) {
      if (
        manual &&
        this._directRead === read &&
        this._alive &&
        this.data.id === assistantId &&
        generation === this._generation
      )
        toast(error);
    }
  },
  toggleDirectRelaxed(this: ChatPage) {
    this.setData({ directShowRelaxed: !this.data.directShowRelaxed });
  },
  async toggleDirectSellerShare(
    this: ChatPage,
    e: WechatMiniprogram.CustomEvent<{ value: boolean }>,
  ) {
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
  async openInspectListing(this: ChatPage, e: WechatMiniprogram.CustomEvent) {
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
  closeInspectSheet(this: ChatPage) {
    if (this.data.busy) return;
    this.setData({ inspectSheet: null, directQuestion: "" });
  },
  inputDirectQuestion(this: ChatPage, e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    this.setData({ directQuestion: e.detail.value });
  },
  async submitDirectRequest(this: ChatPage) {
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
  openBuyerEvalSheet(this: ChatPage, e: WechatMiniprogram.CustomEvent) {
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
  closeBuyerEvalSheet(this: ChatPage) {
    this.setData({ buyerEvalSheet: null });
  },
  async openPitchSheet(this: ChatPage, e: WechatMiniprogram.CustomEvent) {
    const demandId = e.currentTarget.dataset.id as string;
    const lead = (this.data.directBuyerLeads as (DirectBuyerLead & { demandLine: string })[]).find(
      (x) => x.demandId === demandId,
    );
    const homes = this.data.directHomes;
    if (!lead || !homes.length) return;
    let listing = homes[0];
    if (homes.length > 1) {
      const result = await wx
        .showActionSheet({ itemList: homes.map((home) => home.title + " · " + home.listingLine) })
        .catch(() => null);
      if (!result || !this._alive || homes !== this.data.directHomes) return;
      listing = homes[result.tapIndex];
    }
    this.setData({
      pitchSheet: { lead, listing },
      pitchText: `你好，我是「${listing.title}」的房东，想向你介绍这套房，欢迎了解房况或预约看房。`,
    });
  },
  closePitchSheet(this: ChatPage) {
    if (this.data.busy) return;
    this.setData({ pitchSheet: null, pitchText: "" });
  },
  inputPitchText(this: ChatPage, e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    this.setData({ pitchText: e.detail.value });
  },
  async confirmPitchToBuyer(this: ChatPage) {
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
  async skipDirectCandidate(this: ChatPage, e: WechatMiniprogram.CustomEvent) {
    if (this.data.busy) return;
    const listing = this.data.directExact.find(
      (x: DirectListingItem) => x.id === e.currentTarget.dataset.id,
    );
    if (!listing) return;
    const assistantId: string = this.data.id,
      generation: number = this._generation;
    this.setData({ busy: true });
    try {
      const result = await call<{ askToAdjust: boolean }>("directConnect", {
        assistantId,
        action: "skipCandidate",
        demandId: this.data.directDemandId,
        demandRevision: this.data.directDemandRevision,
        listingId: listing.id,
        listingRevision: listing.revision,
      });
      if (!this._alive || this.data.id !== assistantId || generation !== this._generation) return;
      await this.loadDirectConnect(assistantId, generation);
      if (result.askToAdjust && this._alive && generation === this._generation) {
        const answer = await wx.showModal({
          title: "调整找房条件吗？",
          content: "最近三套都不合适，可以换个条件再找。",
          confirmText: "调整条件",
          cancelText: "继续找",
        });
        if (answer.confirm && this._alive && generation === this._generation) this.editIntake();
      }
    } catch (err) {
      toast(err);
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  async declineDirectConnect(this: ChatPage, e: WechatMiniprogram.CustomEvent) {
    if (this.data.busy) return;
    const id = e.currentTarget.dataset.id as string;
    const modal = await wx.showModal({
      title: "婉拒本次直连",
      content: "对方会收到提醒，本笔不产生成交服务费。",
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
  async checkDirectStatus(this: ChatPage) {
    if (this.data.busy) return;
    this.setData({ busy: true });
    try {
      await directActions.loadDirectConnect.call(this, this.data.id, this._generation, true);
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  openDirectChat(this: ChatPage, e: WechatMiniprogram.CustomEvent) {
    const id = e.currentTarget.dataset.id as string;
    if (!id) return;
    wx.navigateTo({
      url: `/pages/group/index?mode=direct&assistantId=${this.data.id}&connectId=${id}`,
    });
  },
  async openDirectMedia(this: ChatPage, e: WechatMiniprogram.CustomEvent) {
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
};
