import assert from "node:assert/strict";
import { test } from "node:test";
import { chatRoute, createMetro, metroEvidence } from "../functions/soulmate/metro.js";
import { createService } from "../functions/soulmate/service.js";

const names = ["甲路", "乙路", "丙路", "丁路", "北广场", "西公园", "甲路东", "海边", "码头"];
const line = (name, ids, loop = false) => ({
  name,
  loop,
  stations: ids.map((i) => [names[i], 110 + i / 100, 30 + i / 100]),
});
const network = createMetro({
  city: "示例",
  source: "fixture",
  imported: "fixture",
  lines: [
    line("A", [0, 1, 2]),
    line("A", [0, 1, 3]),
    line("B", [2, 4, 5, 6], true),
    line("C", [7, 8]),
  ],
});
test("branches, loops, direct and inaccessible routes keep accurate station counts", () => {
  const [a, b, c, d, e, f] = network.plan(
    ["丁路站", "乙路站", "甲路东站", "丙路", "海边站", "甲路站/丙路站"],
    "丙路",
  ).rows;
  assert.deepEqual([a.changes, a.stops, a.legs[0].points.at(-1).name], [1, 2, "乙路"]);
  assert.deepEqual([b.changes, b.stops], [0, 1]);
  assert.equal(c.stops, 1);
  assert.equal(c.start.name, "甲路东");
  assert.equal(d.stops, 0);
  assert.equal(e.stops, undefined);
  assert.equal(f.start.name, "丙路");
  assert.equal(network.plan(["甲路站（在建）"], "乙路").rows[0].start, undefined);
  assert.equal(network.plan(["甲路站"], "乙路站或丁路站").ambiguous, true);
  assert.equal(network.plan(["甲路站"], "待核实").end, undefined);
  assert.throws(() => createMetro({ lines: [line("Z", [0, 0])] }));
});
test("only active buyer candidates can supply a route, corrections supersede the old destination", () => {
  const messages = [
    { id: "q", kind: "user", body: "看看新房" },
    { id: "a", kind: "user", body: "这几套到北广场站怎么走" },
    { id: "b", kind: "user", body: "改到西公园站通勤" },
  ];
  const state = {
    assistant: { role: "buyer" },
    messages,
    runs: [{ id: "j", message_id: "b" }],
    propertyCards: {
      messageId: "q",
      applied: { city: "示例市" },
      items: [
        { station: "甲路站", ord: 2 },
        { station: "在建车站", ord: 3 },
      ],
    },
  };
  assert.equal(chatRoute(state, network, "a").end.name, "北广场");
  const answer = metroEvidence(state, "j", network);
  assert.equal(answer.destination, "西公园");
  assert.equal(answer.routes[0].ord, 2);
  assert.equal(answer.routes[1].from, undefined);
  assert.equal(answer.routes[0].via[0].to, "丙路");
  assert.equal(answer.routes[0].via[0].points, undefined);
  for (const body of ["北广场", "去北广场呢？", "换成北广场", "不去西公园站，改到北广场"]) {
    messages.push({ id: "c", kind: "user", body });
    assert.equal(chatRoute(state, network).end.name, "北广场");
    messages.pop();
  }
  for (const body of [
    "不去北广场站了",
    "到未知地点",
    "开车过去呢",
    "不考虑通勤",
    "到北广场站，还是到西公园站",
    "改到别的车站",
    "离未知车站呢，到北广场站最近的",
  ]) {
    messages.push({ id: "c", kind: "user", body });
    assert.equal(chatRoute(state, network), undefined);
    messages.pop();
  }
  state.propertyCards.messageId = "new";
  assert.equal(chatRoute(state, network), undefined);
  state.propertyCards.messageId = "q";
  state.assistant.role = "seller";
  assert.equal(chatRoute(state, network), undefined);
});
test("route lookup validates ownership, role and batch size before reading the network", async () => {
  const assistantId = "10000000-0000-4000-8000-000000000001";
  let role = "broker";
  const service = createService({
    rpc: async (owner, op, input) => {
      assert.equal(op, "state");
      assert.deepEqual(input, { assistantId });
      if (owner !== "owner") throw Error("no access");
      return { assistant: { role } };
    },
  });
  const ask = (owner, stations) =>
    service.dispatch(owner, { op: "metroRoutes", input: { assistantId, city: "示例", stations } });
  await assert.rejects(ask("foreign", ["甲路"]), /no access/);
  await assert.rejects(ask("owner", ["甲路"]), /买房/);
  role = "buyer";
  await assert.rejects(ask("owner", Array(21).fill("甲路")), /一至二十/);
});
