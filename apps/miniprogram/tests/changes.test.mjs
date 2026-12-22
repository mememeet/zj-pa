import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const bundle = await build({
  entryPoints: [new URL("../src/lib/changes.ts", import.meta.url).pathname],
  bundle: true,
  platform: "neutral",
  write: false,
  format: "esm",
  define: { __SOULMATE_HTTP_AUTH__: "false", __SOULMATE_REALTIME__: "false" },
});
const { followChanges } = await import(
  "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64")
);

test("late joins and events cannot update a hidden page or a new account", async () => {
  let account,
    sync,
    reads = 0;
  const joins = [],
    stopped = [];
  const stop = followChanges(
    () => account,
    (callback) => {
      sync = callback;
      return () => {
        sync = undefined;
      };
    },
    (key, change) =>
      new Promise((resolve) => {
        joins.push({ change, ready: () => resolve(() => stopped.push(key)) });
      }),
    async () => {
      reads++;
    },
  );
  account = "invalid";
  sync();
  account = "a".repeat(32);
  sync();
  sync();
  account = "b".repeat(32);
  sync();
  assert.equal(joins.length, 2);
  joins[0].ready();
  joins[1].ready();
  await Promise.resolve();
  joins[0].change();
  joins[1].change();
  assert.equal(reads, 1);
  stop();
  joins[1].change();
  assert.equal(reads, 1);
  assert.equal(sync, undefined);
  assert.deepEqual(stopped, ["a".repeat(32), "b".repeat(32)]);
});

test("a burst during one read leaves one follow-up and no read after detach", async () => {
  const pending = [];
  let changed;
  const stop = followChanges(
    () => "c".repeat(32),
    () => () => {},
    async (_, notify) => {
      changed = notify;
      return () => {};
    },
    () => new Promise((resolve) => pending.push(resolve)),
  );
  changed();
  changed();
  changed();
  assert.equal(pending.length, 1);
  pending[0]();
  await new Promise(setImmediate);
  assert.equal(pending.length, 2);
  changed();
  stop();
  pending[1]();
  await new Promise(setImmediate);
  assert.equal(pending.length, 2);
});
