import { call, toast } from "../../lib/api";
import { feedback } from "../../lib/feedback";
import type { Entry, Panel } from "./view";
import { actionFields, choices, labels, localTime, present } from "./view";

const proofLabels: Record<string, string> = {
  verify: "可售核实依据",
  ack: "机构回执编号",
  finish: "渠道结算依据（未确定填待核）",
};

Component({
  options: { styleIsolation: "apply-shared" },
  properties: { assistantId: String, itemKey: String },
  data: {
    busy: false,
    error: "",
    simulation: false,
    assigned: false,
    rows: [] as ReturnType<typeof present>[],
    editor: "",
    editingId: "",
    options: [] as string[],
    label: "",
    proof: "",
    form: {} as Record<string, string>,
    today: "",
  },
  observers: {
    "assistantId,itemKey": function () {
      if (this._ready) void this.load();
    },
  },
  lifetimes: {
    attached() {
      this._ready = true;
      this._version = 0;
      void this.load();
    },
    detached() {
      this._ready = false;
      this._version++;
    },
  },
  pageLifetimes: {
    show() {
      if (this._ready && !this.data.busy && !this.data.editor) void this.load();
    },
  },
  methods: {
    async load() {
      const { assistantId, itemKey } = this.properties;
      const version = ++this._version;
      this._entries = [];
      this.setData({ busy: true, error: "", rows: [], assigned: false, editor: "", editingId: "" });
      try {
        if (!assistantId) return;
        const result = await call<Panel>("newHome", {
          action: "list",
          assistantId,
          ...(itemKey ? { itemKey } : {}),
        });
        if (version !== this._version) return;
        const entries = [...result.cases, ...result.offers];
        this._entries = entries;
        this.setData({
          simulation: result.simulation,
          assigned: result.assigned,
          rows: entries.map(present),
        });
      } catch {
        if (version === this._version) this.setData({ error: "暂时无法核实新房接待，请重试。" });
      } finally {
        if (version === this._version) this.setData({ busy: false });
      }
    },
    edit(e: WechatMiniprogram.CustomEvent) {
      if (this.data.busy) return;
      const { id, action } = e.currentTarget.dataset;
      if (proofLabels[action] || choices[action]) {
        this.setData({
          editor: action,
          editingId: id,
          label: labels[action],
          proof: proofLabels[action] || "",
          today: localTime(new Date().toISOString()).slice(0, 10),
          form: {},
          options: Object.values(choices[action] || {}),
        });
      } else void this.confirm(id, action, {});
    },
    cancel() {
      this.setData({ editor: "", editingId: "", form: {} });
    },
    input(e: WechatMiniprogram.CustomEvent<{ value: string }>) {
      const { key } = e.currentTarget.dataset;
      const value = e.detail.value;
      if (key === "choice") {
        this.setData({
          "form.choice": Object.keys(choices[this.data.editor])[Number(value)],
          "form.result": this.data.options[Number(value)],
        });
      } else this.setData({ [`form.${key}`]: value });
    },
    save() {
      void this.confirm(this.data.editingId, this.data.editor, this.data.form);
    },
    async copy(e: WechatMiniprogram.CustomEvent) {
      const id = e.currentTarget.dataset.id;
      const version = this._version;
      try {
        const panel = await call<Panel>("newHome", {
          action: "list",
          assistantId: this.properties.assistantId,
        });
        if (this._version !== version) return;
        const entry = panel.cases.find((c) => c.id === id);
        if (!entry?.report || !entry.visitAt) throw Error("报备许可已失效，请刷新。");
        const { recipient, purpose, payload } = entry.report;
        await wx.setClipboardData({
          data: [
            panel.simulation ? "演练" : "",
            recipient,
            purpose,
            payload.reference,
            entry.project,
            entry.phase,
            entry.layout,
            localTime(entry.visitAt),
          ]
            .filter(Boolean)
            .join(" · "),
        });
      } catch (error) {
        toast(error);
      }
    },
    async confirm(id: string, action: string, form: Record<string, string>) {
      if (this.data.busy) return;
      const entry = (this._entries as Entry[]).find((row) => row.id === id);
      if (!entry) return;
      const version = this._version;
      this.setData({ busy: true });
      try {
        const input = actionFields(entry, action, form);
        const row = present(entry);
        const content = [
          row.title,
          row.publisher,
          row.visit,
          action === "consent" ? row.disclosure : "",
          action === "withdraw" ? "撤回后停止接待和后续报备。已提交的记录会保留。" : "",
          form.result,
        ]
          .filter(Boolean)
          .join("\n");
        const answer = await wx.showModal({ title: labels[action], content, confirmText: "确认" });
        if (!answer.confirm || version !== this._version) return;
        await call("newHome", { assistantId: this.properties.assistantId, ...input });
        if (version !== this._version) return;
        feedback("已更新", "success");
        await this.load();
      } catch (error) {
        if (version === this._version) toast(error);
      } finally {
        if (version === this._version) this.setData({ busy: false });
      }
    },
  },
});
