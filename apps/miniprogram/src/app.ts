import { appearance } from "./lib/api";
import { handleEidAppShow } from "./lib/eid-kyc";
import { requestOpening } from "./lib/opening";
import { initialize } from "./lib/transport";

App({
  onLaunch() {
    initialize();
    appearance();
    wx.onThemeChange(() => appearance());
    requestOpening();
  },
  onShow(options) {
    handleEidAppShow(options);
  },
});
