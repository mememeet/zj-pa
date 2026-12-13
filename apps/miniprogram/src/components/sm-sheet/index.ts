import { motion, shouldDismiss } from "../../lib/motion";

Component({
  options: { multipleSlots: true, styleIsolation: "apply-shared" },
  properties: {
    open: { type: Boolean, value: false },
    busy: { type: Boolean, value: false },
    canBack: { type: Boolean, value: false },
    share: { type: Boolean, value: false },
    title: { type: String, value: "详情" },
  },
  data: { mounted: false, offset: 0, maskOpacity: 1, dragging: false, duration: 0 },
  observers: {
    open(value: boolean) {
      if (value) this.present();
      else if (this.data.mounted) this.hide(false);
    },
  },
  lifetimes: {
    detached() {
      clearTimeout(this._timer);
      this._detached = true;
    },
  },
  methods: {
    present() {
      clearTimeout(this._timer);
      this._closing = false;
      this._height = wx.getSystemInfoSync().windowHeight;
      const enter = () => {
        if (!this.properties.open || this._closing || this._detached) return;
        this.setData({ duration: motion.panel, offset: 0, maskOpacity: 1, dragging: false });
        this._timer = setTimeout(() => this.triggerEvent("opened"), motion.panel);
      };
      if (this.data.mounted) enter();
      else
        this.setData({ mounted: true, offset: this._height, maskOpacity: 0, duration: 0 }, enter);
    },
    hide(notify = true) {
      if ((this.properties.busy && notify) || this._closing) return;
      this._closing = true;
      this._touch = null;
      clearTimeout(this._timer);
      this.setData({
        dragging: false,
        duration: motion.exit,
        offset: this._height,
        maskOpacity: 0,
      });
      this._timer = setTimeout(() => {
        this.setData({ mounted: false });
        if (notify) this.triggerEvent("close");
      }, motion.exit);
    },
    close() {
      this.hide(true);
    },
    back() {
      if (!this.properties.busy) this.triggerEvent("back");
    },
    share() {
      if (!this.properties.busy) this.triggerEvent("share");
    },
    start(e: WechatMiniprogram.TouchEvent) {
      if (this._closing || this.properties.busy || !e.touches.length) return;
      const y = e.touches[0].clientY;
      this._touch = { start: y, last: y, time: Date.now(), velocity: 0 };
    },
    move(e: WechatMiniprogram.TouchEvent) {
      const t = this._touch;
      if (!t || !e.touches.length) return;
      const y = e.touches[0].clientY,
        offset = Math.max(0, y - t.start);
      if (!this.data.dragging && offset < 5) return;
      const now = Date.now();
      t.velocity = (y - t.last) / Math.max(1, now - t.time);
      t.time = now;
      t.last = y;
      this.setData({
        dragging: true,
        duration: 0,
        offset,
        maskOpacity: Math.max(0, 1 - offset / this._height),
      });
    },
    end() {
      const t = this._touch;
      if (!t) return;
      this._touch = null;
      if (!this.data.dragging) return;
      if (
        !this.properties.busy &&
        shouldDismiss(this.data.offset, Date.now() - t.time > 100 ? 0 : t.velocity)
      )
        this.hide();
      else this.cancel();
    },
    cancel() {
      this._touch = null;
      if (!this._closing)
        this.setData({ dragging: false, duration: motion.exit, offset: 0, maskOpacity: 1 });
    },
    stop() {},
  },
});
