import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url),
  { createRunnerHost } = require("../functions/soulmate/local-runner.js"),
  { createWake } = require("../functions/soulmate/cloud-wake.js");
test("local worker requires the owner registered key, fresh nonce and explicitly local connection", async () => {
  const pair = generateKeyPairSync("ed25519"),
    other = generateKeyPairSync("ed25519");
  let consumed = 0,
    local = true;
  const nonces = new Set();
  const rpc = async (owner, op, arg) => {
    assert.equal(owner, "owner");
    if (op === "runnerInfo")
      return { public_key: pair.publicKey.export({ type: "spki", format: "pem" }) };
    if (op === "runnerNonce") {
      assert.equal(nonces.has(arg.nonce), false);
      nonces.add(arg.nonce);
      consumed++;
      return {};
    }
    if (op === "runtimeContext")
      return { connection: { settings: { execution: local ? "local" : "cloud" } } };
    if (op === "jobClaim") return { claimed: true };
    throw Error(op);
  };
  const worker = createRunnerHost({ rpc, agent: {} }),
    scope = { assistantId: randomUUID(), jobId: randomUUID(), attemptId: randomUUID() };
  const envelope = (key, offset = 0) => {
    const bytes = Buffer.from(
      JSON.stringify({
        version: 1,
        issuedAt: Date.now() + offset,
        nonce: randomUUID(),
        op: "claim",
        input: scope,
      }),
    );
    return {
      message: bytes.toString("base64"),
      signature: sign(null, bytes, key).toString("base64"),
    };
  };
  await assert.rejects(worker("owner", envelope(other.privateKey)), /签名/);
  assert.equal(consumed, 0);
  await assert.rejects(worker("owner", envelope(pair.privateKey, -120000)), /过期/);
  assert.equal(consumed, 0);
  const valid = envelope(pair.privateKey);
  assert.equal((await worker("owner", valid)).claimed, true);
  await assert.rejects(worker("owner", valid));
  local = false;
  await assert.rejects(worker("owner", envelope(pair.privateKey)), /授权本机/);
});
test("cloud wake cannot be forged as a normal user or by modifying its target owner", async () => {
  let event;
  const wake = createWake({
    key: "test-only-secret",
    rpc: async () => ["owner"],
    invoke: async (value) => {
      event = value;
    },
  });
  assert.equal(wake.internal({ Type: "Timer", Message: "anything" }), null);
  await wake.owner("owner");
  assert.equal(wake.internal(event).owner, "owner");
  assert.equal(
    wake.internal({ ...event, soulmateWake: event.soulmateWake.replace("owner", "other") }),
    null,
  );
  assert.equal(
    wake.internal({ Type: "Timer", TriggerName: `sm-recovery-${wake.timer()}` }).recovery,
    true,
  );
});
