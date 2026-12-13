import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { cloudConfig } from "./cloud-config.mjs";

export async function account(session, model) {
  const config = await cloudConfig();
  let accessToken = session.access_token;
  const subject = (value) => JSON.parse(Buffer.from(value.split(".")[1], "base64url")).sub;
  const call = async (op, input = {}) => {
    const response = await fetch(
      `https://${config.env}.api.tcloudbasegateway.com/v1/functions/soulmate-agent-runtime`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
        body: JSON.stringify({ op, input, requestId: randomUUID() }),
        signal: AbortSignal.timeout(180000),
      },
    );
    const result = await response.json();
    if (!response.ok)
      throw Object.assign(Error("CloudBase 连接已失效，请重新连接本机 Codex。"), {
        operation: op,
        code: result.code || `HTTP_${response.status}`,
      });
    if (result.error)
      throw Object.assign(Error(result.error.message), { operation: op, code: "FUNCTION_ERROR" });
    return result.data;
  };
  // Validate at the CloudBase gateway before using the subject as a local key.
  const initial = await call("bootstrap");
  if (initial.review?.isolated) throw Error("请使用普通账号连接日常工作台。");
  const uid = subject(accessToken);
  if (typeof uid !== "string" || !uid || uid.length > 300) throw Error("无法验证当前账号。");
  const refreshSession = (value) => {
    if (typeof value !== "string" || subject(value) !== uid) throw Error("登录账号已变化。");
    accessToken = value;
  };
  const folder = join(homedir(), "Library/Application Support/AnjiaSoulmate/local-runtime");
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const filename = join(
    folder,
    `${createHash("sha256").update(`${config.env}\n${uid}`).digest("hex")}.json`,
  );
  let key;
  try {
    key = JSON.parse(await readFile(filename, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    const pair = generateKeyPairSync("ed25519");
    key = {
      publicKey: pair.publicKey.export({ type: "spki", format: "pem" }),
      privateKey: pair.privateKey.export({ type: "pkcs8", format: "pem" }),
    };
    try {
      await writeFile(filename, JSON.stringify(key), { mode: 0o600, flag: "wx" });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      key = JSON.parse(await readFile(filename, "utf8"));
    }
  }
  await call("registerRunner", { publicKey: key.publicKey, label: "本机 Codex" });
  const setup = async (assistantId) => {
    const boot = await call("bootstrap");
    const existing = boot.connections.find(
      (c) => c.settings.execution === "local" && c.settings.localRuntime === "codex",
    );
    if (assistantId && !boot.assistants.some((a) => a.id === assistantId))
      throw Error("助理不属于当前账号。");
    const assistantIds = existing
      ? [...new Set([...existing.assistant_ids, ...(assistantId ? [assistantId] : [])])]
      : boot.assistants.map((a) => a.id);
    if (!existing && !boot.assistants.length) return;
    if (!existing || assistantIds.length !== existing.assistant_ids.length)
      await call("saveConnection", {
        ...(existing ? { id: existing.id } : {}),
        label: existing?.label || "本机 Codex",
        settings: {
          execution: "local",
          localRuntime: "codex",
          model: existing?.settings.model || model,
        },
        assistantIds,
      });
  };
  await setup();
  const worker = (op, input = {}) => {
    const bytes = Buffer.from(
      JSON.stringify({ version: 1, issuedAt: Date.now(), nonce: randomUUID(), op, input }),
    );
    return call("worker", {
      message: bytes.toString("base64"),
      signature: sign(null, bytes, key.privateKey).toString("base64"),
    });
  };
  return {
    call,
    worker,
    setup,
    refreshSession,
    userKey: createHash("sha256").update(`${config.env}\n${uid}`).digest("hex"),
  };
}
