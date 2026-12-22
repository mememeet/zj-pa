import type { ChatPage } from "./index";

export const charterActions = {
  confirmCharter(this: ChatPage & { _resolveCharter?: (ok: boolean) => void }) {
    if (!this._alive) return Promise.resolve(false);
    this.setData({ charterMode: "confirm", charterAccepted: false, focusInput: false });
    return new Promise<boolean>((resolve) => {
      this._resolveCharter = resolve;
    });
  },
  agreeCharter(this: ChatPage & { _resolveCharter?: (ok: boolean) => void }) {
    const resolve = this._resolveCharter;
    this._resolveCharter = undefined;
    this.setData({ charterMode: "", charterAccepted: true });
    resolve?.(true);
  },
  closeCharter(this: ChatPage & { _resolveCharter?: (ok: boolean) => void }) {
    const resolve = this._resolveCharter;
    this._resolveCharter = undefined;
    if (this.data.charterMode) this.setData({ charterMode: "" });
    resolve?.(false);
  },
};
