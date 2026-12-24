import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { database } from "./fixture.mjs";

const require = createRequire(import.meta.url),
  { createService } = require("../functions/soulmate/service.js"),
  { secretBox } = require("../functions/soulmate/provider.js");
test("a failed proposal has a durable error receipt and cannot be reported as an executed action", async () => {
  const { db, rpc } = await database();
  try {
    const owner = "host-fixture";
    await rpc(owner, "bootstrap");
    const id = (await rpc(owner, "createAssistant", { role: "buyer" })).assistant.id;
    const box = secretBox(Buffer.alloc(32, 7).toString("base64")),
      service = createService({
        rpc,
        box,
        runtime: () => import("../.build/function/agent-runtime.mjs"),
      });
    await rpc(owner, "registerRunner", { publicKey: "fixture", label: "fixture" });
    await service.dispatch(owner, {
      op: "saveConnection",
      input: {
        label: "fixture",
        settings: { execution: "local", model: "fixture" },
        assistantIds: [id],
      },
    });
    const pending = await rpc(owner, "send", {
      assistantId: id,
      text: "Prepare a demand",
      assets: [],
    });
    const scope = { assistantId: id, jobId: pending.runId, attemptId: randomUUID() };
    await rpc(owner, "jobClaim", { ...scope, mode: "local" });
    const failure = await service.agent.tool(
      owner,
      scope,
      "propose_action",
      { action: "create", input: {} },
      "bad-proposal",
    );
    assert.equal(failure.ok, false);
    assert.equal((await rpc(owner, "state", { assistantId: id })).steps[0].status, "failed");
    const final = await service.agent.finish(
      owner,
      scope,
      JSON.stringify({ reply: "Model claims success", title: "fixture" }),
    );
    assert.equal(
      final.messages.at(-1).body,
      `这次操作建议尚未生成，也没有执行。${failure.error} 你可以补充信息后再试，或从事项详情继续。`,
    );
    assert.equal(final.business.demand, null);
  } finally {
    await db.close();
  }
});
test("new buyer tools offer a schema-valid create action before any demand exists", async () => {
  const { anjiaTools } = await import("../.build/function/agent-runtime.mjs");
  const tool = anjiaTools("buyer", "chat", { hasDemand: false, hasCases: false }).find(
    (t) => t.name === "propose_action",
  );
  assert.deepEqual(tool.inputSchema.properties.action.enum, ["create"]);
  assert.deepEqual(tool.inputSchema.properties.input.required, ["text"]);
  assert.equal(tool.inputSchema.properties.channel, undefined);
});
test("completed sales expose no editable historical draft or pending workflow actions", async () => {
  const { createAgentHost } = createRequire(import.meta.url)("../functions/soulmate/agent-host.js");
  const host = createAgentHost({
    rpc: async (_owner, op) =>
      op === "jobContext"
        ? {
            job: { source: "chat" },
            context: {
              state: {
                assistant: { role: "seller" },
                business: {},
                assets: [],
                journeys: {
                  drafts: [
                    {
                      id: "old-draft",
                      listing_id: "sold-listing",
                      listing_status: "withdrawn",
                      revision: 2,
                    },
                  ],
                  cases: [
                    {
                      id: "completed-case",
                      status: "completed",
                      data: {
                        handling_buyer: { status: "completed", progress: "Awaiting acceptance" },
                      },
                      events: [{ body: "x".repeat(30000) }],
                    },
                  ],
                },
              },
            },
          }
        : {},
    runtime: async () => ({ anjiaTools: () => [{ name: "inspect_anjia" }, { name: "read_case" }] }),
  });
  const scope = { assistantId: randomUUID(), jobId: randomUUID(), attemptId: randomUUID() };
  const inspected = await host.tool("fixture", scope, "inspect_anjia", {}, "inspect");
  assert.equal(inspected.journeys.drafts.length, 0);
  assert.equal(inspected.journeys.submittedDrafts[0].editable, false);
  assert.deepEqual(inspected.journeys.cases[0].pendingWorkflowActions, []);
  assert.equal(inspected.journeys.cases[0].events, undefined);
  assert.equal(
    inspected.notice,
    undefined,
    "large history must not hide the case ids from the overview",
  );
  const detail = await host.tool("fixture", scope, "read_case", { id: "completed-case" }, "case");
  assert.equal(detail.workflowComplete, true);
  assert.equal(detail.data.handling_buyer.status, "completed");
  assert.equal(detail.data.handling_buyer.progress, undefined);
  assert.deepEqual(detail.pendingWorkflowActions, []);
});

test("inspect_anjia supplies sellerComparables from sellerMarket for seller turns", async () => {
  const { createAgentHost } = createRequire(import.meta.url)("../functions/soulmate/agent-host.js");
  const compareCalls = [];
  const host = createAgentHost({
    rpc: async (_owner, op, arg) => {
      if (op === "jobContext") {
        return {
          job: { id: "run-1", source: "chat" },
          context: {
            state: {
              assistant: { id: "seller-bot", role: "seller", facts: {} },
              messages: [],
              runs: [],
              business: { list: [] },
              assets: [],
              journeys: {
                drafts: [
                  {
                    id: "draft-1",
                    revision: 3,
                    body: { city: "上海", area: "宝山", askingWan: 490 },
                  },
                ],
                cases: [],
              },
            },
          },
        };
      }
      if (op === "sellerMarket") {
        compareCalls.push(arg);
        return {
          city: "上海",
          list: [{ title: "高境新村 96㎡三房", area: "宝山", rooms: "三房", price_wan: 485 }],
          catalog: [],
        };
      }
      return {};
    },
    runtime: async () => ({ anjiaTools: () => [{ name: "inspect_anjia" }] }),
  });
  const scope = { assistantId: "seller-bot", jobId: "run-1", attemptId: randomUUID() };
  const inspected = await host.tool("fixture", scope, "inspect_anjia", { home: {} }, "inspect");
  assert.equal(compareCalls.length, 1);
  assert.equal(compareCalls[0].action, "compare");
  assert.equal(compareCalls[0].draft, "draft-1");
  assert.equal(inspected.sellerComparables.city, "上海");
  assert.equal(inspected.sellerComparables.list.length, 1);
});

test("cloud chat returns the completed durable receipt even when background wake is configured", async () => {
  const { db, rpc } = await database();
  try {
    const owner = "cloud-turn-fixture";
    const assistantId = (await rpc(owner, "createAssistant", { role: "buyer" })).assistant.id;
    const box = secretBox(Buffer.alloc(32, 7).toString("base64"));
    await rpc(owner, "saveConnection", {
      label: "fixture",
      settings: {
        execution: "cloud",
        baseUrl: "https://models.example.com/v1",
        model: "fixture",
        contextWindow: 128000,
        thinkingMode: "disabled",
      },
      secret: box.seal("fixture"),
      assistantIds: [assistantId],
    });
    const lib = await import("../.build/function/agent-runtime.mjs");
    let executions = 0;
    const service = createService({
      rpc,
      box,
      wake: async () => {
        throw Error("Current turn must execute before returning");
      },
      runtime: async () => ({
        ...lib,
        PiCloudRuntime: class {
          constructor(options) {
            assert.equal(options.thinkingMode, "disabled");
          }
          async *run(request) {
            assert.equal(request.model.contextWindow, 128000);
            await request.executeTool("inspect_anjia", {}, "inspect");
            executions++;
            yield {
              type: "done",
              text: JSON.stringify({ reply: "已核对当前进展。", title: "安家进展" }),
            };
          }
        },
      }),
    });
    const result = await service.dispatch(owner, {
      op: "send",
      input: { assistantId, text: "核对进展", assets: [] },
    });
    assert.equal(executions, 1);
    assert.equal(result.jobs[0].status, "completed");
    assert.equal(result.messages.at(-1).body, "已核对当前进展。");
    assert.equal(result.steps[0].status, "completed");
  } finally {
    await db.close();
  }
});

test("material reads stay within one assistant and private memory is saved only after owner confirmation", async () => {
  const { db, rpc } = await database();
  try {
    const owner = "material-fixture";
    const assistantId = (await rpc(owner, "createAssistant", { role: "buyer" })).assistant.id;
    const otherId = (await rpc(owner, "createAssistant", { role: "buyer" })).assistant.id;
    const upload = async (id) => {
      const asset = await rpc(owner, "assetIntent", {
        assistantId: id,
        name: "preferences.txt",
        mime: "text/plain",
        size: 12,
      });
      const slash = asset.cloud_path.indexOf("/");
      await db.query(
        "INSERT INTO storage.objects(bucket_id,name,owner_id,metadata) VALUES($1,$2,$3,$4)",
        [
          asset.cloud_path.slice(0, slash),
          asset.cloud_path.slice(slash + 1),
          owner,
          JSON.stringify({ size: 12, mimetype: "text/plain" }),
        ],
      );
      return rpc(owner, "assetCommit", {
        assistantId: id,
        id: asset.id,
        fileId: asset.cloud_path,
      });
    };
    const own = await upload(assistantId),
      other = await upload(otherId);
    let reads = 0;
    const service = createService({
      rpc,
      box: secretBox(Buffer.alloc(32, 7).toString("base64")),
      runtime: () => import("../.build/function/agent-runtime.mjs"),
      readMaterial: async (_owner, asset) => {
        reads++;
        assert.equal(asset.id, own.id);
        return { readable: true, text: "优先南向采光" };
      },
    });
    await rpc(owner, "saveConnection", {
      label: "fixture",
      settings: { model: "fixture", execution: "local" },
      secret: "encrypted-fixture",
      assistantIds: [assistantId],
    });
    const sent = await rpc(owner, "send", {
      assistantId,
      text: "整理私人偏好建议",
      assets: [own.id],
    });
    const scope = { assistantId, jobId: sent.runId, attemptId: randomUUID() };
    await rpc(owner, "jobClaim", { ...scope, mode: "local" });
    await assert.rejects(
      service.agent.finish(owner, scope, "模型声称已生成建议卡片"),
      /还没有完成这次核对/,
    );
    assert.equal((await rpc(owner, "state", { assistantId })).messages.at(-1).kind, "user");
    const denied = await service.agent.tool(
      owner,
      scope,
      "read_material",
      { id: other.id },
      "other",
    );
    assert.equal(denied.ok, false);
    assert.equal(reads, 0);
    assert.equal(
      (await service.agent.tool(owner, scope, "read_material", { id: own.id }, "own")).readable,
      true,
    );
    assert.equal(reads, 1);
    const proposal = await service.agent.tool(
      owner,
      scope,
      "propose_memory",
      {
        text: "优先南向采光",
        assistantTitle: "南向两居",
      },
      "memory",
    );
    assert.equal(proposal.requiresConfirmation, true);
    assert.deepEqual((await rpc(owner, "bootstrap")).memories, []);
    await service.agent.finish(owner, scope, "已整理待确认的建议。", {
      assistantTitle: proposal.assistantTitle,
    });
    assert.equal((await rpc(owner, "state", { assistantId })).assistant.name, "南向两居");
    await assert.rejects(
      service.dispatch(owner, {
        op: "approveProposal",
        input: { assistantId, id: proposal.proposalId, agreed: false },
      }),
      /确认/,
    );
    await service.dispatch(owner, {
      op: "approveProposal",
      input: { assistantId, id: proposal.proposalId, agreed: true },
    });
    const memories = (await rpc(owner, "bootstrap")).memories;
    assert.equal(memories.length, 1);
    assert.equal(memories[0].assistant_id, assistantId);
    assert.deepEqual((await rpc(owner, "runtimeContext", { assistantId: otherId })).memories, []);
  } finally {
    await db.close();
  }
});
