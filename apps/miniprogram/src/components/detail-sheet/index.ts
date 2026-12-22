import { boot, bootstrap, call, openAsset, submitContactFeedback, toast } from "../../lib/api";
import { chooseBrokerDocument } from "../../lib/broker-intake";
import { buyerView, propertyChoice, shareDocument, sharePreview } from "../../lib/buyer-details";
import type { Action, Field, Row } from "../../lib/details";
import { Details } from "../../lib/details";
import { feedback } from "../../lib/feedback";
import { intakeSummary } from "../../lib/intake";
import { districtsForCity, isValidMainlandPhone } from "../../lib/regions";
import { sellerPreview } from "../../lib/seller-home";
import { formPickerMethods } from "./form-pickers";
import { calculateMortgage, loanAmount, mortgageFields } from "./mortgage";
import { openOrSharePdf } from "./share-pdf";

function galleryTabs(gallery: Row[]) {
  const groups = [...new Set(gallery.map((x) => x.group || "参考图"))];
  const priority = ["户型图", "区位与周边", "楼栋分布", "样板间"];
  return [
    "全部",
    ...priority.filter((x) => groups.includes(x)),
    ...groups.filter((x) => !priority.includes(x)),
  ];
}
Component({
  options: { styleIsolation: "apply-shared" },
  properties: {
    kind: { type: String, value: "" },
    recordId: { type: String, value: "" },
    assistantId: { type: String, value: "" },
    brokerSeed: { type: Object, value: null },
    caseGroups: { type: Object, value: {} },
    canEditIntake: { type: Boolean, value: false },
    viewingNote: { type: String, value: "" },
    directInfo: { type: Object, value: null },
  },
  data: {
    title: "",
    transition: "",
    rows: [],
    stickyAction: null as { key: string; label: string; icon?: string } | null,
    currentKind: "",
    currentCase: "",
    newHomeItem: "",
    newHomeInbox: false,
    loading: false,
    busy: false,
    pendingKey: "",
    contactBlockId: "",
    editDraft: false,
    error: "",
    sellerSummary: "",
    form: null,
    values: {},
    fields: [],
    fieldErrors: {},
    focused: "",
    consent: false,
    canShare: false,
    sharing: false,
    shareText: "",
    shareDoc: null as ReturnType<typeof shareDocument>,
    pdfBusy: false,
    copied: false,
    canBack: false,
    albumOpen: false,
    mapFocus: -1,
    photoTabs: [] as string[],
    photoGroup: "全部",
    gallery: [] as import("../../lib/details").Row[],
    expandedChecklist: "",
    scrollTop: 0,
    filter: { city: "", district: "", query: "" },
    filterAreas: districtsForCity("上海"),
    formAreas: districtsForCity("上海"),
    phoneLoading: false,
    filterError: "",
    filterSummary: "",
    filtersOpen: false,
    mortgage: { total: "", amount: "", years: "30", rate: "3" },
    mortgageTitle: "",
    mortgageNote: "",
    mortgageFollowUp: "",
    mortgagePrice: "",
    mortgageUnavailable: false,
    downPayment: "",
    monthly: "",
    mortgageError: "",
    compareTitles: [],
    selectionCount: 0,
    canCompare: false,
    routeItems: [],
    destination: "",
    interest: "",
    principalPercent: 0,
    compareRows: [],
    openingAsset: "",
    onboardingOpen: false,
    onboardingMode: "broker" as "broker" | "kyc",
    onboardingBroker: null as unknown,
    onboardingDraft: null as unknown,
    onboardingIdentity: null as unknown,
  },
  observers: {
    "kind, recordId, assistantId": function (kind: string) {
      if (kind) void this.open(kind, this.properties.recordId);
      else {
        this._generation = (this._generation || 0) + 1;
        this.clearSensitive();
      }
    },
  },
  lifetimes: {
    detached() {
      this._generation = (this._generation || 0) + 1;
    },
  },
  methods: {
    ...formPickerMethods,
    syncCases(id: string, cases: import("../../lib/api").Thread["journeys"]["cases"]) {
      const view: Details | undefined = this._view;
      if (
        !view?.thread ||
        view.thread.assistant.id !== id ||
        this.properties.assistantId !== id ||
        this.data.loading ||
        this.data.busy ||
        this.data.form ||
        !["progress", "seller", "broker", "case"].includes(view.kind)
      )
        return;
      const old = view.thread.journeys.cases;
      if (
        cases.some((item) =>
          old.some((prior) => prior.id === item.id && prior.revision > item.revision),
        )
      )
        return;
      view.thread = { ...view.thread, journeys: { ...view.thread.journeys, cases } };
      view.render();
      this.paint();
    },
    async open(kind: string, id = "") {
      const generation = (this._generation || 0) + 1;
      this._generation = generation;
      this._stack = [];
      this._mapFocus = -1;
      this._navigating = false;
      this.setData({
        transition: "",
        title: "",
        currentKind: "",
        rows: [],
        canCompare: false,
        canBack: false,
        canShare: false,
      });
      this.clearSensitive();
      this._action = null;
      this._scroll = 0;
      this._positions = {};
      this._views = this._views || new Map();
      this.setData({
        loading: true,
        busy: false,
        pendingKey: "",
        error: "",
        form: null,
        onboardingOpen: false,
        expandedChecklist: "",
        sharing: false,
        fieldErrors: {},
        focused: "",
        scrollTop: 0,
      });
      try {
        const b = boot() || (await bootstrap()),
          t = this.properties.assistantId
            ? await call("state", { assistantId: this.properties.assistantId })
            : undefined;
        if (generation !== this._generation) return;
        let view = this._views.get(this.properties.assistantId || "account") as Details | undefined;
        if (!view || view.loading) {
          view = new Details(
            { call },
            b,
            t,
            (thread, newBoot) => {
              if (thread) this.triggerEvent("threadchange", thread);
              if (newBoot) this.triggerEvent("bootchange", newBoot);
            },
            async (next, record) => {
              this._positions[this.pageKey()] = this._scroll;
              this._stack.push({ kind: this._view.kind, id: this._view.id });
              await this.navigate(next, record);
            },
            (value) => this.triggerEvent("appearance", { value }),
            () => {
              this.close();
              this.triggerEvent("logout");
            },
          );
          this._views.set(this.properties.assistantId || "account", view);
        }
        view.boot = b;
        view.viewing =
          (kind === "selected" || kind === "mortgage") && id && this.properties.viewingNote?.trim()
            ? { key: id, text: this.properties.viewingNote.trim() }
            : undefined;
        view.brokerSeed = t?.assistant.role === "broker" ? this.properties.brokerSeed : undefined;
        view.editIntake =
          this.properties.canEditIntake && t?.assistant.role === "buyer"
            ? () => this.triggerEvent("editintake")
            : undefined;
        view.chooseProperty = (property) => {
          if (generation === this._generation && view === this._view)
            this.triggerEvent("chooseproperty", property);
        };
        view.directInfo =
          t?.assistant.role === "buyer" && this.properties.directInfo
            ? { ...(this.properties.directInfo as NonNullable<Details["directInfo"]>) }
            : undefined;
        view.onDirectChange = (sellerVisible: boolean) =>
          this.triggerEvent("directchange", { sellerVisible });
        if (
          // A fresh progress sheet starts from the saved demand, even when
          // the last chat search and its temporary filters haven't changed.
          ["progress", "properties", "propertyMap", "album", "listing", "compare"].includes(kind) ||
          view.thread?.lastSearch?.messageId !== t?.lastSearch?.messageId ||
          view.thread?.business.demand?.revision !== t?.business.demand?.revision
        ) {
          view.filters = null;
          view.catalog = [];
          view.pending = [];
          view.similar = [];
          view.listings = [];
          view.selection.clear();
        }
        view.thread = t;
        this._view = view;
        await this.navigate(kind, id);
        if (
          kind === "broker" &&
          t &&
          (!t.business.broker ||
            (t.business.broker.status === "returned" && this.properties.brokerSeed)) &&
          t.assistant.role === "broker" &&
          generation === this._generation
        ) {
          this.openBrokerOnboarding();
        }
      } catch (e) {
        if (generation === this._generation)
          this.setData({
            error: e instanceof Error ? e.message : "暂时无法加载。",
            loading: false,
          });
      }
    },
    pageKey() {
      return `${this.properties.assistantId}:${this._view?.kind || ""}:${this._view?.id || ""}`;
    },
    async navigate(kind: string, id = "", back = false) {
      const generation = this._generation,
        view = this._view;
      this._navigating = true;
      this._action = null;
      view.loading = true;
      this.setData({
        transition: "",
        error: "",
        form: null,
        onboardingOpen: false,
        expandedChecklist: "",
        sharing: false,
        fieldErrors: {},
        focused: "",
      });
      try {
        await view.load(kind === "album" ? "listing" : kind, id);
        if (generation !== this._generation || view !== this._view) return;
        this.paint();
        if (kind === "compare" && !back)
          this.triggerEvent("compareorder", {
            items: (view as Details).compared().map(propertyChoice),
          });
        if (kind === "album") this.setData({ albumOpen: true });
        const scrollTop = back ? this._positions[this.pageKey()] || 0 : 0;
        this.setData({
          scrollTop,
          transition: back ? "slide-back" : this._stack.length ? "slide-in" : "",
        });
        this._scroll = scrollTop;
      } catch (e) {
        if (generation === this._generation)
          this.setData({
            loading: false,
            currentKind: "",
            rows: [],
            canShare: false,
            canCompare: false,
            canBack: !!this._stack.length,
            error: e instanceof Error ? e.message : "暂时无法加载。",
          });
        throw e;
      } finally {
        view.loading = false;
        if (generation === this._generation) this._navigating = false;
      }
    },
    paint() {
      const view = this._view;
      const gallery = (view as Details).rows.filter((x) => x.kind === "image" && x.image);
      const photoTabs = galleryTabs(gallery);
      const rows = (view as Details).rows.filter((x) => x.kind !== "image" || x === gallery[0]);
      const routeItems = (
        view.kind === "compare" || view.kind === "propertyMap"
          ? (view as Details).compared()
          : view.kind === "listing" && view.detail && !view.id.startsWith("published:")
            ? [view.detail]
            : []
      ).map((item: import("@rakazo/contracts/soulmate-client").CatalogItem) => {
        const v = buyerView(item);
        return {
          ord: v.ord,
          title: v.title,
          price: v.price,
          tier: v.tier,
          station: v.station || "",
          city: item.city || view.filters?.city || view.thread?.propertyCards?.applied?.city || "",
          marker: v.marker || null,
        };
      });
      const current = view.filters?.searchMessageId
        ? (view as Details).thread?.lastSearch
        : undefined;
      const fields = current?.fields;
      this.setData({
        title: view.title,
        selectionCount: view.selection.size,
        canCompare: view.kind === "properties" && view.candidates().length > 1,
        routeItems,
        mapFocus: this._mapFocus,
        destination: view.thread?.propertyCards?.metroTarget || "",
        gallery,
        albumOpen: false,
        photoTabs,
        photoGroup: "全部",
        rows,
        stickyAction: (view as Details).stickyAction,
        currentKind: view.kind,
        currentCase:
          view.kind === "case" &&
          (view as Details).thread?.journeys.cases.some(
            (c) => c.id === view.id && c.status === "connected" && c.data.conversation_open,
          )
            ? view.id
            : "",
        newHomeItem:
          ["listing", "selected", "verify"].includes(view.kind) &&
          view.detail?.kind === "new_home_product"
            ? view.detail.key
            : "",
        newHomeInbox:
          (view.kind === "broker" && view.thread?.business.broker?.status === "approved") ||
          (["demand", "properties"].includes(view.kind) && view.thread?.assistant.role === "buyer"),
        canShare: !!sharePreview(view),
        loading: false,
        canBack: !!this._stack.length,
        filtersOpen: !view.filters?.city,
        filterSummary: view.filters
          ? [
              view.filters.city +
                (view.filters.district ||
                  (!view.filters.overrideLocation && current?.districts?.join("、")) ||
                  ""),
              current?.kind === "new_home_product"
                ? "新房"
                : current?.kind === "resale_listing"
                  ? "二手房"
                  : "",
              view.filters.query,
              current
                ? [fields?.rooms, fields?.size, fields?.budget].filter(Boolean).join(" · ")
                : view.thread && intakeSummary(view.thread).criteria,
            ]
              .filter(Boolean)
              .join(" · ")
          : "",
        filter: view.filters || {
          city: view.thread?.assistant.facts?.city || "",
          district: "",
          query: "",
        },
        filterAreas: districtsForCity(
          view.filters?.city || view.thread?.assistant.facts?.city || "上海",
        ),
      });
      if (view.kind === "compare") {
        const items = (view as Details).compared().map(buyerView);
        const compareRows = [
          { label: "参考总价", values: items.map((x) => x.price) },
          ...(items.some((x) => x.tier)
            ? [
                {
                  label: "匹配情况",
                  values: items.map(
                    (x) => [x.tier, x.note || x.basis].filter(Boolean).join(" · ") || "待核实",
                  ),
                },
              ]
            : []),
          { label: "建筑面积", values: items.map((x) => x.area) },
          { label: "户型", values: items.map((x) => x.rooms) },
          { label: "位置", values: items.map((x) => x.address || "待核实") },
          {
            label: "地铁参考",
            values: items.map((x) => x.metro),
          },
          {
            label: "类型",
            values: items.map((x) => x.kind + (!x.tier && x.pending ? " · 条件待核实" : "")),
          },
        ];
        this.setData({
          compareTitles: rows
            .filter((r) => r.kind === "property")
            .map((r) => ({
              title: r.label,
              key: r.actionKey,
              image: r.image || "",
              selectionKey: r.selectionKey,
            })),
          compareRows,
        });
      }
      if (view.kind === "mortgage") this.prepareMortgage(view);
    },
    scroll(e: WechatMiniprogram.ScrollViewScroll) {
      this._scroll = e.detail.scrollTop;
    },
    async tap(e: WechatMiniprogram.BaseEvent) {
      if (this.data.busy || this.data.loading || this._navigating) return;
      const key = e.currentTarget.dataset.key;
      if (key === "source-link" || key === "guide-link") {
        const url =
          key === "guide-link" ? this._view.detail?.guide?.link : this._view.detail?.source?.url;
        if (typeof url !== "string" || !/^https:\/\//.test(url)) return;
        const answer = await wx.showModal({
          title: key === "guide-link" ? "户型图来源" : "查看原始来源",
          content:
            key === "guide-link"
              ? "房天下 · " + this._view.title + "，复制链接后可在浏览器查看户型原图。"
              : url,
          confirmText: "复制链接",
        });
        if (answer.confirm) wx.setClipboardData({ data: url });
        return;
      }
      if (
        this._view.kind === "assets" ||
        (this._view.kind === "seller" &&
          this._view.thread?.assets.some((a: import("../../lib/api").Asset) => a.id === key))
      ) {
        const asset = this._view.thread?.assets.find(
          (a: import("../../lib/api").Asset) => a.id === key,
        );
        if (!asset || this.data.openingAsset) return;
        this.setData({ openingAsset: key });
        try {
          await openAsset(this.properties.assistantId, asset);
        } catch (e) {
          toast(e);
        } finally {
          this.setData({ openingAsset: "" });
        }
        return;
      }
      const action: Action | undefined = this._view.actions.get(key);
      if (!action) return;
      if (action.formId === "broker-onboarding") {
        this.openBrokerOnboarding();
        return;
      }
      if (action.formId === "kyc-verify") {
        this.openKycVerify();
        return;
      }
      if (action.fields?.length || action.consent) {
        this.showForm(action);
        return;
      }
      await this.perform(action, {}, key);
    },
    openKycVerify() {
      this._positions[this.pageKey()] = this._scroll;
      this.setData({
        transition: "slide-in",
        onboardingOpen: true,
        onboardingMode: "kyc",
        onboardingBroker: null,
        onboardingDraft: null,
        onboardingIdentity: this._view?.identityInfo || null,
        form: null,
        sharing: false,
        error: "",
        scrollTop: 0,
      });
    },
    openBrokerOnboarding() {
      const t = this._view?.thread;
      this._positions[this.pageKey()] = this._scroll;
      const draft = {
        ...(t?.business?.brokerDraft || {}),
        ...(this.properties.brokerSeed && typeof this.properties.brokerSeed === "object"
          ? this.properties.brokerSeed
          : {}),
      };
      this.setData({
        transition: "slide-in",
        onboardingOpen: true,
        onboardingMode: "broker",
        onboardingBroker: t?.business?.broker || null,
        onboardingDraft: Object.keys(draft).length ? draft : null,
        onboardingIdentity: this._view?.identityInfo || null,
        form: null,
        sharing: false,
        error: "",
        scrollTop: 0,
      });
    },
    onOnboardingCancel() {
      this.setData({
        transition: "slide-back",
        onboardingOpen: false,
        scrollTop: this._positions[this.pageKey()] || 0,
      });
    },
    onKycVerified(
      e: WechatMiniprogram.CustomEvent<{
        identity?: import("../../lib/detail-settings").IdentityInfo;
      }>,
    ) {
      const identity = e.detail?.identity;
      if (identity && this._view) {
        this._view.identityInfo = identity;
        this._view.render();
        this.paint();
      }
      this.setData({
        transition: "slide-back",
        onboardingOpen: false,
        scrollTop: 0,
      });
    },
    async onOnboardingSubmitted(
      e: WechatMiniprogram.CustomEvent<{ state?: import("../../lib/api").Thread }>,
    ) {
      const nextState = e.detail?.state;
      if (nextState && this._view) {
        this._view.thread = nextState;
        this.triggerEvent("threadchange", nextState);
        if (nextState.business?.broker?.status === "approved" && this._view.kind === "broker") {
          await this.navigate("broker");
        } else {
          this._view.render();
          this.paint();
        }
      }
      this.setData({
        transition: "slide-back",
        onboardingOpen: false,
        scrollTop: 0,
      });
    },
    showForm(action: Action) {
      this._documents = {};
      this._action = action;
      this._formKey = this.formKey(action.formId || action.label);
      this._positions[this.pageKey()] = this._scroll;
      const saved = wx.getStorageSync(this._formKey) || {};
      const values = Object.fromEntries(
        (action.fields || []).map((f) => [
          f.key,
          f.sensitive
            ? ""
            : ["broker", "demand"].includes(this._view.kind)
              ? f.value || saved[f.key] || ""
              : (saved[f.key] ?? f.value ?? ""),
        ]),
      );
      this.setData({
        transition: "slide-in",
        contactBlockId: "",
        editDraft: false,
        form: {
          note: action.note || "",
          label: action.label,
          submitLabel: action.submitLabel || "",
          consent: action.consent || "",
        },
        values,
        formAreas: districtsForCity(
          values.city || this._view.thread?.assistant.facts?.city || "上海",
        ),
        consent: false,
        expandedChecklist: "",
        sharing: false,
        fieldErrors: {},
        error: "",
        scrollTop: 0,
      });
      this.paintFields();
    },
    formKey(label: string) {
      return `soulmate:form:${this.properties.assistantId || "account"}:${this._view.kind}:${this._view.id}:${label}`;
    },
    async selectDocument(e: WechatMiniprogram.BaseEvent) {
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
    paintFields() {
      const values = this.data.values;
      this.setData({
        sellerSummary: sellerPreview(this._action, values),
        fields: (this._action.fields || [])
          .filter((f: Field) => !f.when || values[f.when.key] === f.when.value)
          .map((f: Field) => ({
            ...f,
            ...(f.key === "organization" && values.kind === "organization"
              ? { label: "所属机构", required: true }
              : {}),
            value: values[f.key] || "",
            display: f.options?.find((o) => o.value === values[f.key])?.label || "请选择",
            date: (values[f.key] || "").slice(0, 10),
            time: (values[f.key] || "").slice(11, 16),
          })),
      });
    },
    input(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
      const key = e.currentTarget.dataset.key,
        values = { ...this.data.values, [key]: e.detail.value };
      if (this.data.contactBlockId) this.setData({ contactBlockId: "", error: "" });
      this.setData({
        values,
        fieldErrors: { ...this.data.fieldErrors, [key]: "" },
      });
      const safe = Object.fromEntries(
        Object.entries(values).filter(
          ([key]) => !(this._action.fields || []).some((f: Field) => f.key === key && f.sensitive),
        ),
      );
      wx.setStorageSync(this._formKey, safe);
      this.paintFields();
    },
    focus(e: WechatMiniprogram.BaseEvent) {
      this.setData({ focused: e.currentTarget.dataset.key });
    },
    blur() {
      this.setData({ focused: "", editDraft: false });
    },
    pick(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
      const field = this.data.fields.find((f: Field) => f.key === e.currentTarget.dataset.key);
      if (!field?.options) return;
      this.input({
        currentTarget: e.currentTarget,
        detail: { value: field.options[Number(e.detail.value)].value },
      });
    },
    date(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
      const key = e.currentTarget.dataset.key,
        current = this.data.values[key] || "";
      this.input({
        currentTarget: e.currentTarget,
        detail: {
          value: `${e.detail.value} ${current.slice(11, 16) || "09:00"}`,
        },
      });
    },
    time(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
      const key = e.currentTarget.dataset.key,
        current = this.data.values[key] || "";
      this.input({
        currentTarget: e.currentTarget,
        detail: { value: `${current.slice(0, 10)} ${e.detail.value}` },
      });
    },
    consent(e: WechatMiniprogram.CustomEvent<{ value: string[] }>) {
      this.setData({ consent: e.detail.value.includes("yes") });
    },
    editBlockedMessage() {
      this.setData({ contactBlockId: "", error: "", editDraft: true });
    },
    async reportContactBlock() {
      const { contactBlockId, busy, form } = this.data;
      if (!form || busy || !contactBlockId) return;
      const generation = this._generation;
      this.setData({ busy: true });
      try {
        await submitContactFeedback(this.properties.assistantId, contactBlockId);
        if (generation !== this._generation) return;
        this.setData({ contactBlockId: "", error: "" });
        feedback("已交运营核对，原消息未发送", "success");
      } catch (err) {
        if (generation === this._generation) toast(err);
      } finally {
        if (generation === this._generation) this.setData({ busy: false });
      }
    },
    async submit() {
      if (this.data.busy || !this._action) return;
      if (this._action.consent && !this.data.consent) {
        this.setData({ error: "请先核对并确认本次操作。" });
        return;
      }
      const values: Record<string, string> = {},
        errors: Record<string, string> = {};
      for (const field of this.data.fields) {
        const value = String(this.data.values[field.key] || "").trim();
        if (field.required && !value) errors[field.key] = `请填写${field.label}。`;
        else if (field.type === "url" && value && !/^https:\/\/[^\s]+$/.test(value))
          errors[field.key] = "请填写有效的 HTTPS 服务地址。";
        else if (
          field.type === "number" &&
          value &&
          (!Number.isFinite(Number(value)) || Number(value) < 0)
        )
          errors[field.key] = "请填写有效的非负数值。";
        else if (
          field.type === "datetime" &&
          value &&
          !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(value)
        )
          errors[field.key] = "请选择完整的日期和时间。";
        else if (field.type === "phone" && value && !isValidMainlandPhone(value))
          errors[field.key] = "请输入有效的 11 位手机号码。";
        values[field.key] =
          field.type === "brokerDocument" ? this._documents[field.key] || "" : value;
      }
      if (Object.keys(errors).length) {
        this.setData({ fieldErrors: errors, error: "请核对标出的内容。" });
        return;
      }
      await this.perform(this._action, values, "form");
    },
    async perform(action: Action, values: Record<string, string>, key = "") {
      const generation = this._generation,
        view = this._view,
        formKey = key === "form" ? this._formKey : undefined;
      this.setData({ busy: true, pendingKey: key, error: "" });
      try {
        await action.run(values);
        if (generation !== this._generation) return;
        if (formKey) wx.removeStorageSync(formKey);
        this.clearSensitive();
        if (formKey)
          this.setData({
            transition: "slide-back",
            scrollTop: this._positions[this.pageKey()] || 0,
          });
        this.setData({ form: null, values: {}, fieldErrors: {} });
        view.render();
        this.paint();
        if (action.fields?.length || action.consent) feedback("操作成功", "success");
      } catch (e) {
        if (generation === this._generation)
          this.setData({
            error: e instanceof Error ? e.message : "暂时无法完成，内容已保留。",
            contactBlockId: (e as { contactBlockId?: string })?.contactBlockId || "",
            loading: false,
          });
      } finally {
        if (generation === this._generation) this.setData({ busy: false, pendingKey: "" });
      }
    },
    back() {
      if (this.data.busy || this._navigating) return;
      if (this.data.onboardingOpen) {
        this.onOnboardingCancel();
        return;
      }
      if (this.data.sharing) {
        this.setData({
          transition: "slide-back",
          expandedChecklist: "",
          sharing: false,
          scrollTop: this._positions[this.pageKey()] || 0,
        });
        return;
      }
      if (this.data.form) {
        this.clearSensitive();
        this.setData({
          transition: "slide-back",
          form: null,
          error: "",
          values: {},
          fields: [],
          scrollTop: this._positions[this.pageKey()] || 0,
        });
        return;
      }
      const last = this._stack.pop();
      if (last) void this.navigate(last.kind, last.id, true).catch(() => {});
      else this.close();
    },
    clearSensitive() {
      this._documents = {};
      if (!this.data.values) return;
      const safe = { ...this.data.values };
      for (const f of this._action?.fields || []) if (f.sensitive) delete safe[f.key];
      this.setData({ values: safe, fields: [], sellerSummary: "" });
    },
    close() {
      if (this.data.busy) return;
      this.clearSensitive();
      this._generation = (this._generation || 0) + 1;
      this.triggerEvent("close");
    },
    retry() {
      void this.open(this.properties.kind, this.properties.recordId);
    },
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
    async compare() {
      if (
        this.data.busy ||
        this._navigating ||
        this._view.kind !== "properties" ||
        this._view.selection.size < 2
      )
        return;
      await this._view.navigate("compare");
    },
    clearSelection() {
      if (this.data.busy || this._navigating) return;
      this._view.selection.clear();
      this._view.render();
      this.paint();
    },
    toggleFilters() {
      this.setData({ filtersOpen: !this.data.filtersOpen });
    },
    filterInput(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
      const filter = {
        ...this.data.filter,
        [e.currentTarget.dataset.key]: e.detail.value,
        ...(["city", "district"].includes(e.currentTarget.dataset.key)
          ? { overrideLocation: "1" }
          : {}),
      };
      this.setData({ filter, filterError: "" });
    },
    async filterSubmit() {
      if (this.data.busy) return;
      if (!this.data.filter.city.trim()) {
        this.setData({ filterError: "请填写城市。" });
        return;
      }
      this.setData({ busy: true, pendingKey: "filter", error: "" });
      try {
        await this._view.search(this.data.filter);
        this._view.render();
        this.paint();
        this.setData({ scrollTop: 0 });
        this._scroll = 0;
      } catch (e) {
        this.setData({
          error: e instanceof Error ? e.message : "暂时无法筛选，请重试。",
        });
      } finally {
        this.setData({ busy: false, pendingKey: "" });
      }
    },
    async loanProperty() {
      if (this.data.busy || this._navigating) return;
      const view = this._view as Details;
      const last = this._stack[this._stack.length - 1];
      if (last?.kind === "selected" && last.id === view.id) this.back();
      else {
        const action = view.actions.get(view.rows[0]?.key);
        if (action) await this.perform(action, {});
      }
    },
    prepareMortgage(view: Details) {
      const last = this._stack[this._stack.length - 1];
      this.setData(mortgageFields(view, last?.kind === "selected"));
      this.calculate();
    },
    loanAmount,
    mortgageInput(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
      const key = e.currentTarget.dataset.key;
      const mortgage = { ...this.data.mortgage, [key]: e.detail.value };
      if (key === "total") mortgage.amount = this.loanAmount(mortgage.total);
      this.setData({ mortgage });
      this.calculate();
    },
    calculate() {
      this.setData(calculateMortgage(this.data.mortgage, !!this.data.mortgageTitle));
    },
  },
});
