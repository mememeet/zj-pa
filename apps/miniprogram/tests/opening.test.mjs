import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

async function open(rect) {
  let definition, measure, timer;
  const events = [];
  const compiled = await build({
    entryPoints: [new URL("../src/components/sm-opening/index.ts", import.meta.url).pathname],
    write: false,
    format: "cjs",
  });
  vm.runInNewContext(compiled.outputFiles[0].text, {
    Component(spec) {
      definition = spec;
    },
    wx: {
      getSystemInfoSync: () => ({ windowWidth: 312, windowHeight: 730 }),
      createSelectorQuery: () => ({
        select(selector) {
          assert.equal(selector, ".map-mascot");
          return this;
        },
        boundingClientRect(cb) {
          measure = cb;
          return this;
        },
        exec() {
          measure(rect);
        },
      }),
    },
    setTimeout(fn) {
      timer = fn;
      return 1;
    },
    clearTimeout() {
      timer = undefined;
    },
  });
  const instance = {
    ...definition.methods,
    ...definition.lifetimes,
    data: structuredClone(definition.data),
    setData(patch) {
      Object.assign(this.data, patch);
    },
    triggerEvent(event) {
      events.push(event);
    },
  };
  instance.ready();
  return {
    instance,
    events,
    timeout: () => timer?.(),
    resize: () => definition.pageLifetimes.resize.call(instance),
  };
}

test("the face lands on the map after screen scaling and panning", async () => {
  const { instance, events, timeout } = await open({ left: 160, top: 249, width: 72, height: 72 });
  assert.match(instance.data.stage, /scale\(0.8\)/);
  assert.match(instance.data.stage, /--land-x:50px;--land-y:-9px;--land-scale:0.625;/);
  instance.finish();
  timeout();
  assert.deepEqual(events, ["finish"]);
});

test("a missing target, resize or lost animation event cannot leave the home covered", async () => {
  assert.deepEqual((await open(null)).events, ["finish"]);
  const rect = { left: 100, top: 320, width: 80, height: 80 };
  for (const end of ["resize", "timeout"]) {
    const run = await open(rect);
    run[end]();
    run.instance.finish();
    assert.deepEqual(run.events, ["finish"]);
  }
  const removed = await open(rect);
  removed.instance.detached();
  removed.timeout();
  assert.deepEqual(removed.events, []);
});
