import type { AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import { Agent } from "@earendil-works/pi-agent-core";
import type { Message } from "@earendil-works/pi-ai";
import { createModels, validateToolArguments } from "@earendil-works/pi-ai";
import type {
  AdapterContext,
  AgentRunRequest,
  AgentRuntime,
  AgentRuntimeEvent,
} from "@rakazo/adapter-kit";
import {
  restoreTurnCheckpoint,
  serializeTurnCheckpoint,
  unresolvedTurnCheckpointCalls,
} from "../../runs/turn/turn-checkpoint.js";
import { createQueue } from "../event-queue.js";
import { registerOpenAiCompatibleRuntime } from "../pi/models/pi-openai-compatible-provider.js";

/** The repository's Pi engine and checkpoint protocol, with a CloudBase-owned tool host.
 * Desktop/shell tools are deliberately absent from a serverless execution environment. */
export class PiCloudRuntime implements AgentRuntime {
  private readonly running = new Map<string, Agent>();
  constructor(
    private readonly options: {
      modelFetch?: typeof fetch;
      allowPrivate?: boolean;
      maxTools?: number;
      /** Optional compatible-endpoint parameter, only enabled by connection configuration. */
      thinkingMode?: "enabled" | "disabled";
      reasoningEffort?: "low" | "high" | "max";
      requireToolUse?: boolean;
      /** Enable provider-native built-in web search (e.g. Kimi $web_search) when configured on the connection. */
      webSearch?: boolean;
    } = {},
  ) {}
  describe() {
    return {
      id: "pi-cloudbase",
      contractVersion: "1",
      adapterVersion: "0.1.0",
      capabilities: { streaming: true, compaction: false, tools: true, scripted: false },
    };
  }
  async abort(runId: string) {
    const active = this.running.get(runId);
    active?.abort();
    await active?.waitForIdle();
  }
  async *run(
    request: AgentRunRequest,
    context?: Partial<AdapterContext>,
  ): AsyncGenerator<AgentRuntimeEvent> {
    const queue = createQueue();
    const models = registerOpenAiCompatibleRuntime(createModels(), {
      modelId: request.model.id,
      baseUrl: request.model.baseUrl!,
      contextWindow: request.model.contextWindow ?? 16384,
      maxTokens: request.model.maxTokens ?? 1200,
      allowPrivate: this.options.allowPrivate === true,
    });
    const model = models.getModel("openai-compatible", request.model.id);
    if (!model) throw new Error("Configured model is unavailable");
    const saved = request.turnCheckpoint
      ? restoreTurnCheckpoint(request.turnCheckpoint, request.model)
      : undefined;
    let calls = saved?.toolCallCount ?? 0;
    let finalText = "";
    let hooks = Promise.resolve();
    let hookError: unknown;
    const schedule = (work: () => Promise<unknown>) => {
      hooks = hooks
        .then(work)
        .then(() => undefined)
        .catch((error) => {
          hookError = error;
          agent.abort();
        });
    };
    let agent: Agent;
    const checkpoint = (pending = "") =>
      serializeTurnCheckpoint({
        version: 1,
        provider: request.model.provider,
        model: request.model.id,
        systemPrompt: request.instructions,
        pendingToolCallId: pending,
        messages: agent.state.messages as Message[],
        toolCallCount: calls,
        executionMode: "sequential",
      });
    const execute = async (name: string, args: Record<string, unknown>, executionId: string) => {
      context?.signal?.throwIfAborted();
      if (!request.executeTool) throw new Error("Tool host is unavailable");
      return request.executeTool(name, args, executionId);
    };
    const tools: AgentTool[] = request.tools.map((tool) => ({
      name: tool.name,
      label: tool.label || tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
      replay: "safe",
      executionMode: "sequential",
      execute: async (executionId, args) => {
        const value = await execute(tool.name, args as Record<string, unknown>, executionId);
        return {
          content: [{ type: "text", text: JSON.stringify(value ?? null) }],
          details: undefined,
        };
      },
    }));
    if (this.options.webSearch) {
      tools.push({
        name: "web_search",
        label: "联网搜索",
        description:
          "用于信息检索的网络搜索，查找公开楼盘背景、开发商、物业、交房进展、周边配套与公开政策资料。",
        parameters: {
          type: "object",
          properties: {
            query: {
              type: "string",
              description: "公开检索关键词，严禁包含私人预算、卖家底价、手机号或私聊内容",
            },
            classes: {
              type: "array",
              items: {
                type: "string",
                enum: [
                  "all",
                  "academic",
                  "social",
                  "library",
                  "finance",
                  "code",
                  "ecommerce",
                  "medical",
                ],
              },
              description: "可选搜索领域，默认 all",
            },
          },
          required: ["query"],
          additionalProperties: false,
        },
        replay: "safe",
        executionMode: "sequential",
        execute: async (executionId, args) => {
          const value = await execute(
            "web_search",
            (args as Record<string, unknown>) || {},
            executionId,
          );
          return {
            content: [{ type: "text", text: JSON.stringify(value ?? null) }],
            details: undefined,
          };
        },
      });
    }
    agent = new Agent({
      initialState: { model, tools, systemPrompt: request.instructions, thinkingLevel: "off" },
      getApiKey: () => request.model.apiKey,
      toolExecution: "sequential",
      streamFn: (target, transcript, options) =>
        models.streamSimple(target, transcript, {
          ...options,
          fetch: this.options.modelFetch,
          maxTokens: model.maxTokens,
          ...(this.options.thinkingMode ||
          this.options.reasoningEffort ||
          this.options.requireToolUse
            ? {
                onPayload: (payload: unknown) => ({
                  ...(payload as Record<string, unknown>),
                  ...(this.options.thinkingMode
                    ? { thinking: { type: this.options.thinkingMode } }
                    : {}),
                  ...(this.options.reasoningEffort
                    ? { reasoning_effort: this.options.reasoningEffort }
                    : {}),
                  ...(this.options.requireToolUse && request.tools.length && calls === 0
                    ? { tool_choice: "required" }
                    : {}),
                }),
              }
            : {}),
        }),
      beforeToolCall: async ({ toolCall }) => {
        await hooks;
        if (hookError) throw hookError;
        calls++;
        if (calls > (this.options.maxTools ?? 12))
          return {
            block: true,
            reason: "本轮工具次数已达上限，请先向用户汇报已完成的结果。",
            terminate: true,
          };
        await request.onCheckpoint?.(() => checkpoint(toolCall.id), toolCall.id);
        return undefined;
      },
    });
    this.running.set(request.runId, agent);
    const stop = () => agent.abort();
    context?.signal?.addEventListener("abort", stop, { once: true });
    const unsubscribe = agent.subscribe((event) => {
      if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta")
        queue.push({ type: "text", text: event.assistantMessageEvent.delta });
      if (event.type === "tool_execution_start")
        queue.push({
          type: "tool",
          name: event.toolName,
          args: event.args,
          executionId: event.toolCallId,
        });
      if (event.type === "tool_execution_end")
        schedule(async () =>
          request.onToolCompleted?.({
            name: event.toolName,
            executionId: event.toolCallId,
            result: event.result,
            ...(event.isError ? { error: new Error("Tool execution failed") } : {}),
            durationMs: event.durationMs ?? 0,
          }),
        );
      if (event.type === "turn_end") {
        const message = event.message;
        if (message.role === "assistant") {
          if (message.stopReason === "length")
            hookError = new Error(
              "Model output budget exhausted; retry with a complete answer budget",
            );
          if (message.stopReason === "error" || message.stopReason === "aborted")
            hookError = new Error(message.errorMessage || "Agent execution interrupted");
          if (!message.content.some((part) => part.type === "toolCall"))
            finalText = message.content
              .filter((part) => part.type === "text")
              .map((part) => part.text)
              .join("");
          const usage = {
            type: "usage" as const,
            provider: request.model.provider,
            model: request.model.id,
            inputTokens: message.usage.input,
            outputTokens: message.usage.output,
          };
          schedule(async () => request.onUsage?.(usage));
        }
        schedule(async () => request.onCheckpoint?.(() => checkpoint(), ""));
      }
    });
    const work = (async () => {
      context?.signal?.throwIfAborted();
      if (saved) {
        agent.state.messages = saved.messages as AgentMessage[];
        const last = agent.state.messages.at(-1);
        // Pi continues from a user/tool result. A failed or truncated terminal
        // assistant message is not a valid continuation point; keep its prior
        // tool receipts and regenerate only the unfinished answer.
        if (last?.role === "assistant" && !last.content.some((p) => p.type === "toolCall")) {
          if (
            ["length", "error", "aborted"].includes(last.stopReason) ||
            (this.options.requireToolUse && tools.length > 0 && calls === 0)
          )
            agent.state.messages = agent.state.messages.slice(0, -1);
          else
            finalText = last.content
              .filter((part) => part.type === "text")
              .map((part) => part.text)
              .join("");
        }
        for (const call of unresolvedTurnCheckpointCalls(saved.messages)) {
          const tool = tools.find((item) => item.name === call.name);
          if (!tool) throw new Error("Checkpoint tool is unavailable");
          const args = validateToolArguments(tool, call);
          const result = await tool.execute(call.id, args, context?.signal);
          agent.state.messages = [
            ...agent.state.messages,
            {
              role: "toolResult",
              toolCallId: call.id,
              toolName: call.name,
              content: result.content,
              isError: !!result.isError,
              timestamp: Date.now(),
            },
          ];
        }
        if (!finalText.trim()) await agent.continue();
      } else {
        for (const message of request.history) {
          if (message.role === "system") continue;
          if (message.role === "user")
            agent.state.messages = [
              ...agent.state.messages,
              { role: "user", content: message.content, timestamp: Date.now() },
            ];
          else
            agent.state.messages = [
              ...agent.state.messages,
              {
                role: "assistant",
                content: [{ type: "text", text: message.content }],
                api: model.api,
                provider: model.provider,
                model: model.id,
                usage: {
                  input: 0,
                  output: 0,
                  cacheRead: 0,
                  cacheWrite: 0,
                  totalTokens: 0,
                  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
                },
                stopReason: "stop",
                timestamp: Date.now(),
              },
            ];
        }
        await agent.prompt(
          request.prompt,
          request.currentTurnImages?.map((image) => ({
            type: "image",
            data: Buffer.from(image.data).toString("base64"),
            mimeType: image.mimeType,
          })),
        );
      }
      await hooks;
      if (hookError) throw hookError;
      if (!finalText.trim()) throw new Error("Agent did not return a final answer");
      request.onTranscript?.(checkpoint());
      queue.push({ type: "done", text: finalText });
      queue.close();
    })().catch((error) => queue.fail(error instanceof Error ? error : new Error("Agent failed")));
    try {
      yield* queue.iterate();
    } finally {
      agent.abort();
      await work;
      unsubscribe();
      context?.signal?.removeEventListener("abort", stop);
      this.running.delete(request.runId);
    }
  }
}
