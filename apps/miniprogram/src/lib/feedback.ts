export interface Feedback {
  id: number;
  message: string;
  tone: "error" | "success" | "info";
}
let id = 0;
let current: Feedback | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<(value: Feedback | null) => void>();
export function feedback(message: string, tone: Feedback["tone"] = "info") {
  if (timer) clearTimeout(timer);
  current = { id: ++id, message, tone };
  listeners.forEach((fn) => {
    fn(current);
  });
  if (tone !== "error") timer = setTimeout(dismissFeedback, 2800);
}
export function dismissFeedback() {
  if (timer) clearTimeout(timer);
  current = null;
  listeners.forEach((fn) => {
    fn(null);
  });
}
export function feedbackObserver(fn: (value: Feedback | null) => void) {
  listeners.add(fn);
  fn(current);
  return () => listeners.delete(fn);
}
