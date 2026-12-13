import { appearance, bootstrap } from "./lib/api";
import { initialize } from "./lib/transport";

App({
  onLaunch() {
    initialize();
    appearance();
    wx.onThemeChange(() => appearance());
  },
  onShow() {
    if (wx.getStorageSync("soulmate:entered")) void bootstrap().catch(() => undefined);
  },
});
