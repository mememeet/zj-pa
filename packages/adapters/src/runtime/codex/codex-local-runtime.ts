import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { validateToolArguments } from "@earendil-works/pi-ai";
import type {
  AdapterContext,
  AgentRunRequest,
  AgentRuntime,
  AgentRuntimeEvent,
} from "@rakazo/adapter-kit";
import { bestEffort } from "@rakazo/logging";
import type { AcpConnection, AcpHandlers } from "../acp/acp-connection.js";
import { startAcpAgent } from "../acp/acp-connection.js";
import { createQueue } from "../event-queue.js";
import { localCodexInput, localCodexInstructions } from "./codex-local.prompt.js";

interface Receipt {
  id: string;
  tool: string;
  input: Record<string, unknown>;
  result?: unknown;
}
interface Checkpoint {
  version: 1;
  runtime: "codex-local";
  provider: "codex";
  model: string;
  runId: string;
  receipts: Receipt[];
  pending?: Receipt;
  text?: string;
  threadId?: string;
  turnId?: string;
  usage?: { inputTokens: number; outputTokens: number };
}
type Connect = (handlers: AcpHandlers, cwd: string) => AcpConnection;
/** Read the user's effective model choice without starting a model turn or copying credentials. */
export async function inspectLocalCodex() {
  const connection = startAcpAgent(
    "codex",
    ["app-server", "--stdio"],
    {
      cwd: tmpdir(),
      env: Object.fromEntries(
        Object.entries(process.env).filter((x): x is [string, string] => x[1] !== undefined),
      ),
    },
    {
      onNotification() {},
      async onRequest() {
        throw Error("No tools are available during model discovery");
      },
    },
  );
  const timeout = setTimeout(() => connection.stop(), 20000);
  try {
    await connection.request("initialize", {
      clientInfo: { name: "rakazo-local-runtime", version: "0.1.0" },
      capabilities: { experimentalApi: true },
    });
    connection.notify("initialized", {});
    const config = record(await connection.request("config/read", { includeLayers: false }));
    const models = record(
      await connection.request("model/list", { includeHidden: false, limit: 100 }),
    );
    const model = record(config.config).model;
    if (
      typeof model !== "string" ||
      !Array.isArray(models.data) ||
      !models.data.some((m) => record(m).id === model || record(m).model === model)
    )
      throw Error("The configured Codex model is not available");
    return { model };
  } finally {
    clearTimeout(timeout);
    connection.stop();
  }
}
const record = (x: unknown): Record<string, unknown> =>
  x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {};
const canonical = (x: unknown): string =>
  JSON.stringify(x, (_key, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
      : value,
  );

/** Native Codex tool requests use the same external authorization host as Pi. */
export class CodexLocalRuntime implements AgentRuntime {
  private readonly running = new Map<string, AbortController>();
  constructor(
    private readonly options: {
      command?: string;
      env?: Record<string, string>;
      effort?: string;
      maxTools?: number;
      connect?: Connect;
    } = {},
  ) {}
  describe() {
    return {
      id: "codex-local",
      contractVersion: "1",
      adapterVersion: "0.1.0",
      capabilities: { streaming: true, compaction: false, tools: true, scripted: false },
    };
  }
  async abort(runId: string) {
    this.running.get(runId)?.abort();
  }
  async *run(
    request: AgentRunRequest,
    context?: Partial<AdapterContext>,
  ): AsyncGenerator<AgentRuntimeEvent> {
    const queue = createQueue();
    const controller = new AbortController();
    const signal = context?.signal
      ? AbortSignal.any([context.signal, controller.signal])
      : controller.signal;
    const checkpoint: Checkpoint = request.turnCheckpoint
      ? JSON.parse(request.turnCheckpoint)
      : {
          version: 1,
          runtime: "codex-local",
          provider: "codex",
          model: request.model.id,
          runId: request.runId,
          receipts: [],
        };
    if (
      checkpoint.version !== 1 ||
      checkpoint.runtime !== "codex-local" ||
      checkpoint.runId !== request.runId ||
      checkpoint.model !== request.model.id ||
      !Array.isArray(checkpoint.receipts)
    )
      throw Error("Checkpoint belongs to a different runtime, model or run");
    this.running.set(request.runId, controller);
    const save = async () => {
      await request.onCheckpoint?.(() => JSON.stringify(checkpoint), checkpoint.pending?.id || "");
    };
    let connection: AcpConnection | undefined;
    let folder: string | undefined;
    let failTurn: (error: Error) => void = () => {};
    let toolWork = Promise.resolve();
    let calls = checkpoint.receipts.length;
    const stop = () => connection?.stop();
    signal.addEventListener("abort", stop, { once: true });
    const execute = async (receipt: Receipt) => {
      signal.throwIfAborted();
      if (!request.executeTool) throw Error("Tool host is unavailable");
      checkpoint.pending = receipt;
      await save(); // No external effect before the pending call is durable.
      receipt.result = await request.executeTool(receipt.tool, receipt.input, receipt.id);
      checkpoint.receipts.push(receipt);
      delete checkpoint.pending;
      await save();
      return receipt.result;
    };
    const work = (async () => {
      signal.throwIfAborted();
      if (checkpoint.pending) await execute(checkpoint.pending);
      if (checkpoint.text) {
        queue.push({ type: "done", text: checkpoint.text });
        return;
      }
      folder = await mkdtemp(join(tmpdir(), "rakazo-codex-"));
      signal.throwIfAborted();
      let completeTurn: (text: string) => void = () => {};
      const completed = new Promise<string>((resolve, reject) => {
        completeTurn = resolve;
        failTurn = reject;
      });
      const completedOutcome = completed.then(
        (text) => ({ text }),
        (error: unknown) => ({ error }),
      );
      const messageItems = new Map<string, Record<string, unknown>>();
      const handlers: AcpHandlers = {
        onRequest: async (method, params) => {
          if (method !== "item/tool/call") {
            const error = Error(`Codex requested an unavailable operation: ${method}`);
            failTurn(error);
            throw error;
          }
          const job = async () => {
            if (params.threadId !== checkpoint.threadId || typeof params.callId !== "string")
              throw Error("Tool call is outside the current Codex thread");
            const tool = request.tools.find((t) => t.name === params.tool);
            if (!tool) throw Error("Tool is not authorized for this run");
            if (++calls > (this.options.maxTools || 12)) throw Error("Tool budget exceeded");
            const input = validateToolArguments(
              { name: tool.name, description: tool.description, parameters: tool.inputSchema },
              {
                type: "toolCall",
                id: params.callId,
                name: tool.name,
                arguments: record(params.arguments) as Parameters<
                  typeof validateToolArguments
                >[1]["arguments"],
              },
            );
            const id =
              tool.readOnly === false
                ? `effect-${createHash("sha256")
                    .update(canonical({ run: request.runId, tool: tool.name, input }))
                    .digest("hex")}`
                : params.callId;
            const previous = checkpoint.receipts.find((r) => r.id === id);
            queue.push({ type: "tool", name: tool.name, args: input, executionId: id });
            const result = previous
              ? previous.result
              : await execute({ id, tool: tool.name, input });
            return {
              contentItems: [{ type: "inputText", text: JSON.stringify(result ?? null) }],
              success: !(record(result).ok === false),
            };
          };
          const result = toolWork.then(job);
          toolWork = result.then(
            () => {},
            (error) => {
              failTurn(error instanceof Error ? error : Error("Tool host failed"));
            },
          );
          return result;
        },
        onNotification: (method, params) => {
          if (params.threadId && checkpoint.threadId && params.threadId !== checkpoint.threadId)
            return;
          if (method === "item/agentMessage/delta" && typeof params.delta === "string")
            queue.push({ type: "text", text: params.delta });
          if (method === "thread/tokenUsage/updated") {
            const usage = record(record(params.tokenUsage).total);
            if (typeof usage.inputTokens === "number" && typeof usage.outputTokens === "number")
              checkpoint.usage = {
                inputTokens: usage.inputTokens,
                outputTokens: usage.outputTokens,
              };
          }
          if (method === "item/completed" && record(params.item).type === "agentMessage")
            messageItems.set(String(record(params.item).id), record(params.item));
          if (
            method === "item/started" &&
            [
              "commandExecution",
              "fileChange",
              "mcpToolCall",
              "webSearch",
              "computerUse",
              "collabAgentToolCall",
            ].includes(String(record(params.item).type))
          )
            failTurn(Error("Codex attempted a tool outside the supplied business tools"));
          if (method === "turn/completed") {
            const turn = record(params.turn);
            if (turn.status !== "completed") {
              failTurn(Error("Codex turn failed or was interrupted"));
              return;
            }
            const sent = (Array.isArray(turn.items) ? turn.items : [])
              .map(record)
              .filter((i) => i.type === "agentMessage");
            const messages = sent.length ? sent : [...messageItems.values()];
            const final = messages.filter((i) => i.phase === "final_answer");
            const text = (final.length ? final : messages)
              .map((i) => i.text)
              .filter((x) => typeof x === "string")
              .join("\n");
            checkpoint.turnId = String(turn.id);
            completeTurn(text);
          }
        },
      };
      connection = this.options.connect
        ? this.options.connect(handlers, folder)
        : startAcpAgent(
            this.options.command || "codex",
            ["app-server", "--stdio"],
            {
              cwd: folder,
              env:
                this.options.env ||
                Object.fromEntries(
                  Object.entries(process.env).filter(
                    (x): x is [string, string] => x[1] !== undefined,
                  ),
                ),
            },
            handlers,
          );
      await connection.request("initialize", {
        clientInfo: { name: "rakazo-local-runtime", version: "0.1.0" },
        capabilities: { experimentalApi: true },
      });
      connection.notify("initialized", {});
      const config = record(await connection.request("config/read", { includeLayers: false }));
      const overrides: Record<string, unknown> = {
        "features.shell_tool": false,
        "features.unified_exec": false,
        "features.apps": false,
        "features.computer_use": false,
        "features.browser_use": false,
        "features.browser_use_external": false,
        "features.view_image": false,
        "features.code_mode_host": false,
        "features.memories": false,
        "features.multi_agent": false,
        project_doc_max_bytes: 0,
        web_search: "disabled",
      };
      for (const name of Object.keys(record(record(config.config).mcp_servers)))
        overrides[`mcp_servers.${name}.enabled`] = false;
      const thread = record(
        await connection.request("thread/start", {
          model: request.model.id,
          allowProviderModelFallback: false,
          cwd: folder,
          baseInstructions: localCodexInstructions + request.instructions,
          approvalPolicy: "on-request",
          sandbox: "read-only",
          environments: [],
          runtimeWorkspaceRoots: [],
          selectedCapabilityRoots: [],
          ephemeral: true,
          config: overrides,
          dynamicTools: request.tools.map((t) => ({
            type: "function",
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
          })),
        }),
      );
      // Preserve the user's global policies, but never inherit a project's instructions.
      const userPolicy = resolve(
        this.options.env?.CODEX_HOME || process.env.CODEX_HOME || join(homedir(), ".codex"),
        "AGENTS.md",
      );
      const unexpectedSources = (
        Array.isArray(thread.instructionSources) ? thread.instructionSources : []
      ).filter((x) => typeof x !== "string" || resolve(x) !== userPolicy);
      if (thread.model !== request.model.id || unexpectedSources.length)
        throw Error(
          `Local Codex isolation: model=${String(thread.model)}; unexpected instruction files=${unexpectedSources.map((x) => basename(String(x))).join(",")}`,
        );
      checkpoint.threadId = String(record(thread.thread).id);
      if (!checkpoint.threadId || checkpoint.threadId === "undefined")
        throw Error("Codex did not create an isolated thread");
      await save();
      await connection.request("turn/start", {
        threadId: checkpoint.threadId,
        model: request.model.id,
        effort: this.options.effort || "low",
        environments: [],
        sandboxPolicy: { type: "readOnly", networkAccess: false },
        input: [{ type: "text", text: localCodexInput(request, checkpoint.receipts) }],
      });
      const outcome = await Promise.race([
        completedOutcome,
        connection.exited.then((error) => ({ error })),
      ]);
      if ("error" in outcome) throw outcome.error;
      const text = outcome.text;
      await toolWork;
      signal.throwIfAborted();
      if (!text.trim()) throw Error("Codex did not return a final answer");
      checkpoint.text = text;
      await save();
      if (checkpoint.usage) {
        const usage = {
          type: "usage" as const,
          provider: "codex",
          model: request.model.id,
          ...checkpoint.usage,
        };
        await request.onUsage?.(usage);
        queue.push(usage);
      }
      request.onTranscript?.(JSON.stringify(checkpoint));
      queue.push({ type: "done", text });
    })().then(
      () => queue.close(),
      (error) => queue.fail(error instanceof Error ? error : Error("Codex failed")),
    );
    try {
      yield* queue.iterate();
    } finally {
      controller.abort();
      connection?.stop();
      await work;
      signal.removeEventListener("abort", stop);
      this.running.delete(request.runId);
      if (folder)
        await bestEffort(
          "remove local agent workspace",
          rm(folder, { recursive: true, force: true }),
        );
    }
  }
}
