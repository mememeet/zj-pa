import assert from "node:assert/strict";
import { test } from "node:test";
import { relayWorkerSignal } from "../review/worker-signal.mjs";

test("a failed runner notifies once without scheduling its own failure again", () => {
  let signals = 0,
    wakes = 0;
  const handlers = {
    broadcast: () => {
      signals++;
    },
    wake: () => {
      if (++wakes > 2) throw Error("Self-sustaining failure loop");
      relayWorkerSignal("failed", handlers);
    },
  };
  relayWorkerSignal("failed", handlers);
  assert.equal(signals, 1);
  assert.equal(wakes, 0);
  relayWorkerSignal("changed", handlers);
  assert.equal(wakes, 1);
  assert.equal(signals, 3);
});
