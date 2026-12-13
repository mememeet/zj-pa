import { parentPort, workerData } from "node:worker_threads";
import { client } from "./client.mjs";
import { executePending } from "./execute.mjs";

const role = workerData.role,
  c = await client(role);
let busy = false,
  requested = false,
  backup;
async function drain() {
  if (busy) {
    requested = true;
    return;
  }
  busy = true;
  clearTimeout(backup);
  try {
    const result = await executePending(c);
    for (const row of result.receipts)
      parentPort.postMessage({ type: row.status === "completed" ? "changed" : "failed", role });
    if (result.wakeAt)
      backup = setTimeout(
        () => void drain(),
        Math.max(1000, Date.parse(result.wakeAt) - Date.now()),
      );
  } catch {
    parentPort.postMessage({ type: "failed", role });
  } finally {
    busy = false;
    if (requested) {
      requested = false;
      queueMicrotask(() => void drain());
    }
  }
}
parentPort.on("message", (m) => {
  if (m.type === "wake") void drain();
});
parentPort.postMessage({ type: "ready", role });
