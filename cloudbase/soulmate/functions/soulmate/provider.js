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
const WEB_SEARCH_CLASSES = new Set([
  "all",
  "academic",
  "social",
  "library",
  "finance",
  "code",
  "ecommerce",
  "medical",
]);
const WEB_SEARCH_TOOL = {
  type: "function",
  function: {
    name: "web_search",
    description:
      "用于信息检索的网络搜索，可查询楼盘开发商、物业、交房进展、周边配套与公开政策等公开资料。",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "要搜索的公开内容或楼盘关键词，不含私人预算、底价或联系方式",
        },
        classes: {
          type: "array",
          items: { type: "string", enum: [...WEB_SEARCH_CLASSES] },
          description: "要关注的搜索领域，默认 all",
        },
      },
      required: ["query"],
    },
  },
};

function postJson(url, token, payload, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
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
            resolve(JSON.parse(text));
          } catch {
            reject(Error("模型没有返回可显示的回复，请重试。"));
          }
        });
        response.on("error", () => reject(Error("模型连接中断，请重试。")));
      },
    );
    const timeout = setTimeout(() => request.destroy(Error("模型回复超时，请重试。")), timeoutMs);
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

async function postCompletion(url, token, payload) {
  const parsed = await postJson(url, token, payload, 45000);
  const choice = parsed?.choices?.[0];
  if (!choice || choice.finish_reason === "length") {
    throw Error("模型没有返回可显示的回复，请重试。");
  }
  return choice;
}

async function webSearch(settings, token, input = {}) {
  const query = String(input?.query || "")
    .trim()
    .slice(0, 200);
  if (!query) return { ok: false, query: "", message: "请提供需要检索的公开关键词。" };
  const classes = Array.isArray(input?.classes)
    ? input.classes.filter((c) => typeof c === "string" && WEB_SEARCH_CLASSES.has(c))
    : [];
  // Validate baseUrl through endpoint() to preserve the same public-HTTPS SSRF guard.
  const base = endpoint(settings.baseUrl).href.replace(/\/chat\/completions$/, "");
  const formulaUrl = new URL(`${base}/formulas/moonshot/web-search:latest/fibers`);
  try {
    const res = await postJson(
      formulaUrl,
      token,
      {
        name: "web_search",
        arguments: JSON.stringify({ query, ...(classes.length ? { classes } : {}) }),
      },
      25000,
    );
    const output = res?.context?.output;
    if (res?.status === "succeeded" && typeof output === "string" && output.trim()) {
      return {
        ok: true,
        query,
        source: "联网公开资料",
        results: output.trim().slice(0, 6000),
      };
    }
    return {
      ok: false,
      query,
      message: "未检索到可用公开资料，请仅依据站内已核实信息回复。",
    };
  } catch {
    return {
      ok: false,
      query,
      message: "联网搜索暂时不可用，请仅依据站内已核实信息回复。",
    };
  }
}

async function completion(settings, token, messages, options = {}) {
  const url = endpoint(settings.baseUrl);
  const enableSearch = settings.webSearch === true;
  const transcript = Array.isArray(messages) ? [...messages] : [];
  const maxRounds = enableSearch ? Math.max(1, Math.min(5, Number(options.maxRounds) || 5)) : 1;
  const maxTokens = Number(options.maxTokens) || settings.maxTokens || 1800;

  for (let round = 0; round < maxRounds; round++) {
    const choice = await postCompletion(url, token, {
      model: settings.model,
      messages: transcript,
      max_tokens: maxTokens,
      ...(settings.reasoningEffort ? { reasoning_effort: settings.reasoningEffort } : {}),
      ...(settings.thinkingMode ? { thinking: { type: settings.thinkingMode } } : {}),
      ...(enableSearch ? { tools: [WEB_SEARCH_TOOL] } : {}),
    });
    const toolCalls = choice?.message?.tool_calls;
    if (
      enableSearch &&
      choice?.finish_reason === "tool_calls" &&
      Array.isArray(toolCalls) &&
      toolCalls.length > 0 &&
      toolCalls.every((tc) => tc?.function?.name === "web_search") &&
      round < maxRounds - 1
    ) {
      transcript.push(choice.message);
      const toolMessages = await Promise.all(
        toolCalls.map(async (tc) => {
          let args = {};
          try {
            args =
              typeof tc?.function?.arguments === "string"
                ? JSON.parse(tc.function.arguments)
                : tc?.function?.arguments || {};
          } catch {
            args = {};
          }
          const searchResult = await webSearch(settings, token, args);
          return {
            role: "tool",
            tool_call_id: tc.id,
            name: "web_search",
            content: JSON.stringify(searchResult),
          };
        }),
      );
      transcript.push(...toolMessages);
      continue;
    }
    const content = choice?.message?.content;
    if (typeof content !== "string" || !content.trim()) {
      throw Error("模型没有返回可显示的回复，请重试。");
    }
    return content;
  }
  throw Error("模型没有返回可显示的回复，请重试。");
}
module.exports = { publicAddress, endpoint, secretBox, completion, webSearch };
