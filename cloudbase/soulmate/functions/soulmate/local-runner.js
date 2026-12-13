const crypto = require("node:crypto");
const { PublicError } = require("./business");
const validId = (value) =>
  typeof value === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
function check(condition, message) {
  if (!condition) throw new PublicError(message);
}
function createRunnerHost({ rpc, agent }) {
  const call = (owner, op, input = {}) => rpc(owner, op, input, crypto.randomUUID());
  return async function worker(owner, envelope) {
    check(
      typeof envelope.message === "string" &&
        envelope.message.length < 600000 &&
        typeof envelope.signature === "string",
      "执行器请求无效。",
    );
    const registered = await call(owner, "runnerInfo");
    check(registered?.public_key, "请先登记本机执行器。");
    const bytes = Buffer.from(envelope.message, "base64");
    let payload;
    try {
      payload = JSON.parse(bytes.toString("utf8"));
      check(
        crypto.verify(
          null,
          bytes,
          registered.public_key,
          Buffer.from(envelope.signature, "base64"),
        ),
        "执行器签名无效。",
      );
    } catch {
      throw new PublicError("执行器签名无效。");
    }
    check(
      payload.version === 1 &&
        validId(payload.nonce) &&
        Number.isSafeInteger(payload.issuedAt) &&
        Math.abs(Date.now() - payload.issuedAt) < 60000,
      "执行器请求已过期。",
    );
    check(
      ["next", "claim", "lease", "context", "checkpoint", "tool", "finish", "fail"].includes(
        payload.op,
      ),
      "执行器操作未开放。",
    );
    await call(owner, "runnerNonce", {
      nonce: payload.nonce,
      expiresAt: new Date(payload.issuedAt + 60000).toISOString(),
    });
    if (payload.op === "next") return call(owner, "runtimeReady", { mode: "local" });
    const input = payload.input || {};
    check(
      validId(input.assistantId) && validId(input.jobId) && validId(input.attemptId),
      "任务编号无效。",
    );
    const scope = {
      assistantId: input.assistantId,
      jobId: input.jobId,
      attemptId: input.attemptId,
    };
    const context = await call(owner, "runtimeContext", { assistantId: scope.assistantId });
    check(context.connection?.settings?.execution === "local", "当前助理没有授权本机执行。");
    if (payload.op === "claim") return call(owner, "jobClaim", { ...scope, mode: "local" });
    if (payload.op === "lease") return agent.lease(owner, scope);
    if (payload.op === "context") return agent.request(owner, scope);
    if (payload.op === "checkpoint") {
      check(
        typeof input.checkpoint === "string" && input.checkpoint.length <= 250000,
        "上下文过长。",
      );
      return call(owner, "jobCheckpoint", { ...scope, checkpoint: input.checkpoint });
    }
    if (payload.op === "tool") {
      check(
        typeof input.name === "string" &&
          typeof input.executionId === "string" &&
          input.executionId.length <= 256 &&
          input.input &&
          typeof input.input === "object" &&
          !Array.isArray(input.input),
        "工具内容无效。",
      );
      return agent.tool(owner, scope, input.name, input.input, input.executionId);
    }
    if (payload.op === "finish")
      return agent.finish(owner, scope, input.text, {
        assistantTitle: input.assistantTitle,
        toolCalls: input.toolCalls,
        invocation: input.invocation,
      });
    return agent.fail(owner, scope, new PublicError("本机执行未完成，请检查执行器后重试。"));
  };
}
module.exports = { createRunnerHost };
