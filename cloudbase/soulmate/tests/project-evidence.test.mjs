import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { dispatch } from "../functions/soulmate/project-guide.js";
import { importGuide } from "../scripts/knowledge-import.mjs";
import { database } from "./fixture.mjs";

test("room and size must overlap in the same reviewed layout, conflicting supply sorts last across pages", async (t) => {
  const { db } = await database();
  t.after(() => db.close());
  await db.exec(`INSERT INTO anjia_catalog.batch(key,active) VALUES('b',true);
 INSERT INTO anjia_catalog.project(key,name,city,district,batch_key) VALUES('p','示例','上海','宝山','b');
 INSERT INTO anjia_catalog.item(key,project_key,kind,title,city,district,area_min_sqm,area_max_sqm,price_min_wan,status,source_key,batch_key)
 SELECT code,'p','new_home_product',code,'上海','宝山',80,150,350,'reference','s','b' FROM (VALUES ('a'),('b'),('c'),('d')) v(code);
 INSERT INTO soulmate_web.project_guide(name,item_key,aliases,facts,units,citation)
 SELECT code,code,ARRAY[code],CASE WHEN code='a' THEN '{"供应":"冲突"}'::jsonb ELSE '{}' END,
 jsonb_build_array(jsonb_build_object('rooms',3,'min',sz,'max',sz),jsonb_build_object('rooms',4,'min',130,'max',135)),'示例' FROM (VALUES ('a',100),('b',90),('c',101)) v(code,sz);`);
  const search = async (arg) =>
    (
      await db.query(
        "select anjia_catalog.anjia_catalog_read('test','test','search',$1::jsonb,null) result",
        [
          JSON.stringify({
            city: "上海",
            district: "宝山",
            bedrooms: 3,
            target_area_sqm: 100,
            ...arg,
          }),
        ],
      )
    ).rows[0].result;
  const r = await search({});
  assert.deepEqual(
    r.list.map((x) => x.key),
    ["c", "b", "a"],
  );
  assert.equal(r.list[2].availability, "冲突");
  assert.deepEqual(
    r.pending.map((x) => x.key),
    ["d"],
  );
  assert.equal((await search({ limit: 1, offset: 1 })).list[0].key, "b");
  assert.equal((await search({ min_area_sqm: 120 })).total, 0);
  assert.equal((await search({ min_area_sqm: 120, bedrooms: 4 })).total, 3);
});

test("a guide binds only to the active matching item and follows ownership, isolation and withdrawal", async (t) => {
  const { db, rpc } = await database();
  t.after(() => db.close());
  const sample = JSON.parse(
    await readFile(new URL("../evals/knowledge-template.json", import.meta.url)),
  );
  await db.exec(`INSERT INTO anjia_catalog.batch(key,active) VALUES('b',true);
 INSERT INTO anjia_catalog.project(key,name,city,district,batch_key) VALUES('p','示例花园','示例','北区','b');
 INSERT INTO anjia_catalog.item(key,project_key,kind,title,city,district,area_min_sqm,area_max_sqm,status,source_key,batch_key)
 VALUES ('sample-item','p','new_home_product','示例花园','示例','北区',100,110,'reference','s','b');`);
  await assert.rejects(importGuide(db, { ...sample, projectKey: "other" }));
  await importGuide(db, sample);
  await importGuide(db, sample);
  await assert.rejects(importGuide(db, { ...sample, aliases: ["别名"] }));
  const create = async (owner, role) =>
    (await rpc(owner, "createAssistant", { role })).assistant.id;
  const assistantId = await create("fixture-a", "buyer");
  const ask = (owner, id = assistantId, question = "100平厨房有窗吗") =>
    dispatch(
      owner,
      "projectQuestion",
      { assistantId: id, key: sample.itemKey, question },
      null,
      rpc,
    );
  const { result } = await rpc("fixture-a", "businessRead", {
    assistantId,
    channel: "catalog",
    action: "catalogSearch",
    input: { city: "示例市", bedrooms: 3, min_area_sqm: 99, max_area_sqm: 101 },
  });
  assert.equal(result.list[0].key, sample.itemKey);
  const answer = await ask("fixture-a");
  assert.match(answer.reply, /外窗/);
  assert.match(answer.reply, /暂无.*图/);
  assert.deepEqual(answer.pictures, []);
  await assert.rejects(ask("fixture-b"));
  await assert.rejects(ask("fixture-a", await create("fixture-a", "seller")));
  const reviewer = await create("fixture-r", "buyer");
  await db.exec(
    "INSERT INTO soulmate_web.review_member(owner_id,group_key,seat) VALUES ('fixture-r','demo','buyer')",
  );
  await assert.rejects(ask("fixture-r", reviewer));
  await db.exec("UPDATE anjia_catalog.item SET status='withdrawn'");
  await assert.rejects(ask("fixture-a"));
});
