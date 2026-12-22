import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";
import { parseTurn, recommendationRules } from "../functions/soulmate/buyer-search.js";
import { secretBox } from "../functions/soulmate/provider.js";
import { createService } from "../functions/soulmate/service.js";
import { database } from "./fixture.mjs";

const saved = { city: "上海", area: "宝山", rooms: "至少三房", budget: "最多500万" };
const mixed = "二居住不下，还是按原来的条件找。有合适的能提醒我吗？怎么约看？不要替我预约。";

test("restoring uses this demand and its private changes, ignoring the rejected home and temporary filters", () => {
  const state = {
    assistant: {
      role: "buyer",
      buyer_changes: { id: "d", fields: { budget: "400-520万", kind: "二手房" } },
      buyer_private: { id: "d", fields: { school: "附近有小学", priority: "环境" } },
    },
    business: { demand: { id: "d", fields: saved } },
    lastSearch: { fields: { city: "北京" }, districts: ["朝阳"], similarOnly: true },
    runs: [{ id: "r", message_id: "m" }],
  };
  const parse = (body) => parseTurn({ ...state, messages: [{ kind: "user", id: "m", body }] }, "r");
  for (const body of [mixed, "请恢复之前的找房条件", "按已保存的购房需求重新查", "切回原条件"]) {
    const turn = parse(body);
    assert.deepEqual(turn?.search.fields, { ...saved, budget: "400-520万" }, body);
    assert.equal(turn.search.kind, "resale_listing");
    assert.deepEqual(turn.search.checks, ["学校", "居住环境"]);
    assert.equal(turn.search.priority, "environment");
    assert.deepEqual(turn.search.districts, []);
    assert.equal(turn.search.similarOnly, undefined);
    assert.deepEqual(turn.profile, { temporary: true });
  }
  state.business.demand.id = "another";
  const other = parse("按原条件找").search;
  assert.deepEqual(other.fields, saved);
  assert.deepEqual(other.checks, []);
  assert.equal(other.kind, "");
  for (const body of [
    "别恢复原条件",
    "按原条件，先不要查",
    "原来的条件是什么？",
    "如果恢复原条件会怎样？",
  ])
    assert.equal(parse(body), null, body);
  state.business.demand = undefined;
  assert.equal(parse("恢复原条件"), null);
});

test("a temporary combined opt-out leaves other constraints intact", () => {
  const fields = { ...saved, size: "80-100平" };
  for (const body of ["这次户型、预算都不限，长期需求不变", "临时不限预算和户型"]) {
    const turn = parseTurn(
      {
        assistant: { role: "buyer" },
        business: { demand: { id: "d", fields } },
        lastSearch: { fields, districts: [] },
        runs: [{ id: "r", message_id: "m" }],
        messages: [{ kind: "user", id: "m", body }],
      },
      "r",
    );
    assert.deepEqual(turn?.search.fields, { city: "上海", area: "宝山", size: "80-100平" }, body);
    assert.equal(turn.profile.temporary, true);
  }
  assert.equal(recommendationRules({ rooms: "必须三房及以上" }).fixed_rooms, undefined);
});

// Run the real sheet and its per-assistant cache in memory against the local service.
async function detailSheet(dispatch, assistantId) {
  const bundle = await build({
    entryPoints: [
      new URL("../../../apps/miniprogram/src/components/detail-sheet/index.ts", import.meta.url)
        .pathname,
    ],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "neutral",
    define: {
      __SOULMATE_HTTP_AUTH__: "false",
      __SOULMATE_FUNCTION__: '"fixture"',
      __SOULMATE_ENV__: '"fixture"',
    },
  });
  const sheet = {
    properties: { assistantId },
    setData(patch) {
      Object.assign(this.data, patch);
    },
    triggerEvent() {},
  };
  vm.runInNewContext(bundle.outputFiles[0].text, {
    Component({ methods, data }) {
      Object.assign(sheet, methods, { data });
    },
    wx: {
      getRandomValues: () => ({ randomValues: new Uint8Array(16) }),
      cloud: { callFunction: async ({ data }) => ({ result: { data: await dispatch(data) } }) },
    },
  });
  return sheet;
}

test("chat, details, saved demand and the reopened progress sheet agree after a temporary search", async (t) => {
  const { db, rpc } = await database();
  t.after(() => db.close());
  const owner = "buyer-restore";
  await rpc(owner, "bootstrap");
  const create = async () => (await rpc(owner, "createAssistant", { role: "buyer" })).assistant.id;
  const assistantId = await create();
  const second = await create();
  const box = secretBox(Buffer.alloc(32, 4).toString("base64"));
  await rpc(owner, "saveConnection", {
    label: "fixture",
    settings: { execution: "cloud", baseUrl: "https://models.example.com/v1", model: "fixture" },
    secret: box.seal("fixture"),
    assistantIds: [assistantId, second],
  });
  await db.exec(`
    INSERT INTO anjia.account(app_id,open_id) VALUES('fixture','seller');
    INSERT INTO anjia.listing(seller_id,city,area,title,rooms,price_wan,publication_consent_at,status)
    SELECT id,'上海','宝山',rooms,rooms,price,now(),'published'
    FROM anjia.account CROSS JOIN (VALUES ('二居',450),('三房',501)) v(rooms,price) WHERE app_id='fixture';
  `);
  const reads = [];
  const service = createService({
    rpc: async (user, op, arg, ...rest) => {
      if (op === "businessRead") reads.push(arg);
      return rpc(user, op, arg, ...rest);
    },
    box,
    complete: () => assert.fail("unexpected extraction"),
    runtime: async () => ({
      ...(await import("../.build/function/agent-runtime.mjs")),
      PiCloudRuntime: class {
        constructor() {
          assert.fail("unexpected model invocation");
        }
      },
    }),
  });
  const dispatch = (event) => service.dispatch(owner, event);
  const send = async (text, id = assistantId) => {
    reads.length = 0;
    const state = await dispatch({ op: "send", input: { assistantId: id, text, assets: [] } });
    assert.equal(
      state.lastSearch?.messageId,
      state.messages.findLast((m) => m.kind === "user").id,
      text,
    );
    assert.equal(reads.filter((r) => r.action === "catalogSearch").length, 1);
    assert.equal(reads.filter((r) => r.action === "listings").length, 1);
    return state;
  };
  const initial = await send("在上海宝山找至少三房，总价最多500万的房源");
  const demand = initial.business.demand;
  assert.deepEqual(demand.fields, saved);
  assert.ok(!initial.lastSearch.hasPublished);
  const other = await send("上海宝山找两房，预算400-500万", second);
  const wide = await send(
    "这次只看上海宝山有哪些房源，户型、预算都不限，新房和二手房都看，原来的找房条件不变。",
  );
  assert.deepEqual(wide.business.demand, demand);
  assert.equal(wide.lastSearch.hasPublished, true);
  assert.deepEqual(wide.lastSearch.fields, { city: "上海", area: "宝山" });
  const label = wide.messages.at(-1).body;
  assert.match(label, /临时查找.*宝山.*户型不限.*预算不限/);
  const sheet = await detailSheet(dispatch, assistantId);
  await sheet.open("properties", "chat");
  assert.equal(sheet.data.error, "");
  assert.equal(sheet._view.filters.searchMessageId, wide.lastSearch.messageId);
  const two = sheet._view.listings.find((row) => row.rooms === "二居");
  await sheet.navigate("listing", `published:${two.id}`);
  assert.equal(sheet._view.published.price_wan, 450);
  // Changing entry points must drop the temporary filter even before a new chat turn.
  await sheet.open("progress");
  await sheet.navigate("properties");
  assert.equal(sheet._view.filters.searchMessageId, undefined);
  assert.equal(sheet._view.candidates().length, 0);
  await sheet.open("properties", "chat");
  assert.ok(sheet._view.listings.some((row) => row.id === two.id));
  const empty = await send(mixed);
  assert.match(empty.messages.at(-1).body, /原条件.*至少三房.*最多500万/);
  assert.deepEqual(empty.lastSearch.fields, saved);
  assert.ok(!empty.lastSearch.hasPublished);
  assert.ok(!empty.propertyCards);
  assert.deepEqual(empty.business.demand, demand);
  assert.equal(empty.proposals.length, 0);
  assert.ok(empty.messages.some((m) => m.body === label));
  for (const read of reads) {
    const filters = read.input._match || read.input;
    assert.equal(filters.bedrooms, 3);
    assert.equal(filters.min_rooms, true);
    assert.equal(filters.max_price_wan, 500);
  }
  await sheet.open("progress");
  await sheet.navigate("properties");
  assert.equal(sheet._view.filters.searchMessageId, undefined);
  assert.match(sheet.data.filterSummary, /至少三房.*最多500万/);
  assert.equal(sheet._view.candidates().length, 0);
  assert.deepEqual(
    (await rpc(owner, "state", { assistantId: second })).lastSearch,
    other.lastSearch,
  );
  await assert.rejects(
    dispatch({
      op: "businessRead",
      input: {
        assistantId,
        channel: "catalog",
        action: "catalogSearch",
        input: { searchMessageId: wide.lastSearch.messageId },
      },
    }),
    /搜索条件已更新/,
  );
  const records = (
    await db.query(
      `
    SELECT s.result FROM soulmate_web.tool_step s JOIN soulmate_web.agent_job j ON j.id=s.job_id
    WHERE j.assistant_id=$1 AND s.tool_name='find_properties' ORDER BY j.created_at
  `,
      [assistantId],
    )
  ).rows.map((r) => r.result);
  assert.equal(records.length, 3);
  assert.equal(records[1].search.temporary, true);
  assert.ok(records[1].authorizedListings.some((l) => l.id === two.id));
  assert.equal(records[2].authorizedListings.length, 0);
  assert.equal(records[2].applied.bedrooms, 3);
  assert.equal(records[2].applied.max_price_wan, 500);

  await db.exec(`
    UPDATE anjia.listing SET price_wan=500 WHERE rooms='三房';
    INSERT INTO anjia_catalog.batch(key,active) VALUES('batch',true);
    INSERT INTO anjia_catalog.project(key,name,city,district,batch_key) VALUES('p','示例','上海','宝山','batch');
    INSERT INTO anjia_catalog.item(key,project_key,kind,title,city,district,bedrooms,area_min_sqm,area_max_sqm,price_min_wan,price_max_wan,status,source_key,batch_key)
    SELECT 'r'||n,'p','resale_listing','示例'||n,'上海','宝山',beds,sz,sz,price,price,'reference','s','batch' FROM
      (SELECT n,3,90,450 FROM generate_series(1,30) n UNION ALL VALUES
        (31,4,100,500),(32,3,101,500),(33,2,90,450),(34,3,90,501),(35,3,90,399)) v(n,beds,sz,price);
  `);
  const refreshed = await send("再查一次");
  assert.deepEqual(refreshed.lastSearch.fields, saved);
  assert.equal(refreshed.lastSearch.hasPublished, true);
  const back = await send("再看上次临时查询的结果");
  assert.deepEqual(back.lastSearch.fields, wide.lastSearch.fields);
  assert.deepEqual(back.business.demand, demand);
  await sheet.open("properties", "chat");
  assert.equal(sheet._view.listings.find((row) => row.rooms === "三房").price_wan, 500);
  const form =
    "找房条件\n城市：上海\n区域：宝山\n户型：三房及以上\n面积：80-100平\n预算：400-500万\n保存到我的需求并找房";
  const ranged = await send(form);
  await send("暂时不限预算、面积和户型");
  const restored = await send("恢复之前的条件重新找");
  assert.match(restored.messages.at(-1).body, /原条件.*三房及以上.*80-100平.*400-500万/);
  assert.deepEqual(restored.business.demand, ranged.business.demand);
  assert.equal(restored.propertyCards.messageId, restored.lastSearch.messageId);
  assert.ok(restored.propertyCards.items.every((row) => row.bedrooms >= 3));
  for (const entry of ["progress", "chat", "progress"]) {
    if (entry === "chat") await sheet.open("properties", "chat");
    else {
      await sheet.open("progress");
      await sheet.navigate("properties");
    }
    assert.match(sheet.data.filterSummary, /三房及以上.*80-100平.*400-500万/);
    const view = sheet._view;
    assert.equal(
      view.filters.searchMessageId,
      entry === "chat" ? restored.lastSearch.messageId : undefined,
    );
    assert.equal(view.total, 31);
    assert.equal(view.catalog.length, 30);
    assert.equal(view.listings.length, 1);
    assert.equal(view.listings[0].rooms, "三房");
    await view.search(view.filters, true);
    assert.equal(view.catalog.length, 31);
    assert.ok(view.catalog.every((x) => x.bedrooms >= 3 && x.price_min_wan <= 500));
    assert.equal(view.catalog.at(-1).key, "r31");
    await sheet.navigate("listing", "r31");
    assert.equal(view.detail.bedrooms, 4);
    assert.equal(view.detail.price_min_wan, 500);
  }
});
