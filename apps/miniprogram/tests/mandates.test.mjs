import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const source = {
  source: "source-id",
  revision: 3,
  kind: "buyer",
  summary: { city: "上海", budget: "500万", rooms: "三居" },
  consentVersion: 0,
  brokers: [{ id: "broker-id", name: "经纪人甲" }],
  responses: [],
};
async function view(kind, data) {
  const result = await build({
    entryPoints: [new URL("../src/lib/mandates.ts", import.meta.url).pathname],
    bundle: true,
    write: false,
    format: "esm",
    platform: "neutral",
  });
  const { loadMandates, renderMandates, findMandateListing, hasMandateWork } = await import(
    `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`
  );
  const calls = [],
    actions = new Map(),
    rows = [];
  const panel = {
    kind,
    thread: {
      assistant: { id: "bot", role: kind === "demand" ? "buyer" : kind },
      business: {
        demand: { id: source.source, revision: 3 },
        broker: { status: "approved" },
        list: [{ id: source.source, revision: 3, status: "published" }],
      },
      journeys: { cases: [] },
    },
    client: {
      async call(op, arg) {
        calls.push({ op, arg });
        return { sources: [], requests: [], work: [], ...data };
      },
    },
    actions,
    rows,
    heading(label) {
      rows.push({ kind: "heading", label });
    },
    text(label) {
      rows.push({ kind: "text", label });
    },
    command(label, run, fields, consent) {
      const key = `cmd${actions.size}`;
      actions.set(key, { label, run, fields, consent });
      return key;
    },
  };
  if (kind === "seller")
    rows.push({ key: `listing-${source.source}`, kind: "record", actions: [] });
  await loadMandates(panel);
  renderMandates(panel);
  return { panel, calls, actions, rows, renderMandates, findMandateListing, hasMandateWork };
}

test("buyer grant is scoped to the saved version, picker choices and summary are explicit, refresh after submission", async () => {
  const { calls, actions, rows } = await view("demand", { sources: [source] });
  const grant = [...actions.values()][0];
  assert.match(grant.consent, /500万/);
  assert.deepEqual(
    grant.fields.map((f) => f.key),
    ["broker", "scope"],
  );
  assert.doesNotMatch(JSON.stringify(rows.map((r) => r.label)), /source-id|broker-id/);
  await grant.run({ broker: "broker-id", scope: "prepare", owner: "forged" });
  assert.deepEqual(calls[1], {
    op: "mandates",
    arg: {
      action: "grant",
      assistantId: "bot",
      agreed: true,
      source: source.source,
      revision: 3,
      consentVersion: 0,
      broker: "broker-id",
      scope: "prepare",
    },
  });
  assert.equal(calls[2].arg.action, "list");
  assert.equal((await view("demand", { sources: [{ ...source, revision: 2 }] })).actions.size, 0);
});

test("broker groups agency by client, scope controls post and visible rows omit raw identifiers", async () => {
  const item = {
    ...source,
    id: "mandate-id",
    client: 1,
    focus: "rooms",
    status: "prepared",
    scope: "prepare",
  };
  const { rows, actions, calls } = await view("broker", {
    work: [item, { ...item, kind: "seller", client: 2, id: "second", scope: "post" }],
  });
  const labels = rows.map((r) => r.label).join(" ");
  assert.match(labels, /代买/);
  assert.match(labels, /代卖/);
  assert.doesNotMatch(labels, /mandate-id|source-id/);
  assert.equal(actions.size, 1);
  await [...actions.values()][0].run({});
  assert.equal(calls[1].arg.id, "second");
  assert.equal(calls[1].arg.action, "post");
});

test("seller controls stay next to the published listing, hidden when broker visibility is off", async () => {
  const listing = { ...source, kind: "seller", consentVersion: 2 };
  const { rows } = await view("seller", { sources: [listing] });
  assert.equal(rows[0].actions.length, 1);
  assert.equal(
    (await view("seller", { sources: [{ ...listing, consentVersion: 0 }] })).actions.size,
    0,
  );
});

test("seller replies are rechecked against the current buyer demand before contact", async () => {
  const reply = {
    source: "listing",
    revision: 2,
    summary: { city: "上海", area: "宝山", title: "测试小区", rooms: "三居", price: 490 },
  };
  const { panel, findMandateListing } = await view("demand", {
    sources: [{ ...source, responses: [reply] }],
  });
  const found = await findMandateListing(panel, "published:listing");
  assert.equal(found.id, "listing");
  assert.equal(found.price_wan, 490);
  panel.thread.business.demand.revision++;
  assert.equal(await findMandateListing(panel, "published:listing"), undefined);
});

test("only an authorized case matching this mandate and version is linked", async () => {
  const { panel, renderMandates, hasMandateWork } = await view("broker", {
    work: [{ ...source, id: "id", client: 1, status: "posted", scope: "post" }],
  });
  assert.equal(hasMandateWork(panel), true);
  panel.rows = [];
  panel.thread.journeys.cases = [3, 2].map((n) => ({
    side: "broker",
    demand_id: source.source,
    demand_revision: n,
    title: `房源${n}`,
  }));
  renderMandates(panel);
  assert.deepEqual(
    panel.rows.at(-1).actions.map((a) => a.label),
    ["跟进咨询 · 房源3"],
  );
});

async function loadDetails() {
  const bundle = await build({
    entryPoints: [new URL("../src/lib/details.ts", import.meta.url).pathname],
    bundle: true,
    write: false,
    format: "esm",
    platform: "neutral",
    define: {
      __SOULMATE_ENV__: '"fixture"',
      __SOULMATE_FUNCTION__: '"fixture"',
      __SOULMATE_HTTP_AUTH__: "false",
    },
  });
  const { Details } = await import(
    `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`
  );
  return Details;
}

test("buyer replies and broker work remain accessible outside ordinary search and the citywide board", async () => {
  const Details = await loadDetails();
  const reply = {
    source: "reply",
    revision: 2,
    summary: { title: "测试小区", city: "上海", price: 480, rooms: "三房", area: "宝山" },
  };
  const client = {
    async call(op, arg) {
      if (op === "businessRead") return { result: arg.action === "board" ? [] : { list: [] } };
      assert.equal(op, "mandates");
      return arg.assistantId === "buyer"
        ? { sources: [{ ...source, responses: [reply] }], requests: [], work: [] }
        : {
            sources: [],
            requests: [],
            work: [{ ...source, id: "work", client: 1, status: "granted", scope: "post" }],
          };
    },
  };
  const thread = (role, business) => ({
    assistant: { id: role, role, facts: {} },
    business,
    assets: [],
    journeys: { drafts: [], cases: [] },
  });
  const buyer = new Details(
    client,
    {},
    thread("buyer", { demand: { id: source.source, revision: 3, fields: source.summary } }),
  );
  await buyer.load("demand");
  assert.ok(buyer.rows.some((r) => r.label === "卖家回应"));
  assert.equal((await buyer.findListing("published:reply")).title, "测试小区");
  const broker = new Details(
    client,
    {},
    thread("broker", { broker: { name: "经纪人甲", city: "上海", status: "approved" } }),
  );
  await broker.load("broker");
  assert.ok(broker.rows.some((r) => r.key === "mandate-work"));
  assert.ok(!broker.rows.some((r) => r.label === "暂时没有可跟进的授权需求。"));
});

test("the detail sheet keeps grant and revoke on the original listing when the seller confirms a draft", async () => {
  const Details = await loadDetails();
  const listing = {
    id: source.source,
    revision: 3,
    city: "上海",
    area: "宝山",
    title: "测试小区",
    rooms: "三居",
    price_wan: 490,
    status: "published",
    brokerVisible: true,
    consentVersion: 2,
  };
  const origin = {
    ...source,
    kind: "seller",
    consentVersion: 2,
    summary: { title: listing.title, rooms: listing.rooms, price: 490 },
    assignment: {
      name: "经纪人甲",
      id: "one",
      scope: "prepare",
      status: "prepared",
      focus: "price",
    },
  };
  const thread = {
    assistant: { id: "seller", role: "seller", facts: {} },
    business: { list: [listing] },
    journeys: { drafts: [], cases: [] },
    assets: [],
  };
  const client = {
    async call(op, arg) {
      assert.equal(op, "mandates");
      if (arg.action === "confirm") origin.assignment.status = "posted";
      if (arg.action === "revoke") origin.assignment = null;
      return { sources: [origin], work: [], requests: [] };
    },
  };
  const sheet = new Details(client, {}, thread);
  await sheet.load("seller");
  const row = () => sheet.rows.find((r) => r.key === `listing-${listing.id}`);
  const run = async (label) => {
    const action = sheet.actions.get(row().actions.find((a) => a.label === label).key);
    assert.match(action.consent, /测试小区/);
    await action.run({});
    sheet.render();
  };
  await run("确认代发");
  assert.match(row().caption, /经纪人代发/);
  await run("撤回委托");
  assert.doesNotMatch(row().caption, /经纪人代发/);
  assert.ok(row().actions.some((a) => a.label === "委托代卖"));
});

test("seller visibility without a mandate is read-only", async () => {
  const { rows, actions } = await view("broker", {
    market: [{ city: "上海", area: "宝山", title: "测试花园", price: 450 }],
  });
  assert.equal(rows.at(-1).badge, "仅供查看");
  assert.match(rows.at(-1).label, /测试花园/);
  assert.equal(actions.size, 0);
});

const assigned = {
  id: "assignment",
  name: "经纪人甲",
  scope: "prepare",
  status: "granted",
  exclusive: { version: 2, status: "none" },
};
const active = {
  version: 2,
  status: "active",
  startedAt: "2026-12-21T06:30:00Z",
  expiresAt: "2026-12-24T06:30:00Z",
};

test("exclusive confirmation is separate from posting and scoped to the saved round", async () => {
  const { actions, calls, rows } = await view("demand", {
    sources: [{ ...source, assignment: assigned }],
  });
  const command = [...actions.values()].find((a) => a.label === "确认专属服务");
  assert.match(command.consent, /经纪人甲.*500万.*72 小时.*直连.*撤回/);
  assert.doesNotMatch(rows[0].caption, /专属跟进中|北京时间/);
  await command.run({ revision: "9", exclusiveVersion: "3", broker: "intruder" });
  assert.deepEqual(calls[1].arg, {
    assistantId: "bot",
    action: "confirmExclusive",
    agreed: true,
    id: assigned.id,
    revision: 3,
    exclusiveVersion: 2,
  });
  assert.equal(calls[2].arg.action, "list");
});

test("pending acceptance, active time range, release and explicit renewal stay on the same detail row", async () => {
  const work = {
    ...source,
    ...assigned,
    exclusive: { version: 2, status: "awaitingBroker" },
    client: 1,
  };
  const broker = await view("broker", { work: [work] });
  const row = broker.rows.at(-1);
  assert.match(row.caption, /待经纪人接单/);
  assert.doesNotMatch(row.caption, /北京时间/);
  const accept = broker.actions.get(row.actions[0].key);
  assert.equal(accept.label, "接单");
  await accept.run({});
  assert.equal(broker.calls[1].arg.action, "accept");
  const activeBroker = await view("broker", { work: [{ ...work, exclusive: active }] });
  const followup = activeBroker.rows.at(-1);
  assert.match(followup.caption, /12-21 14:30:00 至 2026-12-24 14:30:00/);
  assert.ok(!followup.actions.some((a) => a.label === "接单" || a.label === "确认代发"));
  const resign = [...activeBroker.actions.values()].find((a) => a.label === "放弃委托");
  await resign.run({});
  assert.equal(activeBroker.calls[1].arg.action, "resign");
  for (const [status, label, action] of [
    ["active", "撤回专属", "releaseExclusive"],
    ["expired", "重新授权专属", "renewExclusive"],
  ]) {
    const seller = await view("seller", {
      sources: [
        {
          ...source,
          kind: "seller",
          consentVersion: 2,
          assignment: {
            ...assigned,
            exclusive: { ...active, status, endReason: status === "expired" ? "expired" : null },
          },
        },
      ],
    });
    const listing = seller.rows[0];
    assert.match(listing.caption, /2026-12-24 14:30:00/);
    assert.match(listing.caption, status === "active" ? /专属跟进中/ : /专属已到期/);
    const button = listing.actions.find((a) => a.label === label);
    await seller.actions.get(button.key).run({});
    assert.equal(seller.calls[1].arg.action, action);
    assert.equal(seller.calls[1].arg.exclusiveVersion, 2);
  }
});

test("recommendation consent alone cannot grant work, old listing protection remains revocable after a price change", async () => {
  const seller = await view("seller", {
    sources: [{ ...source, kind: "seller", recommendationVersion: 1, recommendations: false }],
    history: [
      { id: "prior", source: source.source, kind: "seller", revision: 2, exclusive: active },
    ],
  });
  assert.deepEqual(
    seller.rows[0].actions.map((a) => a.label),
    ["接收经纪推荐"],
  );
  await seller.actions.get(seller.rows[0].actions[0].key).run({});
  assert.deepEqual(seller.calls[1].arg, {
    action: "recommendations",
    agreed: true,
    assistantId: "bot",
    source: source.source,
    revision: 3,
    recommendationVersion: 1,
    enabled: true,
  });
  const old = seller.rows.at(-1);
  assert.equal(old.actions[0].label, "撤回专属");
  await seller.actions.get(old.actions[0].key).run({});
  assert.equal(seller.calls[3].arg.revision, 2);
  assert.equal(seller.calls[3].arg.action, "releaseExclusive");
});
