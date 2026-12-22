import type { Asset, Thread } from "../../lib/api";
import { requestId } from "../../lib/api";

export type Outgoing = {
  text: string;
  assets: string[];
  after: string;
  form: boolean;
  requestId?: string;
};

export function accepted(thread: Thread, turn: Outgoing) {
  const start = turn.after ? thread.messages.findIndex((m) => m.id === turn.after) + 1 : 0;
  if (turn.after && !start) return false;
  return thread.messages
    .slice(start)
    .some(
      (m) =>
        m.kind === "user" &&
        m.body === turn.text &&
        m.parts.length === turn.assets.length &&
        turn.assets.every((id) => m.parts.includes(id)),
    );
}

export const sendState = {
  outgoing: null as Outgoing | null,
  sendError: "",
  unreadAnchor: "",
};

export const composer = {
  restoreSend(draftKey: string) {
    this._draftKey = draftKey;
    this._editing = undefined;
    const outgoing = (draftKey && wx.getStorageSync?.(`${draftKey}:sending`)) || null;
    return {
      outgoing,
      sendError: outgoing ? "发送结果待核对" : "",
      unreadAnchor: outgoing && this._nearBottom === false ? "send-error" : "",
    };
  },
  async trackSend(turn: Outgoing) {
    const editing: Outgoing | undefined = this._editing;
    this._editing = undefined;
    if (
      editing &&
      !turn.form &&
      editing.text === turn.text &&
      editing.assets.join() === turn.assets.join()
    )
      Object.assign(turn, editing);
    turn.requestId ||= await requestId();
    if (this._alive) this.setData({ outgoing: turn });
    if (this._draftKey) wx.setStorageSync?.(`${this._draftKey}:sending`, turn);
    return turn.requestId;
  },
  forgetSend() {
    if (this._draftKey) wx.removeStorageSync(`${this._draftKey}:sending`);
    if (this.data.unreadAnchor === "send-error") this.setData({ unreadAnchor: "" });
  },
  failSend(turn: Outgoing, error: unknown) {
    this.setData({
      outgoing: turn,
      sendError: error instanceof Error && error.message ? error.message : "尚未确认送达",
    });
    this.reveal("send-error", true);
  },
  discardSend() {
    if (this.data.busy || !this.data.sendError) return;
    this.forgetSend();
    this.setData({ outgoing: null, sendError: "" });
  },
  editSend() {
    const { busy, text, attachments, outgoing, thread } = this.data;
    if (busy || text || attachments?.length || !outgoing || outgoing.form || !this.data.sendError)
      return;
    const files = outgoing.assets.map((id: string) =>
      thread?.assets.find((asset: Asset) => asset.id === id),
    );
    if (files.some((file: Asset | undefined) => !file)) return;
    this._editing = outgoing;
    this.discardSend();
    this.input({ detail: { value: outgoing.text } });
    this.setData({ focusInput: true, ...(files.length ? { attachments: files } : {}) });
  },
  retrySend() {
    if (this.data.busy || this.data.switching || !this.data.sendError || !this.data.outgoing)
      return;
    if (this.data.unreadAnchor === "send-error") this.setData({ unreadAnchor: "" });
    return this.dispatchSend(this.data.outgoing, true);
  },
};
