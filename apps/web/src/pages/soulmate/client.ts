import { bestEffort } from "@rakazo/logging/best-effort";
import { resolveIdentityAccess } from "./identity-access";
import { LocalRuntimeConnection } from "./local-runtime";
import type { Asset, Bootstrap, Thread } from "./types";

let pending: ReturnType<typeof connect> | undefined;
let sessionEpoch = 0;
let reviewTicket: string | undefined;
let localAssistants = new Set<string>();
let reviewMode = false;
const localRuntime = new LocalRuntimeConnection(
  async () => (await (await cloud()).auth.getSession()).data?.session,
);
const intents = new Map<string, string>();
const authExpiredListeners = new Set<() => void>();
const AUTH_ERROR_RE =
  /rego policy|ACCESS_DENIED|INVALID_CREDENTIALS|Credentials are invalid|token.*expired|unauthenticated/i;

function errorText(err: unknown) {
  if (err instanceof Error) return err.message;
  if (err && typeof err === "object") {
    const e = err as { code?: unknown; message?: unknown };
    const text = [e.code, e.message].filter((v) => typeof v === "string").join(" ");
    if (text) return text;
  }
  return String(err);
}

export function onSessionExpired(listener: () => void) {
  authExpiredListeners.add(listener);
  return () => {
    authExpiredListeners.delete(listener);
  };
}
function notifySessionExpired() {
  for (const listener of authExpiredListeners) listener();
}
export function sessionScope() {
  return String(sessionEpoch);
}
async function connect() {
  const env = import.meta.env.VITE_SOULMATE_ENV as string | undefined;
  if (!env) throw new Error("知己服务尚未配置，请联系管理员。");
  const { default: cloudbase } = await import("@cloudbase/js-sdk");
  const app = cloudbase.init({
    env,
    region: import.meta.env.VITE_SOULMATE_REGION || "ap-shanghai",
    accessKey: import.meta.env.VITE_SOULMATE_ACCESS_KEY || undefined,
    auth: { detectSessionInUrl: true },
  });
  app.auth.onAuthStateChange((event) => {
    if (event === "SIGNED_OUT") {
      sessionEpoch++;
      reviewTicket = undefined;
      localAssistants.clear();
      localRuntime.reset();
      reviewMode = false;
      intents.clear();
      notifySessionExpired();
    }
  });
  return app;
}
export function cloud() {
  if (!pending) pending = connect();
  return pending;
}
async function ensureFreshSession() {
  const app = await cloud();
  const { data, error } = await app.auth.getSession();
  if (error) throw new Error(error.message);
  const session = data?.session as { expires_at?: string | number } | null | undefined;
  if (!session) return false;
  const expMs =
    typeof session.expires_at === "number"
      ? session.expires_at * 1000
      : typeof session.expires_at === "string"
        ? Date.parse(session.expires_at)
        : Number.NaN;
  if (Number.isFinite(expMs) && expMs - Date.now() < 60_000) {
    const refreshed = await app.auth.refreshSession();
    if (refreshed.error || !refreshed.data?.session) {
      await bestEffort("sign out expired session", app.auth.signOut());
      return false;
    }
  }
  return true;
}

export async function signedIn() {
  return ensureFreshSession();
}
export async function login(username: string, password: string) {
  const app = await cloud();
  const { error } = await app.auth.signInWithPassword({ username, password });
  if (error) throw new Error(error.message);
}
export async function logout() {
  await bestEffort("disconnect local runtime", localRuntime.disconnect());
  const result = (await (await cloud()).auth.signOut()) as unknown as
    | { error?: { message: string } }
    | undefined;
  if (result?.error) throw new Error(result.error.message);
}
export async function call<T = Thread>(
  op: string,
  input: Record<string, unknown> = {},
  requestId?: string,
  resumed = false,
): Promise<T> {
  const epoch = sessionEpoch;
  if (!(await ensureFreshSession())) {
    notifySessionExpired();
    throw new Error("登录状态已过期，请重新登录。");
  }
  if (!reviewMode && ["createAssistant", "send", "retryRun", "retryJob"].includes(op))
    await localRuntime.ensure();
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify([op, input])),
  );
  const key = Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, "0")).join("");
  const operationId = requestId || intents.get(key) || crypto.randomUUID();
  intents.set(key, operationId);
  const app = await cloud();
  const invoke = () =>
    app.callFunction(
      {
        name: "soulmate-agent-runtime",
        data: { op, input, requestId: operationId },
      },
      undefined,
      { timeout: 180000 },
    );
  let result: Awaited<ReturnType<typeof invoke>>;
  try {
    result = await invoke();
  } catch (err) {
    const msg = errorText(err);
    if (!AUTH_ERROR_RE.test(msg)) {
      intents.delete(key);
      throw err instanceof Error ? err : new Error(msg);
    }
    const refreshed = await app.auth.refreshSession().catch(() => ({
      data: { session: null },
      error: err,
    }));
    if (refreshed.error || !refreshed.data?.session) {
      intents.delete(key);
      await bestEffort("sign out rejected session", app.auth.signOut());
      notifySessionExpired();
      throw new Error("登录状态已过期，请重新登录。");
    }
    try {
      result = await invoke();
    } catch (retryErr) {
      intents.delete(key);
      const retryMsg = errorText(retryErr);
      if (AUTH_ERROR_RE.test(retryMsg)) {
        await bestEffort("sign out rejected session", app.auth.signOut());
        notifySessionExpired();
        throw new Error("登录状态已过期，请重新登录。");
      }
      throw retryErr instanceof Error ? retryErr : new Error(retryMsg);
    }
  }
  if (epoch !== sessionEpoch) throw new Error("登录状态已变化，请重新打开当前事项。");
  const payload = result.result as {
    data?: T;
    error?: { message: string; contactBlockId?: string };
  };
  if (payload?.error) {
    intents.delete(key);
    if (payload.error.contactBlockId) {
      throw Object.assign(new Error(payload.error.message), {
        contactBlockId: payload.error.contactBlockId,
      });
    }
    if (!["identityStatus", "authorizeIdentityReview", "acceptCharter"].includes(op)) {
      const checkSession = () => {
        if (epoch !== sessionEpoch) throw new Error("登录状态已变化，请重新打开当前事项。");
      };
      const retry = await resolveIdentityAccess(
        payload.error.message,
        (method, fields) => {
          checkSession();
          return call(method, fields);
        },
        resumed,
      );
      if (retry) {
        checkSession();
        return call<T>(op, input, operationId, true);
      }
    }
    throw new Error(payload.error.message);
  }
  if (!payload || !("data" in payload)) throw new Error("服务暂时没有返回结果，请稍后重试。");
  intents.delete(key);
  const boot = payload.data as Partial<Bootstrap>;
  if (op === "bootstrap") {
    reviewTicket = boot?.bridgeTicket;
    reviewMode = !!boot?.review?.isolated;
  }
  if (Array.isArray(boot?.connections))
    localAssistants = new Set(
      boot.connections
        .filter((c) => c.settings.execution === "local")
        .flatMap((c) => c.assistant_ids),
    );
  if (
    (reviewTicket || localRuntime.ready) &&
    typeof input.assistantId === "string" &&
    localAssistants.has(input.assistantId) &&
    op !== "contactFeedback" &&
    !["bootstrap", "state", "businessRead", "assetUrl", "draft", "preferences"].includes(op)
  )
    void bestEffort(
      "wake local runner",
      localRuntime.ready ? localRuntime.action("wake") : wakeReviewRunner(),
    );
  if (op === "createAssistant" && localRuntime.ready) {
    const id = (payload.data as unknown as Thread).assistant.id;
    await localRuntime.action("setup", { assistantId: id });
  }
  return payload.data as T;
}
export async function bootstrap() {
  let boot = await call<Bootstrap>("bootstrap");
  if (!boot.review?.isolated) {
    const local = await localRuntime.ensure();
    if (local) {
      if (local.paired) boot = await call<Bootstrap>("bootstrap");
      boot.localCodex = local;
    }
  }
  return boot;
}
export async function reconnectLocalRuntime() {
  localRuntime.invalidate();
  return bootstrap();
}
export async function upload(assistantId: string, file: File) {
  const intent = await call<Asset>("assetIntent", {
    assistantId,
    name: file.name,
    size: file.size,
    mime: file.type,
  });
  const slash = intent.cloud_path.indexOf("/");
  const { data, error } = await (await cloud()).storage
    .from(intent.cloud_path.slice(0, slash))
    .upload(intent.cloud_path.slice(slash + 1), file, { contentType: file.type, upsert: false });
  if (error) throw new Error(error.message);
  return call<Asset>("assetCommit", { assistantId, id: intent.id, fileId: data.fullPath });
}

export const cloudClient = { call, bootstrap, login, logout, upload };

export async function assetLink(assistantId: string, id: string): Promise<string> {
  const result = await call<{ url?: string; bucket?: string; path?: string }>("assetUrl", {
    assistantId,
    id,
  });
  if (result.url) return result.url;
  if (!result.bucket || !result.path) throw new Error("素材地址暂不可用。");
  const { data, error } = await (await cloud()).storage
    .from(result.bucket)
    .createSignedUrl(result.path, 120);
  if (error) throw new Error(error.message);
  const url = (data as unknown as { fullSignedURL?: string }).fullSignedURL;
  if (!url) throw new Error("素材地址暂不可用。");
  return url;
}

export async function opsBrokerMaterialLink(
  brokerId: string,
  slot: string,
): Promise<{ url: string; mime?: string; name?: string }> {
  const result = await call<{
    url?: string;
    bucket?: string;
    path?: string;
    mime?: string;
    name?: string;
  }>("opsBrokerMaterial", { id: brokerId, slot });
  if (result.url) return { url: result.url, mime: result.mime, name: result.name };
  if (!result.bucket || !result.path) throw new Error("证照地址暂不可用。");
  const { data, error } = await (await cloud()).storage
    .from(result.bucket)
    .createSignedUrl(result.path, 120);
  if (error) throw new Error(error.message);
  const url = (data as unknown as { fullSignedURL?: string }).fullSignedURL;
  if (!url) throw new Error("证照地址暂不可用。");
  return { url, mime: result.mime, name: result.name };
}

export async function opsListingEvidenceLink(
  listingId: string,
): Promise<{ url: string; mime?: string; name?: string }> {
  const result = await call<{
    url?: string;
    bucket?: string;
    path?: string;
    mime?: string;
    name?: string;
  }>("opsListingEvidence", { id: listingId });
  if (result.url) return { url: result.url, mime: result.mime, name: result.name };
  if (!result.bucket || !result.path) throw new Error("产权核验材料暂不可用。");
  const { data, error } = await (await cloud()).storage
    .from(result.bucket)
    .createSignedUrl(result.path, 120);
  if (error) throw new Error(error.message);
  const url = (data as unknown as { fullSignedURL?: string }).fullSignedURL;
  if (!url) throw new Error("产权核验材料暂不可用。");
  return { url, mime: result.mime, name: result.name };
}

async function wakeReviewRunner() {
  if (!reviewTicket) return;
  let expires = 0;
  try {
    expires = JSON.parse(
      atob((reviewTicket.split(".")[0] || "").replaceAll("-", "+").replaceAll("_", "/")),
    ).expires;
  } catch {
    expires = 0;
  }
  if (Date.now() >= expires - 5000) await bootstrap();
  if (!reviewTicket) return;
  const response = await fetch(
    `/soulmate-runtime/wake?ticket=${encodeURIComponent(reviewTicket)}`,
    { method: "POST" },
  );
  if (!response.ok) throw new Error("本机执行器暂未连接。");
}
