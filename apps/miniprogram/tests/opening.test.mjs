import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

const compiled = await build({
  stdin: {
    contents: 'import "./app"; import "./components/sm-opening/index";',
    resolveDir: new URL("../src/", import.meta.url).pathname,
  },
  bundle: true,
  write: false,
  format: "cjs",
  platform: "neutral",
  define: {
    __SOULMATE_HTTP_AUTH__: "false",
    __SOULMATE_ENV__: '"test"',
    __SOULMATE_FUNCTION__: '"test"',
  },
});

const card = { left: 160, top: 249, width: 72, height: 72 };
function open(rect = card, waiting = false) {
  let definition, app, measure, timer;
  const events = [];
  vm.runInNewContext(compiled.outputFiles[0].text, {
    App(spec) {
      app = spec;
    },
    Component(spec) {
      definition = spec;
    },
    wx: {
      getStorageSync: (key) => (key === "soulmate:opening" ? "v4" : undefined),
      setStorageSync() {},
      getSystemInfoSync: () => ({ windowWidth: 312, windowHeight: 730, theme: "light" }),
      cloud: { init() {} },
      onThemeChange() {},
      setBackgroundColor() {},
      setNavigationBarColor() {},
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
    ...definition.pageLifetimes,
    data: { ...structuredClone(definition.data), waiting },
    setData(patch) {
      Object.assign(this.data, patch);
    },
    triggerEvent(event, detail) {
      events.push(detail?.visible ?? event);
    },
  };
  app.onLaunch();
  app.onShow();
  instance.show();
  instance.ready();
  return {
    instance,
    events,
    app,
    timeout: () => timer?.(),
    loaded() {
      instance.data.waiting = false;
      instance[definition.properties.waiting.observer]();
    },
  };
}

test("cold launch plays once, while returning from maps or background does not replay", () => {
  const { instance, app, events } = open();
  assert.match(instance.data.stage, /scale\(0.8\)/);
  assert.match(instance.data.stage, /--land-x:50px;--land-y:-9px;--land-scale:0.625;/);
  instance.greeted();
  instance.finish();
  instance.hide();
  instance.show();
  assert.deepEqual(events, [true, false]);
  app.onShow();
  instance.show();
  instance.hide();
  app.onShow();
  instance.show();
  assert.deepEqual(events, [true, false]);
  assert.equal(instance.data.visible, false);
});

test("an early response does not skip the welcome and a slow response holds it until the page is ready", () => {
  const fast = open(card, true);
  fast.loaded();
  assert.equal(fast.instance.data.leaving, false);
  fast.instance.greeted();
  assert.equal(fast.instance.data.leaving, true);
  const slow = open(card, true);
  slow.instance.greeted();
  slow.instance.resize();
  assert.equal(slow.instance.data.leaving, false);
  assert.equal(slow.instance.data.visible, true);
  slow.timeout();
  assert.equal(slow.instance.data.stalled, true);
  slow.instance.retry();
  slow.loaded();
  assert.equal(slow.instance.data.leaving, true);
  assert.equal(slow.instance.data.stalled, false);
  slow.instance.finish();
  assert.deepEqual(slow.events, [true, "retry", false]);
});

test("a restored non-map page fades back in even if animation events are lost", () => {
  const { instance, events, timeout } = open(null);
  assert.equal(instance.data.landing, false);
  assert.ok(instance.data.stage);
  timeout();
  assert.equal(instance.data.leaving, true);
  timeout();
  assert.deepEqual(events, [true, false]);
  const removed = open();
  removed.instance.detached();
  removed.timeout();
  assert.deepEqual(removed.events, [true]);
});
