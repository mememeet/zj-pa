import { bootstrap, sessionVersion } from "./api";

// App.onShow runs once per foreground entry. Page shows also run on internal navigation.
let pending = false;
let preload: { version: number; result: ReturnType<typeof bootstrap> } | undefined;

export function requestOpening() {
  pending = true;
  preload = undefined;
  if (!wx.getStorageSync("soulmate:entered")) return;
  const result = bootstrap();
  preload = { version: sessionVersion(), result };
  void result.catch(() => {
    if (preload?.result === result) preload = undefined;
  });
}

export function takeOpening() {
  if (!pending) return false;
  pending = false;
  // Page and component show callbacks can arrive in either order.
  const unused = preload;
  if (unused)
    wx.nextTick(() => {
      if (preload === unused) preload = undefined;
    });
  return true;
}

// Only the first page can reuse the foreground read. Reads after a write must always be fresh.
export function pageBootstrap() {
  const current = preload;
  preload = undefined;
  return current?.version === sessionVersion() ? current.result : bootstrap();
}
