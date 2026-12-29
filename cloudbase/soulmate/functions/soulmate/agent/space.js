const { PublicError } = require("../business");
const { DOMAIN_CONFIG, domainSpacePrompt } = require("../domain-space.prompt.ts");

const DOMAINS = new Set(["play", "work", "friends", "food", "anjia"]);
const CHAT_DOMAINS = new Set(["play", "work", "friends", "food"]);

function parseModelJson(raw) {
  const cleaned = String(raw || "")
    .trim()
    .replace(/^```(?:json)?\s*|\s*```$/g, "");
  try {
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === "object" && typeof parsed.reply === "string") {
      return parsed;
    }
  } catch {
    // Fall back to plain reply if model emitted plain text.
  }
  return { reply: cleaned.slice(0, 1000) || "我记下了，你可以继续补充想法。", item: null };
}

function sanitizeExtractedItem(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const title = typeof item.title === "string" ? item.title.trim().slice(0, 80) : "";
  if (!title) return null;
  const kind = item.kind === "offer" ? "offer" : "need";
  const summary = typeof item.summary === "string" ? item.summary.trim().slice(0, 600) : "";
  const city = typeof item.city === "string" ? item.city.trim().slice(0, 30) : "";
  const tags = Array.isArray(item.tags)
    ? item.tags
        .filter((t) => typeof t === "string" && t.trim())
        .map((t) => t.trim().slice(0, 20))
        .slice(0, 6)
    : [];
  return { kind, title, summary, city, tags };
}

function createSpace({ rpc, complete, defaultConnection, box }) {
  async function dispatch(owner, op, arg = {}, requestId) {
    if (op !== "space" || !owner || typeof arg !== "object" || Array.isArray(arg)) {
      throw new PublicError("真我空间参数无效。");
    }
    const action = arg.action;
    if (action === "chat") {
      const domain = String(arg.domain || "").trim();
      const text = typeof arg.text === "string" ? arg.text.trim() : "";
      if (!CHAT_DOMAINS.has(domain)) throw new PublicError("请选择有效的探索领域。");
      if (!text || text.length > 2000) throw new PublicError("请输入 1 至 2000 字的内容。");

      const current = await rpc(owner, "space", { action: "list", domain }, requestId);
      const history = (current.messages || []).slice(-12).map((m) => ({
        role: m.kind === "assistant" ? "assistant" : "user",
        content: m.body,
      }));
      const config = await defaultConnection?.();
      if (!config?.settings || !config.encryptedSecret) {
        throw new PublicError("模型连接尚未配置，请稍后重试。");
      }
      let raw;
      try {
        raw = await complete(
          config.settings,
          box.open(config.encryptedSecret),
          [
            { role: "system", content: domainSpacePrompt(domain, current.items || []) },
            ...history,
            { role: "user", content: text },
          ],
          { maxRounds: 3 },
        );
      } catch (err) {
        throw new PublicError(err?.message || "暂时无法回复，请稍后重试。");
      }
      const parsed = parseModelJson(raw);
      const reply =
        String(parsed.reply || "")
          .trim()
          .slice(0, 1500) || "我已收到，你可以继续说说细节。";
      const extractedItem = sanitizeExtractedItem(parsed.item);

      const saved = await rpc(
        owner,
        "space",
        {
          action: "appendDomainChat",
          domain,
          userText: text,
          assistantReply: reply,
          ...(extractedItem ? { extractedItem } : {}),
        },
        requestId,
      );
      const next = await rpc(owner, "space", { action: "list", domain }, requestId);
      return {
        domain,
        label: DOMAIN_CONFIG[domain].label,
        reply,
        extractedItem: saved.item || null,
        ...next,
      };
    }

    if (
      ![
        "list",
        "upsertItem",
        "setVisibility",
        "deleteItem",
        "connect",
        "roomMessages",
        "sendMessage",
        "closeRoom",
      ].includes(action)
    ) {
      throw new PublicError("未知真我空间操作。");
    }
    if (arg.domain && !DOMAINS.has(arg.domain)) throw new PublicError("领域参数无效。");
    return rpc(owner, "space", arg, requestId);
  }

  return { dispatch };
}

module.exports = { createSpace, parseModelJson, sanitizeExtractedItem };
