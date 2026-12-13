import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

async function load(file, globals = {}) {
  const result = await build({
    entryPoints: [new URL(`../src/${file}`, import.meta.url).pathname],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "neutral",
    define: {
      __SOULMATE_ENV__: '"fixture"',
      __SOULMATE_FUNCTION__: '"fixture"',
      __SOULMATE_HTTP_AUTH__: "false",
    },
  });
  const context = { module: { exports: {} }, ...globals };
  vm.runInNewContext(result.outputFiles[0].text, context);
  return context.module.exports;
}
test("markdown preserves structured content without executing HTML, unsafe links or remote images", async () => {
  const { markdown } = await load("lib/markdown.ts");
  const parsed = markdown(
    '## 标题\n\n**加粗** 与 `代码`\n\n<script>alert(1)</script>\n\n[来源](https://example.com/a) [危险](javascript:alert(1)) ![说明](https://example.com/p.png)\n\n| 条件 | 值 |\n|---|---|\n|户型|两居|\n\n```js\nconst text = "<script>"\n```',
  );
  const html = parsed.parts
    .filter((p) => p.kind === "rich")
    .map((p) => p.html)
    .join("");
  assert.match(html, /<strong>加粗<\/strong>/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script|<img|href=|javascript:/);
  assert.equal(parsed.links.length, 1);
  assert.equal(parsed.links[0].url, "https://example.com/a");
  assert.equal(parsed.parts.find((p) => p.kind === "table").rows[0][1], "两居");
  assert.match(parsed.parts.find((p) => p.kind === "code").text, /<script>/);
});
test("spring interruption keeps current position and converges to the latest target", async () => {
  let now = 0,
    next = 0;
  const timers = new Map();
  class Clock extends Date {
    static now() {
      return now;
    }
  }
  const { Spring, rubberBand, shouldDismiss } = await load("lib/motion.ts", {
    Date: Clock,
    setTimeout: (fn) => {
      timers.set(++next, fn);
      return next;
    },
    clearTimeout: (id) => timers.delete(id),
  });
  const spring = new Spring();
  spring.value = 800;
  const frame = () => {
    now += 16;
    const jobs = [...timers.values()];
    timers.clear();
    jobs.forEach((fn) => {
      fn();
    });
  };
  spring.to(0, () => {});
  for (let i = 0; i < 8; i++) frame();
  assert.ok(spring.value > 0 && spring.value < 800);
  const interrupted = spring.value;
  let completed = 0;
  spring.to(
    800,
    () => {},
    () => completed++,
  );
  assert.equal(spring.value, interrupted);
  for (let i = 0; i < 180 && timers.size; i++) frame();
  assert.equal(spring.value, 800);
  assert.equal(completed, 1);
  assert.equal(timers.size, 0);
  assert.ok(rubberBand(180, 48) < 78);
  assert.equal(shouldDismiss(20, 2), false);
  assert.equal(shouldDismiss(60, 0.8), true);
});
test("native form drafts omit secrets and closing clears in-memory secrets", async () => {
  let definition;
  const cache = new Map();
  await load("components/detail-sheet/index.ts", {
    Component: (v) => {
      definition = v;
    },
    wx: { setStorageSync: (k, v) => cache.set(k, v) },
  });
  const component = {
    ...definition.methods,
    data: { values: {}, fieldErrors: {} },
    _formKey: "form",
    _action: { fields: [{ key: "label" }, { key: "secret", sensitive: true }] },
  };
  component.setData = (v) => Object.assign(component.data, v);
  component.input({
    currentTarget: { dataset: { key: "label" } },
    detail: { value: "我的连接" },
  });
  component.input({
    currentTarget: { dataset: { key: "secret" } },
    detail: { value: "fixture-secret-do-not-persist" },
  });
  assert.equal(cache.get("form").label, "我的连接");
  assert.equal("secret" in cache.get("form"), false);
  component.clearSensitive();
  assert.equal("secret" in component.data.values, false);
  assert.equal(component.data.values.label, "我的连接");
});
test("dark palette uses the same Web surfaces and local mascot stays within package budget", async () => {
  const tokens = JSON.parse(
    await readFile(new URL("../src/design/tokens.json", import.meta.url), "utf8"),
  );
  assert.equal(tokens.light.ink, "#13131b");
  assert.equal(tokens.light.blue, "#cbd9ff");
  assert.equal(tokens.dark.paper, "#18191e");
  assert.equal(tokens.dark.mist, "#242f49");
  const mascot = await readFile(new URL("../src/assets/xiaoan.png", import.meta.url));
  assert.ok(mascot.length < 180000);
  assert.equal(mascot.subarray(1, 4).toString(), "PNG");
});

test("navigation fits the native menu and falls back on invalid bounds", async () => {
  const wx = {
    getSystemInfoSync: () => ({ windowWidth: 320, statusBarHeight: 24 }),
    getMenuButtonBoundingClientRect: () => ({
      height: 32,
      top: 29,
      left: 218,
      right: 306,
    }),
  };
  const { navigationLayout } = await load("lib/theme.ts", { wx });
  assert.equal(navigationLayout().bottom, 66);
  assert.match(navigationLayout().style, /--nav-right:110px/);
  wx.getMenuButtonBoundingClientRect = () => ({ height: 0 });
  assert.equal(navigationLayout().bottom, 68);
});
test("a new domain notice replaces its old timer without clearing drafts or errors", async () => {
  let serial = 0;
  const timers = new Map();
  const { showNotice, clearNotice } = await load("lib/domain-notice.ts", {
    setTimeout: (fn, ms) => {
      timers.set(++serial, { fn, ms });
      return serial;
    },
    clearTimeout: (id) => timers.delete(id),
  });
  const data = { text: "draft", error: "offline" };
  const host = { setData: (patch) => Object.assign(data, patch) };
  showNotice(host, "游玩");
  showNotice(host, "美食。");
  assert.equal(data.notice, "美食");
  assert.equal(timers.has(1), false);
  assert.equal(timers.get(2).ms, 3680);
  timers.get(2).fn();
  assert.ok(data.noticeLeaving);
  timers.get(3).fn();
  assert.equal(data.notice, "");
  assert.equal(data.error, "offline");
  assert.equal(data.text, "draft");
  showNotice(host, "交友");
  clearNotice(host);
  assert.equal(timers.has(4), false);
});
test("only available system and app integrations appear, with independent local controls", async () => {
  const store = new Map();
  const wx = {
    chooseMedia() {},
    chooseMessageFile() {},
    addPhoneCalendar() {},
    getSetting: async () => ({
      authSetting: { "scope.addPhoneCalendar": false },
    }),
    getStorageSync: (key) => store.get(key),
    setStorageSync: (key, value) => store.set(key, value),
  };
  const { Details } = await load("lib/details.ts", { wx });
  const a = { id: "a", role: "buyer", facts: {}, name: "A" },
    b = { ...a, id: "b", name: "B" };
  const boot = {
    assistants: [a, b],
    connections: [
      {
        id: "c",
        label: "Service",
        settings: { model: "Example" },
        assistant_ids: ["a"],
      },
    ],
  };
  const view = new Details({}, boot, undefined);
  await view.load("connections");
  const labels = () => view.rows.map((r) => r.label).join(",");
  assert.equal(labels(), "手机系统,日历,相册,第三方应用,微信");
  assert.equal(view.rows[1].value, "未授权");
  await view.load("connector", "wechat");
  const row = view.rows.find((r) => r.label === "A");
  await view.actions.get(row.key).run({});
  view.render();
  assert.equal(view.rows.find((r) => r.label === "A").selected, false);
  assert.equal(view.rows.find((r) => r.label === "B").selected, true);
  await view.load("connector", "album");
  assert.equal(view.rows.find((r) => r.label === "A").selected, true);
  wx.canIUse = (api) => api === "chooseMedia";
  await view.load("connections");
  assert.equal(labels(), "手机系统,相册");
  await view.load("my");
  assert.ok(labels().includes("通知,退出当前工作区"));
  assert.doesNotMatch(labels(), /连接器|模型服务/);
  await view.load("models");
  assert.equal(view.rows.find((r) => r.kind === "record").actions.length, 2);
  assert.ok(view.rows.some((r) => r.label === "添加连接"));
});

test("reopening a closing panel cancels stale completion and a short drag snaps back", async () => {
  let definition,
    serial = 0;
  const timers = new Map(),
    events = [];
  await load("components/sm-sheet/index.ts", {
    wx: { getSystemInfoSync: () => ({ windowHeight: 800 }) },
    Component: (v) => {
      definition = v;
    },
    setTimeout: (fn) => {
      timers.set(++serial, fn);
      return serial;
    },
    clearTimeout: (id) => timers.delete(id),
  });
  const host = {
    ...definition.methods,
    data: { ...definition.data },
    properties: { open: true, busy: false },
    setData(patch, done) {
      Object.assign(this.data, patch);
      done?.();
    },
    triggerEvent: (n) => events.push(n),
  };
  host.present();
  host.hide();
  host.present();
  assert.equal(timers.size, 1);
  timers.get(serial)();
  assert.deepEqual(events, ["opened"]);
  const touch = (y) => ({ touches: [{ clientY: y }] });
  host.start(touch(10));
  host.move(touch(25));
  host.end();
  assert.equal(host.data.offset, 0);
  assert.equal(host.data.mounted, true);
  host.properties.busy = true;
  host.close();
  assert.equal(host.data.offset, 0);
  host.properties.busy = false;
  host.start(touch(10));
  host.move(touch(150));
  host.end();
  timers.get(serial)();
  assert.equal(host.data.mounted, false);
  assert.deepEqual(events, ["opened", "close"]);
});

test("calendar requires a confirmed future visit, local access and a separate confirmation", async () => {
  const saved = new Map(),
    events = [];
  let confirm = false,
    fail = "";
  const wx = {
    getStorageSync: (k) => saved.get(k),
    setStorageSync: (k, v) => saved.set(k, v),
    showModal: async () => ({ confirm }),
    addPhoneCalendar: async (e) => {
      if (fail) throw { errMsg: fail };
      events.push(e);
    },
  };
  const { appointmentCalendar } = await load("lib/connectors.ts", { wx });
  const a = { status: "proposed", time: "2099-10-20T00:00:00Z", place: "门口" };
  const c = { id: "case", title: "示例", data: { appointment: a } };
  let add;
  const view = {
    thread: { assistant: { id: "id" } },
    button: (_label, fn) => {
      add = fn;
    },
  };
  appointmentCalendar(view, c);
  assert.equal(add, undefined);
  a.status = "confirmed";
  a.time = "2000-10-20T00:00:00Z";
  appointmentCalendar(view, c);
  assert.equal(add, undefined);
  a.time = "2099-10-20T00:00:00Z";
  appointmentCalendar(view, c);
  await add();
  assert.equal(events.length, 0);
  confirm = true;
  fail = "addPhoneCalendar:fail cancel";
  await add();
  assert.equal(saved.size, 0);
  fail = "auth deny";
  await assert.rejects(add, /权限/);
  assert.equal(saved.size, 0);
  fail = "";
  await add();
  assert.equal(events.length, 1);
  assert.equal(events[0].startTime, Date.parse(a.time) / 1000);
  assert.equal(events[0].location, "门口");
  assert.equal(events[0].alarmOffset, 1800);
  saved.set("soulmate:connector:calendar:id:disabled", true);
  add = undefined;
  appointmentCalendar(view, c);
  assert.equal(add, undefined);
});

test("seller review is prefilled but keeps net proceeds, private plans and credentials out of public fields", async () => {
  const { Details } = await load("lib/details.ts");
  const house = {
    id: "home",
    revision: 3,
    body: {
      intake: true,
      city: "上海",
      area: "奉贤",
      block: "南桥",
      title: "奉贤南桥",
      netWan: 450,
      size: "100平",
      rooms: "三房2厅2卫",
      features: "南北通透",
      plan: "尽快卖",
    },
  };
  const t = {
    assistant: { id: "seller", role: "seller" },
    journeys: { drafts: [house], cases: [] },
    business: {},
  };
  const calls = [];
  const view = new Details(
    {
      call: async (op, input) => {
        calls.push({ op, input });
        return { state: t, result: {} };
      },
    },
    {},
    t,
    () => {},
  );
  await view.load("seller");
  assert.equal(calls.length, 0);
  const actions = [...view.actions.values()];
  assert.equal(actions.length, 1);
  const form = actions[0];
  assert.equal(form.label, "准备挂牌");
  assert.ok(form.consent);
  const values = Object.fromEntries(form.fields.map((f) => [f.key, f.value]));
  assert.equal(values.price, "");
  assert.equal(values.area, "奉贤");
  assert.equal(values.facts, "100平 · 南北通透");
  assert.ok(form.fields.find((f) => f.key === "evidence_ref").sensitive);
  await form.run({ ...values, evidence_ref: "fixture", price: "470" });
  assert.equal(calls[0].input.action, "draftSubmit");
  assert.equal(calls[0].input.input.draft, house.id);
  assert.equal(calls[0].input.input.review.price, 470);
  assert.ok(!JSON.stringify(calls).includes("450"));
});

test("broker details prefill service fields and never request opportunities before approval", async () => {
  const { Details } = await load("lib/details.ts");
  const calls = [];
  const draft = {
    city: "上海",
    area: "宝山",
    name: "测试",
    organization: "示例机构",
  };
  const t = {
    assistant: { id: "broker", role: "broker" },
    journeys: { cases: [] },
    business: { brokerDraft: draft },
  };
  const view = new Details(
    {
      call: async (op, input) => {
        assert.equal(op, "businessRead");
        calls.push(input.action);
        return { result: [] };
      },
    },
    {},
    t,
    () => {},
  );
  await view.load("broker");
  const [action] = view.actions.values();
  assert.ok(action.consent);
  assert.equal(action.submitLabel, "提交审核");
  assert.equal(action.fields.find((f) => f.key === "organization").value, draft.organization);
  assert.equal(action.fields.find((f) => f.key === "verificationRef").sensitive, true);
  t.business.broker = { ...draft, status: "pending" };
  await view.load("broker");
  assert.equal(view.actions.size, 0);
  t.business.broker.status = "returned";
  t.business.broker.review_note = "更新凭据";
  await view.load("broker");
  assert.equal([...view.actions.values()][0].submitLabel, "重新提交审核");
  assert.equal(calls.length, 0);
  t.business.broker.status = "approved";
  await view.load("broker");
  assert.deepEqual(calls, ["board"]);
});

test("buyer results load the current saved area and revision, including pagination", async () => {
  const { Details } = await load("lib/details.ts");
  const calls = [];
  const t = {
    assistant: { id: "buyer", role: "buyer", facts: { city: "其他城市" } },
    journeys: { cases: [] },
    business: {
      demand: {
        id: "d",
        revision: 3,
        fields: {
          city: "上海",
          area: "宝山",
          budget: "483万",
          size: "100平",
          rooms: "三房",
        },
      },
    },
  };
  const view = new Details(
    {
      call: async (op, input) => {
        assert.equal(op, "businessRead");
        calls.push(input);
        return { result: { list: [], total: 0 } };
      },
    },
    {},
    t,
    () => {},
  );
  await view.load("properties");
  await view.search(view.filters, true);
  assert.equal(calls.length, 4);
  for (const c of calls) {
    assert.equal(c.input.city, "上海");
    assert.equal(c.input.district, "宝山");
    assert.equal(c.input.demand, "d");
  }
  assert.equal(calls[2].input.revision, 3);
  assert.equal(calls[2].input.offset, 30);
});

test("uncertain results stay separate, compare in display order and map only verified points", async () => {
  const { Details } = await load("lib/details.ts");
  const a = {
    key: "one",
    title: "候选甲",
    kind: "new_home_product",
    price_min_wan: 400,
    area_min_sqm: 88,
    area_max_sqm: 117,
  };
  const b = { ...a, key: "two", title: "候选乙" };
  const t = {
    assistant: { id: "buyer", role: "buyer", facts: {} },
    business: {
      demand: { id: "d", revision: 2, fields: { city: "上海", area: "宝山" } },
    },
    journeys: { cases: [] },
    lastSearch: { messageId: "current" },
    propertyCards: {
      messageId: "current",
      items: [b, a],
      applied: { city: "上海", district: "" },
    },
  };
  const point = { longitude: 121, latitude: 31, verified: false };
  const view = new Details(
    {
      call: async (_op, { action, input }) => {
        if (action === "catalogDetail")
          return {
            result: {
              ...a,
              media: [{ kind: "floorplan", url: "https://example.com/plan" }],
              attributes: { gcj02: point },
            },
          };
        if (action === "catalogSearch" || action === "listings") {
          assert.equal(input.district, "");
          assert.equal(input.searchMessageId, "current");
        }
        return {
          result:
            action === "catalogSearch" ? { list: [], pending: [a, b], total: 0 } : { list: [] },
        };
      },
    },
    {},
    t,
    () => {},
  );
  await view.load("properties", "chat");
  assert.equal(view.catalog.length, 0);
  assert.equal(view.rows.filter((r) => r.kind === "property").length, 2);
  assert.equal(t.business.demand.fields.area, "宝山");
  await view.load("compare", "chat");
  assert.equal(view.compared()[0].key, "two");
  assert.match(view.shareText(), /户型待核实/);
  await view.load("listing", "one");
  assert.equal(view.rows.find((x) => x.kind === "image").label, "户型图");
  assert.ok(!view.rows.some((x) => x.kind === "map"));
  point.verified = true;
  await view.load("listing", "one");
  assert.ok(view.rows.some((x) => x.kind === "map"));
});

test("availability notices replace stale prices in cards and details", async () => {
  const { propertyView } = await load("lib/property-cards.ts");
  const item = { price_min_wan: 700, kind: "new_home_product" };
  assert.equal(propertyView({ ...item, availability: "状态有冲突" }).price, "有售完提示");
  assert.equal(
    propertyView({ ...item, guide: { facts: { 供应: "状态有冲突" } } }).price,
    "有售完提示",
  );
  assert.equal(propertyView(item).price, "700万起");
});

test("comparison shows known routes first and never draws an unverified property as a station", async () => {
  const { routeView } = await load("lib/metro.ts");
  const start = { name: "甲路", latitude: 30, longitude: 110 };
  const end = { name: "乙路", latitude: 30.5, longitude: 110.4 };
  const items = [{ title: "甲园" }, { title: "乙园" }, { title: "丙园" }];
  const rows = [
    { index: 0 },
    { index: 1, start, changes: 1, stops: 10, legs: [{ line: "A", points: [start, end] }] },
    { index: 2, start: end, changes: 0, stops: 0, legs: [] },
  ];
  const first = routeView(items, { rows, end });
  assert.equal(first.selected, 2);
  assert.equal(first.pins.length, 1);
  assert.equal(first.rows.at(-1).index, 0);
  const other = routeView(items, { rows, end }, 1);
  assert.equal(other.pins.length, 2);
  assert.equal(other.lines.length, 1);
  assert.ok(other.center.latitude > 30 && other.center.latitude < 30.5);
  assert.ok(other.center.scale < 12);
  assert.equal(routeView(items, { rows: [{ index: 0 }] }).pins.length, 0);
});

test("similar candidates remain distinct in cards, subsequent pages, detail and comparisons", async () => {
  const { Details } = await load("lib/details.ts");
  const { searchPresentation } = await load("lib/property-cards.ts");
  const a = {
    key: "a",
    title: "甲",
    fit: { tier: "similar", reason: "比目标小12㎡", checks: ["学区"] },
  };
  const b = { key: "b", title: "乙", fit: { tier: "similar", reason: "起价超预算12万" } };
  const t = {
    assistant: { id: "buyer", role: "buyer", facts: {} },
    business: {},
    journeys: { cases: [] },
    messages: [
      { kind: "user", id: "req" },
      { kind: "assistant", id: "reply" },
    ],
    lastSearch: { messageId: "req", fields: { city: "上海" } },
    propertyCards: { messageId: "req", items: [a, b], applied: { city: "上海", district: "" } },
  };
  assert.equal(searchPresentation(t).items[0].note, "比目标小12㎡ · 学区待核实");
  const panel = new Details(
    {
      call: async (_op, { action, input }) => {
        if (action === "catalogDetail") return { result: { key: "b", title: "乙" } };
        assert.equal(input.searchMessageId, "req");
        return {
          result: { list: [], similar: action === "catalogSearch" && !input.offset ? [a, b] : [] },
        };
      },
    },
    {},
    t,
    () => {},
  );
  await panel.load("properties", "chat");
  assert.equal(panel.catalog.length, 0);
  assert.equal(panel.rows.filter((x) => x.kind === "property").length, 2);
  assert.ok(panel.rows.some((x) => x.value?.includes("起价超预算12万")));
  await panel.search(panel.filters, true);
  assert.equal(panel.similar.length, 2);
  panel.selection.add("b");
  panel.selection.add("a");
  await panel.load("compare");
  assert.deepEqual(
    Array.from(panel.compared(), (x) => x.key),
    ["a", "b"],
  );
  assert.match(panel.shareText(), /相近推荐/);
  await panel.load("listing", "b");
  assert.ok(JSON.stringify(panel.rows).includes("起价超预算12万"));
});

test("map overview keeps distinct links for a shared station, verified project and unknown location", async () => {
  const { routeView } = await load("lib/metro.ts");
  const start = { name: "甲站", latitude: 30, longitude: 110 };
  const items = [
    { title: "甲" },
    { title: "乙" },
    { title: "丙", marker: { latitude: 31, longitude: 111 } },
    { title: "丁" },
  ];
  const map = routeView(
    items,
    { rows: [{ index: 0, start }, { index: 1, start }, { index: 2, start }, { index: 3 }] },
    1,
    true,
  );
  assert.equal(map.selected, 1);
  assert.equal(map.pins.length, 2);
  assert.deepEqual([...map.pins[0].indices], [0, 1]);
  assert.equal(map.rows[1].location, "参考地铁站 · 甲站");
  assert.equal(map.rows[2].location, "项目位置已核实");
  assert.equal(map.rows[3].location, "位置待核实");
});
