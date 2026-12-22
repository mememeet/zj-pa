import { boot, observe } from "./api";
import { loadCloud } from "./load-cloud";

type Join = (key: string, refresh: () => void) => Promise<() => void>;

// A queued event during a read needs one trailing read, even if the first fails.
export function followChanges(
  current: () => string | undefined,
  listen: (changed: () => void) => () => void,
  join: Join,
  read: () => Promise<void>,
) {
  let key: string | undefined;
  let leave: (() => void) | undefined;
  let generation = 0;
  function bind() {
    const next = current();
    if (key === next) return;
    key = next;
    const active = ++generation;
    leave?.();
    leave = undefined;
    if (!key || !/^[a-f0-9]{32}$/.test(key)) return;
    let reading = false;
    let dirty = false;
    async function changed() {
      if (active !== generation) return;
      dirty = true;
      if (reading) return;
      reading = true;
      try {
        while (dirty && active === generation) {
          dirty = false;
          // Refresh handlers show the error. Keep a signal received during a failed read.
          await read().catch(() => undefined);
        }
      } finally {
        reading = false;
      }
    }
    void join(key, () => void changed())
      .then((stop) => {
        if (active === generation) leave = stop;
        else stop();
      })
      .catch(() => {
        // Without the optional realtime service, foreground and manual reads still work.
      });
  }
  const detach = listen(bind);
  bind();
  return () => {
    generation++;
    detach();
    leave?.();
    leave = undefined;
  };
}

export function followAccount(read: () => Promise<void>) {
  if (!__SOULMATE_HTTP_AUTH__ || !__SOULMATE_REALTIME__) return;
  return followChanges(
    () => boot()?.signalKey,
    observe,
    async (key, refresh) => (await loadCloud()).watchChanges(key, refresh),
    read,
  );
}
