import { parentPort, workerData } from "node:worker_threads";
import { account } from "./account.mjs";
import { executePending } from "./execute.mjs";

const c = await account(workerData.session, workerData.model);
const controller = new AbortController();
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
    const result = await executePending(c, { signal: controller.signal });
    if (result.receipts.length) parentPort.postMessage({ type: "changed" });
    if (result.more) requested = true;
    if (result.wakeAt)
      backup = setTimeout(
        () => void drain(),
        Math.max(1000, Date.parse(result.wakeAt) - Date.now()),
      );
  } catch (error) {
    const reason = error.cause || error;
    parentPort.postMessage({
      type: "failed",
      operation: reason.operation || "execute",
      code: reason.code || reason.name,
    });
  } finally {
    busy = false;
    if (controller.signal.aborted) process.exit(0);
    if (requested) {
      requested = false;
      queueMicrotask(() => void drain());
    }
  }
}
parentPort.on("message", async (m) => {
  if (m.type === "stop") {
    controller.abort();
    clearTimeout(backup);
    if (!busy) process.exit(0);
    return;
  }
  if (m.type === "wake") void drain();
  if (m.type === "session") {
    try {
      c.refreshSession(m.accessToken);
    } catch {
      parentPort.postMessage({ type: "failed" });
    }
  }
  if (m.type === "setup") {
    try {
      await c.setup(m.assistantId);
      parentPort.postMessage({ type: "setup", id: m.id });
    } catch {
      parentPort.postMessage({ type: "setup", id: m.id, error: true });
    }
  }
});
parentPort.postMessage({ type: "ready", userKey: c.userKey });
