import { currentTheme, themeObserver } from "../../lib/theme";

Component({
  properties: {
    name: { type: String, value: "chevron-right" },
    tone: { type: String, value: "ink" },
    palette: { type: String, value: "" },
    size: { type: Number, value: 18 },
    spin: { type: Boolean, value: false },
  },
  data: { theme: "light" },
  lifetimes: {
    attached() {
      this.setData({ theme: currentTheme() });
      this._off = themeObserver((theme) => this.setData({ theme }));
    },
    detached() {
      this._off?.();
    },
  },
});
