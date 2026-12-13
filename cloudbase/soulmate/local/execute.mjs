import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { CodexLocalRuntime } from "../.build/codex-local-runtime.mjs";
import { PiCloudRuntime } from "../.build/function/agent-runtime.mjs";
export async function executePending(c, options = {}) {
  const receipts = [];
  for (let n = 0; n < 12; n++) {
    options.signal?.throwIfAborted();
    const next = await c.worker("next");
    if (next.idle) return { receipts, wakeAt: next.wakeAt };
    const scope = { assistantId: next.assistant_id, jobId: next.id, attemptId: randomUUID() };
    if (!(await c.worker("claim", scope)).claimed) continue;
    const controller = new AbortController(),
      timeout = setTimeout(() => controller.abort(), 150000),
      lease = setInterval(() => {
        void c.worker("lease", scope).catch(() => controller.abort());
      }, 10000);
    try {
      const prepared = await c.worker("context", scope);
      const codex = prepared.runtimeOptions?.localRuntime === "codex";
      const engine = codex
        ? new CodexLocalRuntime({
            effort: "low",
            maxTools: 10,
          })
        : new PiCloudRuntime({ allowPrivate: true, maxTools: 10 });
      let text = "",
        toolCalls = 0,
        assistantTitle = "";
      if (!codex)
        prepared.request.model = {
          ...prepared.request.model,
          baseUrl: "http://127.0.0.1:19281/v1",
          apiKey: (
            await readFile(
              resolve(homedir(), "Library/Application Support/AnjiaSoulmate/local-agent/model.key"),
              "utf8",
            )
          ).trim(),
        };
      prepared.request.executeTool = async (name, input, executionId) => {
        toolCalls++;
        const result = await c.worker("tool", { ...scope, name, input, executionId });
        if (result?.assistantTitle) assistantTitle = result.assistantTitle;
        return result;
      };
      prepared.request.onCheckpoint = (capture) =>
        c.worker("checkpoint", { ...scope, checkpoint: capture() });
      for await (const e of engine.run(prepared.request, {
        signal: options.signal
          ? AbortSignal.any([controller.signal, options.signal])
          : controller.signal,
      }))
        if (e.type === "done") text = e.text;
      await c.worker("finish", {
        ...scope,
        text,
        toolCalls,
        assistantTitle,
        invocation: randomUUID(),
      });
      receipts.push({ kind: next.kind, toolCalls, status: "completed" });
    } catch (error) {
      try {
        await c.worker("fail", scope);
      } catch {}
      receipts.push({ kind: next.kind, status: "failed" });
      throw Error(`Local job failed: ${next.kind}`, { cause: error });
    } finally {
      clearInterval(lease);
      clearTimeout(timeout);
    }
  }
  return { receipts, more: true };
}
