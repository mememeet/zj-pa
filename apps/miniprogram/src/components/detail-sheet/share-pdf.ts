import { call } from "../../lib/api";
import type { ShareDocument } from "../../lib/buyer-details";

export async function generateLocalPdf(shareDoc: ShareDocument) {
  const result = await call<{ pdfBase64: string; fileName: string }>("propertyPdf", {
    document: shareDoc,
  });
  if (!result?.pdfBase64) throw Error("暂时无法生成 PDF，请稍后重试。");
  const safeName = (result.fileName || "安家房源详情.pdf").replace(/[\\/:*?"<>|]/g, "_");
  const filePath = `${wx.env.USER_DATA_PATH}/${Date.now()}-${safeName}`;
  wx.getFileSystemManager().writeFileSync(filePath, result.pdfBase64, "base64");
  return { filePath, fileName: safeName };
}

export async function openOrSharePdf(shareDoc: ShareDocument, mode: "share" | "preview") {
  const file = await generateLocalPdf(shareDoc);
  if (mode === "preview") {
    await wx.openDocument({ filePath: file.filePath, fileType: "pdf", showMenu: true });
    return;
  }
  try {
    await wx.shareFileMessage({ filePath: file.filePath, fileName: file.fileName });
  } catch (err) {
    const msg = String((err as { errMsg?: string })?.errMsg || "");
    if (msg.includes("cancel")) return;
    await wx.openDocument({ filePath: file.filePath, fileType: "pdf", showMenu: true });
  }
}
