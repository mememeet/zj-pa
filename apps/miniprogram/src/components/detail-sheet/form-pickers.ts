import { call, toast } from "../../lib/api";
import type { Field } from "../../lib/details";
import { feedback } from "../../lib/feedback";
import { districtsForCity, normalizeRegionPicker } from "../../lib/regions";

export const formPickerMethods = {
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
