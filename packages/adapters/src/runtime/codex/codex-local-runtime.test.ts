import type { AgentRunRequest, AgentRuntimeEvent } from "@rakazo/adapter-kit";
import { deferred } from "@rakazo/core/test-async";
import { describe, expect, it, vi } from "vitest";
import type { AcpHandlers } from "../acp/acp-connection.js";
import { CodexLocalRuntime } from "./codex-local-runtime.js";

const tool = {
  name: "propose_action",
  description: "Create a pending proposal",
  readOnly: false,
  inputSchema: {
    type: "object",
    properties: { text: { type: "string" } },
    required: ["text"],
    additionalProperties: false,
  },
};
function fixture(turn: (handlers: AcpHandlers) => Promise<void>, sources: string[] = []) {
  const requests: { method: string; params: Record<string, unknown> }[] = [];
  const { promise: exited, resolve: ended } = deferred<Error>();
  const stop = vi.fn(() => ended(Error("stopped")));
  const engine = new CodexLocalRuntime({
    connect: (handlers) => ({
      request: async <T>(method: string, value: unknown): Promise<T> => {
        const params = value as Record<string, unknown>;
        requests.push({ method, params });
        if (method === "config/read") return { config: { mcp_servers: { unrelated: {} } } } as T;
        if (method === "thread/start")
          return { model: "fixture", instructionSources: sources, thread: { id: "isolated" } } as T;
        if (method === "turn/start") void turn(handlers).catch(ended);
        return {} as T;
      },
      notify() {},
      lastHeardAt: () => 0,
      exited,
      stderrTail: () => "",
      stop,
    }),
  });
  const request: AgentRunRequest = {
    runId: "run",
    botId: "assistant",
    threadId: "assistant",
    prompt: "please prepare",
    instructions: "Test",
    history: [],
    tools: [tool],
    usageOperationKind: "answer",
    model: { provider: "codex", id: "fixture" },
    executeTool: vi.fn(async () => ({ ok: true, requiresConfirmation: true })),
  };
  const collect = async (input = request) => {
    const events: AgentRuntimeEvent[] = [];
    for await (const event of engine.run(input)) events.push(event);
    return events;
  };
  return { request, requests, stop, engine, collect };
}
const call = (h: AcpHandlers, id = "native-call") =>
  h.onRequest("item/tool/call", {
    threadId: "isolated",
    turnId: "turn",
    callId: id,
    tool: tool.name,
    arguments: { text: "pending" },
  });
function done(h: AcpHandlers) {
  h.onNotification("item/completed", {
    threadId: "isolated",
    item: { id: "comment", type: "agentMessage", phase: "commentary", text: "working" },
  });
  h.onNotification("item/completed", {
    threadId: "isolated",
    item: {
      id: "answer",
      type: "agentMessage",
      phase: "final_answer",
      text: "Please confirm the pending proposal.",
    },
  });
  h.onNotification("turn/completed", {
    threadId: "isolated",
    turn: { id: "turn", status: "completed", items: [] },
  });
}
describe("native Codex business-tool boundary", () => {
  it("checkpoints before effects, supplies only authorized tools and preserves native final output", async () => {
    const f = fixture(async (h) => {
      await call(h);
      await call(h, "duplicate");
      done(h);
    });
    const saved: Record<string, unknown>[] = [];
    f.request.onCheckpoint = async (capture) => {
      saved.push(JSON.parse(capture()));
    };
    f.request.executeTool = vi.fn(async () => {
      expect(saved.at(-1)?.pending).toBeTruthy();
      return { requiresConfirmation: true };
    });
    const events = await f.collect();
    expect(f.request.executeTool).toHaveBeenCalledTimes(1);
    expect(events.at(-1)).toMatchObject({
      type: "done",
      text: "Please confirm the pending proposal.",
    });
    const start = f.requests.find((r) => r.method === "thread/start")!.params;
    expect(start).toMatchObject({
      ephemeral: true,
      allowProviderModelFallback: false,
      sandbox: "read-only",
      environments: [],
      dynamicTools: [{ type: "function", name: tool.name }],
      config: {
        "features.memories": false,
        "mcp_servers.unrelated.enabled": false,
        web_search: "disabled",
      },
    });
    expect(f.requests.some((r) => r.method.includes("resume"))).toBe(false);
    expect(f.stop).toHaveBeenCalled();
  });
  it("a failed durable checkpoint prevents the business write", async () => {
    const f = fixture(async (h) => {
      await call(h);
      done(h);
    });
    f.request.onCheckpoint = async (capture) => {
      if (JSON.parse(capture()).pending) throw Error("checkpoint unavailable");
    };
    await expect(f.collect()).rejects.toThrow("checkpoint unavailable");
    expect(f.request.executeTool).not.toHaveBeenCalled();
  });
  it("replays an interrupted effect with its original id before starting a fresh thread", async () => {
    const f = fixture(async (h) => done(h));
    f.request.turnCheckpoint = JSON.stringify({
      version: 1,
      runtime: "codex-local",
      provider: "codex",
      model: "fixture",
      runId: "run",
      receipts: [],
      pending: { id: "stable-effect", tool: tool.name, input: { text: "pending" } },
    });
    f.request.onCheckpoint = async () => {};
    await f.collect();
    expect(f.request.executeTool).toHaveBeenCalledWith(
      tool.name,
      { text: "pending" },
      "stable-effect",
    );
    expect(f.requests.find((r) => r.method === "turn/start")!.params).toMatchObject({
      input: [{ type: "text", text: expect.stringContaining("stable-effect") }],
    });
  });
  it.each(["item/commandExecution/requestApproval", "item/fileChange/requestApproval"])(
    "refuses unexpected native capability %s",
    async (method) => {
      const f = fixture(async (h) => {
        await h.onRequest(method, { threadId: "isolated" });
      });
      await expect(f.collect()).rejects.toThrow("unavailable operation");
      expect(f.request.executeTool).not.toHaveBeenCalled();
    },
  );
  it("rejects instructions from an unrelated project", async () => {
    const f = fixture(async (h) => done(h), ["/unrelated/project/AGENTS.md"]);
    await expect(f.collect()).rejects.toThrow("unexpected instruction");
    expect(f.requests.some((r) => r.method === "turn/start")).toBe(false);
  });
  it("rejects another run's checkpoint without starting Codex", async () => {
    const f = fixture(async (h) => done(h));
    f.request.turnCheckpoint = JSON.stringify({
      version: 1,
      runtime: "codex-local",
      runId: "other",
      model: "fixture",
      receipts: [],
    });
    await expect(f.collect()).rejects.toThrow("different runtime, model or run");
    expect(f.requests).toHaveLength(0);
  });
  it("keeps the committed effect receipt across a restarted model turn", async () => {
    const first = fixture(async (h) => {
      await call(h);
      done(h);
    });
    let checkpoint = "";
    first.request.onCheckpoint = async (capture) => {
      checkpoint = capture();
    };
    await first.collect();
    const saved = JSON.parse(checkpoint);
    delete saved.text;
    const resumed = fixture(async (h) => {
      await call(h, "different-native-id");
      done(h);
    });
    resumed.request.turnCheckpoint = JSON.stringify(saved);
    await resumed.collect();
    expect(resumed.request.executeTool).not.toHaveBeenCalled();
  });
  it("a completed checkpoint returns without another model invocation", async () => {
    const f = fixture(async (h) => done(h));
    f.request.turnCheckpoint = JSON.stringify({
      version: 1,
      runtime: "codex-local",
      provider: "codex",
      model: "fixture",
      runId: "run",
      receipts: [],
      text: "Already completed.",
    });
    expect((await f.collect()).at(-1)).toMatchObject({ type: "done", text: "Already completed." });
    expect(f.requests).toHaveLength(0);
    expect(f.request.executeTool).not.toHaveBeenCalled();
  });
  it("abort stops the native process and cannot emit a final answer", async () => {
    const started = deferred();
    const f = fixture(async () => {
      started.resolve();
    });
    const result = f.collect();
    await started.promise;
    await f.engine.abort(f.request.runId);
    await expect(result).rejects.toThrow("stopped");
    expect(f.stop).toHaveBeenCalled();
  });
});
