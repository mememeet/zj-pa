export type UploadFile = { path: string; name: string; size: number; mime: string };

function actualByteSize(path: string, fallback: number): number {
  try {
    const fs = wx.getFileSystemManager?.();
    if (fs && typeof fs.statSync === "function") {
      const stat = fs.statSync(path) as { size?: number } | undefined;
      if (stat && typeof stat.size === "number" && Number.isInteger(stat.size) && stat.size > 0)
        return stat.size;
    }
    if (fs && typeof fs.readFileSync === "function") {
      const data = fs.readFileSync(path);
      if (data instanceof ArrayBuffer && data.byteLength > 0) return data.byteLength;
    }
  } catch {
    /* Fall back to picker-reported size. */
  }
  return Math.max(1, Math.round(Number(fallback) || 0));
}

async function detectImageMime(path: string): Promise<{ mime: string; ext: string }> {
  if (typeof wx.getImageInfo === "function") {
    try {
      const info = await wx.getImageInfo({ src: path });
      const t = String(info?.type || "").toLowerCase();
      if (t === "png") return { mime: "image/png", ext: ".png" };
      if (t === "webp") return { mime: "image/webp", ext: ".webp" };
      if (t === "jpg" || t === "jpeg") return { mime: "image/jpeg", ext: ".jpg" };
    } catch {
      /* Fall back to path extension. */
    }
  }
  if (/\.png$/i.test(path)) return { mime: "image/png", ext: ".png" };
  if (/\.webp$/i.test(path)) return { mime: "image/webp", ext: ".webp" };
  return { mime: "image/jpeg", ext: ".jpg" };
}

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
    return Promise.all(
      result.tempFiles.map(async (f, i) => {
        const size = actualByteSize(f.tempFilePath, f.size);
        if (f.fileType === "video") {
          return {
            path: f.tempFilePath,
            name: "看房视频" + (i + 1) + ".mp4",
            size,
            mime: "video/mp4",
          };
        }
        const { mime, ext } = await detectImageMime(f.tempFilePath);
        return {
          path: f.tempFilePath,
          name: `图片${i + 1}${ext}`,
          size,
          mime,
        };
      }),
    );
  } else {
    const result = await wx.chooseMessageFile({
      count: count,
      type: "file",
      extension: ["pdf", "txt", "jpg", "jpeg", "png", "webp"],
    });
    return Promise.all(
      result.tempFiles.map(async (f) => {
        const size = actualByteSize(f.path, f.size);
        let mime: string;
        if (/\.pdf$/i.test(f.name)) mime = "application/pdf";
        else if (/\.txt$/i.test(f.name)) mime = "text/plain";
        else mime = (await detectImageMime(f.path)).mime;
        return {
          path: f.path,
          name: f.name,
          size,
          mime,
        };
      }),
    );
  }
}
