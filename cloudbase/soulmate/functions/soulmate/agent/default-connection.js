const crypto = require("node:crypto");
const { requireValue, string } = require("../requests/normalize");
function createDefaultBinding({ rpc, defaultConnection, box }) {
  const defaultBindings = new Map();
  async function ensureDefaultConnection(owner) {
    if (defaultBindings.has(owner)) return defaultBindings.get(owner);
    const pending = bindDefaultConnection(owner);
    defaultBindings.set(owner, pending);
    try {
      return await pending;
    } finally {
      defaultBindings.delete(owner);
    }
  }
  function settingsMatch(current = {}, desired = {}) {
    const keys = [
      "execution",
      "baseUrl",
      "model",
      "contextWindow",
      "thinkingMode",
      "reasoningEffort",
      "maxTokens",
      "webSearch",
    ];
    return keys.every((key) => current[key] === desired[key]);
  }
  async function bindDefaultConnection(owner) {
    const config = await defaultConnection?.();
    if (!config) return;
    const boot = await rpc(owner, "bootstrap", {});
    const missing = boot.assistants.filter(
      (a) => !boot.connections.some((c) => c.assistant_ids.includes(a.id)),
    );
    const existing = boot.connections.find(
      (c) => c.label === config.label && c.settings.execution === "cloud",
    );
    const desiredSettings = { ...config.settings, execution: "cloud" };
    const needsSync = Boolean(existing && !settingsMatch(existing.settings, desiredSettings));
    if (!missing.length && !needsSync) return;
    requireValue(config.encryptedSecret && config.settings, "默认模型连接尚未配置。");
    box.open(config.encryptedSecret);
    const input = {
      ...(existing ? { id: existing.id } : {}),
      label: string(config.label || "AI模型", 40),
      settings: desiredSettings,
      secret: config.encryptedSecret,
      assistantIds: [...new Set([...(existing?.assistant_ids || []), ...missing.map((a) => a.id)])],
    };
    input._fingerprint = crypto.createHash("sha256").update(JSON.stringify(input)).digest("hex");
    await rpc(owner, "saveConnection", input, crypto.randomUUID());
  }
  return ensureDefaultConnection;
}
module.exports = { createDefaultBinding };
