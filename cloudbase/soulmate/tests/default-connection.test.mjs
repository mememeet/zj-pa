import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const { createService } = createRequire(import.meta.url)("../functions/soulmate/service.js");
test("new assistants receive the server-managed cloud connection without exposing its key", async () => {
  const assistants = [
    { id: "11111111-1111-4111-8111-111111111111" },
    { id: "22222222-2222-4222-8222-222222222222" },
  ];
  const writes = [];
  let connections = [];
  const settings = {
    execution: "cloud",
    baseUrl: "https://example.com/v1",
    model: "fixture",
    reasoningEffort: "low",
    maxTokens: 8192,
  };
  const service = createService({
    box: {
      open: (secret) => {
        assert.equal(secret, "sealed-fixture");
        return "private-fixture";
      },
    },
    defaultConnection: () => ({
      label: "Default model",
      settings,
      encryptedSecret: "sealed-fixture",
    }),
    rpc: async (owner, op, arg) => {
      assert.equal(owner, "wechat:fixture-owner");
      if (op === "bootstrap") return { assistants, connections, memories: [], preferences: {} };
      if (op === "saveConnection") {
        writes.push(arg);
        await Promise.resolve();
        connections = [
          {
            id: "connection",
            label: arg.label,
            settings: arg.settings,
            assistant_ids: arg.assistantIds,
          },
        ];
        return {};
      }
      throw Error(`Unexpected ${op}`);
    },
  });
  const results = await Promise.all([
    service.dispatch("wechat:fixture-owner", { op: "bootstrap" }),
    service.dispatch("wechat:fixture-owner", { op: "bootstrap" }),
  ]);
  assert.equal(writes.length, 1);
  assert.deepEqual(
    writes[0].assistantIds,
    assistants.map((a) => a.id),
  );
  assert.equal(writes[0].secret, "sealed-fixture");
  assert.equal(results[0].connections[0].settings.execution, "cloud");
  assert.doesNotMatch(JSON.stringify(results), /private-fixture|sealed-fixture/);
  await service.dispatch("wechat:fixture-owner", { op: "bootstrap" });
  assert.equal(writes.length, 1);

  // Updating server-managed default connection (e.g. upgrading model + enabling webSearch)
  // automatically syncs the matching managed connection without touching custom user connections.
  settings.model = "kimi-k3.2-flash";
  settings.webSearch = true;
  await service.dispatch("wechat:fixture-owner", { op: "bootstrap" });
  assert.equal(writes.length, 2);
  assert.equal(writes[1].id, "connection");
  assert.equal(writes[1].settings.model, "kimi-k3.2-flash");
  assert.equal(writes[1].settings.webSearch, true);
  // Repeating bootstrap after sync performs zero extra writes.
  await service.dispatch("wechat:fixture-owner", { op: "bootstrap" });
  assert.equal(writes.length, 2);
});
