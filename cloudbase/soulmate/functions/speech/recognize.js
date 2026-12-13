const { createHmac, randomUUID } = require("node:crypto");

function escapeValue(value) {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
  );
}
function tokenUrl(env) {
  const params = {
    Action: "CreateToken",
    Version: "2019-02-28",
    RegionId: "cn-shanghai",
    AccessKeyId: env.NLS_ACCESS_KEY_ID,
    Format: "JSON",
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    SignatureMethod: "HMAC-SHA1",
    SignatureVersion: "1.0",
    SignatureNonce: randomUUID(),
  };
  const query = Object.keys(params)
    .sort()
    .map((k) => k + "=" + escapeValue(params[k]))
    .join("&");
  const signature = createHmac("sha1", env.NLS_ACCESS_KEY_SECRET + "&")
    .update("GET&%2F&" + escapeValue(query))
    .digest("base64");
  return (
    "https://nls-meta.cn-shanghai.aliyuncs.com/?" + query + "&Signature=" + escapeValue(signature)
  );
}
const failure = (message) => ({ error: { message } });
function createRecognizer(env, send) {
  let token, refreshing;
  const active = new Set();
  async function getToken() {
    if (token && token.ExpireTime > Date.now() / 1000 + 90) return token.Id;
    if (!refreshing)
      refreshing = (async () => {
        const res = await send(tokenUrl(env), {
          signal: AbortSignal.timeout(4000),
          redirect: "error",
        });
        if (!res.ok) throw Error("token");
        const payload = await res.json();
        if (!payload.Token?.Id || !(payload.Token.ExpireTime > Date.now() / 1000))
          throw Error("token");
        token = payload.Token;
        return token.Id;
      })().finally(() => {
        refreshing = undefined;
      });
    return refreshing;
  }
  return async (uid, event) => {
    if (!uid || typeof uid !== "string") return failure("请登录后使用语音");
    if (!env.NLS_APP_KEY || !env.NLS_ACCESS_KEY_ID || !env.NLS_ACCESS_KEY_SECRET)
      return failure("语音未接通，可用键盘听写");
    const encoded = event?.audio;
    if (
      typeof encoded !== "string" ||
      encoded.length > 350000 ||
      encoded.length < 128 ||
      encoded.length % 4 !== 0 ||
      /[^A-Za-z0-9+/=]/.test(encoded)
    )
      return failure("录音无效，请重试");
    const audio = Buffer.from(encoded, "base64");
    if (
      audio.toString("base64") !== encoded ||
      !(audio.subarray(0, 3).toString() === "ID3" || (audio[0] === 255 && (audio[1] & 224) === 224))
    )
      return failure("录音格式不支持");
    if (active.has(uid) || active.size >= 2) return failure("语音繁忙，请稍后再试");
    active.add(uid);
    try {
      const url = new URL("https://nls-gateway-cn-shanghai.aliyuncs.com/stream/v1/asr");
      url.search = new URLSearchParams({
        appkey: env.NLS_APP_KEY,
        format: "mp3",
        sample_rate: "16000",
        enable_punctuation_prediction: "true",
        enable_inverse_text_normalization: "true",
      }).toString();
      const key = await getToken();
      const res = await send(url, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream", "X-NLS-Token": key },
        body: audio,
        signal: AbortSignal.timeout(9500),
        redirect: "error",
      });
      const result = await res.json();
      if (!res.ok || result.status !== 20000000) {
        if (result.status === 40000001 || res.status === 401) token = undefined;
        return failure("语音识别失败，请稍后再试");
      }
      return { data: { text: typeof result.result === "string" ? result.result.trim() : "" } };
    } catch {
      return failure("暂时无法识别，请稍后重试");
    } finally {
      active.delete(uid);
    }
  };
}
module.exports = { createRecognizer };
