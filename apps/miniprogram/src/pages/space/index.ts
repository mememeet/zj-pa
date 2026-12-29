import { appearance, call, toast } from "../../lib/api";
import { clearNotice, showNotice } from "../../lib/domain-notice";
import { shareAppMessage } from "../../lib/space/share";
import type {
  SpaceDomainId,
  SpaceItem,
  SpaceListResponse,
  SpaceMatch,
  SpaceMessage,
  SpaceRoomSummary,
} from "../../lib/space/true-self-space";
import { SPACE_DOMAINS } from "../../lib/space/true-self-space";
import { shellStyle } from "../../lib/theme";

const VALID_DOMAINS = new Set<SpaceDomainId>(["play", "work", "friends", "food"]);

Page({
  data: {
    appearance: "system",
    shellStyle: "",
    domain: "play" as SpaceDomainId,
    label: "休闲娱乐",
    greeting: SPACE_DOMAINS.play.greeting,
    placeholder: SPACE_DOMAINS.play.placeholder,
    loading: true,
    busy: false,
    text: "",
    notice: "",
    noticeLeaving: false,
    voiceOpen: false,
    keyboardHeight: 0,
    scrollInto: "",
    messages: [] as SpaceMessage[],
    items: [] as SpaceItem[],
    matches: [] as SpaceMatch[],
    rooms: [] as SpaceRoomSummary[],
    sheet: "",
    sheetId: "",
    charterMode: "",
    charterAccepted: false,
    charterBusy: false,
  },
  onResize() {
    this.setData({ shellStyle: shellStyle() });
  },
  onLoad(query: { domain?: string }) {
    this._alive = true;
    const raw = (query?.domain || "play") as SpaceDomainId;
    const domain: SpaceDomainId = VALID_DOMAINS.has(raw) ? raw : "play";
    const cfg = SPACE_DOMAINS[domain];
    this.setData({
      appearance: appearance(),
      shellStyle: shellStyle(),
      domain,
      label: cfg.label,
      greeting: cfg.greeting,
      placeholder: cfg.placeholder,
    });
    void this.initLoad(domain);
  },
  onShow() {
    this.setData({ appearance: appearance() });
    if (this._loaded && !this.data.busy) void this.refresh();
  },
  onUnload() {
    this._alive = false;
    clearNotice(this, true);
  },
  async initLoad(domain: SpaceDomainId) {
    await this.refresh();
    this._loaded = true;
    const handoffKey = `soulmate:space_handoff:${domain}`;
    const handoff = wx.getStorageSync?.(handoffKey) as { text?: string } | undefined;
    if (handoff?.text && this._alive) {
      wx.removeStorageSync?.(handoffKey);
      this.setData({ text: handoff.text });
      await this.submit();
    }
  },
  async refresh() {
    if (!this._alive) return;
    try {
      const res = await call<SpaceListResponse>("space", {
        action: "list",
        domain: this.data.domain,
      });
      if (!this._alive) return;
      this.setData({
        loading: false,
        messages: res.messages || [],
        items: res.items || [],
        matches: res.matches || [],
        rooms: res.rooms || [],
        scrollInto: res.messages?.length ? `msg-${res.messages[res.messages.length - 1].id}` : "",
      });
    } catch (e) {
      if (this._alive) {
        this.setData({ loading: false });
        toast(e);
      }
    }
  },
  input(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
    this.setData({ text: e.detail.value });
  },
  keyboard(e: WechatMiniprogram.CustomEvent<{ height: number }>) {
    this.setData({ keyboardHeight: e.detail.height || 0 });
  },
  async submit() {
    const text = this.data.text.trim();
    if (!text || this.data.busy) return;
    const prevCount = this.data.messages.length;
    const prevItemIds = new Set(this.data.items.map((i: SpaceItem) => i.id));
    const optimisticId = `tmp-${Date.now()}`;
    this.setData({
      busy: true,
      text: "",
      messages: [
        ...this.data.messages,
        { id: optimisticId, kind: "user", body: text, createdAt: new Date().toISOString() },
      ],
      scrollInto: `msg-${optimisticId}`,
    });
    try {
      const res = await call<
        SpaceListResponse & { reply: string; extractedItem?: SpaceItem | null }
      >("space", {
        action: "chat",
        domain: this.data.domain,
        text,
      });
      if (!this._alive) return;
      const msgs = res.messages || [];
      this.setData({
        messages: msgs,
        items: res.items || [],
        matches: res.matches || [],
        rooms: res.rooms || [],
        scrollInto: msgs.length ? `msg-${msgs[msgs.length - 1].id}` : "",
      });
      if (res.extractedItem) {
        showNotice(this, `已整理到「真我空间」：${res.extractedItem.title}`);
      }
    } catch (e) {
      if (!this._alive) return;
      const errText =
        e instanceof Error
          ? e.message
          : e && typeof e === "object"
            ? String(
                (e as { errMsg?: unknown; message?: unknown }).errMsg ||
                  (e as { message?: unknown }).message ||
                  "",
              )
            : "";
      const maybeStillRunning =
        !errText ||
        /TIME_LIMIT|timeout|timed out|服务暂时不可用|cloud\.callFunction:fail/i.test(errText);
      if (maybeStillRunning) {
        for (const delay of [2500, 4500]) {
          await new Promise((resolve) => setTimeout(resolve, delay));
          if (!this._alive) return;
          try {
            const recovered = await call<SpaceListResponse>("space", {
              action: "list",
              domain: this.data.domain,
            });
            if (!this._alive) return;
            const msgs = recovered.messages || [];
            if (msgs.length > prevCount && msgs[msgs.length - 1]?.kind === "assistant") {
              const items = recovered.items || [];
              const newest = items.find((item) => !prevItemIds.has(item.id));
              this.setData({
                messages: msgs,
                items,
                matches: recovered.matches || [],
                rooms: recovered.rooms || [],
                scrollInto: `msg-${msgs[msgs.length - 1].id}`,
              });
              if (newest) showNotice(this, `已整理到「真我空间」：${newest.title}`);
              return;
            }
          } catch {
            // Fall through to normal error handling if recovery read also fails.
          }
        }
      }
      if (this._alive) {
        this.setData({
          text,
          messages: this.data.messages.filter((m: SpaceMessage) => m.id !== optimisticId),
        });
        toast(e);
      }
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  async togglePublish(e: WechatMiniprogram.BaseEvent) {
    if (this.data.busy) return;
    const id = e.currentTarget.dataset.id as string;
    const current = e.currentTarget.dataset.visibility as string;
    const nextVis = current === "published" ? "private" : "published";
    this.setData({ busy: true });
    try {
      await call("space", {
        action: "setVisibility",
        id,
        visibility: nextVis,
        status: "active",
      });
      await this.refresh();
      if (this._alive) {
        showNotice(
          this,
          nextVis === "published" ? "已发布到供需池，正在为你匹配" : "已转为仅自己可见",
        );
      }
    } catch (err) {
      if (this._alive) this.handleGateError(err);
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  async connectMatch(e: WechatMiniprogram.BaseEvent) {
    if (this.data.busy) return;
    const myItemId = e.currentTarget.dataset.myId as string;
    const peerItemId = e.currentTarget.dataset.peerId as string;
    const roomId = e.currentTarget.dataset.roomId as string;
    if (roomId) {
      this.setData({ sheet: "spaceRoom", sheetId: roomId });
      return;
    }
    this.setData({ busy: true });
    try {
      const res = await call<{ roomId: string }>("space", {
        action: "connect",
        myItemId,
        peerItemId,
      });
      await this.refresh();
      if (this._alive && res?.roomId) {
        this.setData({ sheet: "spaceRoom", sheetId: res.roomId });
      }
    } catch (err) {
      if (this._alive) this.handleGateError(err);
    } finally {
      if (this._alive) this.setData({ busy: false });
    }
  },
  openRoom(e: WechatMiniprogram.BaseEvent) {
    const id = e.currentTarget.dataset.id as string;
    if (id) this.setData({ sheet: "spaceRoom", sheetId: id });
  },
  openTrueSelfSpace() {
    this.setData({ sheet: "trueSelfSpace", sheetId: "" });
  },
  closeSheet() {
    this.setData({ sheet: "", sheetId: "" });
    void this.refresh();
  },
  handleGateError(err: unknown) {
    const msg = err instanceof Error ? err.message : String(err || "");
    if (/公约/.test(msg)) {
      this.setData({ charterMode: "agree", charterAccepted: false });
      return;
    }
    if (/实名/.test(msg)) {
      showNotice(this, "发起一对一对接前需先完成微信实人核身（eID）");
      this.setData({ sheet: "identity", sheetId: "" });
      return;
    }
    toast(err);
  },
  async agreeCharter() {
    if (this.data.charterBusy) return;
    this.setData({ charterBusy: true });
    try {
      await call("acceptCharter", { version: "v3", agreed: true });
      if (this._alive) {
        this.setData({ charterMode: "", charterAccepted: true });
        showNotice(this, "已同意社区公约，请再次点击操作");
      }
    } catch (e) {
      toast(e);
    } finally {
      if (this._alive) this.setData({ charterBusy: false });
    }
  },
  closeCharter() {
    this.setData({ charterMode: "" });
  },
  voice() {
    if (this.data.busy) return;
    this.setData({ voiceOpen: true, keyboardHeight: 0 });
  },
  closeVoice() {
    this.setData({ voiceOpen: false });
  },
  voiceResult(e: WechatMiniprogram.CustomEvent<{ text: string; hint?: string }>) {
    const { text, hint } = e.detail;
    this.setData({ voiceOpen: false });
    if (text) this.setData({ text: `${this.data.text}${text}`.slice(0, 2000) });
    else if (hint) showNotice(this, hint);
  },
  back() {
    if (getCurrentPages().length > 1) wx.navigateBack();
    else wx.reLaunch({ url: "/pages/home/index" });
  },
  onShareAppMessage: shareAppMessage,
});
