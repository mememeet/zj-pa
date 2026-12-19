import { loadCloud } from "./load-cloud";

export function initialize() {
  if (!__SOULMATE_HTTP_AUTH__) wx.cloud.init({ env: __SOULMATE_ENV__, traceUser: false });
}
export async function invoke(
  data: {
    op: string;
    input: Record<string, unknown>;
    requestId: string;
  },
  onPreview?: (text: string) => void,
) {
  if (__SOULMATE_HTTP_AUTH__) return (await loadCloud()).invoke(data, onPreview);
  return wx.cloud.callFunction({ name: __SOULMATE_FUNCTION__, data });
}
export async function uploadObject(cloudPath: string, file: { path: string; mime: string }) {
  if (__SOULMATE_HTTP_AUTH__) return (await loadCloud()).uploadObject(cloudPath, file);
  throw Error("云端上传授权暂不可用。");
}
export async function uploadBytes(url: string, file: { path: string; mime: string }) {
  const data = wx.getFileSystemManager().readFileSync(file.path);
  await new Promise<void>((resolve, reject) =>
    wx.request({
      url,
      method: "PUT",
      data,
      header: { "Content-Type": file.mime, "x-upsert": "false" },
      success: (res) =>
        res.statusCode >= 200 && res.statusCode < 300
          ? resolve()
          : reject(Error("素材上传未完成，请重试。")),
      fail: () => reject(Error("素材上传中断，请重试。")),
    }),
  );
}
export async function previewAsset(url: string, asset: { mime: string; name: string }) {
  if (asset.mime === "video/mp4") {
    await wx.previewMedia({ sources: [{ url, type: "video" }] });
    return;
  }
  if (asset.mime.startsWith("image/")) {
    await wx.previewImage({ current: url, urls: [url] });
    return;
  }
  const file = await new Promise<WechatMiniprogram.DownloadFileSuccessCallbackResult>(
    (resolve, reject) =>
      wx.downloadFile({
        url,
        success: (res) =>
          res.statusCode === 200 ? resolve(res) : reject(Error("素材暂时无法打开。")),
        fail: () => reject(Error("素材下载失败，请重试。")),
      }),
  );
  if (asset.mime === "text/plain")
    await wx.showModal({
      title: asset.name,
      content: String(wx.getFileSystemManager().readFileSync(file.tempFilePath, "utf8")).slice(
        0,
        4000,
      ),
      showCancel: false,
    });
  else await wx.openDocument({ filePath: file.tempFilePath, showMenu: true });
}
