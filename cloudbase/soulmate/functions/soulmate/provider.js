const crypto = require("node:crypto");
const dns = require("node:dns");
const https = require("node:https");
const net = require("node:net");

function publicAddress(address) {
  if (net.isIPv4(address)) {
    const [a, b] = address.split(".").map(Number);
    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 192 && b === 0)
    );
  }
  // Accept global unicast only. IPv4-mapped and local IPv6 are deliberately excluded.
  return net.isIPv6(address) && /^[23][0-9a-f]{3}:/i.test(address);
}
function endpoint(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw Error("请填写有效的 HTTPS 服务地址。");
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.port && url.port !== "443") ||
    !url.hostname.includes(".") ||
    /\.(local|internal|localhost)$/i.test(url.hostname) ||
    (net.isIP(url.hostname) && !publicAddress(url.hostname))
  ) {
    throw Error("模型连接需要可公开访问的 HTTPS 服务地址。");
  }
  return new URL(`${url.href.replace(/\/$/, "")}/chat/completions`);
}
function secretBox(key) {
  const bytes = Buffer.from(key || "", "base64");
  if (bytes.length !== 32) throw Error("连接密钥保护尚未配置，请联系管理员。");
  return {
    seal(text) {
      const nonce = crypto.randomBytes(12),
        cipher = crypto.createCipheriv("aes-256-gcm", bytes, nonce);
      return Buffer.concat([
        nonce,
        cipher.update(text, "utf8"),
        cipher.final(),
        cipher.getAuthTag(),
      ]).toString("base64");
    },
    open(value) {
      const raw = Buffer.from(value, "base64");
      if (raw.length < 29) throw Error("连接密钥不可用，请重新保存。");
      const decipher = crypto.createDecipheriv("aes-256-gcm", bytes, raw.subarray(0, 12));
      decipher.setAuthTag(raw.subarray(-16));
      return Buffer.concat([decipher.update(raw.subarray(12, -16)), decipher.final()]).toString(
        "utf8",
      );
    },
  };
}
function completion(settings, token, messages) {
  const url = endpoint(settings.baseUrl);
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      model: settings.model,
      messages,
      max_tokens: settings.maxTokens || 1800,
      ...(settings.reasoningEffort ? { reasoning_effort: settings.reasoningEffort } : {}),
      ...(settings.thinkingMode ? { thinking: { type: settings.thinkingMode } } : {}),
    });
    const request = https.request(
      url,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
          "content-length": Buffer.byteLength(body),
        },
        lookup(host, options, callback) {
          dns.lookup(host, { all: true }, (error, addresses) => {
            if (error) return callback(error);
            if (!addresses.length || addresses.some((item) => !publicAddress(item.address)))
              return callback(Error("服务地址不能指向内部网络。"));
            if (options.all) callback(null, addresses);
            else callback(null, addresses[0].address, addresses[0].family);
          });
        },
      },
      (response) => {
        let text = "",
          bytes = 0;
        response.on("data", (chunk) => {
          bytes += chunk.length;
          if (bytes > 1024 * 1024) request.destroy(Error("模型回复过长，请缩短问题后重试。"));
          else text += chunk.toString("utf8");
        });
        response.on("end", () => {
          if (response.statusCode < 200 || response.statusCode >= 300)
            return reject(Error("模型连接未完成请求，请检查连接配置后重试。"));
          try {
            const choice = JSON.parse(text)?.choices?.[0];
            if (choice?.finish_reason === "length") throw Error();
            const content = choice?.message?.content;
            if (typeof content !== "string" || !content.trim()) throw Error();
            resolve(content);
          } catch {
            reject(Error("模型没有返回可显示的回复，请重试。"));
          }
        });
        response.on("error", () => reject(Error("模型连接中断，请重试。")));
      },
    );
    const timeout = setTimeout(() => request.destroy(Error("模型回复超时，请重试。")), 45000);
    request.on("close", () => clearTimeout(timeout));
    request.on("error", (error) =>
      reject(
        Error(
          error.message.includes("内部网络")
            ? error.message
            : "模型连接失败，请检查连接配置后重试。",
        ),
      ),
    );
    request.end(body);
  });
}
module.exports = { publicAddress, endpoint, secretBox, completion };
