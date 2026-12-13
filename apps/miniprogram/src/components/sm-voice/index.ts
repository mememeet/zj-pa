import { recognition } from "../../lib/voice";

Component({
  options: { styleIsolation: "apply-shared" },
  properties: { open: { type: Boolean, value: false } },
  data: { text: "", preview: "", finishing: false },
  observers: {
    open(value: boolean) {
      if (!value) this.stop();
    },
  },
  lifetimes: {
    detached() {
      this.stop();
    },
  },
  methods: {
    start() {
      if (this._session) return;
      const manager = recognition();
      if (!manager) {
        this.triggerEvent("result", { text: "", hint: "语音未接通，可用键盘听写", keyboard: true });
        return;
      }
      const session = { manager };
      this._session = session;
      this.setData({ text: "", preview: "", finishing: false });
      const complete = (text: string, hint = "") => {
        if (this._session !== session) return;
        this.stop(false);
        this.triggerEvent("result", { text: text.trim(), hint });
      };
      manager.onRecognize = (r) => {
        if (this._session === session && r.result)
          this.setData({
            text: r.result,
            preview: r.result.length > 11 ? `…${r.result.slice(-10)}` : r.result,
          });
      };
      manager.onStop = (r) => {
        const text = r.result?.trim() || this.data.text.trim();
        complete(text, text ? "" : "没听清，点麦克风再试");
      };
      manager.onProcessing = () => {
        if (this._session === session) this.processing();
      };
      manager.onError = (hint) =>
        complete(this.data.text, typeof hint === "string" ? hint : "语音中断，请检查麦克风权限");
      this.triggerEvent("listening");
      try {
        manager.start({ duration: 30000, lang: "zh_CN" });
        if (this._session === session) this._timer = setTimeout(() => this.finish(), 31000);
      } catch {
        manager.onError();
      }
    },
    finish() {
      const session = this._session;
      if (!session || this.data.finishing) return;
      this.processing();
      try {
        session.manager.stop();
      } catch {
        session.manager.onError();
      }
    },
    processing() {
      const session = this._session;
      if (!session) return;
      this.setData({ finishing: true });
      clearTimeout(this._timer);
      this._timer = setTimeout(
        () => {
          if (this._session !== session) return;
          this.stop();
          this.triggerEvent("result", { text: this.data.text, hint: "识别超时，请重试" });
        },
        session.manager.cancel ? 19000 : 5000,
      );
    },
    stop(cancel = true) {
      const session = this._session;
      if (!session) return;
      this._session = undefined;
      clearTimeout(this._timer);
      const m = session.manager;
      m.onRecognize = m.onStop = m.onError = () => {};
      if (cancel && m.cancel) {
        m.cancel();
        return;
      }
      if (cancel && !this.data.finishing) {
        try {
          m.stop();
        } catch {
          /* The recorder may have stopped on app hide. */
        }
      }
    },
    close() {
      this.stop();
      this.triggerEvent("close");
    },
    block() {},
  },
});
