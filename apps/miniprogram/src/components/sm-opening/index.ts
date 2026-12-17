const SEEN = "soulmate:opening";
const STEPS: Array<[string, number]> = [
  ["logo", 2600],
  ["disperse", 600],
  ["greet", 4000],
  ["leave", 500],
];
const state = {
  shown: !wx.getStorageSync(SEEN),
  phase: "logo",
};

function remember() {
  state.shown = false;
  state.phase = "";
  wx.setStorageSync(SEEN, true);
}

Component({
  data: state,
  lifetimes: {
    attached() {
      this.play();
    },
    detached() {
      this.stop();
    },
  },
  methods: {
    play() {
      if (this._timer || this._playing) return;
      if (wx.getStorageSync(SEEN)) {
        state.shown = false;
        state.phase = "";
        if (this.data.shown) this.setData({ shown: false, phase: "" });
        return;
      }
      this._playing = true;
      this._index = 0;
      if (!this.data.shown || this.data.phase !== "logo")
        this.setData({ shown: true, phase: "logo" });
      this.arm();
    },
    arm() {
      const step = STEPS[this._index];
      this._timer = setTimeout(() => {
        this._timer = 0;
        if (!this._playing) return;
        this._index += 1;
        if (this._index >= STEPS.length) {
          this.finish();
          return;
        }
        this.setData({ phase: STEPS[this._index][0] });
        this.arm();
      }, step[1]);
    },
    finish() {
      this._playing = false;
      remember();
      this.setData({ shown: false, phase: "" });
    },
    stop() {
      if (this._timer) clearTimeout(this._timer);
      this._timer = 0;
      if (!this._playing) return;
      this._playing = false;
      remember();
    },
    hold() {},
  },
});
