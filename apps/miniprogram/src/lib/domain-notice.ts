type Host = { setData: (value: { notice?: string; noticeLeaving: boolean }) => void };
const timers = new WeakMap<Host, ReturnType<typeof setTimeout>>();
export function clearNotice(host: Host, detach = false) {
  const timer = timers.get(host);
  if (timer === undefined) return;
  clearTimeout(timer);
  timers.delete(host);
  if (!detach) host.setData({ notice: "", noticeLeaving: false });
}
export function showNotice(host: Host, message: string) {
  clearNotice(host, true);
  host.setData({ notice: message.replace(/。$/, ""), noticeLeaving: false });
  timers.set(
    host,
    setTimeout(() => {
      host.setData({ noticeLeaving: true });
      timers.set(
        host,
        setTimeout(() => clearNotice(host), 180),
      );
    }, 3680),
  );
}
