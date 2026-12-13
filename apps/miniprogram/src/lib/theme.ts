import { design } from "../design/tokens";

type Theme = "light" | "dark";
const listeners = new Set<(theme: Theme) => void>();
let resolved: Theme = "light";
export function currentTheme(): Theme {
  return resolved;
}
export function themeObserver(listener: (theme: Theme) => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function applyTheme(value: string) {
  const system = wx.getSystemInfoSync().theme;
  const next: Theme =
    value === "dark" || (value === "system" && system === "dark") ? "dark" : "light";
  wx.setStorageSync("soulmate:appearance", value);
  wx.setNavigationBarColor({
    frontColor: next === "dark" ? "#ffffff" : "#000000",
    backgroundColor: design[next].paper,
  });
  wx.setBackgroundColor({
    backgroundColor: design[next].paper,
    backgroundColorTop: design[next].paper,
    backgroundColorBottom: design[next].paper,
  });
  if (next !== resolved) {
    resolved = next;
    listeners.forEach((listener) => {
      listener(next);
    });
  }
  return value;
}
export function navigationLayout() {
  const info = wx.getSystemInfoSync();
  const top = info.statusBarHeight ?? 20;
  const width = info.windowWidth;
  let height = 44,
    right = 104;
  let cap: ReturnType<typeof wx.getMenuButtonBoundingClientRect> | undefined;
  try {
    cap = wx.getMenuButtonBoundingClientRect?.();
  } catch {
    /* The capsule is unavailable during some window resizes. */
  }
  if (
    cap &&
    cap.height >= 20 &&
    cap.height <= 48 &&
    cap.right > cap.left &&
    cap.top >= top &&
    cap.top - top < 24 &&
    cap.left > width / 2 &&
    cap.right <= width
  ) {
    height = 2 * (cap.top - top) + cap.height;
    right = width - cap.left + 8;
  }
  const bottom = top + height;
  return {
    bottom,
    style: `--status-top:${top}px;--nav-right:${right}px;--nav-height:${height}px;--chrome-top:${bottom}px;`,
  };
}
export function shellStyle() {
  return navigationLayout().style;
}
