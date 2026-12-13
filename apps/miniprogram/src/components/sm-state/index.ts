Component({
  options: { styleIsolation: "apply-shared" },
  properties: {
    kind: { type: String, value: "loading" },
    label: { type: String, value: "正在整理" },
    note: { type: String, value: "" },
    action: { type: String, value: "" },
    compact: { type: Boolean, value: false },
  },
  methods: {
    retry() {
      this.triggerEvent("retry");
    },
  },
});
