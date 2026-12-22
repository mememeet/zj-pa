import { dismissFeedback, feedbackObserver, triggerFeedbackAction } from "../../lib/feedback";

Component({
  options: { styleIsolation: "apply-shared" },
  data: { notice: null },
  lifetimes: {
    attached() {
      this._off = feedbackObserver((notice) => this.setData({ notice }));
    },
    detached() {
      this._off?.();
    },
  },
  methods: {
    action() {
      triggerFeedbackAction();
    },
    dismiss() {
      dismissFeedback();
    },
  },
});
