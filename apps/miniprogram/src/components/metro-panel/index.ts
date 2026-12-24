import { call, toast } from "../../lib/api";
import type { MetroItem, Plan } from "../../lib/metro";
import { routeView } from "../../lib/metro";

Component({
  options: { styleIsolation: "apply-shared" },
  properties: {
    overview: { type: Boolean, value: false },
    initialIndex: { type: Number, value: -1 },
    assistantId: { type: String, value: "" },
    items: { type: Array, value: [] },
    destination: { type: String, value: "" },
  },
  data: {
    expanded: false,
    dirty: false,
    query: "",
    error: "",
    notice: "",
    loading: false,
    pins: [],
    rows: [],
    legs: [],
    selected: -1,
    selectedOrd: 1,
    lines: [],
    source: "",
    end: "",
    origin: "",
  },
  observers: {
    "items,destination,overview,initialIndex": function (
      items: MetroItem[],
      destination: string,
      overview: boolean,
    ) {
      this._version = (this._version || 0) + 1;
      this._plan = null;
      const expanded = overview || items.length === 1 || !!destination;
      this.setData({
        expanded,
        source: "",
        legs: [],
        lines: [],
        selected: -1,
        selectedOrd: 1,
        dirty: false,
        query: destination,
        error: "",
        notice: "",
        origin: "",
        end: "",
        pins: [],
        rows: [],
        loading: false,
      });
      if (expanded && items.length) void this.load(destination);
    },
  },
  lifetimes: {
    detached() {
      this._version++;
    },
  },
  methods: {
    toggle() {
      this.setData({ expanded: !this.data.expanded });
      if (this.data.expanded && !this._plan) void this.load(this.data.query);
    },
    input(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
      this._version++;
      this._plan = null;
      this.setData({
        [e.currentTarget.dataset.key]: e.detail.value,
        loading: false,
        error: "",
        notice: "",
        end: "",
        pins: [],
        rows: [],
        source: "",
        legs: [],
        lines: [],
        dirty: true,
      });
    },
    submit() {
      void this.load(this.data.query.trim());
    },
    async load(destination: string) {
      const items = this.properties.items as MetroItem[];
      const city = items[0]?.city;
      const version = ++this._version;
      const origin = this.data.origin.trim();
      const stations = items.map(
        (item) => origin || (item.city === city ? item.station || "" : ""),
      );
      this.setData({ loading: true, error: "", notice: "", dirty: false });
      const fallback = { rows: items.map((_, index) => ({ index })), source: "", imported: "" };
      const { overview, initialIndex } = this.properties;
      if (overview && items.every((item, i) => item.marker || !stations[i])) {
        this._plan = fallback;
        this.setData({ ...routeView(items, fallback, initialIndex, true), loading: false });
        return;
      }
      try {
        const plan = await call<Plan>("metroRoutes", {
          city,
          stations,
          destination,
          assistantId: this.properties.assistantId,
        });
        if (version !== this._version) return;
        this._plan = plan;
        const error =
          destination && !plan.end
            ? plan.ambiguous
              ? "请只填一个目的站。"
              : "未匹配到目的站，请填写完整地铁站名。"
            : "";
        this.setData({
          ...routeView(items, plan, initialIndex, overview),
          error,
          notice: "",
          source: `${plan.source} · ${plan.imported} 导入`,
          end: plan.end?.name || "",
        });
      } catch (err) {
        if (version === this._version) {
          this._plan = overview ? fallback : null;
          const message = err instanceof Error ? err.message : "";
          const unsupported = /暂无.*地铁/.test(message);
          this.setData({
            ...routeView(items, fallback, initialIndex, overview),
            source: "",
            end: "",
            error: unsupported ? "" : "地铁资料暂不可用，请稍后重试。",
            notice: unsupported ? "当前城市暂未接入地铁线路图，仅展示已核实坐标或参考站。" : "",
          });
        }
      } finally {
        if (version === this._version) this.setData({ loading: false });
      }
    },
    choose(e: WechatMiniprogram.BaseEvent) {
      this.focusRow(Number(e.currentTarget.dataset.index));
    },
    openDetail(e: WechatMiniprogram.BaseEvent) {
      this.triggerEvent("detail", { index: Number(e.currentTarget.dataset.index) });
    },
    focusRow(index: number) {
      if (this._plan)
        this.setData(
          routeView(
            this.properties.items as MetroItem[],
            this._plan,
            index,
            this.properties.overview,
          ),
        );
    },
    async exportLines() {
      try {
        const snapshot = await call<unknown>("metroRoutes", {
          assistantId: this.properties.assistantId,
          exportData: true,
        });
        const fileName = "Shanghai-Metro-ODbL.json";
        const filePath = wx.env.USER_DATA_PATH + "/" + fileName;
        wx.getFileSystemManager().writeFileSync(filePath, JSON.stringify(snapshot), "utf8");
        await wx.shareFileMessage({ filePath, fileName });
      } catch (e) {
        if (!(e && typeof e === "object" && "errMsg" in e && String(e.errMsg).includes("cancel")))
          toast(Error("暂时无法导出线路数据。"));
      }
    },
    async openMap() {
      const pins = this.data.pins as { id: number; title: string; indices: number[] }[];
      const focused =
        this.properties.overview && pins.find((p) => p.indices.includes(this.data.selected));
      if (focused) return this.showPin(focused.id);
      if (!pins.length) return;
      let pin = pins[this.data.end && pins.length > 1 ? 1 : 0];
      if (!this.data.end && pins.length > 1) {
        try {
          const result = await wx.showActionSheet({ itemList: pins.map((p) => p.title) });
          pin = pins[result.tapIndex];
        } catch {
          return;
        }
      }
      this.showPin(pin.id);
    },
    locate(e: WechatMiniprogram.CustomEvent<{ markerId: number }>) {
      if (this.properties.overview) {
        const pin = (this.data.pins as { id: number; indices: number[] }[]).find(
          (x) => x.id === e.detail.markerId,
        );
        if (pin?.indices.length) {
          const current = pin.indices.indexOf(this.data.selected);
          this.focusRow(pin.indices[(current + 1) % pin.indices.length]);
        }
        return;
      }
      this.showPin(e.detail.markerId);
    },
    showPin(id: number) {
      const pin = this.data.pins.find((p: { id: number }) => p.id === id) as
        | { latitude: number; longitude: number; title: string }
        | undefined;
      if (pin)
        wx.openLocation({
          latitude: pin.latitude,
          longitude: pin.longitude,
          name: pin.title,
          scale: 15,
          fail: () => toast(Error("暂时无法打开地图。")),
        });
    },
  },
});
