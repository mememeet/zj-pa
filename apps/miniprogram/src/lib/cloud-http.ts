import cloudbase from "@cloudbase/js-sdk";
import { wechatSession } from "./cloud-session";
import { replyTimeout, streamSend } from "./reply-stream";

const app = cloudbase.init({
  env: __SOULMATE_ENV__,
  region: __SOULMATE_REGION__,
  accessKey: __SOULMATE_ACCESS_KEY__,
  endPointMode: "GATEWAY",
  auth: { detectSessionInUrl: false },
});
const ensureSession = wechatSession(app.auth);
let resetSession: (() => void) | undefined;
let sessionReady = false;
app.auth.onAuthStateChange((event) => {
  if (event === "SIGNED_IN") sessionReady = true;
  else if (event === "SIGNED_OUT" && sessionReady) {
    sessionReady = false;
    resetSession?.();
  }
});

// Distinct channel names keep a late teardown from closing a new page's stream.
let subscription = 0;
// Only a revision is observed. The normal business reads enforce current access.
export async function watchChanges(key: string, refresh: () => void) {
  await ensureSession();
  const client = app.realtime();
  const channel = client.channel("soulmate-" + ++subscription);
  let last = "";
  channel.on(
    "postgres_changes",
    { event: "*", schema: "public", table: "soulmate_web_signal", filter: "key=eq." + key },
    ({ new: row }) => {
      if (!row || !("key" in row) || row.key !== key || !("revision" in row)) return;
      const revision = String(row.revision);
      if (revision === last) return;
      last = revision;
      refresh();
    },
  );
  channel.subscribe((status) => {
    // A change can commit between the first read and joining, or during a reconnect.
    if (status === "SUBSCRIBED") refresh();
  });
  return () => {
    void client.removeChannel(channel).catch(() => undefined);
  };
}

export async function invoke(
  request: {
    op: string;
    input: Record<string, unknown>;
    requestId: string;
    guard?: () => void;
    onSignOut?: () => void;
  },
  onPreview?: (text: string) => void,
) {
  const { guard, onSignOut, ...data } = request;
  guard?.();
  await ensureSession();
  sessionReady = true;
  if (onSignOut) resetSession = onSignOut;
  guard?.();
  const name = __SOULMATE_FUNCTION__;
  let timeout = replyTimeout;
  const preview =
    __SOULMATE_REPLY_STREAM__ &&
    data.op === "send" &&
    Array.isArray(data.input.assets) &&
    !data.input.assets.length &&
    onPreview;
  if (preview && wx.canIUse("RequestTask.onChunkReceived")) {
    const start = Date.now();
    try {
      const { accessToken } = await app.auth.getAccessToken();
      guard?.();
      if (accessToken) {
        const response = await streamSend(
          `https://${__SOULMATE_ENV__}.api.tcloudbasegateway.com/v1/functions/soulmate-chat-stream?webfn=true`,
          accessToken,
          data,
          preview,
        );
        guard?.();
        return response;
      }
    } catch {
      guard?.();
      // The request id and payload must stay identical across transports.
      preview("");
      // A stream that exhausted the send timeout should go straight to reconciliation.
      timeout -= Math.max(0, Date.now() - start);
      if (timeout <= 0) throw Error("尚未确认送达");
    }
  }
  guard?.();
  return app.callFunction({ name, data }, undefined, { timeout });
}

export async function uploadObject(cloudPath: string, file: { path: string; mime: string }) {
  await ensureSession();
  const slash = cloudPath.indexOf("/");
  if (slash <= 0) throw Error("素材暂时无法上传，请稍后重试。");
  const { data, error } = await app.storage
    .from(cloudPath.slice(0, slash))
    .upload(cloudPath.slice(slash + 1), wx.getFileSystemManager().readFileSync(file.path), {
      contentType: file.mime,
      upsert: false,
    });
  if (error || !data) throw Error("素材上传未完成，请重试。");
  return data.fullPath;
}

export async function transcribe(audio: string) {
  await ensureSession();
  const response = await app.callFunction(
    { name: __SPEECH_FUNCTION__, data: { audio } },
    undefined,
    { timeout: 17000 },
  );
  const result = response.result as
    | { data?: { text?: string }; error?: { message?: string } }
    | undefined;
  if (typeof result?.data?.text !== "string")
    throw Error(result?.error?.message || "语音识别暂不可用");
  return result.data.text;
}
