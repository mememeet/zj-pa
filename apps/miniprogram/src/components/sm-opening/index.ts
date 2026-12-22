import { takeOpening } from "../../lib/opening";

Component({
  properties: {
    appearance: { type: String, value: "system" },
    waiting: { type: Boolean, value: false, observer: "resume" },
  },
  data: { visible: false, stage: "", landing: false, leaving: false, stalled: false },
  lifetimes: {
    ready() {
      this._ready = true;
      this.play();
    },
    detached() {
      this.stop();
    },
  },
  pageLifetimes: {
    show() {
      if (this._ready) this.play();
    },
    hide() {
      this.finish();
    },
    resize() {
      if (this.data.visible) this.measure();
    },
  },
  methods: {
    play() {
      if (!takeOpening()) return;
      this.setData({ visible: true, leaving: false, stalled: false });
      this.triggerEvent("visibility", { visible: true });
      // Keep the greeting covered if animationend is lost or the network is slow.
      this._timer = setTimeout(() => this.greeted(), 4500);
      this.measure();
    },
    measure() {
      const query = wx.createSelectorQuery();
      this._query = query;
      query
        .select(".map-mascot")
        .boundingClientRect((rect) => {
          if (this._query !== query) return;
          const { windowWidth, windowHeight } = wx.getSystemInfoSync();
          const scale = Math.min(windowWidth / 390, windowHeight / 844, 1.15);
          const transform = `transform:translate(-50%,-50%) scale(${scale});`;
          // A resumed conversation has no map. Fade back to the same page in place.
          if (!rect?.width) {
            this.setData({ stage: transform, landing: false });
            return;
          }
          // The large face is 144px wide, centred 91px above the stage midpoint.
          const x = (rect.left + rect.width / 2 - windowWidth / 2) / scale;
          const y = (rect.top + rect.height / 2 - windowHeight / 2) / scale + 91;
          const size = rect.width / (144 * scale);
          this.setData({
            stage: `${transform}--land-x:${x}px;--land-y:${y}px;--land-scale:${size};`,
            landing: true,
          });
        })
        .exec();
    },
    greeted() {
      if (!this.data.visible || this._greeted) return;
      clearTimeout(this._timer);
      this._greeted = true;
      if (this.data.waiting) this.waitForPage();
      else this.resume();
    },
    waitForPage() {
      this._timer = setTimeout(() => this.setData({ stalled: true }), 8000);
    },
    retry() {
      if (!this.data.stalled) return;
      this.setData({ stalled: false });
      this.waitForPage();
      this.triggerEvent("retry");
    },
    resume() {
      if (!this._greeted || this.data.waiting || this.data.leaving) return;
      clearTimeout(this._timer);
      this.setData({ leaving: true, stalled: false });
      this._timer = setTimeout(() => this.finish(), 1600);
    },
    finish() {
      if (!this.data.visible) return;
      this.stop();
      this.setData({ visible: false, stage: "" });
      this.triggerEvent("visibility", { visible: false });
    },
    stop() {
      clearTimeout(this._timer);
      this._query = undefined;
      this._greeted = false;
    },
    hold() {},
  },
});
