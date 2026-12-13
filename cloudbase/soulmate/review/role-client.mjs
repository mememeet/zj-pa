import { createHmac, randomUUID } from "node:crypto";
import { parentPort, workerData } from "node:worker_threads";
import { client, config } from "./client.mjs";
import { executePending } from "./execute.mjs";

const c = await client(workerData.role);
async function drainCloud() {
  const payload = JSON.stringify({
    owner: c.account.uid,
    expires: Date.now() + 60000,
    nonce: randomUUID(),
  });
  const signature = createHmac("sha256", (await config()).encryptionKey)
    .update(`wake\n${payload}`)
    .digest("base64url");
  const response = await c.app.callFunction(
    { name: "soulmate-agent-runtime", data: { soulmateWake: payload, signature } },
    undefined,
    { timeout: 180000 },
  );
  if (response.result?.error) throw Error(response.result.error.message);
  if (!response.result?.data?.accepted) throw Error("Cloud execution was not accepted");
  return { receipts: [] };
}
parentPort.postMessage({ ready: true });
parentPort.on("message", async (m) => {
  try {
    const data = m.drain
      ? await (workerData.cloud ? drainCloud() : executePending(c))
      : m.worker
        ? await c.worker(m.op, m.input)
        : await c.call(m.op, m.input, m.requestId);
    parentPort.postMessage({ id: m.id, data });
  } catch (e) {
    parentPort.postMessage({ id: m.id, error: e.message });
  }
});
