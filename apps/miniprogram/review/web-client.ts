import type { Bootstrap, Thread } from "@rakazo/contracts/soulmate-client";
import { createFixtureClient } from "./fixture";

const fixture = createFixtureClient(
  new URLSearchParams(location.search).get("scenario") || "buyer",
);
let epoch = 0;
const listeners = new Set<(event: string) => void>();
export const sessionScope = () => String(epoch);
export const signedIn = async () => true;
export const login = async () => {};
export const logout = async () => {
  epoch++;
  listeners.forEach((fn) => {
    fn("SIGNED_OUT");
  });
};
export const call = <T = Thread>(
  op: string,
  input: Record<string, unknown> = {},
  requestId?: string,
) => fixture.call<T>(op, input, requestId);
export const bootstrap = () => call<Bootstrap>("bootstrap");
export const reconnectLocalRuntime = bootstrap;
export const upload = async (assistantId: string, file: File) =>
  call("assetCommit", {
    assistantId,
    id: (
      await call<{ id: string }>("assetIntent", {
        assistantId,
        name: file.name,
        mime: file.type,
        size: file.size,
      })
    ).id,
  });
export const assetLink = async () =>
  URL.createObjectURL(new Blob(["本地验收素材"], { type: "text/plain" }));
export const cloud = async () => ({
  auth: {
    getSession: async () => ({ data: { session: {} } }),
    onAuthStateChange: (fn: (event: string) => void) => {
      listeners.add(fn);
      return { data: { subscription: { unsubscribe: () => listeners.delete(fn) } } };
    },
  },
});
export const cloudClient = { call, bootstrap, login, logout, upload };
