import type {
  Asset,
  Bootstrap,
  BrokerMaterialRef,
  BrokerMaterialSlot,
  Thread,
} from "@rakazo/contracts/soulmate-client";
import { clearConsent, handleAccessError, isAccessDenied } from "./auth";
import type { BrokerStepVerifyResult } from "./broker-onboarding";
import { feedback } from "./feedback";
import { applyTheme } from "./theme";
import { invoke, previewAsset, uploadBytes, uploadObject } from "./transport";

export type { Asset, Bootstrap, Thread };

let epoch = 0;
const intents = new Map<string, string>();
type Preview = (text: string) => void;
type Access = "interactive" | "background" | "resumed";
const sending = new Map<string, { result: Promise<unknown>; previews: Set<Preview> }>();
let session: Bootstrap | undefined;
const observers = new Set<() => void>();
export function sessionVersion() {
  return epoch;
}
function checkSession(started: number) {
  if (started !== epoch) throw Error("登录状态已变化，请重新打开。");
}
export async function requestId() {
  const started = epoch;
  const { randomValues } = await wx.getRandomValues({ length: 16 });
  checkSession(started);
  const bytes = new Uint8Array(randomValues);
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (n) => n.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
export function submitContactFeedback(assistantId: string, blockId: string) {
  return call<{ submitted: boolean }>("contactFeedback", {
    action: "submit",
    assistantId,
    blockId,
  });
}
export function boot() {
  return session;
}
export function observe(fn: () => void) {
  observers.add(fn);
  return () => observers.delete(fn);
}
export function reset() {
  epoch++;
  clearConsent();
  session = undefined;
  intents.clear();
  sending.clear();
  observers.forEach((fn) => {
    fn();
  });
}
export function appearance(
  value = session?.preferences.appearance || wx.getStorageSync("soulmate:appearance") || "system",
) {
  return applyTheme(value);
}
function sendKey(op: string, input: Record<string, unknown>) {
  const fields = Object.keys(input).sort();
  return JSON.stringify([op, Object.fromEntries(fields.map((k) => [k, input[k]]))]);
}
export function acknowledgeSend(input: Record<string, unknown>, id?: string) {
  const key = sendKey("send", input);
  if (!id || intents.get(key) === id) intents.delete(key);
}
export async function readChatOverview<T>(
  op: "brokerMatch" | "directConnect",
  assistantId: string,
  manual: boolean,
) {
  const input = { assistantId, action: "overview" };
  if (manual) return call<T>(op, input);
  if (session?.credit?.charter_accepted === false) return;
  // A missing or stale summary still needs a server check. Clear old cards on refusal.
  try {
    return await call<T>(op, input, undefined, undefined, "background");
  } catch (error) {
    if (!isAccessDenied(error)) throw error;
  }
}
export class UnconfirmedSend extends Error {
  constructor() {
    super("尚未确认送达");
  }
}

export async function call<T = Thread>(
  op: string,
  input: Record<string, unknown> = {},
  id?: string,
  onPreview?: Preview,
  access: Access = "interactive",
): Promise<T> {
  // A state read after a lost receipt must never join a read started before the send.
  if (!["send", "overviewSend", "retryRun", "retryJob", "cancelRun"].includes(op))
    return execute<T>(op, input, JSON.stringify([op, input]), id, onPreview, access);

  const key = sendKey(op, input);
  const flightKey = (request?: string) => JSON.stringify([key, request, access]);
  const flight = flightKey(id);
  const pending = sending.get(flight) ?? (!id && sending.get(flightKey(intents.get(key))));
  if (pending) {
    if (onPreview) pending.previews.add(onPreview);
    return pending.result as Promise<T>;
  }
  const previews = new Set<Preview>();
  if (onPreview) previews.add(onPreview);
  const show = (text: string) => {
    for (const notify of previews) notify(text);
  };
  const snapshot = { ...input };
  if (Array.isArray(input.assets)) snapshot.assets = [...input.assets];
  const result = execute<T>(op, snapshot, key, id, onPreview && show, access);
  sending.set(flight, { result, previews });
  try {
    return await result;
  } finally {
    if (sending.get(flight)?.result === result) sending.delete(flight);
  }
}

async function execute<T>(
  op: string,
  input: Record<string, unknown>,
  key: string,
  id: string | undefined,
  onPreview: Preview | undefined,
  access: Access,
): Promise<T> {
  const started = epoch;
  const guard = () => checkSession(started);
  const operation = id || intents.get(key) || (await requestId());
  guard();
  intents.set(key, operation);
  const forget = () => {
    if (intents.get(key) === operation) intents.delete(key);
  };
  const uncertain = () => {
    if (op === "send") throw new UnconfirmedSend();
    throw Error("服务暂时不可用，请稍后重试。");
  };
  // The HTTP subpackage can load or reconnect after logout. Its guard stays local.
  const request = {
    op,
    input,
    requestId: operation,
    ...(__SOULMATE_HTTP_AUTH__ && { guard, onSignOut: reset }),
  };
  const response = await invoke(
    request,
    onPreview
      ? (text) => {
          if (started === epoch) onPreview(text);
        }
      : undefined,
  ).catch((error) => {
    guard();
    if (op === "send") return uncertain();
    throw error;
  });
  guard();
  if (!response?.result || typeof response.result !== "object") return uncertain();
  const payload = response.result as {
    data?: T;
    error?: { message: string; contactBlockId?: string };
  };
  if (payload?.error) {
    forget();
    if (payload.error.contactBlockId) {
      throw Object.assign(new Error(payload.error.message), {
        contactBlockId: payload.error.contactBlockId,
      });
    }
    if (
      access !== "background" &&
      ![
        "acceptCharter",
        "identityStatus",
        "requestIdentityReview",
        "authorizeIdentityReview",
      ].includes(op)
    ) {
      const retry = await handleAccessError(
        payload.error.message,
        (method, fields) => {
          guard();
          return call(method, fields);
        },
        access === "resumed",
      );
      if (retry) {
        guard();
        return execute<T>(op, input, key, operation, onPreview, "resumed");
      }
    }
    throw Error(payload.error.message);
  }
  if (!("data" in payload) || (op === "send" && payload.data == null)) return uncertain();
  forget();
  if (
    op === "cancelRun" &&
    (payload.data as Thread)?.runs?.some(
      (run) => run.id === input.runId && run.status === "cancelled",
    )
  )
    intents.delete(sendKey("retryRun", input));
  const value = payload.data as unknown as
    | (Partial<Bootstrap> & { assistant?: Thread["assistant"]; state?: Thread })
    | undefined;
  if (op === "acceptCharter" && value?.credit && session) {
    session.credit = value.credit;
    observers.forEach((fn) => {
      fn();
    });
  }
  if (op === "bootstrap" || (value?.assistants && value?.preferences)) {
    session = value as Bootstrap;
    observers.forEach((fn) => {
      fn();
    });
  }
  // A completed turn may rename the conversation without returning a new bootstrap.
  const current = value?.assistant || value?.state?.assistant;
  const stored = current && session?.assistants?.find((a) => a.id === current.id);
  if (
    current &&
    stored &&
    current.role === stored.role &&
    current.name &&
    !(Date.parse(current.updated_at) < Date.parse(stored.updated_at))
  ) {
    Object.assign(stored, current);
    for (const notify of observers) notify();
  }
  return payload.data as T;
}
export async function bootstrap() {
  return call<Bootstrap>("bootstrap");
}
function formatToastError(error: unknown): string {
  const raw =
    error instanceof Error
      ? error.message
      : error && typeof error === "object"
        ? String(
            (error as { message?: unknown; errMsg?: unknown }).message ||
              (error as { errMsg?: unknown }).errMsg ||
              "",
          )
        : typeof error === "string"
          ? error
          : "";
  const trimmed = raw.trim();
  if (!trimmed) return "暂时无法完成，请重试。";
  if (/TIME_LIMIT|timeout|timed out|ETIMEDOUT|ESOCKETTIMEDOUT/i.test(trimmed))
    return "响应时间较长，请稍后刷新查看。";
  if (/cloud\.callFunction:fail|request:fail|Unsupported local fixture/i.test(trimmed))
    return "服务暂时繁忙，请稍后重试。";
  return trimmed;
}
export function toast(error: unknown) {
  const message = formatToastError(error);
  if (/实名待核对|实名核验/.test(message)) {
    feedback(message, "error", {
      label: "查看实名状态",
      run: () => {
        const pages = typeof getCurrentPages === "function" ? getCurrentPages() : [];
        const current = pages[pages.length - 1] as
          | { setData?: (patch: Record<string, unknown>) => void }
          | undefined;
        current?.setData?.({ sheet: "identity", sheetId: "" });
      },
    });
    return;
  }
  feedback(message, "error");
}
export async function upload(
  assistantId: string,
  file: { path: string; name: string; size: number; mime: string },
) {
  const intent = await call<
    Asset & {
      upload?: {
        signedUrl?: string;
        signedURL?: string;
        fullSignedURL?: string;
        token?: string;
        path?: string;
      };
    }
  >("assetIntent", {
    assistantId,
    name: file.name,
    size: file.size,
    mime: file.mime,
  });
  const url = intent.upload?.fullSignedURL || intent.upload?.signedUrl || intent.upload?.signedURL;
  let fileId = intent.cloud_path;
  if (url && /^https:\/\//.test(url)) await uploadBytes(url, file);
  else if (__SOULMATE_HTTP_AUTH__) fileId = await uploadObject(intent.cloud_path, file);
  else throw Error("云端上传授权暂不可用。");
  return call<Asset>("assetCommit", { assistantId, id: intent.id, fileId });
}
export async function openAsset(assistantId: string, asset: Asset) {
  const { url } = await call<{ url: string }>("assetUrl", { assistantId, id: asset.id });
  return previewAsset(url, asset);
}
export async function uploadBrokerMaterial(
  slot: BrokerMaterialSlot,
  file: { path: string; name: string; size: number; mime: string },
) {
  const intent = await call<
    BrokerMaterialRef & {
      cloud_path: string;
      upload?: {
        signedUrl?: string;
        signedURL?: string;
        fullSignedURL?: string;
      };
    }
  >("brokerMaterialIntent", {
    slot,
    name: file.name,
    size: file.size,
    mime: file.mime,
  });
  const url = intent.upload?.fullSignedURL || intent.upload?.signedUrl || intent.upload?.signedURL;
  let fileId = intent.cloud_path;
  if (url && /^https:\/\//.test(url)) await uploadBytes(url, file);
  else if (__SOULMATE_HTTP_AUTH__) fileId = await uploadObject(intent.cloud_path, file);
  else throw Error("云端上传授权暂不可用。");
  return call<BrokerMaterialRef>("brokerMaterialCommit", { id: intent.id, fileId });
}
export interface BrokerOcrResult {
  provider: string;
  slot: "id_card_front" | "id_card_back" | "qualification_cert";
  ok: boolean;
  name?: string;
  idNumber?: string;
  validUntil?: string;
  authority?: string;
  certType?: "national_broker" | "national_associate" | "local_card";
  certNo?: string;
  holderName?: string;
  warnings?: string[];
  reason?: string;
}
export async function ocrBrokerMaterial(
  slot: "id_card_front" | "id_card_back" | "qualification_cert",
  materialId: string,
) {
  return call<BrokerOcrResult>("brokerOcrMaterial", { slot, materialId });
}
export async function verifyBrokerStep(payload: Record<string, unknown>) {
  return call<BrokerStepVerifyResult>("brokerVerifyStep", payload);
}
export async function previewBrokerMaterial(id: string) {
  const data = await call<{ url: string; mime?: string; name?: string }>("brokerMaterialUrl", {
    id,
  });
  if (data.mime?.startsWith("image/") || !data.mime) {
    await wx.previewImage({ urls: [data.url], current: data.url });
    return;
  }
  await previewAsset(data.url, {
    name: data.name || "证照文件",
    mime: data.mime,
  });
}
