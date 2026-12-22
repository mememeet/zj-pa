import { call, toast, upload } from "../../lib/api";
import { chooseBrokerDocument } from "../../lib/broker-intake";
import type { Action, Field } from "../../lib/details";
import { feedback } from "../../lib/feedback";
import { districtsForCity, normalizeRegionPicker } from "../../lib/regions";

export const formPickerMethods = {
  async selectDocument(
    this: {
      _action: Action | null;
      _documents: Record<string, string>;
      _choosing?: boolean;
      data: {
        busy?: boolean;
        form: unknown;
        fields: Field[];
        values: Record<string, string>;
        fieldErrors: Record<string, string>;
      };
      setData: (patch: Record<string, unknown>) => void;
      paintFields: () => void;
    },
    e: WechatMiniprogram.BaseEvent,
  ) {
    const key = e.currentTarget.dataset.key;
    const action = this._action;
    const docs = this._documents;
    if (
      this.data.busy ||
      this._choosing ||
      !this.data.fields.some((f: Field) => f.key === key && f.type === "brokerDocument")
    )
      return;
    this._choosing = true;
    try {
      const photo = await chooseBrokerDocument();
      if (
        photo &&
        action === this._action &&
        docs === this._documents &&
        this.data.form &&
        !this.data.busy
      ) {
        docs[key] = photo;
        this.setData({
          values: { ...this.data.values, [key]: "已选择" },
          fieldErrors: { ...this.data.fieldErrors, [key]: "" },
        });
        this.paintFields();
      }
    } catch (error) {
      toast(error);
    } finally {
      this._choosing = false;
    }
  },
  toggleMoreFormFields(this: {
    data: { moreFieldsOpen?: boolean };
    setData: (patch: Record<string, unknown>) => void;
  }) {
    this.setData({ moreFieldsOpen: !this.data.moreFieldsOpen });
  },
  startFormVoice(this: {
    data: { busy?: boolean; formVoiceOpen?: boolean };
    selectComponent: (id: string) => { start?: () => void } | null;
  }) {
    if (this.data.busy || this.data.formVoiceOpen) return;
    this.selectComponent("#form-voice")?.start?.();
  },
  formVoiceListening(this: { setData: (patch: Record<string, unknown>) => void }) {
    this.setData({ formVoiceOpen: true });
  },
  closeFormVoice(this: { setData: (patch: Record<string, unknown>) => void }) {
    this.setData({ formVoiceOpen: false });
  },
  formVoiceResult(
    this: {
      data: {
        form?: { voiceGuide?: { fieldKey: string } } | null;
        values: Record<string, string>;
      };
      setData: (patch: Record<string, unknown>) => void;
      paintFields: () => void;
    },
    e: WechatMiniprogram.CustomEvent<{ text: string; hint?: string }>,
  ) {
    this.setData({ formVoiceOpen: false });
    const text = (e.detail?.text || "").trim();
    const key = this.data.form?.voiceGuide?.fieldKey;
    if (text && key) {
      const prev = (this.data.values[key] || "").trim();
      const next = prev ? `${prev}，${text}` : text;
      this.setData({ values: { ...this.data.values, [key]: next } });
      this.paintFields();
      feedback("已转为文字，可继续补充或直接保存", "success");
    } else if (e.detail?.hint) {
      feedback(e.detail.hint, "info");
    }
  },
  async selectSellerDocument(
    this: {
      properties: { assistantId: string };
      data: {
        busy?: boolean;
        sellerDocUploading?: boolean;
        values: Record<string, string>;
        fieldErrors: Record<string, string>;
        sellerDocNames?: Record<string, string>;
      };
      setData: (patch: Record<string, unknown>) => void;
      paintFields: () => void;
    },
    e: WechatMiniprogram.BaseEvent,
  ) {
    const key = e.currentTarget.dataset.key as string;
    if (this.data.busy || this.data.sellerDocUploading || !this.properties.assistantId) return;
    try {
      const { tempFiles } = await wx.chooseMedia({
        count: 1,
        mediaType: ["image"],
        sourceType: ["camera", "album"],
        sizeType: ["compressed", "original"],
      });
      const file = tempFiles[0];
      if (!file) return;
      if (!file.size || file.size > 10485760) throw Error("请上传 10 MB 以内的产权证照片。");
      const { type } = await wx.getImageInfo({ src: file.tempFilePath });
      const imgType = String(type || "").toLowerCase();
      const mime =
        imgType === "png"
          ? "image/png"
          : ["jpg", "jpeg"].includes(imgType)
            ? "image/jpeg"
            : imgType === "webp"
              ? "image/webp"
              : "";
      if (!mime) throw Error("请选择 JPG、PNG 或 WebP 格式的产权证照片。");
      const ext = mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg";
      const name = `产权证照片.${ext}`;
      this.setData({ sellerDocUploading: true });
      const asset = await upload(this.properties.assistantId, {
        path: file.tempFilePath,
        name,
        size: file.size,
        mime,
      });
      this.setData({
        values: { ...this.data.values, [key]: `asset:${asset.id}` },
        sellerDocNames: { ...(this.data.sellerDocNames || {}), [key]: name },
        fieldErrors: { ...this.data.fieldErrors, [key]: "" },
      });
      this.paintFields();
      feedback("产权证已加密上传（仅核验不公开）", "success");
    } catch (err) {
      if ((err as { errMsg?: string })?.errMsg?.includes("cancel")) return;
      toast(err);
    } finally {
      this.setData({ sellerDocUploading: false });
    }
  },
  pickFormRegion(
    this: {
      data: {
        values: Record<string, string>;
        fields: Field[];
        fieldErrors: Record<string, string>;
      };
      setData: (patch: Record<string, unknown>) => void;
      paintFields: () => void;
    },
    e: WechatMiniprogram.CustomEvent<{ value: string[] }>,
  ) {
    const key = e.currentTarget.dataset.key;
    const { city, area } = normalizeRegionPicker(e.detail.value || []);
    const values: Record<string, string> = { ...this.data.values, [key]: city };
    if (this.data.fields.some((f) => f.key === "area")) values.area = area;
    this.setData({
      values,
      formAreas: districtsForCity(city),
      fieldErrors: { ...this.data.fieldErrors, [key]: "", area: "" },
    });
    this.paintFields();
  },
  pickFormArea(
    this: {
      data: { formAreas: string[] };
      input: (e: { currentTarget: unknown; detail: { value: string } }) => void;
    },
    e: WechatMiniprogram.CustomEvent<{ value: string }>,
  ) {
    const picked = this.data.formAreas[Number(e.detail.value)] || "";
    this.input({
      currentTarget: e.currentTarget,
      detail: { value: picked === "全部区域" ? "" : picked },
    });
  },
  async formWechatPhone(
    this: {
      setData: (patch: Record<string, unknown>) => void;
      input: (e: { currentTarget: unknown; detail: { value: string } }) => void;
    },
    e: WechatMiniprogram.CustomEvent<{ code?: string }>,
  ) {
    const code = e.detail?.code;
    if (!code) {
      feedback("当前环境暂不支持微信一键获取手机号，请手动输入 11 位手机号。", "info");
      return;
    }
    this.setData({ phoneLoading: true });
    try {
      const res = await call<{ phone: string }>("wechatPhone", { code });
      if (res?.phone) {
        this.input({ currentTarget: e.currentTarget, detail: { value: res.phone } });
        feedback("已填入微信手机号", "success");
      }
    } catch (err) {
      toast(err);
    } finally {
      this.setData({ phoneLoading: false });
    }
  },
  filterRegion(
    this: {
      data: { filter: Record<string, string> };
      setData: (patch: Record<string, unknown>) => void;
    },
    e: WechatMiniprogram.CustomEvent<{ value: string[] }>,
  ) {
    const { city, area } = normalizeRegionPicker(e.detail.value || []);
    this.setData({
      filter: { ...this.data.filter, city, district: area, overrideLocation: "1" },
      filterAreas: districtsForCity(city),
      filterError: "",
    });
  },
  filterAreaPick(
    this: {
      data: { filter: Record<string, string>; filterAreas: string[] };
      setData: (patch: Record<string, unknown>) => void;
    },
    e: WechatMiniprogram.CustomEvent<{ value: string }>,
  ) {
    const picked = this.data.filterAreas[Number(e.detail.value)] || "";
    this.setData({
      filter: {
        ...this.data.filter,
        district: picked === "全部区域" ? "" : picked,
        overrideLocation: "1",
      },
      filterError: "",
    });
  },
};
