import { appearance } from "./lib/api";
import { requestOpening } from "./lib/opening";
import { initialize } from "./lib/transport";

App({
  onLaunch() {
    initialize();
    appearance();
    wx.onThemeChange(() => appearance());
  },
  onShow() {
    requestOpening();
  },
});
