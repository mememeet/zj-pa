import assert from "node:assert/strict";
import { randomFillSync } from "node:crypto";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

const thread = () => ({
  assistant: { id: "bot", name: "Fixture", facts: {}, role: "buyer" },
  messages: [],
  assets: [],
  runs: [],
  jobs: [],
  business: {},
  journeys: { cases: [], brokers: [] },
  proposals: [
    {
      id: "suggestion",
      label: "保存私人记忆",
      status: "pending",
      summary: [{ label: "范围", value: "仅当前助理" }],
    },
  ],
});
async function page({ confirm = true, business = false, device = {}, timeout = false } = {}) {
  const compiled = await build({
    entryPoints: [new URL("../src/pages/chat/index.ts", import.meta.url).pathname],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "neutral",
    define: {
      __SOULMATE_ENV__: '"fixture"',
      __SOULMATE_FUNCTION__: '"fixture-function"',
      __SOULMATE_HTTP_AUTH__: "false",
    },
  });
  const writes = [],
    notices = [];
  let definition;
  const state = thread();
  const boot = {
    assistants: [state.assistant],
    preferences: {},
    connections: [],
    memories: [],
  };
  const context = {
    module: { exports: {} },
    setTimeout: () => 0,
    clearTimeout: () => {},
    Page: (value) => {
      definition = value;
    },
    wx: {
      ...device,
      getRandomValues: async ({ length }) => ({
        randomValues: randomFillSync(new Uint8Array(length)).buffer,
      }),
      showModal: async () => ({ confirm }),
      showToast: (value) => {
        notices.push(value.title);
      },
      setNavigationBarTitle: () => {},
      nextTick: (fn) => fn(),
      cloud: {
        callFunction: async ({ data }) => {
          writes.push(data);
          if (timeout && data.op === "send") {
            state.assistant.role = "seller";
            state.messages.push({
              id: data.requestId,
              kind: "user",
              body: data.input.text,
              parts: [],
            });
            state.runs = [{ id: "active", status: "running" }];
            state.jobs = [{ id: "active", kind: "chat", status: "running" }];
            throw Error("timeout");
          }
          if (data.op === "approveProposal") {
            assert.equal(data.input.agreed, true);
            state.proposals[0].status = "confirmed";
            boot.memories.push({
              id: "saved",
              assistant_id: "bot",
              body: "fixture",
            });
            return {
              result: { data: business ? { state, result: {} } : boot },
            };
          }
          return {
            result: {
              data: data.op === "bootstrap" ? boot : structuredClone(state),
            },
          };
        },
      },
    },
  };
  vm.runInNewContext(compiled.outputFiles[0].text, context);
  const instance = {
    ...definition,
    data: { ...definition.data, id: "bot", proposals: state.proposals },
    _alive: true,
  };
  instance.setData = (patch) => Object.assign(instance.data, patch);
  return { instance, writes, notices };
}
test("voice edits only the current assistant draft, preserving attachments until send", async () => {
  const storage = new Map();
  const { instance, writes } = await page({
    device: { setStorageSync: (key, value) => storage.set(key, value) },
  });
  Object.assign(instance.data, {
    loading: false,
    text: "上海",
    attachments: [{ id: "file" }],
    keyboard: 260,
  });
  instance.selectComponent = () => ({ start: () => instance.listening() });
  instance.voice();
  assert.equal(instance.data.voiceOpen, true);
  assert.equal(instance.data.keyboard, 0);
  await instance.send();
  instance.voiceResult({ detail: { text: "宝山" } });
  assert.equal(instance.data.voiceOpen, false);
  assert.equal(instance.data.text, "上海宝山");
  assert.equal(storage.get("soulmate:draft:bot"), "上海宝山");
  assert.equal(instance.data.attachments[0].id, "file");
  instance.voice();
  instance.closeVoice();
  instance.voiceResult({ detail: { text: "已取消" } });
  assert.equal(instance.data.text, "上海宝山");
  instance.voice();
  instance.onHide();
  instance.voiceResult({ detail: { text: "迟到的结果" } });
  assert.equal(instance.data.voiceOpen, false);
  assert.equal(instance.data.text, "上海宝山");
  assert.equal(writes.length, 0);
});

test("chat voice keeps a full draft and supports keyboard fallback before listening", async () => {
  const { instance } = await page();
  Object.assign(instance.data, { loading: false, text: "字".repeat(6000) });
  instance.selectComponent = () => ({ start: () => instance.listening() });
  instance.voice();
  instance.voiceResult({ detail: { text: "超出" } });
  assert.equal(instance.data.text.length, 6000);
  assert.equal(instance.data.notice, "文字过长，已保留原草稿");
  instance.selectComponent = () => ({
    start: () => instance.voiceResult({ detail: { text: "", keyboard: true } }),
  });
  instance.voice();
  assert.equal(instance.data.focusInput, true);
  assert.equal(instance.data.voiceOpen, false);
});

for (const business of [false, true])
  test(`native confirmation sends consent and reads canonical state after ${business ? "business" : "memory"} approval`, async () => {
    const { instance, writes } = await page({ business });
    await instance.proposal({
      currentTarget: { dataset: { id: "suggestion", accept: true } },
    });
    assert.equal(writes.length, 0);
    await instance.decideProposal({
      currentTarget: { dataset: { accept: true } },
    });
    assert.equal(writes.length, 0);
    instance.proposalConsent({ detail: { value: ["yes"] } });
    await instance.decideProposal({
      currentTarget: { dataset: { accept: true } },
    });
    assert.equal(writes[0].op, "approveProposal");
    assert.equal(writes[0].input.agreed, true);
    assert.equal(writes.at(-1).op, "state");
    assert.equal(instance.data.proposals[0].status, "confirmed");
    assert.equal(instance.data.busy, false);
    assert.equal(instance.data.selectedProposal, null);
  });
test("dismissing native confirmation performs no write", async () => {
  const { instance, writes } = await page({ confirm: false });
  await instance.proposal({
    currentTarget: { dataset: { id: "suggestion", accept: true } },
  });
  instance.closeProposal();
  assert.equal(instance.data.selectedProposal, null);
  assert.equal(writes.length, 0);
});
test("background job retry uses the job identifier rather than a chat run identifier", async () => {
  const { instance, writes } = await page();
  const state = thread();
  state.jobs = [{ id: "job", kind: "journey", status: "failed", error: "连接超时" }];
  instance.update(state);
  assert.match(instance.data.jobs[0].label, /后台整理未完成.*连接超时/);
  await instance.runAction({
    currentTarget: { dataset: { action: "retryJob", id: "job" } },
  });
  assert.equal(writes[0].input.jobId, "job");
  assert.equal("runId" in writes[0].input, false);
});

test("chat header only uses confirmed conditions on the active buyer", async () => {
  const { instance } = await page({ confirm: false });
  const first = thread();
  first.business.demand = {
    fields: { area: "滨江", budget: "300万以内", rooms: "两居" },
  };
  instance.update(first);
  assert.equal(instance.data.confirmed, "");
  first.assistant.facts = { ...first.business.demand.fields };
  first.messages = [{ kind: "assistant", id: "message", body: "临时看350万元", parts: [] }];
  instance.update(first);
  assert.equal(instance.data.confirmed, "滨江 · 300万以内 · 两居");
  assert.ok(!instance.data.cards.some((c) => c.kind === "demand"));
  const second = thread();
  second.assistant = {
    ...second.assistant,
    id: "second",
    facts: { budget: "500万以内" },
  };
  instance.update(second);
  assert.equal(instance.data.confirmed, "500万以内");
  for (const role of ["seller", "broker"]) {
    second.assistant.role = role;
    instance.update(second);
    assert.equal(instance.data.confirmed, "");
  }
});

test("a completed listing lookup is marked only on the associated user request", async () => {
  const { instance } = await page({ confirm: false });
  const t = thread();
  t.messages = ["q1", "q2"].map((id) => ({
    id,
    kind: "user",
    body: "查房",
    parts: [],
  }));
  t.steps = [{ job_id: "j", tool_name: "find_properties", status: "completed" }];
  t.runs = [{ id: "j", status: "completed", message_id: "q2" }];
  instance.update(t);
  assert.equal(instance.data.messages[0].queried, false);
  assert.equal(instance.data.messages[1].queried, true);
  assert.equal(instance.data.confirmed, "");
});

test("the chat picker honours each bot's local settings without uploading on cancel", async () => {
  const menus = [];
  const { instance, writes } = await page({
    device: {
      getStorageSync: (key) =>
        key === "soulmate:connector:album:bot:disabled" ||
        key === "soulmate:connector:wechat:other:disabled",
      chooseMedia() {
        throw Error("not selected");
      },
      chooseMessageFile() {
        throw Error("not selected");
      },
      showActionSheet: async ({ itemList }) => {
        menus.push(itemList.join(","));
        throw { errMsg: "cancel" };
      },
    },
  });
  await instance.attach();
  instance.data.id = "other";
  await instance.attach();
  assert.deepEqual(menus, ["拍照,微信文件", "相册,拍照"]);
  assert.equal(writes.length, 0);
});

test("a previous failure identifies the source question after a new answer arrives", async () => {
  const { instance } = await page();
  const state = thread();
  state.assistant.role = "broker";
  state.messages = [
    { id: "old", kind: "user", body: "能把清单存到哪里？", parts: [] },
    { id: "new", kind: "user", body: "有线索吗？", parts: [] },
  ];
  state.runs = [
    { id: "recent", message_id: "new", status: "completed" },
    { id: "retry", message_id: "old", status: "failed", error: "暂未完成" },
  ];
  instance.update(state);
  assert.equal(instance.data.jobs[0].id, "retry");
  assert.match(instance.data.jobs[0].label, /较早的提问「能把清单存到哪里？」/);
  assert.doesNotMatch(instance.data.jobs[0].label, /有线索/);
});

test("seller shows only meaningful private information and replaces it after submission", async () => {
  const { instance } = await page();
  const state = thread();
  state.assistant.role = "seller";
  state.proposals = [];
  instance.update(state);
  assert.equal(instance.data.cards.length, 0);
  const house = {
    id: "house",
    revision: 1,
    body: { intake: true, city: "上海" },
  };
  state.journeys.drafts = [house];
  instance.update(state);
  assert.equal(instance.data.cards.length, 0);
  Object.assign(house.body, {
    area: "奉贤",
    block: "南桥",
    size: "100平",
    rooms: "三房2厅2卫",
    netWan: 450,
  });
  state.messages = [
    { id: "m1", kind: "user", body: "房屋信息\n城市：上海\n区域：奉贤\n保存到我的房屋", parts: [] },
    { id: "m2", kind: "assistant", body: "已保存到「我的房屋」", parts: [] },
  ];
  state.proposals = [{ id: "done", action: "draftCreate", status: "confirmed", summary: [] }];
  state.runs = [
    { id: "recent", status: "failed" },
    { id: "old", status: "failed" },
  ];
  instance.update(state);
  assert.equal(instance.data.cards.length, 1);
  assert.equal(instance.data.cards[0].kind, "seller");
  assert.equal(instance.data.cards[0].title, "上海 · 奉贤 · 南桥");
  assert.equal(instance.data.cards[0].price, "到手 450万");
  assert.equal(instance.data.summary, "上海 · 奉贤 · 南桥");
  assert.equal(instance.data.proposals.length, 0);
  assert.equal(instance.data.jobs.length, 1);
  assert.equal(instance.data.activity, "");
  state.messages.push(
    { id: "m3", kind: "user", body: "帮我看看定价建议", parts: [] },
    { id: "m4", kind: "assistant", body: "建议参考同城挂牌价。", parts: [] },
  );
  instance.update(state);
  assert.equal(instance.data.cards.length, 0);
  state.messages.push(
    { id: "m5", kind: "user", body: "房屋信息\n城市：上海\n保存到我的房屋", parts: [] },
    { id: "m6", kind: "assistant", body: "已保存到「我的房屋」", parts: [] },
  );
  instance.update(state);
  assert.equal(instance.data.cards.length, 0);
  state.runs.unshift({ id: "new", status: "completed" });
  house.listing_id = "public";
  state.business.list = [{ id: "public", title: "奉贤南桥", status: "pending" }];
  instance.update(state);
  assert.equal(instance.data.jobs.length, 0);
  assert.equal(instance.data.cards.length, 0);
  assert.equal(instance.data.summary, "奉贤南桥");
});

test("a lost seller send receipt is reconciled before retrying or showing an error", async () => {
  const { instance, writes, notices } = await page({
    timeout: true,
    device: { removeStorageSync() {} },
  });
  for (let i = 0; i < 2; i++) {
    instance.data.text = "南桥";
    await instance.send();
    assert.equal(instance.data.text, "");
    assert.equal(instance.data.jobs.length, 1);
    assert.equal(instance.data.activity, "");
    assert.equal(instance.data.error, "");
  }
  assert.deepEqual(
    writes.map((w) => w.op),
    ["send", "state", "send", "state"],
  );
  assert.notEqual(writes[0].requestId, writes[2].requestId);
  assert.equal(notices.length, 0);
});

test("new chats stay empty until there are real criteria or service details", async () => {
  const { instance } = await page({});
  const t = thread();
  t.proposals = [];
  instance.update(t);
  assert.equal(instance.data.cards.length, 0);
  t.business.demand = {
    id: "d",
    fields: {
      city: "上海",
      area: "宝山",
      size: "100平",
      budget: "483万",
      rooms: "三房",
    },
  };
  instance.update(t);
  assert.equal(instance.data.cards.length, 1);
  assert.equal(instance.data.cards[0].kind, "properties");
  assert.equal(instance.data.cards[0].title, "上海宝山 · 三房 · 100平 · 483万");
  assert.equal(instance.data.confirmed, "");
  t.assistant.role = "broker";
  t.business = {};
  instance.update(t);
  assert.equal(instance.data.cards.length, 0);
  t.business.brokerDraft = {
    city: "上海",
    area: "宝山",
    name: "测试",
    organization: "示例机构",
  };
  instance.update(t);
  assert.equal(instance.data.cards[0].title, "补充核验资料");
  t.business.broker = { city: "上海", status: "pending" };
  instance.update(t);
  assert.equal(instance.data.cards[0].title, "服务资料审核中");
  t.business.broker = {
    city: "上海",
    status: "returned",
    review_note: "请补充有效凭据",
  };
  instance.update(t);
  assert.equal(instance.data.cards[0].note, "请补充有效凭据");
});

test("property cards stay on the search reply, retain ordinals and never cross roles", async () => {
  const { instance } = await page();
  const t = thread();
  t.messages = [
    { id: "ask", kind: "user", body: "看看房源", parts: [] },
    { id: "reply", kind: "assistant", body: "", parts: [] },
    { id: "follow", kind: "user", body: "第二个呢", parts: [] },
  ];
  t.propertyCards = {
    messageId: "ask",
    items: [
      {
        key: "one",
        ord: 2,
        kind: "new_home_product",
        pending: true,
        area_min_sqm: 90,
        area_max_sqm: 110,
        price_min_wan: 420,
        station: "示例站",
        cover_kind: "showroom",
      },
    ],
  };
  instance.update(t);
  const card = instance.data.messages[1].properties[0];
  assert.equal(card.price, "420万起");
  assert.equal(card.area, "90–110㎡");
  assert.equal(card.ord, 2);
  assert.equal(card.rooms, "户型待核实");
  assert.equal(card.imageLabel, "样板间");
  assert.equal(instance.data.messages[2].properties.length, 0);
  t.assistant.role = "broker";
  instance.update(t);
  assert.equal(instance.data.messages[1].properties.length, 0);
});

test("visual replies survive later searches and stay with the correct user turn", async () => {
  const { instance } = await page();
  const t = thread();
  t.messages = [
    { id: "a", kind: "user", body: "看户型图", parts: [] },
    { id: "e", kind: "event", body: "", parts: [] },
    { id: "r", kind: "assistant", body: "户型", parts: [] },
    { id: "b", kind: "user", body: "再看看厨房", parts: [] },
    { id: "s", kind: "assistant", body: "厨房", parts: [] },
    { id: "c", kind: "user", body: "换个区", parts: [] },
    { id: "z", kind: "assistant", body: "新结果", parts: [] },
  ];
  t.propertyHistory = [
    {
      key: "second",
      focus_id: "b",
      focusMedia: [{ url: "room", caption: "厨房" }, { url: "" }],
    },
    {
      key: "first",
      focus_id: "a",
      focusMedia: [{ url: "plan", kind: "floorplan" }],
    },
    { key: "missing", focus_id: "expired", focusMedia: [{ url: "wrong" }] },
  ];
  t.propertyCards = {
    messageId: "c",
    items: [{ key: "third", title: "示例" }],
  };
  instance.update(t);
  const msgs = instance.data.messages;
  assert.equal(msgs[2].focus.photos[0].caption, "户型图");
  assert.equal(msgs[4].focus.photos.length, 1);
  assert.equal(msgs[4].focus.key, "second");
  assert.equal(msgs[6].focus, null);
  assert.equal(msgs[6].properties[0].key, "third");
  t.assistant.role = "seller";
  instance.update(t);
  assert.ok(instance.data.messages.every((m) => !m.focus && !m.properties.length));
});

test("an onboarding question opens service intake without inventing credentials or a pending application", async () => {
  const { instance, writes } = await page();
  const t = thread();
  t.assistant.role = "broker";
  t.messages = [{ id: "q", kind: "user", body: "第一次入驻要准备哪些资料？", parts: [] }];
  instance.update(t);
  assert.equal(instance.data.cards.length, 1);
  assert.equal(instance.data.cards[0].kind, "broker");
  assert.equal(instance.data.cards[0].title, "完善服务资料");
  assert.equal(writes.length, 0);
});

test("mixed layouts show only the selected room sizes and load originals on explicit zoom", async () => {
  let viewed;
  const { instance } = await page({
    device: {
      previewImage: (data) => {
        viewed = data;
      },
    },
  });
  const t = thread();
  t.messages = [
    { id: "q", kind: "user", body: "查找", parts: [] },
    { id: "r", kind: "assistant", body: "结果", parts: [] },
  ];
  t.propertyCards = {
    messageId: "q",
    applied: { bedrooms: 3 },
    items: [
      {
        key: "p",
        title: "样例",
        kind: "new_home_product",
        units: [
          { rooms: 3, min: 95, max: 98 },
          { rooms: 3, min: 95, max: 98 },
          { rooms: 4, min: 130, max: 130 },
        ],
        media: [{ url: "preview", original: "original" }, { url: "other" }],
      },
      { key: "second", title: "样例乙", media: [{ url: "preview", original: "second-large" }] },
    ],
  };
  instance.update(t);
  const row = instance.data.messages[1].properties[0];
  assert.equal(row.match, "3房 · 95–98㎡");
  assert.equal(row.rooms, "3房、4房");
  assert.equal(viewed, undefined);
  instance.previewPhoto({
    currentTarget: { dataset: { id: "r", url: "preview" } },
  });
  assert.equal(viewed.current, "original");
  assert.deepEqual([...viewed.urls], ["original", "other"]);
  instance.previewPhoto({ currentTarget: { dataset: { id: "r", key: "second", url: "preview" } } });
  assert.equal(viewed.current, "second-large");
  assert.deepEqual([...viewed.urls], ["second-large"]);
  instance.hideCover({
    currentTarget: { dataset: { key: "p", url: "preview" } },
  });
  assert.equal(instance.data.messages[1].properties[0].photos[0].url, "original");
  assert.equal(instance.data.messages[1].properties[1].photos[0].url, "preview");
});

const localDevice = () => {
  const storage = new Map();
  return {
    getStorageSync: (key) => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
    removeStorageSync: (key) => storage.delete(key),
  };
};
test("new role forms coexist with free questions and scope unsent edits by assistant", async () => {
  const device = localDevice();
  const { instance: p } = await page({ device });
  const t = thread();
  t.proposals = [];
  t.messages = [
    {
      id: "welcome",
      kind: "assistant",
      body: "你好，我是小安，会陪你一起找房。你想在哪个城市买房？",
      parts: [],
    },
  ];
  p.update(t);
  assert.equal(p.data.intakeOpen, false);
  assert.match(p.data.messages[0].body, /不用填表/);
  p.toggleIntake();
  assert.equal(p.data.intakeOpen, true);
  p.fillIntake({ currentTarget: { dataset: { key: "budget" } }, detail: { value: "最多500万" } });
  p.toggleIntake();
  assert.equal(p.data.intakeOpen, false);
  const seller = thread();
  seller.assistant = { id: "seller", role: "seller", facts: {} };
  p.update(seller);
  assert.equal(p.data.intakeOpen, false);
  assert.equal(p.data.intake.values.budget, undefined);
  seller.journeys.drafts = [{ id: "one", body: { intake: true, community: "示例花园" } }];
  p.update(seller);
  assert.equal(p.data.cards.length, 0);
  assert.equal(p.data.summary, "示例花园");
  assert.equal(p.data.intake.values.community, "示例花园");
  const broker = thread();
  broker.assistant = { id: "broker", role: "broker", facts: {} };
  p.update(broker);
  assert.equal(p.data.intakeOpen, false);
  broker.business.broker = { status: "approved", city: "上海", name: "示例" };
  p.update(broker);
  assert.equal(p.data.intake.available, false);
  t.messages.push({ kind: "user", id: "sent", body: "上海宝山", parts: [] });
  t.business.demand = { id: "d", fields: { city: "上海", area: "宝山" } };
  t.assistant.buyer_private = { id: "other", fields: { workArea: "静安" } };
  p.update(t);
  assert.equal(p.data.intakeOpen, false);
  assert.equal(p.data.intake.values.budget, "最多500万");
  assert.equal(p.data.intake.values.workArea, "");
  p.update({
    ...t,
    assistant: {
      ...t.assistant,
      buyer_private: { id: "d", fields: { workArea: "静安" } },
      buyer_changes: { id: "d", fields: { budget: "新预算" } },
    },
  });
  assert.equal(p.data.intake.values.workArea, "静安");
  assert.equal(p.data.intake.values.budget, "新预算");
});
test("submitting the buyer form preserves the message draft and never requests sharing", async () => {
  const { instance: p, writes } = await page({ device: localDevice() });
  const t = thread();
  p.update(t);
  p.data.text = "还有一个问题";
  await p.submitIntake();
  assert.equal(writes.length, 0);
  Object.assign(p.data.intake.values, {
    city: "上海",
    area: "宝山",
    budget: "500",
    size: "100",
    kind: "新房",
    rooms: "三房",
    workArea: "静安",
    commute: "地铁站500米内",
  });
  await p.submitIntake();
  assert.deepEqual(
    writes.map((w) => w.op),
    ["send"],
  );
  const text = writes[0].input.text;
  assert.match(text, /找房条件\n城市：上海\n区域：宝山\n预算：500万左右\n面积：100平左右/);
  assert.match(text, /交通要求：地铁站500米内\n工作片区：静安\n保存到我的需求并找房$/);
  assert.equal(p.data.text, "还有一个问题");
});
test("select by comparison order, preserve identity across reorder, and do not consume visual queries", async () => {
  const device = localDevice();
  const { instance: p, writes } = await page({ device });
  const t = thread();
  const first = { key: "one", title: "甲", kind: "new_home_product", revision: "v1" },
    second = { ...first, key: "two", title: "乙" };
  t.propertyCards = { messageId: "initial", items: [first, second] };
  p.update(t);
  p.compareOrder({ detail: { items: [second, first] } });
  p.data.text = "选第二套，算一下月供，周六想去看";
  await p.send();
  assert.equal(p.data.sheet, "mortgage");
  assert.equal(p.data.sheetId, "one");
  assert.match(p.data.viewingNote, /周六/);
  assert.equal(p.data.chosen.revision, "v1");
  assert.ok(!writes.some((w) => w.op === "send" || w.op === "business"));
  p.close();
  p.update({ ...t, propertyCards: { messageId: "another", items: [second, first] } });
  p.data.text = "帮我算月供";
  await p.send();
  assert.equal(p.data.sheetId, "one");
  p.close();
  p.data.text = "就第一套";
  await p.send();
  assert.equal(p.data.chosen.key, "two");
  assert.equal(p.data.viewingNote, "");
  p.close();
  p.data.text = "我想看第二套的户型图";
  await p.send();
  assert.equal(writes.at(-1).op, "send");
  assert.equal(p.data.chosen.key, "two");
  p.clearChoice();
  assert.equal(device.getStorageSync("soulmate:choice:bot"), undefined);
});
test("seller comparable query sends a concise prompt without dumping numbered reference listings", async () => {
  const { instance: p, writes } = await page({
    call: async (op, input) => {
      writes.push({ op, input });
      if (op === "sellerMarket")
        return {
          city: "上海",
          list: [
            {
              title: "高境新村 96㎡三房",
              city: "上海",
              area: "宝山高境",
              rooms: "三房",
              price_wan: 485,
            },
          ],
          catalog: [],
        };
      return p.data.thread;
    },
  });
  const seller = thread();
  seller.assistant = { id: "bot", role: "seller", name: "卖房知己", facts: {} };
  seller.journeys.drafts = [
    {
      id: "draft-1",
      revision: 2,
      body: { intake: true, city: "上海", community: "示例花园", askingWan: 500 },
    },
  ];
  p.update(seller);
  p.setData({ sheet: "seller", sheetId: "" });
  await p.querySellerComparables();
  assert.equal(p.data.sheet, "");
  assert.equal(writes[0].op, "sellerMarket");
  assert.equal(writes[0].input.action, "compare");
  const sent = writes.find((w) => w.op === "send");
  assert.ok(sent);
  assert.match(sent.input.text, /同城参考房源/);
  assert.doesNotMatch(sent.input.text, /高境新村|1\./);
});
