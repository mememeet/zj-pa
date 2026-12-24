import type { Asset } from "../../lib/api";
import { bootstrap, call, openAsset, toast, upload } from "../../lib/api";
import type { UploadFile } from "../../lib/chat-files";
import { pickFiles } from "../../lib/chat-files";
import { allowed, available } from "../../lib/connectors";
import { feedback } from "../../lib/feedback";
import type { ChatPage } from "./index";

export const messageActions = {
  proposal(this: ChatPage, e: WechatMiniprogram.BaseEvent) {
    if (this.data.busy) return;
    const proposal = this.data.proposals.find(
      (p: { id: string; status: string }) =>
        p.id === e.currentTarget.dataset.id && p.status === "pending",
    );
    if (proposal)
      this.setData({
        selectedProposal: proposal,
        proposalConsent: false,
        proposalError: "",
      });
  },
  proposalConsent(this: ChatPage, e: WechatMiniprogram.CustomEvent<{ value: string[] }>) {
    this.setData({ proposalConsent: e.detail.value.includes("yes") });
  },
  closeProposal(this: ChatPage) {
    if (!this.data.busy)
      this.setData({
        selectedProposal: null,
        proposalConsent: false,
        proposalError: "",
      });
  },
  async decideProposal(this: ChatPage, e: WechatMiniprogram.BaseEvent) {
    if (this.data.busy || !this.data.selectedProposal) return;
    const accept =
      e.currentTarget.dataset.accept === true || e.currentTarget.dataset.accept === "true";
    if (accept && !this.data.proposalConsent) {
      this.setData({ proposalError: "请先核对并确认本次操作。" });
      return;
    }
    this.setData({ busy: true, operation: "proposal", proposalError: "" });
    try {
      await call(accept ? "approveProposal" : "rejectProposal", {
        assistantId: this.data.id,
        id: this.data.selectedProposal.id,
        agreed: accept,
      });
      await bootstrap();
      const thread = await call("state", { assistantId: this.data.id });
      if (!this._alive) return;
      this.update(thread);
      this.setData({ selectedProposal: null, proposalConsent: false });
      feedback(accept ? "操作成功" : "已取消这条建议", "success");
    } catch (e) {
      if (this._alive)
        this.setData({
          proposalError: e instanceof Error ? e.message : "暂时无法完成，请重试。",
        });
    } finally {
      if (this._alive) this.setData({ busy: false, operation: "" });
    }
  },
  async runAction(this: ChatPage, e: WechatMiniprogram.BaseEvent) {
    if (this.data.busy) return;
    this.setData({ busy: true, operation: "run" });
    try {
      const thread = await call(e.currentTarget.dataset.action, {
        assistantId: this.data.id,
        ...(e.currentTarget.dataset.action === "retryJob"
          ? { jobId: e.currentTarget.dataset.id }
          : { runId: e.currentTarget.dataset.id }),
      });
      if (this._alive) this.update(thread);
    } catch (e) {
      toast(e);
    } finally {
      if (this._alive) this.setData({ busy: false, operation: "" });
    }
  },
  async sellerPhotos(this: ChatPage) {
    if (
      this.data.busy ||
      this.data.thread?.assistant.role !== "seller" ||
      this.data.sheet !== "seller"
    )
      return;
    this.close();
    await this.attach(true);
  },
  async attach(this: ChatPage, photosOnly?: boolean | WechatMiniprogram.BaseEvent) {
    const target = this.data.id;
    if (this.data.busy) return;
    if (this.data.attachments.length >= 8) return toast(Error("每条消息最多添加8份素材。"));
    let files: UploadFile[];
    try {
      const choices = [];
      if (available("chooseMedia")) {
        if (allowed("album", target)) choices.push({ name: "相册", source: "album" as const });
        choices.push({
          name:
            this.data.thread?.assistant.role === "seller" && photosOnly !== true
              ? "拍照或录像"
              : "拍照",
          source: "camera" as const,
        });
      }
      if (photosOnly !== true && available("chooseMessageFile") && allowed("wechat", target))
        choices.push({ name: "微信文件", source: "wechat" as const });
      if (!choices.length) return toast(Error("当前没有可用的素材来源，请检查连接器设置。"));
      const choice = await wx.showActionSheet({
        itemList: choices.map((c) => c.name),
      });
      const source = choices[choice.tapIndex]?.source;
      if (!source || !this._alive || target !== this.data.id) return;
      files = await pickFiles(
        source,
        Math.min(8 - this.data.attachments.length, 3),
        this.data.thread?.assistant.role === "seller" && photosOnly !== true,
      );
    } catch (e) {
      if (!String((e as { errMsg?: string })?.errMsg || "").includes("cancel"))
        toast(Error("暂时无法选择素材，请检查授权后重试。"));
      return;
    }
    if (!this._alive || target !== this.data.id || !files.length) return;
    this._uploadFiles = files;
    await this.uploadFiles();
  },
  cancelUpload(this: ChatPage) {
    this._uploadFiles = [];
    this.setData({ uploadError: "" });
  },
  async uploadFiles(this: ChatPage) {
    if (this.data.busy) return;
    this.setData({ busy: true, operation: "upload", uploadError: "" });
    const files = this._uploadFiles || [];
    try {
      while (files.length) {
        const file = files[0];
        if (file.size > 10485760) throw Error("单份素材需要在10MB以内。");
        this.setData({
          uploadingName: file.name,
          uploadCount: `${this.data.attachments.length + 1} / ${this.data.attachments.length + files.length}`,
        });
        const asset = await upload(this.data.id, file);
        files.shift();
        if (!this._alive) return;
        const previewUrl = file.mime.startsWith("image/") ? file.path : "";
        this.setData({
          attachments: [
            ...this.data.attachments,
            { ...asset, ...(previewUrl ? { previewUrl } : {}) },
          ],
        });
      }
      if (this._alive) this.update(await call("state", { assistantId: this.data.id }));
    } catch (e) {
      if (this._alive)
        this.setData({
          uploadError: e instanceof Error ? e.message : "素材上传中断，请重试。",
        });
    } finally {
      if (this._alive) this.setData({ busy: false, operation: "", uploadingName: "" });
    }
  },
  removeAttachment(this: ChatPage, e: WechatMiniprogram.BaseEvent) {
    this.setData({
      attachments: this.data.attachments.filter((a: Asset) => a.id !== e.currentTarget.dataset.id),
    });
  },
  async asset(this: ChatPage, e: WechatMiniprogram.BaseEvent) {
    const asset = this.data.thread?.assets.find((a: Asset) => a.id === e.currentTarget.dataset.id);
    if (!asset || this.data.openingAsset) return;
    this.setData({ openingAsset: asset.id });
    try {
      await openAsset(this.data.id, asset);
    } catch (e) {
      toast(e);
    } finally {
      if (this._alive) this.setData({ openingAsset: "" });
    }
  },
};
