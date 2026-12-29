import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";
import { saveBuyerForm } from "../functions/soulmate/buyer-search.js";
import { sellerForm } from "../functions/soulmate/seller-home.js";

const { outputFiles } = await build({
  stdin: {
    resolveDir: new URL("../../../apps/miniprogram/src/lib/", import.meta.url).pathname,
    contents: `
      export { homeSummary } from "@rakazo/contracts/soulmate-client";
      export { intakeForm, prepareIntake } from "./intake-form";
      export { sellerCard, sellerPreview } from "./seller-home";
      export { Details } from "./details";
      import "../components/detail-sheet/index";
    `,
  },
  define: {
    __SOULMATE_ENV__: '"fixture"',
    __SOULMATE_FUNCTION__: '"fixture"',
    __SOULMATE_HTTP_AUTH__: "false",
  },
  bundle: true,
  platform: "neutral",
  format: "cjs",
  write: false,
});
let component;
const scope = {
  module: { exports: {} },
  Component: (value) => {
    component = value;
  },
  wx: { getStorageSync: () => undefined },
};
vm.runInNewContext(outputFiles[0].text, scope);
const { Details, homeSummary, intakeForm, prepareIntake, sellerCard, sellerPreview } =
  scope.module.exports;
const thread = (role) => ({
  assistant: { id: "test", role, facts: {} },
  journeys: { drafts: [], cases: [] },
  business: {},
  messages: [],
  assets: [],
});
function details(t, kind, call = assert.fail) {
  const view = new Details({ call }, {}, t, () => {});
  view.kind = kind;
  view.render();
  return view;
}
function sheet(view) {
  return {
    ...component.methods,
    _view: view,
    _stack: [],
    _positions: {},
    properties: { assistantId: "test" },
    data: { ...component.data },
    setData(data) {
      Object.assign(this.data, data);
    },
  };
}
const action = (view, label) => [...view.actions.values()].find((a) => a.label === label);
const fact = (view, label) => view.rows.find((r) => r.kind === "fact" && r.label === label)?.value;
const times =
  "工作日晚上须提前两天预约，周末上午十点到十二点，下午两点到五点。".repeat(3) +
  "节假日除外，需逐一确认。";

test("admin prefixes are removed from display only, preserving namesakes, raw address and price", () => {
  const t = thread("seller");
  t.assistant.facts = { city: "旧城市", community: "旧小区" };
  assert.equal(intakeForm(t).fresh, true);
  assert.equal(intakeForm(t).values.community, "");
  assert.equal(sellerCard(t), undefined);
  for (const [city, area, community, expected] of [
    ["", "", "湖畔花园", "湖畔花园"],
    ["上海", "宝山", "宝山花园", "上海 · 宝山 · 宝山花园"],
    ["上海市", "宝山区", "上海花园", "上海市 · 宝山区 · 上海花园"],
    ["上海", "宝山", "上海市宝山区宝山花园", "上海市宝山区宝山花园"],
    ["北京", "朝阳", "朝阳区朝阳花园", "北京 · 朝阳区朝阳花园"],
    ["长春", "朝阳区", "吉林省长春市朝阳区朝阳路", "吉林省长春市朝阳区朝阳路"],
    ["上海", "浦东", "上海市 浦东新区 湖畔花园", "上海市 浦东新区 湖畔花园"],
  ]) {
    const body = Object.freeze({ intake: true, city, area, community, askingWan: 300 });
    const home = { id: "draft", revision: 1, body };
    t.journeys.drafts = [home];
    assert.equal(homeSummary(home).title, expected);
    assert.equal(sellerCard(t).title, expected);
    assert.equal(details(t, "seller").rows.find((r) => r.kind === "heading").label, expected);
    assert.equal(intakeForm(t).values.community, community);
    assert.equal(homeSummary(home).publicFields.price, 300);
  }
});

test("seller time survives native form, parsing, private readback and editing without leaking to review", async () => {
  const t = thread("seller");
  const address = "上海市宝山区示例路花园";
  const intake = intakeForm(t, { community: address, viewingTime: times });
  assert.ok(intake.optional.some((f) => f.key === "viewingTime" && f.wide));
  assert.ok(!intake.basic.some((f) => f.key === "viewingTime"));
  assert.ok(times.length > 80);
  const { text, error } = prepareIntake("seller", intake.values, 0);
  assert.equal(error, "");
  assert.ok(text.includes(times));
  assert.equal(prepareIntake("seller", { viewingTime: "长".repeat(401) }, 0).text, "");
  assert.equal(prepareIntake("seller", { viewingTime: "2027-01-01 09:00-12:00" }, 0).error, "");
  const { data } = sellerForm(t, { kind: "user", body: text }).sellerHome;
  t.journeys.drafts = [{ id: "draft", revision: 3, body: data }];
  assert.equal(sellerCard(t).title, address);
  assert.equal(intakeForm(t).values.viewingTime, times);
  const writes = [];
  const view = details(t, "seller", async (op, input) => {
    writes.push({ op, ...input });
    return { state: t, result: {} };
  });
  assert.equal(fact(view, "可看时间 · 仅自己可见"), times);
  const edit = action(view, "修改可看时间");
  const form = sheet(view);
  form.showForm(edit);
  assert.equal(form.data.fields[0].type, "textarea");
  assert.equal(form.data.values.viewingTime, times);
  const publish = action(view, "准备挂牌");
  const values = Object.fromEntries(publish.fields.map((f) => [f.key, f.value]));
  assert.ok(!sellerPreview(publish, values).includes(times));
  assert.ok(!JSON.stringify(values).includes(times));
  const updated = times + "当日不接受临时到访。";
  await edit.run({ viewingTime: updated });
  assert.equal(writes[0].action, "draftSave");
  assert.deepEqual(structuredClone(writes[0].input), {
    draft: "draft",
    revision: 3,
    data: { viewingTime: updated },
  });
  await assert.rejects(edit.run({ viewingTime: "微信号:example_test" }), /联系方式/);
  assert.equal(writes.length, 1);
  t.journeys.drafts[0].listing_id = listing.id;
  t.business.list = [listing];
  view.render();
  assert.equal(fact(view, "可看时间 · 仅自己可见"), times);
  assert.equal(action(view, "修改可看时间"), undefined);
  t.assistant.role = "buyer";
  assert.equal(sellerCard(t), undefined);
});

test("clearing a consult time preserves private viewing notes and unrelated profile fields", async () => {
  const t = thread("seller");
  const body = {
    intake: true,
    community: "示例花园",
    viewingTime: "每次只接待一组",
    profile: listing.profile,
  };
  t.journeys.drafts = [{ id: "draft", revision: 4, body }];
  let patch;
  const view = details(t, "seller", async (_, input) => {
    patch = input.input.data;
    return { state: t, result: {} };
  });
  const edit = action(view, "完善房屋细节");
  const field = edit.fields.find((f) => f.key === "showingTime");
  assert.equal(field.value, times);
  assert.equal(field.type, "textarea");
  assert.ok(action(view, "准备挂牌").consent.includes(times));
  await edit.run({ showingTime: "" });
  assert.equal(patch.profile.transaction.transactionTermsAndShowing.showingAvailability, undefined);
  assert.equal(patch.viewingTime, undefined);
  assert.equal(patch.profile.community.surroundingsAndLocation.transitMetro[0].distanceMeters, 375);
  assert.equal(body.profile.transaction.transactionTermsAndShowing.showingAvailability, times);
});

test("long viewing conditions can wrap without fixed height or a collapsed fact on narrow screens", async () => {
  const read = (name) =>
    readFile(new URL(`../../../apps/miniprogram/src/${name}`, import.meta.url), "utf8");
  const inline = await read("pages/chat/index.wxml");
  assert.match(
    inline,
    /<textarea [^>]*viewingTime[^>]*auto-height[^>]*maxlength="400"[^>]*bindinput="fillIntake"/,
  );
  assert.match(inline, /intake\.fresh\?'也可手动填写':'核对\/编辑'/);
  const template = await read("components/detail-sheet/index.wxml");
  assert.match(template, /<textarea [^>]*auto-height/);
  assert.match(template, /item.key==='viewingTime'\?400:/);
  const style = await read("components/detail-sheet/index.wxss");
  assert.match(style, /\.sm-fact \.value[^{]*\{[^}]*white-space:pre-wrap/);
  assert.match(style, /\.form \.sm-textarea\{[^}]*max-width:100%/);
});

test("only confirmed private buyer fields return in the owning demand and never enter consultation, filters or export", async () => {
  const t = thread("buyer");
  t.assistant.facts = { family: "推测", workArea: "旧片区" };
  assert.equal(intakeForm(t).values.family, "");
  const values = {
    city: "上海",
    area: "宝山",
    commute: "地铁500米内",
    workArea: "静安",
    family: "无障碍",
    preferences: "南北通透",
  };
  const { text } = prepareIntake("buyer", values, 0);
  t.messages = [{ kind: "user", id: "message", body: text }];
  t.runs = [{ id: "run", message_id: "message" }];
  const { profilePatch, buyerPrivate } = saveBuyerForm({}, t, "run");
  assert.deepEqual(profilePatch, { city: values.city, area: values.area, commute: values.commute });
  assert.deepEqual(buyerPrivate, {
    workArea: values.workArea,
    family: values.family,
    preferences: values.preferences,
  });
  t.business.demand = { id: "demand", revision: 5, fields: profilePatch };
  t.assistant.buyer_private = { id: "other", fields: buyerPrivate };
  assert.equal(intakeForm(t).values.workArea, "");
  t.assistant.buyer_private.id = "demand";
  assert.equal(intakeForm(t).values.workArea, values.workArea);
  const view = details(t, "demand");
  assert.equal(fact(view, "家庭居住需要"), values.family);
  assert.doesNotMatch(action(view, "开启共享并接收推荐").consent, /静安|无障碍|南北通透/);
  const preview = view.rows.find((row) => row.key === "broker-share-inline");
  assert.match(preview.body, /地铁500米内/);
  assert.doesNotMatch(preview.body, /静安|无障碍|南北通透/);
  assert.ok(!action(view, "编辑条件").fields.some((f) => f.key === "preferences"));
  const form = sheet(view);
  form.share();
  assert.doesNotMatch(form.data.shareText, /静安|无障碍|南北通透/);
  assert.match(form.data.shareText, /地铁500米内/);
  view.kind = "selected";
  view.published = listing;
  view.render();
  const contact = action(view, "联系卖家");
  assert.match(view.rows.find((r) => r.key === "fee-preview").body, /挂牌价 380 万元.*3800.00/);
  assert.doesNotMatch(contact.consent, /静安|无障碍|南北通透/);
  await assert.rejects(contact.run({ question: "微信号 example_test" }), /联系方式/);
  assert.equal(
    prepareIntake("buyer", { ...values, commute: "请电 １００ ００００ ００００" }, 0).text,
    "",
  );
  profilePatch.preferences = "旧版私人条件";
  view.render();
  assert.equal(action(view, "联系卖家"), undefined);
  view.kind = "demand";
  view.render();
  form.share();
  assert.doesNotMatch(form.data.shareText, /旧版私人条件/);
  assert.equal(action(view, "共享找房需求"), undefined);
});

const listing = {
  id: "listing",
  revision: 4,
  title: "示例花园",
  city: "上海",
  area: "宝山",
  rooms: "三房",
  price_wan: 380,
  profile: {
    transaction: { transactionTermsAndShowing: { showingAvailability: times } },
    community: {
      surroundingsAndLocation: { transitMetro: [{ name: "甲站", distanceMeters: 375 }] },
    },
  },
};

test("temporary filters are read-only and a reference station alone supplies no distance", async () => {
  const t = thread("buyer");
  const fields = { city: "上海", area: "宝山" };
  t.business.demand = { id: "demand", revision: 5, fields };
  const reads = [];
  const view = details(t, "properties", async (op, request) => {
    assert.equal(op, "businessRead");
    reads.push(request.input);
    return { result: { list: [] } };
  });
  const form = sheet(view);
  form.data.filter = { city: "上海", district: "宝山", query: "", searchMessageId: "round" };
  form.filterInput({ currentTarget: { dataset: { key: "district" } }, detail: { value: "闵行" } });
  assert.equal(reads.length, 0);
  await form.filterSubmit();
  assert.equal(reads.length, 2);
  assert.ok(
    reads.every(
      (v) => v.district === "闵行" && v.searchMessageId === "round" && v.overrideLocation === "1",
    ),
  );
  assert.equal(intakeForm(t).values.area, "宝山");
  view.kind = "listing";
  for (const [attributes, result] of [
    [{}, "距离待核实"],
    [{ station: "甲站" }, "甲站 · 距离待核实"],
    [{ station: "乙站", metro_distance_m: "480" }, "乙站 · 480 米"],
    [{ metro_distance_m: -20 }, "距离待核实"],
  ]) {
    view.detail = { key: "catalog", title: "示例花园", attributes };
    view.render();
    assert.equal(fact(view, "地铁参考"), result);
    assert.match(fact(view, "可看时间"), /待核实/);
  }
});

test("buyers see broker attribution on the card and at the top of the listing until revoked", () => {
  const view = details(thread("buyer"), "properties");
  for (const posted of [undefined, true, false]) {
    const home = { ...listing, brokerPosted: posted };
    view.listings = [home];
    view.published = home;
    for (const kind of ["properties", "listing", "selected"]) {
      view.kind = kind;
      view.render();
      const first =
        kind === "properties" ? view.rows.find((r) => r.kind === "property") : view.rows[0];
      assert.equal(JSON.stringify(first).includes("经纪人代发"), posted === true, kind);
      assert.equal(JSON.stringify(view.rows).split("经纪人代发").length, posted ? 2 : 1);
    }
  }
});

test("a consult-only time requires a current, open buyer case and is not a booking", () => {
  const t = thread("buyer");
  t.business.demand = { id: "d", revision: 5, fields: { city: "上海" } };
  const view = details(t, "listing");
  view.published = listing;
  const current = {
    id: "case",
    status: "connected",
    side: "buyer",
    data: { conversation_open: true },
    listing_id: listing.id,
    listing_revision: 4,
    demand_id: "d",
    demand_revision: 5,
  };
  for (const kind of ["listing", "selected"]) {
    view.kind = kind;
    for (const patch of [
      null,
      { data: {} },
      { status: "closed" },
      { listing_id: "other" },
      { demand_revision: 4 },
      { listing_revision: 3 },
      { side: "broker" },
      { data: { conversation_open: true, conditions_changed: true } },
    ]) {
      t.journeys.cases = patch ? [{ ...current, ...patch }] : [];
      view.render();
      assert.ok(!JSON.stringify(view.rows).includes(times));
      assert.match(fact(view, "可看时间"), /需卖家授权/);
    }
    t.journeys.cases = [current];
    view.render();
    assert.equal(fact(view, "地铁参考"), "甲站 · 375 米");
    assert.ok(fact(view, "可看时间").includes(times));
    assert.match(fact(view, "可看时间"), /仍需双方确认/);
    view.published = {
      ...listing,
      field_meta: {
        "transaction.transactionTermsAndShowing.showingAvailability": {
          status: "known",
          visibility: "private",
        },
        "community.surroundingsAndLocation.transitMetro": {
          status: "known",
          visibility: "private",
        },
      },
    };
    view.render();
    assert.ok(!JSON.stringify(view.rows).includes(times));
    assert.doesNotMatch(fact(view, "地铁参考"), /375/);
    view.published = listing;
  }
});
