import type {
  Asset,
  Bootstrap,
  BrokerMaterialRef,
  BrokerMaterialSlot,
  Thread,
} from "@rakazo/contracts/soulmate-client";
import { clearConsent, handleAccessError } from "./auth";
import type { BrokerStepVerifyResult } from "./broker-onboarding";
import { feedback } from "./feedback";
import { applyTheme } from "./theme";
import { invoke, previewAsset, uploadBytes, uploadObject } from "./transport";

export type { Asset, Bootstrap, Thread };

let epoch = 0;
const intents = new Map<string, string>();
let session: Bootstrap | undefined;
const observers = new Set<() => void>();
export async function requestId() {
  const { randomValues } = await wx.getRandomValues({ length: 16 });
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
  observers.forEach((fn) => {
    fn();
  });
}
export function appearance(
  value = session?.preferences.appearance || wx.getStorageSync("soulmate:appearance") || "system",
) {
  return applyTheme(value);
}
export function acknowledgeSend(input: Record<string, unknown>) {
  intents.delete(JSON.stringify(["send", input]));
}
export async function call<T = Thread>(
  op: string,
  input: Record<string, unknown> = {},
  id?: string,
  onPreview?: (text: string) => void,
  resumed = false,
): Promise<T> {
  const started = epoch,
    key = JSON.stringify([op, input]);
  const operation = id || intents.get(key) || (await requestId());
  intents.set(key, operation);
  const response = await invoke(
    { op, input, requestId: operation },
    onPreview
      ? (text) => {
          if (started === epoch) onPreview(text);
        }
      : undefined,
  );
  if (started !== epoch) throw Error("登录状态已变化，请重新打开。");
  if (!response.result || typeof response.result !== "object")
    throw Error("服务暂时不可用，请稍后重试。");
  const payload = response.result as {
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
    if (
      ![
        "acceptCharter",
        "identityStatus",
        "requestIdentityReview",
        "authorizeIdentityReview",
      ].includes(op)
    ) {
      const checkSession = () => {
        if (started !== epoch) throw Error("登录状态已变化，请重新打开。");
      };
      const retry = await handleAccessError(payload.error.message, (method, fields) => {
        checkSession();
        return call(method, fields);
      });
      if (retry && !resumed) {
        checkSession();
        return call<T>(op, input, operation, onPreview, true);
      }
    }
    throw Error(payload.error.message);
  }
  if (!payload || !("data" in payload)) throw Error("服务暂时不可用，请稍后重试。");
  intents.delete(key);
  const value = payload.data as unknown as Partial<Bootstrap> | undefined;
  if (op === "bootstrap" || (value?.assistants && value?.preferences)) {
    session = value as Bootstrap;
    observers.forEach((fn) => {
      fn();
    });
  }
  return payload.data as T;
}
export async function bootstrap() {
  return call<Bootstrap>("bootstrap");
}
export function toast(error: unknown) {
  feedback(error instanceof Error ? error.message : "暂时无法完成，请重试。", "error");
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
