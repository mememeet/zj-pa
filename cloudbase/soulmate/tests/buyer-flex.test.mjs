import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { criteria, parseTurn, recommendationRules } from "../functions/soulmate/buyer-search.js";
import { secretBox } from "../functions/soulmate/provider.js";
import { createService } from "../functions/soulmate/service.js";
import { database } from "./fixture.mjs";

const form = `找房条件
城市：上海
区域：宝山
房源类型：新房
户型：三房
面积：100平左右
预算：500万左右
交通要求：地铁500米以内
工作片区：静安
可接受通勤：45分钟
家庭居住需要：老人需要电梯
优先考虑：环境
学校：附近有小学
其他偏好：不要临街，家人住普陀
保存到我的需求并找房`;
const parse = (body, lastSearch) =>
  parseTurn(
    {
      assistant: { role: "buyer" },
      runs: [{ id: "r", message_id: "m" }],
      messages: [{ id: "m", kind: "user", body }],
      lastSearch,
    },
    "r",
  );

test("spoken targets, hard edits and independent restatements preserve their scope", () => {
  const first = parse("上海宝山，500万左右，三房，100平，离地铁近").search;
  assert.equal(first.fields.commute, "离地铁近");
  assert.equal(first.fields.area, "宝山");
  const capped = parse("不能超过 500 万", first);
  assert.equal(capped.profile.temporary, true);
  const wide = parse("扩大范围", capped.search).search;
  assert.equal(wide.preferredDistrict, "宝山");
  assert.equal(criteria(wide.fields).max_price_wan, 500);
  assert.equal(recommendationRules(wide.fields).fixed_price, true);
  assert.deepEqual(parse("只看上海新房", wide).search.fields, { city: "上海" });
  assert.equal(parse("只看上海新房", wide).search.kind, "new_home_product");
  const exact = parse("只要三房", wide).search;
  assert.equal(recommendationRules(exact.fields).fixed_rooms, true);
  assert.equal(parse("预算改成最多550万", exact).search.fields.rooms, "只要三房");
  assert.equal(criteria(parse("预算500万封顶", wide).search.fields).max_price_wan, 500);
  assert.equal(criteria(parse("面积至少90平", wide).search.fields).min_area_sqm, 90);
  assert.equal(criteria({ size: "90平起" }).min_area_sqm, 90);
  assert.equal(recommendationRules({ commute: "公交站一公里以内" }).bus_max_m, 1000);
  assert.equal(parse("房源类型：不限", first).search.kind, "");
  assert.equal(parse("房源类型：新房", first).search.kind, "new_home_product");
  assert.equal(parse(form.replace("新房", "二手房"), first).search.kind, "resale_listing");
  assert.equal(parse(form.replace("新房", "不限"), first).search.kind, "");
  for (const text of [
    form.replace("上海", ""),
    form.replace("新房", "商铺"),
    form.replace("静安", "1234567"),
  ])
    assert.equal(parse(text), null);
});

test("confirmed buyer forms filter both sources, keep owner-only answers across sharing and clear omitted inputs", async (t) => {
  const { db, rpc } = await database();
  t.after(() => db.close());
  const scoreHome = async (fields, beds, size, price) => {
    const q = { ...criteria(fields), ...recommendationRules(fields) };
    const { rows } = await db.query(
      "SELECT soulmate_web.buyer_fit($1,'resale_listing',$2,$3,$3,$4,$4) AS fit",
      [JSON.stringify(q), beds, size, price],
    );
    return rows[0].fit;
  };
  const targets = { rooms: "三房", size: "100平左右", budget: "800万左右" };
  for (const price of [700, 900])
    assert.equal((await scoreHome(targets, 3, 100, price)).tier, "similar");
  for (const price of [699, 901]) assert.equal(await scoreHome(targets, 3, 100, price), null);
  for (const size of [80, 120])
    assert.equal((await scoreHome(targets, 3, size, 800)).tier, "similar");
  assert.equal(await scoreHome({ rooms: "只要三房" }, 4, 100, 500), null);
  assert.equal(await scoreHome({ rooms: "至少三房" }, 2, 100, 500), null);
  assert.equal((await scoreHome({ rooms: "至少三房" }, 4, 100, 500)).tier, "match");
  assert.equal(await scoreHome({ size: "至少100平" }, 3, 99, 500), null);
  assert.equal(await scoreHome({ budget: "最多500万" }, 3, 100, 501), null);
  for (const amount of [900, 1100])
    assert.equal((await scoreHome({ budget: "1000万左右" }, 3, 100, amount)).tier, "similar");
  for (const [target, low, high] of [
    [300, 240, 360],
    [800, 700, 900],
    [999, 899, 1099],
    [1000, 900, 1100],
  ]) {
    const fields = { budget: target + "万左右" };
    for (const n of [low, high]) assert.equal((await scoreHome(fields, 3, 100, n)).tier, "similar");
    for (const n of [low - 1, high + 1]) assert.equal(await scoreHome(fields, 3, 100, n), null);
  }
  for (const n of [79, 121]) assert.equal(await scoreHome(targets, 3, n, 800), null);
  assert.equal(await scoreHome(targets, 4, 100, 799), null);
  assert.equal(await scoreHome(targets, 3, 101, 799), null);
  assert.equal(await scoreHome({ budget: "500-600万" }, 3, 100, 601), null);
  assert.equal(await scoreHome({ size: "90-100平" }, 3, 101, 500), null);
  assert.equal(await scoreHome({ budget: "最多1000万" }, 3, 100, 1001), null);
  const owner = "sample-form";
  await rpc(owner, "bootstrap");
  const assistantId = (await rpc(owner, "createAssistant", { role: "buyer" })).assistant.id;
  const box = secretBox(Buffer.alloc(32, 1).toString("base64"));
  await rpc(owner, "saveConnection", {
    label: "fixture",
    settings: { execution: "cloud", baseUrl: "https://models.example.com/v1", model: "fixture" },
    secret: box.seal("fixture"),
    assistantIds: [assistantId],
  });
  await db.exec(`INSERT INTO anjia_catalog.batch(key,active) VALUES('b',true);
    INSERT INTO anjia_catalog.project(key,name,city,district,batch_key) VALUES('p','示例','上海','宝山','b');
    INSERT INTO anjia_catalog.item(key,project_key,kind,title,city,district,bedrooms,area_min_sqm,area_max_sqm,price_min_wan,price_max_wan,status,source_key,batch_key,attributes)
    SELECT code,'p','new_home_product',code,'上海',area,n,sz,sz,cost,cost,'reference','s','b',
      jsonb_build_object('station','参考站','metro_distance_m',metres) FROM
    (VALUES ('three','宝山',3,100,500,500),('two','宝山',2,100,500,50),('four','宝山',4,100,500,100),
      ('five','宝山',5,100,500,100),('dearer','宝山',3,100,550,200),('both','宝山',4,100,550,200),
      ('nearby','普陀',3,100,500,50),('unknown','宝山',3,100,500,null),('far','宝山',3,100,500,501),
      ('small','宝山',3,79,500,100),('large','宝山',3,121,500,100)) v(code,area,n,sz,cost,metres);
    INSERT INTO anjia.account(app_id,open_id) VALUES('fixture','seller');
    INSERT INTO anjia.listing(seller_id,city,area,title,rooms,price_wan,publication_consent_at,status)
    SELECT a.id,'上海','宝山',rooms,rooms,price,now(),'published' FROM anjia.account a CROSS JOIN
    (VALUES ('三房',500),('两房',500),('四房',500),('三房',550)) v(rooms,price) WHERE a.app_id='fixture';`);
  let activeCase = true;
  const service = createService({
    rpc: async (user, op, arg, ...rest) => {
      const result = await rpc(user, op, arg, ...rest);
      if (op === "jobContext" && activeCase)
        result.context.state.journeys.cases = [{ id: "existing-case" }];
      return result;
    },
    box,
    complete: async () => assert.fail("form must not call model"),
    runtime: () => import("../.build/function/agent-runtime.mjs"),
  });
  const send = (text) =>
    service.dispatch(owner, { op: "send", input: { assistantId, text, assets: [] } });
  const read = async (state, action = "catalogSearch") =>
    (
      await service.dispatch(owner, {
        op: "businessRead",
        input: {
          assistantId,
          channel: action === "listings" ? "business" : "catalog",
          action,
          input: { city: "上海", searchMessageId: state.lastSearch.messageId },
        },
      })
    ).result;
  const write = (action, input) =>
    service.dispatch(owner, {
      op: "business",
      requestId: randomUUID(),
      input: { assistantId, channel: "business", action, input, label: "确认" },
    });
  const saved = await send(form);
  const d = saved.business.demand;
  assert.ok(d?.id, JSON.stringify(saved.runs));
  assert.deepEqual(d.fields, {
    city: "上海",
    area: "宝山",
    kind: "新房",
    rooms: "三房",
    size: "100平左右",
    budget: "500万左右",
    commute: "地铁500米以内",
  });
  const privateFields = {
    workArea: "静安",
    commuteTime: "45分钟",
    family: "老人需要电梯",
    priority: "环境",
    school: "附近有小学",
    preferences: "不要临街，家人住普陀",
  };
  assert.deepEqual(saved.assistant.buyer_private, { id: d.id, fields: privateFields });
  assert.doesNotMatch(JSON.stringify(saved.lastSearch), /静安|普陀|电梯|小学|临街/);
  const groups = await read(saved);
  assert.deepEqual(
    groups.list.map((x) => x.key),
    ["three"],
  );
  assert.deepEqual(
    groups.pending.map((x) => x.key),
    ["unknown"],
  );
  assert.ok(groups.pending[0].fit.checks.includes("地铁距离"));
  assert.ok(!groups.list[0].fit.checks.includes("地铁距离"));
  assert.ok(groups.list[0].fit.checks.includes("学校"));
  assert.deepEqual(
    groups.similar.map((x) => x.key),
    ["dearer", "four"],
  );
  assert.match(groups.similar[0].fit.reason, /高出50万/);
  assert.match(groups.similar[1].fit.reason, /多1间/);
  assert.equal((await read(saved, "listings")).list.length, 0);
  activeCase = false;
  const capped = await send("不能超过 500 万");
  assert.deepEqual(
    (await read(capped)).similar.map((x) => x.key),
    ["four"],
  );
  const expanded = await send("扩大范围");
  const outside = (await read(expanded)).similar.find((x) => x.key === "nearby");
  assert.match(outside.fit.reason, /普陀.*宝山/);
  assert.ok(!(await read(expanded)).similar.some((x) => x.price_min_wan > 500));
  const reset = await send("只看上海新房");
  assert.equal((await read(reset)).total, 11);
  assert.deepEqual(reset.business.demand.fields, d.fields);
  activeCase = true;
  await write("confirm", {
    demand: d.id,
    revision: d.revision,
    city: "上海",
    audience: "approved_city_brokers",
  });
  const shared = await send(
    form.replace("新房", "不限").replace("500万左右", "最多500万").replace("静安", "浦东"),
  );
  assert.equal(shared.business.demand.fields.budget, "500万左右");
  assert.equal(shared.assistant.buyer_changes.fields.budget, "最多500万");
  assert.equal(shared.assistant.buyer_private.fields.workArea, "浦东");
  assert.match(shared.messages.at(-1).body, /共享的摘要保持不变/);
  const sharedRows = await read(shared, "listings");
  // Missing measured distance cannot be certified by the published card.
  assert.equal(sharedRows.list.length, 0);
  assert.equal(sharedRows.similar.length, 0);
  assert.deepEqual(sharedRows.pending.map((x) => x.rooms).sort(), ["三房", "四房"]);
  assert.ok(sharedRows.pending.every((x) => x.fit.missing.includes("地铁距离")));
  assert.deepEqual(
    (await read(shared)).similar.map((x) => x.key),
    ["four"],
  );
  const handoff = shared.business.demand.handoff.id;
  const summary = (await db.query("SELECT summary FROM anjia.handoff WHERE id=$1", [handoff]))
    .rows[0].summary;
  assert.deepEqual(summary, d.fields);
  await write("withdraw", { demand: d.id, revision: d.revision, handoff });
  const reopened = await rpc(owner, "state", { assistantId });
  assert.equal(reopened.business.demand.fields.budget, "最多500万");
  assert.equal(reopened.assistant.buyer_private.fields.workArea, "浦东");
  assert.doesNotMatch(JSON.stringify(reopened.business.demand.fields), /浦东|临街|电梯/);
  const cleared = await send("找房条件\n城市：上海\n房源类型：二手房\n保存到我的需求并找房");
  assert.deepEqual(cleared.assistant.buyer_private.fields, {});
  assert.ok(!cleared.business.demand.fields.budget);
  assert.equal((await read(cleared)).total, 0);
  assert.equal((await read(cleared, "listings")).list.length, 4);
});
