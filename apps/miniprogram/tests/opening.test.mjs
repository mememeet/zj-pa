import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

async function load(seed = []) {
  const storage = new Map(seed);
  const queue = [];
  let definition;
  const compiled = await build({
    entryPoints: [new URL("../src/components/sm-opening/index.ts", import.meta.url).pathname],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "neutral",
  });
  vm.runInNewContext(compiled.outputFiles[0].text, {
    module: { exports: {} },
    wx: {
      getStorageSync: (key) => storage.get(key),
      setStorageSync: (key, value) => storage.set(key, value),
    },
    Component: (spec) => {
      definition = spec;
    },
    setTimeout: (fn, ms) => {
      queue.push({ fn, ms });
      return queue.length;
    },
    clearTimeout: (id) => {
      if (id) queue[id - 1] = null;
    },
  });
  const instance = {
    ...definition.methods,
    ...definition.lifetimes,
    data: structuredClone(definition.data),
    setData(patch) {
      Object.assign(this.data, patch);
    },
  };
  return { instance, storage, queue };
}

function advance(queue) {
  const step = queue.find((item) => item);
  assert.ok(step);
  const index = queue.indexOf(step);
  queue[index] = null;
  step.fn();
  return step.ms;
}

test("the first open holds the logo, brings in the elephant, then leaves the home", async () => {
  const { instance, storage, queue } = await load();
  instance.attached();
  assert.equal(instance.data.shown, true);
  assert.equal(instance.data.phase, "logo");
  assert.equal(advance(queue), 2600);
  assert.equal(instance.data.phase, "disperse");
  assert.equal(advance(queue), 600);
  assert.equal(instance.data.phase, "greet");
  assert.equal(advance(queue), 4000);
  assert.equal(instance.data.phase, "leave");
  assert.equal(advance(queue), 500);
  assert.equal(instance.data.phase, "");
  assert.equal(instance.data.shown, false);
  assert.equal(storage.get("soulmate:opening"), true);
  assert.equal(queue.filter(Boolean).length, 0);
});

test("a played opening stays down and leaving halfway will not replay it", async () => {
  const seen = await load([["soulmate:opening", true]]);
  seen.instance.attached();
  assert.equal(seen.instance.data.shown, false);
  assert.equal(seen.queue.length, 0);

  const { instance, storage, queue } = await load();
  instance.attached();
  advance(queue);
  instance.detached();
  assert.equal(storage.get("soulmate:opening"), true);
  instance.play();
  assert.equal(instance.data.shown, false);
  assert.equal(queue.filter(Boolean).length, 0);
});

test("the opening uses the vertical logo, the elephant, and the welcome line", async () => {
  const markup = await readFile(
    new URL("../src/components/sm-opening/index.wxml", import.meta.url),
    "utf8",
  );
  const home = await readFile(new URL("../src/pages/home/index.wxml", import.meta.url), "utf8");
  const page = JSON.parse(
    await readFile(new URL("../src/pages/home/index.json", import.meta.url), "utf8"),
  );
  assert.match(markup, /\/assets\/logo-vertical-gray\.png/);
  assert.match(markup, /\/assets\/logo-vertical\.png/);
  assert.match(markup, /\/assets\/xiaoan\.png/);
  assert.match(markup, /欢迎你过来/);
  assert.match(markup, /aria-label="真我空间，平权世界"/);
  assert.match(home, /<sm-opening\/>/);
  assert.equal(page.usingComponents["sm-opening"], "/components/sm-opening/index");
});
