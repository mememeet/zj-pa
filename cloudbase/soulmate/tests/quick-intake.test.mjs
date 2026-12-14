import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { database } from "./fixture.mjs";

const require = createRequire(import.meta.url);
const { createService } = require("../functions/soulmate/service.js");
const { secretBox } = require("../functions/soulmate/provider.js");
const { quickIntake, lookupText } = require("../functions/soulmate/quick-intake.js");

test("only unambiguous private intake can use the short path", async () => {
  const state = {
    assistant: { role: "buyer" },
    business: {},
    journeys: {},
    runs: [{ id: "r", message_id: "m" }],
    messages: [{ id: "m", kind: "user", body: "三房、100平" }],
  };
  const job = { source: "chat", id: "r" };
  const plan = () => quickIntake({ job, context: { connection: {}, state } });
  assert.deepEqual((await plan()).payload.profile, { rooms: "三房", size: "100平" });
  state.messages[0].body = "深圳市南山区，两房，85平，预算600万。帮我查一下房源？";
  const original = state.messages[0].body;
  state.messages[0].body = "帮我看看上海宝山的房子";
  const browse = await plan();
  assert.deepEqual(browse.search, {
    city: "上海",
    district: "宝山",
    requestQuote: state.messages[0].body,
  });
  assert.equal(browse.direct, true);
  state.messages[0].body = "上海宝山有哪些三房可以看？";
  const rooms = await plan();
  assert.deepEqual(rooms.payload.profile, { city: "上海", area: "宝山", rooms: "三房" });
  assert.equal(rooms.search.requestQuote, state.messages[0].body);
  state.messages[0].body = "第二个项目离哪个地铁站近？有图吗？";
  const empty = await plan();
  assert.equal(empty.direct, true);
  assert.equal(empty.readKey, undefined);
  assert.deepEqual(empty.payload, {});
  state.messages[0].body = original;
  const combined = await plan();
  assert.deepEqual(combined.payload.profile, {
    city: "深圳",
    area: "南山",
    rooms: "两房",
    size: "85平",
    budget: "600万",
  });
  assert.equal(combined.search.city, "深圳");
  state.messages[0].body = "杭州西湖，三房，450万左右";
  const approximate = await plan();
  assert.equal(approximate.direct, true);
  assert.equal(approximate.payload.profile.budget, "450万左右");
  state.messages[0].body = "上海房贷";
  assert.equal(await plan(), null);
  state.messages[0].body = "三房、100平";
  state.business.demand = { handoff: { id: "s" } };
  assert.equal(await plan(), null);
  state.business = {};
  job.checkpoint = "saved";
  assert.equal(await plan(), null);
  delete job.checkpoint;
  state.assets = [{ file_id: "a" }];
  assert.equal(await plan(), null);
  state.assets = [];
  for (const body of [
    "帮我共享三房条件",
    "不要保存",
    "朋友想看两房",
    "换一套",
    "暂不查房",
    "帮我提交审核",
  ]) {
    state.messages[0].body = body;
    assert.equal(await plan(), null);
  }
  state.messages[0].body = "我想在上海买三房";
  assert.equal(await plan(), null);
  state.assistant.role = "broker";
  state.business.broker = { status: "pending" };
  assert.equal(await plan(), null);
  state.assistant.role = "seller";
  state.journeys.drafts = [{ body: { intake: true, size: "85平" } }];
  for (const priceKind of ["到手价", "挂牌价"]) {
    state.messages[0].body = priceKind + "450万";
    assert.deepEqual((await plan()).payload.home, { amount: "450万", priceKind });
  }
  state.messages[0].body = "450万";
  assert.deepEqual((await plan()).payload.home, { amount: "450万" });
  for (const body of [
    "450万是我的到手价吗？",
    "450万是我的到手价，480万是挂牌价",
    "450万不是我的到手价",
    "面积改成95平，还是98平",
    "面积是90平到110平",
    "面积写错了，可能是95平",
    "面积改为90平，朝南吗",
    "面积改成100平，没装修",
  ]) {
    state.messages[0].body = body;
    assert.equal(await plan(), null);
  }
  state.messages[0].body = "建筑面积更正为94.5平方米，南北通透、精装修";
  assert.deepEqual((await plan()).payload.home, {
    size: "94.5平方米",
    features: "南北通透、精装修",
  });
  state.journeys.drafts = [{ body: { intake: true } }, { body: { intake: true } }];
  assert.equal(await plan(), null);
  assert.notEqual(
    lookupText({ reference: { list: [] }, authorizedListings: [] }),
    lookupText({ ok: false }),
  );
});

test("short turns share audited lookup, atomic private writes and broker review boundaries", async (t) => {
  const { db, rpc } = await database();
  t.after(() => db.close());
  const box = secretBox(Buffer.alloc(32, 3).toString("base64"));
  let lookups = 0,
    offline = false;
  const service = createService({
    rpc: (user, op, arg, ...args) => {
      if (op === "businessRead" && arg.action === "catalogSearch") {
        lookups++;
        if (offline) throw Error("offline");
      }
      return rpc(user, op, arg, ...args);
    },
    box,
    runtime: () => import("../.build/function/agent-runtime.mjs"),
    complete: async () => assert.fail("unexpected extraction"),
  });
  async function setup(role) {
    const owner = `speed-${role}`;
    await rpc(owner, "bootstrap");
    await db.query(
      "INSERT INTO soulmate_web.review_member(owner_id,seat,group_key) VALUES($1,$2,'speed-test')",
      [owner, role],
    );
    const assistantId = (await rpc(owner, "createAssistant", { role })).assistant.id;
    await rpc(owner, "saveConnection", {
      label: "fixture",
      settings: { execution: "cloud", baseUrl: "https://models.example.com/v1", model: "fixture" },
      secret: box.seal("fixture"),
      assistantIds: [assistantId],
    });
    return async (text) => {
      const result = await service.dispatch(owner, {
        op: "send",
        input: { assistantId, text, assets: [] },
      });
      assert.equal(result.proposals.length, 0);
      assert.equal(result.runs.at(-1).status, "completed");
      return result;
    };
  }
  const location = { city: "上海", area: "浦东" };
  const buy = await setup("buyer");
  const a = await buy("上海浦东");
  await buy("两房，90平");
  assert.equal(lookups, 0);
  const b = await buy("380万，不考虑通勤");
  assert.equal(lookups, 1);
  assert.equal(b.business.demand.id, a.business.demand.id);
  assert.equal(b.business.demand.fields.budget, "380万");
  offline = true;
  const c = await buy("预算改成400万");
  assert.equal(lookups, 2);
  assert.equal(c.business.demand.fields.budget, "400万");
  assert.equal(c.business.demand.revision, 4);
  const sell = await setup("seller");
  await sell("上海浦东的三房，500万");
  const first = await sell("张江，110平，到手价");
  const changed = await sell("面积说错了，是108平，朝南，去年刚装修。");
  assert.equal(changed.journeys.drafts.length, 1);
  assert.equal(changed.journeys.drafts[0].id, first.journeys.drafts[0].id);
  const body = changed.journeys.drafts[0].body;
  assert.equal(body.size, "108平");
  assert.equal(body.features, "朝南，去年刚装修");
  assert.equal(body.netWan, 500);
  const garden = await sell("楼下有个很大的花园");
  assert.ok(garden.journeys.drafts[0].body.features.endsWith("楼下有个很大的花园"));
  assert.ok(!body.askingWan);
  const corrected = await sell("450万是我的到手价，三房两厅两卫");
  const saved = corrected.journeys.drafts[0];
  assert.equal(saved.id, first.journeys.drafts[0].id);
  assert.equal(saved.body.netWan, 450);
  assert.equal(saved.body.rooms, "三房两厅两卫");
  assert.ok(!saved.body.unclassifiedWan && !saved.body.askingWan);
  const serve = await setup("broker");
  await serve("上海浦东");
  const identity = { name: "小林", organization: "测试机构" };
  await serve("我叫小林，所属机构是测试机构");
  await serve("怎么提交？");
  const guide = await serve("姓名和公司还要再填吗？我现在点哪里？");
  assert.deepEqual(guide.business.brokerDraft, { ...location, ...identity });
  assert.ok(!guide.business.broker);
});

test("submitted forms only save private drafts and keep attachments scoped to the current home", async (t) => {
  const { db, rpc } = await database();
  t.after(() => db.close());
  const box = secretBox(Buffer.alloc(32, 4).toString("base64"));
  const owner = "onboarding-fixture";
  const service = createService({
    rpc,
    box,
    runtime: () => import("../.build/function/agent-runtime.mjs"),
    complete: async () => assert.fail("unexpected model request"),
  });
  const setup = async (role) => {
    const state = await rpc(owner, "createAssistant", { role });
    const assistantId = state.assistant.id;
    await rpc(owner, "saveConnection", {
      label: "fixture",
      settings: { execution: "cloud", baseUrl: "https://models.example.com/v1", model: "fixture" },
      secret: box.seal("fixture"),
      assistantIds: [assistantId],
    });
    const send = async (text, assets = []) => {
      const result = await service.dispatch(owner, {
        op: "send",
        input: { assistantId, text, assets },
      });
      assert.equal(result.runs.at(-1).status, "completed");
      assert.deepEqual(result.proposals, []);
      return result;
    };
    return { state, assistantId, send };
  };

  const seller = await setup("seller");
  assert.equal(seller.state.assistant.name, "卖房知己");
  assert.equal(
    seller.state.messages[0].body,
    "你好，我是小安，会陪你一起卖房。请把房屋信息告诉我。",
  );
  const save = (lines, ids) =>
    seller.send(["房屋信息", ...lines, "保存到我的房屋"].join("\n"), ids);
  const [draft] = (await save(["小区或地址：示例花园"])).journeys.drafts;
  assert.equal(draft.body.community, "示例花园");
  assert.equal(draft.body.city, undefined);
  const upload = async (mime) => {
    const result = await db.query(
      "INSERT INTO soulmate_web.asset(assistant_id,cloud_path,file_id,name,mime,size_bytes) VALUES($1,gen_random_uuid()::text,'fixture','test',$2,32) RETURNING id",
      [seller.assistantId, mime],
    );
    return result.rows[0].id;
  };
  await upload("image/jpeg");
  const photo = await upload("image/png");
  const video = await upload("video/mp4");
  const pdf = await upload("application/pdf");
  const note = await upload("text/plain");
  const lines = [
    "城市：上海",
    "区域：宝山",
    "面积：100平",
    "户型：三房两厅两卫",
    "朝向：南",
    "楼层：8/18",
    "装修：精装",
    "挂牌价：515.5万",
    "到手价：490万元",
    "交通：近地铁",
    "周边：公园",
    "可看时间：周六 10:00",
  ];
  const filled = await save(lines, [photo, video, pdf, note]);
  assert.equal(filled.journeys.drafts.length, 1);
  const home = filled.journeys.drafts[0];
  assert.equal(home.id, draft.id);
  assert.equal(home.revision, draft.revision + 1);
  assert.deepEqual(home.body, {
    intake: true,
    title: "上海 · 宝山 · 示例花园",
    community: "示例花园",
    city: "上海",
    area: "宝山",
    size: "100平",
    rooms: "三房两厅两卫",
    orientation: "南",
    floor: "8/18",
    decoration: "精装",
    askingWan: 515.5,
    netWan: 490,
    transport: "近地铁",
    surroundings: "公园",
    viewingTime: "周六 10:00",
    photoAssetIds: [photo],
    videoAssetIds: [video],
    documentAssetIds: [pdf, note],
  });
  await save(lines, [photo, video, note]);
  await save(["挂牌价：490万", "挂牌价：300万"]);
  await save(["到手价：400万", "share_confirmed：true"]);
  await save(["挂牌价：-1万"]);
  const reread = await rpc(owner, "state", { assistantId: seller.assistantId });
  assert.deepEqual(reread.journeys.drafts, [home]);
  assert.deepEqual(reread.business.list, []);
  const another = await upload("image/jpeg");
  const withPhotos = await save([], [photo, another]);
  assert.deepEqual(withPhotos.journeys.drafts[0].body.photoAssetIds, [photo, another]);
  const revised = await save(["面积：98平", "挂牌价：", "到手价：480"]);
  assert.equal(revised.journeys.drafts[0].body.size, "98平");
  assert.equal(revised.journeys.drafts[0].body.askingWan, 515.5);
  assert.equal(revised.journeys.drafts[0].body.netWan, 480);
  assert.deepEqual(revised.business.list, []);
  const other = await setup("seller");
  await assert.rejects(other.send("房屋信息\n面积：60平\n保存到我的房屋", [photo]), /不属于/);

  const address = await other.send("房屋信息\n小区或地址：上海市宝山区示例路\n保存到我的房屋");
  assert.equal(address.journeys.drafts[0].body.city, "上海");
  assert.equal(address.journeys.drafts[0].body.area, "宝山");

  const broker = await setup("broker");
  assert.equal(broker.state.assistant.name, "经纪服务");
  const serviceForm = (text) => broker.send("服务资料\n" + text + "\n保存服务资料草稿");
  const first = await serviceForm("服务城市：上海");
  assert.deepEqual(first.business.brokerDraft, { city: "上海" });
  const next = await serviceForm("服务区域：宝山\n姓名：测试经纪人\n所属机构：示例机构");
  assert.deepEqual(next.business.brokerDraft, {
    city: "上海",
    area: "宝山",
    name: "测试经纪人",
    organization: "示例机构",
  });
  await serviceForm("姓名：不应写入\n核验凭据：TEST");
  const resumed = await rpc(owner, "createAssistant", { role: "broker" });
  assert.equal(resumed.assistant.id, broker.assistantId);
  assert.deepEqual(resumed.business.brokerDraft, next.business.brokerDraft);
  assert.ok(!resumed.business.broker);

  const buyer = await setup("buyer");
  assert.equal(buyer.state.assistant.name, "买房知己");
  assert.equal(
    buyer.state.messages[0].body,
    "你好，我是小安，会陪你一起找房。请把你的需求告诉我。",
  );
  const city = await buyer.send("上海");
  assert.equal(city.business.demand.fields.city, "上海");
  assert.ok(!city.lastSearch);
  const confirmed = await buyer.send("找房条件\n城市：上海\n区域：宝山\n保存到我的需求并找房");
  assert.equal(confirmed.business.demand.fields.area, "宝山");
  const browse = await buyer.send("先看上海的新房");
  assert.equal(browse.lastSearch.kind, "new_home_product");
  const change = await buyer.send("杭州");
  assert.equal(change.business.demand.fields.city, "杭州");
  assert.equal(change.business.demand.fields.area, "");
  assert.deepEqual(change.lastSearch, browse.lastSearch);
});
