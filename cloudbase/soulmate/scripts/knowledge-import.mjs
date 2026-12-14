import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { knowledgeTopics } from "../functions/soulmate/project-guide.js";

function check(ok, field) {
  if (!ok) throw new Error("资料校验失败，请检查 " + field);
}
function shape(row, fields) {
  const keys = fields.split(" ");
  check(
    row &&
      typeof row === "object" &&
      !Array.isArray(row) &&
      Object.keys(row).length === keys.length &&
      keys.every((k) => Object.hasOwn(row, k)),
    fields,
  );
}
function text(value, field, length = 80) {
  check(
    typeof value === "string" &&
      value.length > 0 &&
      value.trim() === value &&
      value.length <= length &&
      !/[\p{Cc}\p{Cf}]|:\/\/|@|www\.|(?:\d[ -]?){11}|(?:token|password|api[_-]?key)\s*[:=]/iu.test(
        value,
      ),
    field,
  );
  return value;
}
function list(value, field, limit, min = 0) {
  check(Array.isArray(value) && value.length >= min && value.length <= limit, field);
  return value;
}
function key(value) {
  check(/^[A-Za-z0-9_.:-]+$/.test(text(value, "key", 100)), "key");
  return value;
}

// Only reviewed, displayable summaries enter project_guide. The input file
// (including rejected values) belongs outside the repository.
export function compileGuide(input) {
  shape(input, "version name projectKey itemKey kind aliases sources units facts");
  check(
    input.version === 1 && ["new_home_product", "resale_listing"].includes(input.kind),
    "version / kind",
  );
  key(input.projectKey);
  const name = text(input.name, "name");
  const aliases = [name, ...list(input.aliases, "aliases", 12).map((a) => text(a, "alias"))];
  check(aliases.every((a) => a.length >= 2) && new Set(aliases).size === aliases.length, "aliases");
  const sources = new Map();
  for (const s of list(input.sources, "sources", 8, 1)) {
    shape(s, "id title date");
    check(
      !sources.has(key(s.id)) &&
        typeof s.date === "string" &&
        /^\d{4}-\d\d-\d\d$/.test(s.date) &&
        Number.isFinite(Date.parse(s.date)) &&
        new Date(s.date).toISOString().slice(0, 10) === s.date,
      "sources",
    );
    sources.set(s.id, text(s.title, "title") + " " + s.date);
  }
  function cite(row) {
    check(sources.has(row.source), "source");
    return sources.get(row.source) + " · " + text(row.locator, "locator", 48);
  }
  const codes = new Set();
  const units = list(input.units, "units", 32).map((u) => {
    shape(u, "code min max rooms halls baths picture source locator");
    const { code, min, max, rooms, halls, baths, picture } = u;
    check(/^[A-Z][A-Z0-9-]{0,11}$/.test(text(code, "code")) && !codes.has(code), "code");
    codes.add(code);
    check(
      Number.isFinite(min) &&
        Number.isFinite(max) &&
        min > 0 &&
        max >= min &&
        max <= 10000 &&
        [rooms, halls, baths].every((n) => Number.isInteger(n) && n >= 0 && n <= 30) &&
        rooms > 0,
      "units",
    );
    check([null, "floorplan"].includes(picture), "picture");
    return { code, min, max, rooms, halls, baths, picture, citation: cite(u) };
  });
  const facts = {};
  for (const f of list(input.facts, "facts", 80, 1)) {
    shape(f, "scope topic status value source locator");
    const { scope, topic, status } = f;
    check(knowledgeTopics.includes(topic), "topic");
    const [type, id, extra] = text(scope, "scope").split(":");
    check(
      extra === undefined &&
        (scope === "project" ||
          (scope === "listing" && input.kind === "resale_listing") ||
          (type === "layout" && codes.has(id)) ||
          (type === "building" && /^[1-9]\d{0,3}$/.test(id))),
      "scope",
    );
    const prefix =
      type === "layout"
        ? id + "户型·"
        : type === "building"
          ? id + "号楼·"
          : type === "listing"
            ? "本套·"
            : "";
    const field = prefix + topic;
    check(!Object.hasOwn(facts, field), "duplicate fact");
    check(["verified", "pending", "historical", "conflict"].includes(status), "status");
    const value = f.value === "" ? "" : text(f.value, "value", 200);
    let display;
    if (status === "pending") display = "尚待核实";
    else if (status === "conflict") display = "资料存在冲突，需核实";
    else {
      check(value, "value");
      display =
        status === "historical" || ["价格", "供应", "交付"].includes(topic)
          ? "历史资料记载，" + value
          : value;
    }
    facts[field] = display + "（" + cite(f) + "）";
  }
  if (units.length && !facts.户型)
    facts.户型 = units
      .map(
        (u) =>
          u.code +
          " " +
          u.min +
          (u.max === u.min ? "" : "–" + u.max) +
          "㎡ " +
          u.rooms +
          "房（" +
          u.citation +
          "）",
      )
      .join("、");
  return {
    name,
    item_key: key(input.itemKey),
    aliases,
    facts,
    units,
    citation: [...sources.values()].join("、"),
  };
}

// Operator-side DB connection only. Never expose this to a cloud client.
// A replay may confirm the exact row, but never replace an existing review.
export async function importGuide(db, input) {
  const g = compileGuide(input);
  const { rows } = await db.query(
    `WITH target AS (
       SELECT i.key FROM anjia_catalog.item i JOIN anjia_catalog.project p ON p.key=i.project_key
       JOIN anjia_catalog.batch b ON b.key=i.batch_key AND b.active
       WHERE i.key=$1 AND p.key=$2 AND i.kind=$3 AND p.name=$4 AND i.status<>'withdrawn'
       FOR SHARE OF i,p,b
     ), added AS (
       INSERT INTO soulmate_web.project_guide(item_key,name,aliases,facts,units,citation)
       SELECT key,$4,$5::text[],$6::jsonb,$7::jsonb,$8 FROM target
       ON CONFLICT DO NOTHING RETURNING item_key
     )
     SELECT item_key FROM added UNION ALL
     SELECT g.item_key FROM soulmate_web.project_guide g JOIN target t ON t.key=g.item_key
       WHERE g.name=$4 AND g.aliases=$5::text[] AND g.facts=$6::jsonb AND g.units=$7::jsonb AND g.citation=$8`,
    [
      g.item_key,
      input.projectKey,
      input.kind,
      g.name,
      g.aliases,
      JSON.stringify(g.facts),
      JSON.stringify(g.units),
      g.citation,
    ],
  );
  check(rows.length === 1, "catalog binding or existing guide");
  return g;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const path = process.argv[2];
  if (!path || process.argv.length !== 3) throw Error("Usage: node knowledge-import.mjs FILE.json");
  const g = compileGuide(JSON.parse(await readFile(path, "utf8")));
  console.log(
    JSON.stringify({
      validated: true,
      imported: false,
      fields: Object.keys(g.facts).length,
      units: g.units.length,
    }),
  );
}
