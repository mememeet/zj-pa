import assert from "node:assert/strict";
import { test } from "node:test";
import { criteria, parseTurn } from "../functions/soulmate/buyer-search.js";
import { secretBox } from "../functions/soulmate/provider.js";
import { createService } from "../functions/soulmate/service.js";
import { database } from "./fixture.mjs";

const first =
  "找房条件\n区域：宝山附近，外环内\n城市：上海\n面积：100平米左右\n户型：两房或三房两厅\n预算：五百万到六百万\n通勤：地铁站五百米以内\n其他偏好：要有学区";
test("buyer search edits, opt-outs, navigation and scoped questions remain distinct", () => {
  const parse = (body, lastSearch, previous = "") =>
    parseTurn(
      {
        assistant: { role: "buyer" },
        runs: [{ id: "r", message_id: "m" }],
        lastSearch,
        messages: [
          { kind: "assistant", body: previous },
          { id: "m", kind: "user", body },
        ],
      },
      "r",
    );
  const original = parse(first).search;
  assert.deepEqual(criteria(original.fields), {
    district: "宝山",
    target_area_sqm: 100,
    room_options: [2, 3],
    min_price_wan: 500,
    max_price_wan: 600,
  });
  assert.equal(parse("1", original, "1. 甲园\n2. 乙园"), null);
  assert.equal(parse("这几套到浦东地铁站怎么样", original), null);
  assert.equal(parse("先不要查", original), null);
  assert.equal(parse("上海新房有哪些购买流程", original), null);
  const oldOptions =
    "1. 扩大到邻近区域（如普陀、虹口部分板块）；\n2. 预算或面积再做调整；\n3. 地铁距离放宽到1公里内。";
  assert.deepEqual(parse("1", original, oldOptions).search.districts, ["宝山", "普陀", "虹口"]);
  assert.equal(parse("2", original, oldOptions).search.fields.budget, "600万以内");
  assert.equal(parse("3", original, oldOptions).search.fields.commute, "地铁距离放宽到1公里内");
  assert.equal(parse("预算不限", original).search.fields.budget, undefined);
  assert.equal(parse("取消预算限制", original).search.fields.budget, undefined);
  assert.equal(parse("取消外环内的限制", original).search.fields.scope, undefined);
  assert.deepEqual(parse("范围扩大到普陀", original).search.districts, ["宝山", "普陀"]);
  assert.deepEqual(parse("也看看虹口", parse("范围扩大到普陀", original).search).search.districts, [
    "宝山",
    "普陀",
    "虹口",
  ]);
  assert.equal(parse("改成两房", original).search.fields.rooms, "两房");
  assert.equal(parse("550-650万", original).search.fields.budget, "550-650万");
  assert.equal(parse("普陀区", original).search.fields.area, "普陀");
  assert.equal(parse("上海", original).search.fields.area, undefined);
  assert.equal(parse("上海宝山的新房和二手房", original).search.kind, "");
  assert.deepEqual(parse("其他条件不变，看看宝山和虹口", original).search.districts, [
    "宝山",
    "虹口",
  ]);
  assert.equal(parse("不考虑地铁了", original).search.fields.commute, undefined);
  assert.equal(
    parse("其他条件不变，看看浦东", original).search.fields.budget,
    original.fields.budget,
  );
  assert.equal(parse("如果预算700万能买到什么", original).profile.temporary, true);
  assert.deepEqual(parse("重新找，之前的条件都不要了", original).search.fields, { city: "上海" });
  assert.equal(parse("以后预算改成700万", original).profile.budget, "700万");
  assert.equal(parse("上海顾村的新房", original).search.fields.area, "顾村");
});
test("real database search changes after empty turns, numbered choices, paging and reopening", async (t) => {
  const { db, rpc } = await database();
  t.after(() => db.close());
  const owner = "search-fixture";
  await rpc(owner, "bootstrap");
  const assistantId = (await rpc(owner, "createAssistant", { role: "buyer" })).assistant.id;
  const box = secretBox(Buffer.alloc(32, 2).toString("base64"));
  await rpc(owner, "saveConnection", {
    label: "fixture",
    settings: { execution: "cloud", baseUrl: "https://models.example.com/v1", model: "fixture" },
    secret: box.seal("fixture"),
    assistantIds: [assistantId],
  });
  let failNext = false;
  const reads = [];
  const service = createService({
    rpc: (user, op, arg, ...rest) => {
      if (op === "businessRead" && arg.action === "catalogSearch") {
        reads.push(arg.input);
        if (failNext) {
          failNext = false;
          throw new Error("connection unavailable");
        }
      }
      return rpc(user, op, arg, ...rest);
    },
    box,
    complete: async () => assert.fail("unexpected extraction"),
    runtime: () => import("../.build/function/agent-runtime.mjs"),
  });
  const send = async (text) => {
    const before = reads.length;
    const state = await service.dispatch(owner, {
      op: "send",
      input: { assistantId, text, assets: [] },
    });
    assert.equal(reads.length, before + 1, text + " " + state.messages.at(-1)?.body);
    assert.equal(
      state.lastSearch?.messageId,
      state.messages.findLast((m) => m.kind === "user").id,
      text,
    );
    return state;
  };
  const saved = (await send(first)).business.demand;
  assert.equal(saved.fields.budget, "五百万到六百万");
  assert.equal(reads.at(-1).district, "宝山");
  await send("扩大范围");
  assert.deepEqual(reads.at(-1).districts, ["宝山", "普陀", "虹口"]);
  const citywide = await send("1");
  assert.match(citywide.messages.at(-1).body, /2[.] 预算不限/);
  assert.equal(reads.at(-1).districts, undefined);
  await send("2");
  assert.equal(reads.at(-1).target_area_sqm, 100);
  assert.equal(reads.at(-1).max_price_wan, undefined);
  assert.equal(reads.at(-1).min_price_wan, undefined);
  await db.exec(`INSERT INTO anjia_catalog.batch(key,active) VALUES('b',true);
 INSERT INTO anjia_catalog.project(key,name,city,district,batch_key) VALUES('p','示例','上海','宝山','b');
 INSERT INTO anjia_catalog.item(key,project_key,kind,title,city,district,bedrooms,area_min_sqm,area_max_sqm,price_min_wan,price_max_wan,status,source_key,batch_key)
 SELECT code,'p',kind,code,'上海',area,n,100,100,cost,cost,'reference','s','b' FROM
 (VALUES ('a','宝山',2,580,'new_home_product'),('b','宝山',3,560,'new_home_product'),('c','宝山',4,700,'new_home_product'),('d','浦东',3,500,'new_home_product'),('e','宝山',3,550,'resale_listing'),('f','虹口',3,570,'new_home_product'),('g','宝山',3,400,'new_home_product')) v(code,area,n,cost,kind);
 UPDATE anjia_catalog.item SET attributes='{"metro_distance_m":450}';
 INSERT INTO anjia.account(app_id,open_id) VALUES('fixture','seller');
 INSERT INTO anjia.listing(seller_id,city,area,title,rooms,price_wan,publication_consent_at,status)
 SELECT a.id,'上海','宝山',rooms,rooms,560,now(),'published' FROM anjia.account a CROSS JOIN
 (VALUES ('三房'),('两房'),('四房')) v(rooms) WHERE a.app_id='fixture';`);
  const grouped = async (state, action = "catalogSearch", offset = 0, override = {}) =>
    (
      await service.dispatch(owner, {
        op: "businessRead",
        input: {
          assistantId,
          action,
          channel: action === "listings" ? "business" : "catalog",
          input: {
            searchMessageId: state.lastSearch.messageId,
            city: "上海",
            demand: saved.id,
            limit: 30,
            offset,
            ...override,
          },
        },
      })
    ).result;
  const rows = async (...args) => (await grouped(...args)).list;
  const wide = await send("其他条件不变，看看宝山、普陀和虹口，预算500-600万");
  assert.deepEqual((await rows(wide)).map((r) => r.key).sort(), ["a", "b", "e", "f"]);
  assert.deepEqual((await grouped(wide, "listings")).pending.map((r) => r.rooms).sort(), [
    "三房",
    "两房",
  ]);
  const smaller = await send("上海宝山区的新房，100平左右，500-600万");
  assert.equal(reads.at(-1).bedrooms, undefined);
  assert.deepEqual((await rows(smaller)).map((r) => r.key).sort(), ["a", "b"]);
  assert.equal((await rows(smaller, "listings")).length, 0);
  await assert.rejects(rows(wide), /搜索条件已更新/);
  const district = await send("上海宝山的新房");
  assert.equal((await rows(district)).length, 4);
  const city = await send("上海的新房");
  assert.equal(reads.at(-1).district, "");
  assert.equal((await rows(city)).length, 6);
  assert.equal((await rows(city, "catalogSearch", 3)).length, 3);
  const all = await send("上海宝山有哪些房子？");
  assert.equal((await rows(all)).length, 5);
  assert.equal((await rows(all, "listings")).length, 3);
  assert.equal(
    (await rpc(owner, "state", { assistantId })).business.demand.revision,
    saved.revision,
  );
  await db.exec("UPDATE anjia_catalog.item SET price_max_wan=NULL WHERE key='g'");
  const possible = await send("上海宝山的新房，500-600万，100平左右");
  assert.deepEqual((await rows(possible)).map((r) => r.key).sort(), ["a", "b"]);
  assert.deepEqual(
    possible.propertyCards.items.filter((r) => r.pending).map((r) => r.key),
    ["g"],
  );
  assert.equal(possible.propertyCards.items[2].fit.tier, "pending");
  await db.exec(`INSERT INTO anjia_catalog.item(key,project_key,kind,title,city,district,bedrooms,area_min_sqm,area_max_sqm,price_min_wan,price_max_wan,status,source_key,batch_key)
    SELECT code,'p','new_home_product',code,'上海','宝山',n,sz,sz,cost,cost,'reference','s','b' FROM
    (VALUES ('close',3,100,612),('small',3,86,530),('both',3,85,615),('unrelated',3,60,540),('sold',3,100,540),('gone',3,100,590),('layouts',null,100,520)) v(code,n,sz,cost);
    UPDATE anjia_catalog.item SET attributes='{"metro_distance_m":450}';
    UPDATE anjia_catalog.item SET status='withdrawn' WHERE key='gone';
    INSERT INTO soulmate_web.project_guide(name,item_key,aliases,facts,citation,units) VALUES
     ('示例甲','sold','{}','{"供应":"售完"}','fixture','[]'),
     ('示例乙','layouts','{}','{}','fixture','[{"rooms":2,"min":100,"max":100},{"rooms":3,"min":118,"max":120}]');`);
  const layers = await send(
    "上海宝山的新房，三房，500-600万，100平左右，地铁站五百米以内，要有学区",
  );
  const groups = await grouped(layers);
  assert.deepEqual(
    groups.list.map((x) => x.key),
    ["b"],
  );
  assert.deepEqual(
    groups.pending.map((x) => x.key),
    ["g"],
  );
  assert.deepEqual(
    groups.similar.map((x) => x.key),
    ["small", "layouts"],
  );
  assert.deepEqual(
    groups.similar.map((x) => x.fit.reason),
    ["比目标小14㎡", "比目标大18㎡"],
  );
  assert.deepEqual(layers.propertyCards.items[0].fit.basis, [
    "3房面积接近目标",
    "起价在预算内",
    "地铁距离450米",
  ]);
  assert.deepEqual(groups.list[0].fit.basis, layers.propertyCards.items[0].fit.basis);
  assert.deepEqual(groups.similar[0].fit.basis, ["有3房", "起价在预算内", "地铁距离450米"]);
  assert.deepEqual(groups.list[0].fit.checks, ["学区"]);
  assert.deepEqual(
    layers.propertyCards.items.map((x) => [x.key, x.fit.tier]),
    [
      ["b", "match"],
      ["g", "pending"],
      ["small", "similar"],
    ],
  );
  assert.doesNotMatch(layers.messages.at(-1).body, /起价超预算12万/);
  assert.deepEqual((await grouped(layers, "catalogSearch", 1)).similar, []);
  assert.equal((await grouped(layers, "listings")).similar.length, 0);
  const edited = await grouped(layers, "catalogSearch", 0, {
    district: "浦东",
    overrideLocation: "1",
  });
  assert.deepEqual(
    edited.list.map((x) => x.key),
    ["d"],
  );
  assert.equal((await grouped(layers)).list[0].key, "b");
  const justSimilar = await send("只看相近的房源");
  assert.deepEqual(
    justSimilar.propertyCards.items.map((x) => x.key),
    ["small", "layouts"],
  );
  assert.equal((await grouped(justSimilar)).total, 0);
  assert.equal((await send("查看全部结果")).propertyCards.items[0].key, "b");
  assert.equal((await grouped(await send("只看完全匹配"))).similar.length, 0);
  assert.equal((await grouped(await send("不用那么严格"))).similar.length, 2);
  const capped = await send("上海宝山的新房，三房，最多600万，100平左右");
  assert.ok(!(await grouped(capped)).similar.some((x) => x.key === "close"));
  const strict = await send("上海宝山的新房，必须三房，500-600万，100平左右");
  assert.deepEqual(
    (await grouped(strict)).similar.map((x) => x.fit.rooms),
    [3, 3],
  );
  const alternatives = await send("上海宝山的新房，三房，500-540万，100平左右");
  const alt = await grouped(alternatives);
  assert.equal(alt.total, 0);
  assert.ok(!alt.similar.some((x) => x.key === "b"));
  assert.doesNotMatch(alternatives.messages.at(-1).body, /没有匹配的房源/);
  const listings = await grouped(await send("上海宝山的二手房，三房，500-550万"), "listings");
  assert.equal(listings.list.length, 0);
  assert.deepEqual(
    listings.similar.map((x) => x.fit.reason),
    [],
  );
  await send("上海宝山的二手房，三房，500-560万");
  const reopened = await rpc(owner, "state", { assistantId });
  assert.equal(reopened.business.demand.revision, saved.revision);
  assert.equal(reopened.lastSearch.hasPublished, true);
  failNext = true;
  const failed = await send("上海浦东的新房");
  assert.match(failed.messages.at(-1).body, /失败/);
  const retry = await send("再查一下");
  assert.deepEqual(
    (await rows(retry)).map((r) => r.key),
    ["d"],
  );
  assert.equal((await send("以后预算改成700万")).business.demand.fields.budget, "700万");
});
