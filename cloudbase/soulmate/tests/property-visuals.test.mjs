import assert from "node:assert/strict";
import { test } from "node:test";
import visuals from "../functions/soulmate/property-visuals.js";
import { quickIntake } from "../functions/soulmate/quick-intake.js";

const items = [
  { ord: 1, key: "one", title: "甲园 · 高层" },
  { ord: 2, key: "two", title: "乙园 · 洋房", focus_id: "recent" },
];
test("resolve a single explicit selection or latest focus, leave comparative and transactional questions to the agent", () => {
  assert.equal(visuals.pickProperty("第一个项目的户型图", items), "one");
  assert.equal(visuals.pickProperty("第2个项目的厨房有照片吗？", items), "two");
  assert.equal(visuals.pickProperty("它的地图呢？", items), "two");
  assert.equal(visuals.pickProperty("甲园的楼栋分布图", items), "one");
  for (const text of [
    "第一个和第二个项目的地图",
    "第一个项目能预约带看吗？",
    "不要看第一个项目",
    "第三个项目的厨房",
    "第二个项目离哪个地铁站近？",
  ])
    assert.equal(visuals.pickProperty(text, items), undefined);
});
test("do not substitute a showroom, other room or rendering for requested kitchen footage", () => {
  const media = [
    { kind: "showroom", caption: "厨房参考" },
    { kind: "actual", caption: "客厅实拍" },
    { kind: "rendering", caption: "外观" },
  ];
  assert.equal(visuals.selectPictures(media, visuals.viewFor("厨房有照片吗？")).length, 1);
  for (const text of ["厨房有实拍吗？", "实拍视频", "厨房视频", "周边地图", "三房户型图"])
    assert.deepEqual(visuals.selectPictures(media, visuals.viewFor(text)), []);
});
test("broker onboarding questions explain the form without updating or submitting a profile", async () => {
  const state = {
    assistant: { role: "broker" },
    business: { brokerDraft: { city: "示例市" } },
    journeys: { drafts: [] },
    runs: [{ id: "job", message_id: "msg" }],
    messages: [{ id: "msg", kind: "user", body: "入驻要准备哪些资料，怎么提交审核？" }],
  };
  const result = await quickIntake({
    job: { id: "job", source: "chat" },
    context: { connection: true, state },
  });
  assert.deepEqual(result.payload, {});
  assert.equal(result.answer.summaryTopic, "service");
  assert.equal(result.direct, true);
});

import { catalogSigner } from "../functions/soulmate/catalog-photos.js";

test("partial temporary URL batches retry missing files only and expire cached links", async () => {
  const calls = [];
  let now = 0;
  const sign = catalogSigner(
    async (ids) => {
      calls.push(ids);
      return {
        fileList: ids.slice(0, 1).map((fileID) => ({
          fileID,
          tempFileURL: "https://example.invalid/" + fileID,
        })),
      };
    },
    () => now,
  );
  const photos = [{ file_id: "a" }, { file_id: "b" }, { cover_file_id: "a" }];
  await sign(photos);
  assert.deepEqual(calls, [["a", "b"], ["b"]]);
  assert.deepEqual(photos, [
    { url: "https://example.invalid/a" },
    { url: "https://example.invalid/b" },
    { cover_url: "https://example.invalid/a" },
  ]);
  await sign([{ file_id: "b" }]);
  assert.equal(calls.length, 2);
  now = 46000;
  await sign([{ file_id: "a" }]);
  assert.deepEqual(calls[2], ["a"]);
});

import { guideAnswer, resolveGuide } from "../functions/soulmate/project-guide.js";

const guides = [
  {
    name: "甲园",
    aliases: ["甲园"],
    item_key: "one",
    citation: "早期规划",
    facts: {
      车位: "住宅 30 个",
      交付: "待核对合同",
      厨房: "左侧",
      户型: "三房",
    },
    units: [],
  },
  {
    name: "乙园",
    aliases: ["乙园"],
    item_key: "two",
    citation: "示例图册",
    facts: { 车位: "住宅 50 个", 户型: "三、四房" },
    units: [
      { code: "A", min: 95, max: 98, rooms: 3, halls: 2, baths: 1 },
      { code: "B", min: 125, max: 125, rooms: 4, halls: 2, baths: 2 },
    ],
  },
];
test("resolve a unique named, numbered or contextual guide and never switch an ambiguous reference", () => {
  const state = {
    messages: [{ kind: "assistant", body: "乙园，资料待核" }],
    propertyCards: { items },
  };
  assert.equal(resolveGuide("甲园车位多少", state, guides), guides[0]);
  assert.equal(resolveGuide("第二个项目车位多少", state, guides), guides[1]);
  assert.equal(resolveGuide("第一个项目乙园的车位", state, guides), undefined);
  assert.equal(resolveGuide("甲园和乙园的车位", state, guides), undefined);
  assert.equal(resolveGuide("交房呢？", state, guides), guides[1]);
  assert.equal(resolveGuide("第三个的车位呢？", state, guides), undefined);
  assert.equal(resolveGuide("甲园车位多少", state, []), undefined);
});
test("a historical answer is scoped to a topic and cannot stand in for a transaction or another unit", () => {
  assert.equal(guideAnswer("甲园厨房在哪里", guides[0]).view, "plan_rooms");
  assert.equal(guideAnswer("甲园什么时候交房", guides[0]).view, "facts");
  assert.equal(
    guideAnswer("乙园三房有哪些户型", guides[1]).reply,
    "乙园\nA 95–98㎡ 3房2厅1卫。\n资料来自示例图册。",
  );
  for (const text of [
    "甲园帮我预约看车位",
    "甲园车位售价多少",
    "甲园在售户型",
    "甲园三房预算500万",
    "甲园车位和乙园对比",
  ])
    assert.equal(guideAnswer(text, guides[0]), undefined);
});
test("use a full photo only for zoom and gracefully replace an unavailable preview", async () => {
  const sign = catalogSigner(async (files) => ({
    fileList: files.map((fileID) => ({
      fileID,
      tempFileURL: "https://example.invalid/" + fileID,
    })),
  }));
  const photos = [{ file_id: "full", preview_file_id: "small" }, { file_id: "full" }];
  await sign(photos);
  assert.deepEqual(photos, [
    {
      url: "https://example.invalid/small",
      original: "https://example.invalid/full",
    },
    { url: "https://example.invalid/full" },
  ]);
});
test("guide answers for other roles cannot read buyer inventory or mutate profiles", async () => {
  for (const role of ["seller", "buyer", "broker"]) {
    const state = {
      assistant: { role },
      business: {},
      journeys: { drafts: [] },
      runs: [{ id: "job", message_id: "msg" }],
      messages: [{ id: "msg", kind: "user", body: "甲园车位多少？" }],
    };
    const plan = await quickIntake({
      job: { id: "job", source: "chat" },
      context: { state, guides, connection: true },
    });
    assert.deepEqual(plan.payload, {});
    assert.equal(plan.readKey, role === "buyer" ? "one" : undefined);
    assert.equal(plan.guideView, "facts");
  }
});

test("around a target area is a soft preference, not a hard min or a request for extraction", async () => {
  const state = {
    assistant: { role: "buyer", facts: {} },
    business: { demand: { fields: { city: "示例市", area: "示例区" } } },
    journeys: { drafts: [] },
    runs: [{ id: "job", message_id: "msg" }],
    messages: [
      {
        id: "msg",
        kind: "user",
        body: "预算450万，三房，100平左右，不考虑通勤",
      },
    ],
  };
  const plan = await quickIntake(
    {
      job: { id: "job", source: "chat" },
      context: { state, connection: true },
    },
    () => assert.fail("unexpected extraction"),
  );
  assert.equal(plan.payload.profile.size, "100平左右");
  assert.equal(plan.payload.profile.rooms, "三房");
  assert.equal(plan.search.city, "示例市");
});

test("an explicit compound question keeps both facts and any availability conflict", () => {
  const g = {
    ...guides[0],
    facts: { 容积率: "2", 户型: "三房", 供应: "仅供历史参考" },
  };
  const answer = guideAnswer("甲园的容积率和户型呢？", g);
  assert.equal(answer.reply, "甲园\n容积率为2。三房。仅供历史参考。\n资料来自早期规划。");
});

import { catalogLinks } from "../functions/soulmate/catalog-photos.js";

test("private storage reorder and omissions cannot substitute another project's image", async () => {
  const prefix = "cloud://example/property-catalog/";
  const paths = ["previews/" + "a".repeat(64) + ".webp", "b".repeat(64) + ".jpg"];
  const files = [...paths.map((x) => prefix + x), "cloud://example/other-bucket/x.jpg"];
  const data = await catalogLinks(files, async (input) => {
    assert.deepEqual(input, paths);
    return {
      data: [
        {
          path: "property-catalog/" + paths[1],
          fullSignedURL: "https://example.invalid/v1/storages/v1/storages/photo",
        },
        { path: "private", fullSignedURL: "https://example.invalid/private" },
        { path: paths[0], error: "unavailable" },
      ],
    };
  });
  assert.deepEqual(data.fileList, [
    {
      fileID: files[1],
      tempFileURL: "https://example.invalid/v1/storages/photo",
    },
  ]);
});
test("a specific floorplan question keeps only the corresponding reviewed sizes across turns", () => {
  const guide = {
    ...guides[1],
    units: [...guides[1].units, { code: "C", min: 90.9, max: 92.55, rooms: 3, halls: 2, baths: 1 }],
  };
  const photos = ["A · 95–98㎡", "B · 125㎡", "C · 90.90–92.55㎡", ""].map((caption) => ({
    kind: "floorplan",
    caption,
  }));
  const select = (question) => visuals.selectPictures(photos, guideAnswer(question, guide).view);
  assert.deepEqual(select("乙园125平的户型图"), [photos[1]]);
  assert.deepEqual(select("乙园约96㎡几房？"), [photos[0]]);
  assert.deepEqual(select("乙园91.25平的房型图"), [photos[2]]);
  assert.deepEqual(select("乙园的三房户型"), [photos[0], photos[2]]);
  assert.deepEqual(select("乙园105平户型图"), []);
  assert.deepEqual(select("乙园的户型图"), photos);
  assert.equal(guideAnswer("乙园96平和125平户型图", guide), undefined);
});

test("card previews pair the selected layout with distinct project and location photos", () => {
  const media = [
    { kind: "floorplan", caption: "110㎡", file_id: "other" },
    { kind: "site", file_id: "map" },
    { kind: "rendering", file_id: "front" },
    { kind: "floorplan", caption: "95–98㎡", file_id: "selected" },
    { kind: "actual", file_id: "front" },
  ];
  const card = visuals.cardPictures({ media, fit: { area: 95, largest: 98 } });
  assert.equal(card.count, 4);
  assert.deepEqual(
    card.pictures.map((x) => x.file_id),
    ["front", "selected", "map"],
  );
  assert.deepEqual(
    visuals.cardPictures({ media, fit: { area: 100 } }).pictures.map((x) => x.file_id),
    ["front", "map"],
  );
  // When every album photo is tagged floorplan and none matches fit.area, fall back to album photos instead of returning empty cover.
  const floorplanOnly = [
    { kind: "floorplan", file_id: "fp1" },
    { kind: "floorplan", file_id: "fp2" },
  ];
  assert.deepEqual(
    visuals
      .cardPictures({ media: floorplanOnly, fit: { area: 120 } })
      .pictures.map((x) => x.file_id),
    ["fp1", "fp2"],
  );
});
