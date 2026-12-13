import { useEffect, useMemo, useRef } from "react";
import { useSave } from "../../lib/query/query";
import { bootstrap, call, login, logout, sessionScope, upload } from "./client";
import type { Thread } from "./types";

export interface CloudClient {
  call: typeof call;
  bootstrap: typeof bootstrap;
  login: typeof login;
  logout: typeof logout;
  upload: typeof upload;
}
export function useCloudAction(key: string, onError: (message: string) => void) {
  const scope = `soulmate:${sessionScope()}:${key}`;
  const shown = useRef<string | null>(scope);
  shown.current = scope;
  useEffect(() => {
    shown.current = scope;
    return () => {
      shown.current = null;
    };
  }, []);
  const client = useMemo<CloudClient>(() => {
    const current = <T>(value: T) => {
      if (shown.current !== scope) throw new Error("当前页面已变化。");
      return value;
    };
    return {
      call: async <T = Thread>(...args: Parameters<typeof call>) => current(await call<T>(...args)),
      bootstrap: async () => current(await bootstrap()),
      login: async (...args) => current(await login(...args)),
      logout: async () => current(await logout()),
      upload: async (...args) => current(await upload(...args)),
    };
  }, [scope]);
  return useSave({
    client,
    scopeKey: scope,
    save: (action: (client: CloudClient) => Promise<void>, service) => action(service),
    onFailed: (error) => onError(error.message),
  });
}
