import { appearance, toast } from "../../lib/api";
import { pageBootstrap } from "../../lib/opening";

Page({
  data: { kind: "", appearance: "system" },
  async onLoad() {
    try {
      const session = await pageBootstrap();
      if (!session.brokerReviewer) throw Error("当前账号没有审核权限。");
      this.setData({
        appearance: appearance(session.preferences.appearance),
        kind: "brokerReviews",
      });
    } catch (error) {
      toast(error);
      this.close();
    }
  },
  close() {
    if (getCurrentPages().length > 1) wx.navigateBack();
    else wx.reLaunch({ url: "/pages/home/index" });
  },
});
