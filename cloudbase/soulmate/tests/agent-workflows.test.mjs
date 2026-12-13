import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { database } from "./fixture.mjs";

test("real business proposals require owner consent; durable tool steps and leases reject stale attempts", async () => {
  const { db, rpc } = await database();
  try {
    const t = await rpc("owner-agent", "createAssistant", { role: "buyer" }),
      assistantId = t.assistant.id;
    await rpc("owner-agent", "saveConnection", {
      label: "fixture",
      settings: { model: "fixture", execution: "local" },
      secret: "encrypted-fixture",
      assistantIds: [assistantId],
    });
    const sent = await rpc("owner-agent", "send", {
      assistantId,
      text: "帮我整理条件",
      assets: [],
    });
    const jobId = sent.runId,
      attemptId = randomUUID(),
      scope = { assistantId, jobId, attemptId };
    assert.equal((await rpc("owner-agent", "runtimeReady", { mode: "local" })).id, jobId);
    assert.equal((await rpc("owner-agent", "jobClaim", scope)).claimed, true);
    assert.equal(
      (await rpc("owner-agent", "jobClaim", { ...scope, attemptId: randomUUID() })).claimed,
      false,
    );
    await rpc("owner-agent", "jobCheckpoint", { ...scope, checkpoint: '{"pending":"proposal"}' });
    const proposal = await rpc("owner-agent", "makeProposal", {
      ...scope,
      executionId: "call-one",
      channel: "business",
      action: "create",
      input: {
        text: "上海宝山，预算500万以内，两居",
        fields: { area: "宝山", rooms: "二居", budget: "房款500万以内", commute: "" },
      },
      label: "确认找房条件",
    });
    assert.equal((await rpc("owner-agent", "state", { assistantId })).business.demand, null);
    await assert.rejects(
      rpc("owner-agent", "commitProposal", { assistantId, id: proposal.proposalId, agreed: false }),
      /核对/,
    );
    await assert.rejects(
      rpc("owner-other", "proposalInfo", { assistantId, id: proposal.proposalId }),
      /权限/,
    );
    const business = {
      assistantId,
      channel: "business",
      action: "create",
      input: {
        text: "上海宝山，预算500万以内，两居",
        fields: { area: "宝山", rooms: "二居", budget: "房款500万以内", commute: "" },
        _fingerprint: "fixture-create",
      },
      label: "确认找房条件",
    };
    const saved = await rpc("owner-agent", "commitProposal", {
      assistantId,
      id: proposal.proposalId,
      agreed: true,
      business,
    });
    assert.equal(saved.state.business.demand.fields.area, "宝山");
    assert.deepEqual(
      await rpc("owner-agent", "commitProposal", {
        assistantId,
        id: proposal.proposalId,
        agreed: true,
        business,
      }),
      saved,
    );
    await rpc("owner-agent", "stepStart", {
      ...scope,
      executionId: "read-one",
      name: "inspect_anjia",
      input: {},
    });
    await rpc("owner-agent", "stepFinish", {
      ...scope,
      executionId: "read-one",
      result: { ok: true },
    });
    assert.equal(
      (
        await rpc("owner-agent", "stepStart", {
          ...scope,
          executionId: "read-one",
          name: "inspect_anjia",
          input: {},
        })
      ).cached,
      true,
    );
    await rpc("owner-agent", "cancelRun", { assistantId, runId: jobId });
    await assert.rejects(
      rpc("owner-agent", "makeProposal", {
        ...scope,
        executionId: "stale",
        channel: "business",
        action: "create",
        input: {},
        label: "stale",
      }),
      /停止/,
    );
    await db.exec("SET ROLE authenticated");
    await assert.rejects(db.query("SELECT * FROM soulmate_web.agent_job"), /permission denied/);
    await db.exec("RESET ROLE");
  } finally {
    await db.close();
  }
});
