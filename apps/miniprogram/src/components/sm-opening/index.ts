Component({
  properties: { appearance: { type: String, value: "system" } },
  data: { stage: "" },
  lifetimes: {
    ready() {
      // The landing point follows the page's restored map position and scale.
      this._timer = setTimeout(() => this.finish(), 6000);
      wx.createSelectorQuery()
        .select(".map-mascot")
        .boundingClientRect((rect) => {
          if (!this._timer) return;
          if (!rect?.width) return this.finish();
          const { windowWidth, windowHeight } = wx.getSystemInfoSync();
          const scale = Math.min(windowWidth / 390, windowHeight / 844, 1.15);
          // The large face is 144px wide, centred 91px above the stage midpoint.
          const x = (rect.left + rect.width / 2 - windowWidth / 2) / scale;
          const y = (rect.top + rect.height / 2 - windowHeight / 2) / scale + 91;
          const size = rect.width / (144 * scale);
          this.setData({
            stage: `transform:translate(-50%,-50%) scale(${scale});--land-x:${x}px;--land-y:${y}px;--land-scale:${size};`,
          });
        })
        .exec();
    },
    detached() {
      this.stop();
    },
  },
  pageLifetimes: {
    resize() {
      this.finish();
    },
  },
  methods: {
    finish() {
      if (!this._timer) return;
      this.stop();
      this.triggerEvent("finish");
    },
    stop() {
      clearTimeout(this._timer);
      this._timer = 0;
    },
    hold() {},
  },
});
