import { randomUUID, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { resolve } from "node:path";

const require = createRequire(new URL("../../../apps/web/package.json", import.meta.url));
const cloudbase = require("@cloudbase/js-sdk");
export const privateConfig = resolve(
  homedir(),
  "Library/Application Support/AnjiaSoulmate/soulmate-web-dev.json",
);
export async function config() {
  return JSON.parse(await readFile(privateConfig, "utf8"));
}
export async function cloudConfig() {
  const text = await readFile(new URL("../../../apps/web/.env.local", import.meta.url), "utf8");
  const env = Object.fromEntries(
    text
      .split("\n")
      .filter((l) => /^[A-Z_]+=/.test(l))
      .map((l) => {
        const i = l.indexOf("=");
        return [
          l.slice(0, i),
          l
            .slice(i + 1)
            .trim()
            .replace(/^['"]|['"]$/g, ""),
        ];
      }),
  );
  return {
    env: env.VITE_SOULMATE_ENV,
    region: env.VITE_SOULMATE_REGION,
    accessKey: env.VITE_SOULMATE_ACCESS_KEY,
  };
}
export async function client(role) {
  const c = await config(),
    account = c.reviewAccounts[role];
  if (!account?.created) throw Error("Review account is not provisioned");
  const app = cloudbase.init({
    ...(await cloudConfig()),
    persistence: "none",
    auth: { detectSessionInUrl: false },
  });
  const { error } = await app.auth.signInWithPassword({
    username: account.username,
    password: account.password,
  });
  if (error) throw Error("Review account login failed");
  const call = async (op, input = {}, requestId = randomUUID()) => {
    const response = await app.callFunction(
      { name: "soulmate-agent-runtime", data: { op, input, requestId } },
      undefined,
      { timeout: 180000 },
    );
    const result = response.result;
    if (result.error) throw Error(result.error.message);
    return result.data;
  };
  const worker = async (op, input = {}) => {
    const payload = { version: 1, issuedAt: Date.now(), nonce: randomUUID(), op, input };
    const bytes = Buffer.from(JSON.stringify(payload));
    return call("worker", {
      message: bytes.toString("base64"),
      signature: sign(null, bytes, account.privateKey).toString("base64"),
    });
  };
  return { app, call, worker, account, group: c.reviewGroup };
}
