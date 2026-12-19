import { call, requestId, toast } from "../../lib/api";
import type {
  BillingMode,
  BillingStatus,
  BillingTargetKind,
  ConsentPlanResult,
} from "../../lib/billing";
import {
  billingModeLabel,
  checkLegacyOrder,
  estimateFee,
  planActions,
  simulatePayment,
  subscriptionView,
} from "../../lib/billing";
import type { MatchCard } from "../../lib/broker-match";
import { listingText } from "../../lib/broker-match";
import type { DirectConnectCard } from "../../lib/direct-connect";
import { feedback } from "../../lib/feedback";
import type { ChatPage } from "./index";

export const billingActions = {
  async loadBillingStatus(
    this: ChatPage,
    assistantId: string = this.data.id,
    generation: number = this._generation,
  ) {
    try {
      const status = await call<BillingStatus>("billing", { assistantId, action: "status" });
      if (!this._alive || this.data.id !== assistantId || generation !== this._generation) return;
      this.setData({ accountPlan: subscriptionView(status) });
    } catch {
      if (this._alive && this.data.id === assistantId && generation === this._generation) {
        this.setData({ accountPlan: null });
      }
    }
  },
  openSubscribeSheet(this: ChatPage) {
    if (this.data.busy || !this.data.accountPlan?.canSubscribe) return;
    this.setData({
      billingSheet: {
        kind: "subscribe_only",
        targetId: "",
        title: this.data.accountPlan.active ? "手动续期" : "模拟开通主账号订阅",
      },
      billingPlan: "subscription",
      billingPurchase: true,
      billingConsent: false,
      billingError: "",
    });
  },
  billingTarget(
    this: ChatPage,
    kind: BillingTargetKind,
    id: string,
  ): MatchCard | DirectConnectCard | undefined {
    if (kind === "direct_connect")
      return this.data.directCards.find((card: DirectConnectCard) => card.id === id);
    if (kind === "broker_match")
      return this.data.matchCards.find((card: MatchCard) => card.id === id);
  },
  async handlePlanAction(this: ChatPage, e: WechatMiniprogram.CustomEvent) {
    if (this.data.busy) return;
    const { kind, id, action } = e.currentTarget.dataset;
    const target = this.billingTarget(kind, id);
    if (!target) return;
    const actions = planActions(target);
    if (action === "choose" && actions.canChoose) {
      this.setData({
        billingSheet: {
          kind,
          targetId: id,
          title: target.reusedPlan ? "确认沿用原方案入群" : "选择本人方案",
          listingTitle: target.listing.title,
          listingLine: listingText(target.listing),
          brokerLine:
            "broker" in target
              ? [target.broker.name, target.broker.organization].filter(Boolean).join(" · ")
              : "",
          roleLabel: target.myRole === "buyer" ? "买家" : "卖家",
          estimate: estimateFee(target.listing.price),
          currentPlan: billingModeLabel(target.myBillingMode),
          reusedPlan: !!target.reusedPlan,
        },
        billingPlan: target.reusedPlan ? target.myBillingMode : "",
        billingPurchase: false,
        billingConsent: false,
        billingError: "",
      });
      return;
    }
    this.setData({ busy: true });
    try {
      if (action === "verify" && actions.canVerifyOrder && target.myOrderId) {
        const order = await checkLegacyOrder(call, this.data.id, kind, target.myOrderId);
        feedback(order.paid ? "已核实原订单" : "已查询原订单，请核对进度", "info");
      } else if (
        (action === "acceptIntent" && actions.canAccept) ||
        (action === "withdrawPlan" && actions.canWithdraw)
      ) {
        const res = await call<ConsentPlanResult>("billing", {
          assistantId: this.data.id,
          action,
          targetKind: kind,
          targetId: id,
        });
        if (!this._alive) return;
        feedback(
          res.opened ? "会话已开通" : action === "acceptIntent" ? "已接受意向" : "已撤回本人方案",
          "success",
        );
      } else return;
    } catch (err) {
      toast(err);
    } finally {
      if (this._alive) {
        await (kind === "direct_connect" ? this.loadDirectConnect() : this.loadMatches());
        if (this._alive) this.setData({ busy: false });
      }
    }
  },
  closeBillingSheet(this: ChatPage) {
    if (this.data.busy) return;
    this.setData({ billingSheet: null, billingPlan: "", billingConsent: false, billingError: "" });
  },
  selectBillingPlan(this: ChatPage, e: WechatMiniprogram.CustomEvent) {
    const plan = e.currentTarget.dataset.plan as BillingMode;
    if (this.data.busy || this.data.billingSheet?.reusedPlan) return;
    if (plan !== "subscription" && plan !== "commission_1pm") return;
    if (
      plan === "subscription" &&
      !this.data.accountPlan?.active &&
      !this.data.accountPlan?.canSubscribe
    )
      return;
    this.setData({
      billingPlan: plan,
      billingPurchase: plan === "subscription" && !this.data.accountPlan?.active,
      billingConsent: false,
      billingError: "",
    });
  },
  toggleBillingConsent(this: ChatPage, e: WechatMiniprogram.CustomEvent<{ value: string[] }>) {
    this.setData({ billingConsent: e.detail.value.includes("yes"), billingError: "" });
  },
  async confirmBillingAction(this: ChatPage) {
    const { billingSheet: sheet, billingPlan: mode, accountPlan, id: assistantId } = this.data;
    if (!sheet || !mode || !this.data.billingConsent || this.data.busy) return;
    this.setData({ busy: true, billingError: "" });
    try {
      if (
        sheet.kind !== "subscribe_only" &&
        this.billingTarget(sheet.kind, sheet.targetId)?.identityReview
      ) {
        throw Error("疑似同一笔对接，请等待核对。");
      }
      if (this.data.billingPurchase && mode === "subscription") {
        if (!accountPlan?.canSubscribe) throw Error("订阅暂未开放。");
        const status = await call<BillingStatus>("billing", { assistantId, action: "status" });
        const fresh = subscriptionView(status);
        if (
          (sheet.kind !== "subscribe_only" && fresh.active) ||
          fresh.active !== accountPlan.active ||
          fresh.expiresText !== accountPlan.expiresText
        ) {
          this.setData({
            accountPlan: fresh,
            billingPlan: sheet.kind === "subscribe_only" ? "subscription" : "",
            billingConsent: false,
          });
          throw Error("订阅状态已更新，请重新选择。");
        }
        const receipt = await simulatePayment(call, requestId, assistantId, status);
        if (!this._alive) return;
        await this.loadBillingStatus();
        if (!receipt.paid || !this.data.accountPlan?.active)
          throw Error("订阅结果待核对，请勿重复开通。");
        this.setData({
          billingSheet: sheet.kind === "subscribe_only" ? null : sheet,
          billingPlan: "",
          billingPurchase: false,
          billingConsent: false,
        });
        feedback(
          sheet.kind === "subscribe_only" ? "模拟订阅已生效" : "模拟订阅已生效，请另选本次方案",
          "success",
        );
        return;
      }
      if (sheet.kind === "subscribe_only") return;
      if (mode === "subscription" && !sheet.reusedPlan && !accountPlan?.active) {
        throw Error("订阅已失效，请重新选择方案。");
      }
      const target = this.billingTarget(sheet.kind, sheet.targetId);
      if (
        !target ||
        !planActions(target).canChoose ||
        (target.reusedPlan && mode !== target.myBillingMode)
      ) {
        throw Error("对接状态已变化，请重新查看。");
      }
      const res = await call<ConsentPlanResult>("billing", {
        assistantId,
        action: "consentWithPlan",
        targetKind: sheet.kind,
        targetId: sheet.targetId,
        mode,
        agreed: true,
      });
      if (!this._alive) return;
      this.setData({ billingSheet: null, billingPlan: "", billingConsent: false });
      await Promise.all([this.loadMatches(), this.loadDirectConnect()]);
      if (!this._alive) return;
      if (res.opened) {
        feedback("双方已确认，会话已开通", "success");
        wx.navigateTo({
          url:
            sheet.kind === "direct_connect"
              ? `/pages/group/index?mode=direct&assistantId=${assistantId}&connectId=${sheet.targetId}`
              : `/pages/group/index?assistantId=${assistantId}&matchId=${sheet.targetId}`,
        });
      } else if (res.card?.identityReview) {
        feedback("疑似同一笔对接，核对期间不重复计费", "info");
      } else {
        feedback(
          sheet.reusedPlan ? "已同意入群，等待对方确认" : "已确认，开通前可更改或撤回",
          "success",
        );
      }
    } catch (err) {
      if (this._alive) {
        this.setData({
          billingError: err instanceof Error ? err.message : "操作未完成，请重试。",
          billingConsent: false,
        });
        await Promise.all([this.loadMatches(), this.loadDirectConnect()]);
      }
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
};
