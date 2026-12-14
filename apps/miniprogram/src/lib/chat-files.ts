export type UploadFile = { path: string; name: string; size: number; mime: string };
export async function pickFiles(
  source: "album" | "wechat" | "camera",
  count: number,
  video: boolean,
): Promise<UploadFile[]> {
  if (source !== "wechat") {
    const result = await wx.chooseMedia({
      count: count,
      mediaType: video ? ["image", "video"] : ["image"],
      maxDuration: 30,
      sourceType: [source],
    });
    return result.tempFiles.map((f, i) =>
      f.fileType === "video"
        ? {
            path: f.tempFilePath,
            name: "看房视频" + (i + 1) + ".mp4",
            size: f.size,
            mime: "video/mp4",
          }
        : {
            path: f.tempFilePath,
            name: `图片${i + 1}${/\.png$/i.test(f.tempFilePath) ? ".png" : ".jpg"}`,
            size: f.size,
            mime: /\.png$/i.test(f.tempFilePath) ? "image/png" : "image/jpeg",
          },
    );
  } else {
    const result = await wx.chooseMessageFile({
      count: count,
      type: "file",
      extension: ["pdf", "txt", "jpg", "jpeg", "png", "webp"],
    });
    return result.tempFiles.map((f) => ({
      path: f.path,
      name: f.name,
      size: f.size,
      mime: /\.pdf$/i.test(f.name)
        ? "application/pdf"
        : /\.txt$/i.test(f.name)
          ? "text/plain"
          : /\.png$/i.test(f.name)
            ? "image/png"
            : /\.webp$/i.test(f.name)
              ? "image/webp"
              : "image/jpeg",
    }));
  }
}
