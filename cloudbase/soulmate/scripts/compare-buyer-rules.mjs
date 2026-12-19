import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { database } from "../tests/fixture.mjs";

const require = createRequire(import.meta.url);
const { criteria, recommendationRules } = require("../functions/soulmate/buyer-search.js");
// All revisions receive the same structured query. This isolates SQL differences.
const cases = [],
  rows = [];
function add(label, fields, p, expected, r = 3, a = 100) {
  cases.push({ label, fields, p, expected, r, a });
}
for (const n of [300, 800, 999, 1000]) {
  const cap = Math.min(100, n * 0.2);
  for (const d of [-cap - 1, -cap, 0, cap, cap + 1])
    add(
      n + " 万左右 / " + (n + d) + " 万",
      { budget: n + "万左右" },
      n + d,
      Math.abs(d) > cap ? "out" : d === 0 ? "match" : "similar",
    );
}
for (const a of [79, 80, 100, 120, 121])
  add(
    "约 100 平 / " + a + " 平",
    { size: "100平左右" },
    500,
    a === 100 ? "match" : Math.abs(a - 100) > 20 ? "out" : "similar",
    3,
    a,
  );
for (const [s, r, t] of [
  ["三房", 4, "similar"],
  ["至少三房", 4, "match"],
  ["至少三房", 2, "out"],
  ["只要三房", 4, "out"],
])
  add(s + " / " + r + " 房", { rooms: s }, 500, t, r);
add("最多 500 万 / 501 万", { budget: "500万以内" }, 501, "out");
add("最低 100 平 / 99 平", { size: "100平以上" }, 500, "out", 3, 99);
add("区间 500–600 万 / 612 万", { budget: "500-600万" }, 612, "out");
add("预算和面积均有偏差", { budget: "500万左右", size: "100平左右" }, 510, "out", 3, 105);
add("距地铁 800 米内 / 仅站名", { commute: "地铁800米以内" }, 500, "pending");
for (const until of ["034", "042", "043", "999"]) {
  const { db } = await database({ until });
  try {
    let idx = 0;
    for (const { label, fields, p, expected, r, a } of cases) {
      const q = { ...criteria(fields), ...recommendationRules(fields) };
      const tier =
        (
          await db.query(
            "SELECT soulmate_web.buyer_fit($1,'resale_listing',$2,$3,$3,$4,$4)->>'tier' AS tier",
            [q, r, a, p],
          )
        ).rows[0].tier || "out";
      rows[idx] ??= { label, expected };
      rows[idx++][until] = tier;
      if (until === "999" && tier !== expected) console.log("FAIL", label, expected, tier, q);
    }
    const has = (
      await db.query(
        "SELECT to_regprocedure('soulmate_web.buyer_fit_published(jsonb,text,numeric,jsonb)') IS NOT NULL as has",
      )
    ).rows[0].has;
    const area = has
      ? (
          await db.query(
            "SELECT soulmate_web.buyer_fit_published('{}','三居',500,'{\"unit\":{\"grossAreaSqm\":99.4}}')->>'area' AS a",
          )
        ).rows[0].a
      : "absent";
    rows[idx] ??= { label: "挂牌实测面积 99.4 平", expected: "99.4" };
    rows[idx][until] = area;
    console.log(until, rows.filter((x) => x[until] === x.expected).length, rows.length);
  } finally {
    await db.close();
  }
}
if (process.argv[2]) await writeFile(process.argv[2], JSON.stringify(rows, null, 2));
if (rows.some((row) => row["999"] !== row.expected)) process.exitCode = 1;
