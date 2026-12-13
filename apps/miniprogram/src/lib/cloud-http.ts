import cloudbase from "@cloudbase/js-sdk";
import { wechatSession } from "./cloud-session";
import { streamSend } from "./reply-stream";

const app = cloudbase.init({
  env: __SOULMATE_ENV__,
  region: __SOULMATE_REGION__,
  accessKey: __SOULMATE_ACCESS_KEY__,
  endPointMode: "GATEWAY",
  auth: { detectSessionInUrl: false },
});
const ensureSession = wechatSession(app.auth);

export async function invoke(
  data: {
    op: string;
    input: Record<string, unknown>;
    requestId: string;
  },
  onPreview?: (text: string) => void,
) {
  await ensureSession();
  const name = __SOULMATE_FUNCTION__;
  const preview =
    __SOULMATE_REPLY_STREAM__ &&
    data.op === "send" &&
    Array.isArray(data.input.assets) &&
    !data.input.assets.length &&
    onPreview;
  if (preview && wx.canIUse("RequestTask.onChunkReceived")) {
    try {
      const { accessToken } = await app.auth.getAccessToken();
      if (accessToken) {
        return await streamSend(
          `https://${__SOULMATE_ENV__}.api.tcloudbasegateway.com/v1/functions/soulmate-chat-stream?webfn=true`,
          accessToken,
          data,
          preview,
        );
      }
    } catch {
      // The request id and payload must stay identical across transports.
      preview("");
    }
  }
  return app.callFunction({ name, data }, undefined, { timeout: 180000 });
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
