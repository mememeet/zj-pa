import { toast } from "../../lib/api";
import { shareDocument } from "../../lib/buyer-details";
import type { Details, Row } from "../../lib/details";
import { renderAndShareCard } from "./share-card";
import { openOrSharePdf } from "./share-pdf";

export function galleryTabs(gallery: Row[]) {
  const groups = [...new Set(gallery.map((x) => x.group || "参考图"))];
  const priority = ["户型图", "区位与周边", "楼栋分布", "样板间"];
  return [
    "全部",
    ...priority.filter((x) => groups.includes(x)),
    ...groups.filter((x) => !priority.includes(x)),
  ];
}

export const propertyMediaMethods = {
  share() {
    if (this.data.form || this.data.busy) return;
    const shareDoc = shareDocument(this._view);
    if (!shareDoc) return;
    this._positions[this.pageKey()] = this._scroll;
    this.setData({
      transition: "slide-in",
      sharing: true,
      shareText: shareDoc.text,
      shareDoc,
      pdfBusy: false,
      copied: false,
      scrollTop: 0,
    });
  },
  async runPdf(mode: "share" | "preview") {
    if (!this.data.sharing || this.data.pdfBusy || !this.data.shareDoc) return;
    this.setData({ pdfBusy: true });
    try {
      await openOrSharePdf(this.data.shareDoc, mode);
    } catch (e) {
      toast(e);
    } finally {
      this.setData({ pdfBusy: false });
    }
  },
  sharePdf() {
    void this.runPdf("share");
  },
  previewPdf() {
    void this.runPdf("preview");
  },
  async shareCard() {
    if (!this.data.sharing || this.data.pdfBusy || !this.data.shareDoc) return;
    this.setData({ pdfBusy: true });
    try {
      await renderAndShareCard(this, this.data.shareDoc);
      this.setData({ copied: true });
    } catch (e) {
      toast(e);
    } finally {
      this.setData({ pdfBusy: false });
    }
  },
  sellerPhotos() {
    if (!this.data.busy && this._view.kind === "seller") this.triggerEvent("sellerphotos");
  },
  checklist(e: WechatMiniprogram.BaseEvent) {
    const key = e.currentTarget.dataset.key;
    this.setData({
      expandedChecklist: this.data.expandedChecklist === key ? "" : key,
    });
  },
  async selectedMap() {
    if (this.data.busy || this._navigating || !this._view.selection.size) return;
    this._mapFocus = -1;
    await this._view.navigate("propertyMap");
  },
  async mapDetail(e: WechatMiniprogram.CustomEvent<{ index: number }>) {
    if (this._navigating || this._view.kind !== "propertyMap") return;
    const item = (this._view as Details).compared()[e.detail.index];
    if (!item) return;
    this._mapFocus = e.detail.index;
    await this._view.navigate("listing", item.key);
  },
  toggleAlbum() {
    this.setData({ albumOpen: !this.data.albumOpen, photoGroup: "全部" });
  },
  async openAlbum(e: WechatMiniprogram.BaseEvent) {
    if (this.data.busy || this._navigating) return;
    const row = (this._view as Details).rows.find((r) => r.key === e.currentTarget.dataset.key);
    if (row?.kind === "property" && row.propertyKey)
      await this._view.navigate("album", row.propertyKey);
  },
  failedCover(e: WechatMiniprogram.BaseEvent) {
    const key = e.currentTarget.dataset.key;
    if (this._view.kind === "compare") {
      this.setData({
        compareTitles: this.data.compareTitles.map((x: { key: string; image?: string }) =>
          x.key === key && x.image === e.currentTarget.dataset.url ? { ...x, image: "" } : x,
        ),
      });
      return;
    }
    const row = (this._view as Details).rows.find((r) => r.key === key);
    if (row && row.image === e.currentTarget.dataset.url) {
      row.image = undefined;
      this.setData({
        rows: this.data.rows.map((x: Row) => (x.key === key ? { ...x, image: "" } : x)),
      });
    }
  },
  chooseGroup(e: WechatMiniprogram.BaseEvent) {
    this.setData({ photoGroup: e.currentTarget.dataset.group });
  },
  failedImage(e: WechatMiniprogram.BaseEvent) {
    const gallery = this.data.gallery.flatMap((x: Row) =>
      x.image !== e.currentTarget.dataset.url
        ? [x]
        : x.original && x.original !== x.image
          ? [{ ...x, image: x.original, original: undefined }]
          : [],
    );
    const photoTabs = galleryTabs(gallery);
    this.setData({
      gallery,
      photoTabs,
      photoGroup: photoTabs.includes(this.data.photoGroup) ? this.data.photoGroup : "全部",
    });
  },
  preview(e: WechatMiniprogram.BaseEvent) {
    wx.previewImage({
      current:
        this.data.gallery.find((x: Row) => x.image === e.currentTarget.dataset.url)?.original ||
        e.currentTarget.dataset.url,
      fail: () => toast(Error("原图暂时无法打开，请稍后再试。")),
      urls: this.data.gallery
        .filter((x: Row) => this.data.photoGroup === "全部" || x.group === this.data.photoGroup)
        .map((x: Row) => x.original || x.image!),
    });
  },
};
