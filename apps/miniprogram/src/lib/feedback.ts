export interface FeedbackAction {
  label: string;
  run: () => void;
}
export interface Feedback {
  id: number;
  message: string;
  tone: "error" | "success" | "info";
  actionLabel?: string;
}
let id = 0;
let current: Feedback | null = null;
let currentAction: (() => void) | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<(value: Feedback | null) => void>();
export function feedback(
  message: string,
  tone: Feedback["tone"] = "info",
  action?: FeedbackAction,
) {
  if (timer) clearTimeout(timer);
  currentAction = action?.run;
  current = { id: ++id, message, tone, ...(action ? { actionLabel: action.label } : {}) };
  listeners.forEach((fn) => {
    fn(current);
  });
  const duration = action ? 7000 : tone === "error" ? 4500 : 2800;
  timer = setTimeout(dismissFeedback, duration);
}
export function triggerFeedbackAction() {
  const run = currentAction;
  dismissFeedback();
  run?.();
}
export function dismissFeedback() {
  if (timer) clearTimeout(timer);
  current = null;
  currentAction = undefined;
  listeners.forEach((fn) => {
    fn(null);
  });
}
export function feedbackObserver(fn: (value: Feedback | null) => void) {
  listeners.add(fn);
  fn(current);
  return () => listeners.delete(fn);
}
