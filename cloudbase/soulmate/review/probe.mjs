import { createHmac, randomUUID } from "node:crypto";
import { client, config } from "./client.mjs";

const c = await client("buyer"),
  privateValue = await config(),
  payload = JSON.stringify({
    owner: c.account.uid,
    expires: Date.now() + 60000,
    nonce: randomUUID(),
    probe: true,
    ...(process.argv.includes("--material") ? { material: c.account.assistantId } : {}),
  });
const signature = createHmac("sha256", privateValue.encryptionKey)
  .update(`wake\n${payload}`)
  .digest("base64url");
const result = await c.app.callFunction(
  { name: "soulmate-agent-runtime", data: { soulmateWake: payload, signature } },
  undefined,
  { timeout: 180000 },
);
if (result.result.error) throw Error(result.result.error.message);
console.log(JSON.stringify(result.result.data));
process.exit(0);
