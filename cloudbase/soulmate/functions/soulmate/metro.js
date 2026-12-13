const { existsSync, readFileSync } = require("node:fs");
const { join } = require("node:path");

// Each branch is a separate service. Travelling between two branches may
// require changing trains even when the colour and line number are the same.
function createMetro({ city, source, imported, lines }) {
  const nodes = new Map();
  const points = new Map();
  for (const [id, line] of lines.entries()) {
    if (!line.name || line.stations.length < 2) throw Error("Invalid line");
    const stops = line.stations.map(([name, longitude, latitude]) => {
      if (!name || !(latitude > 0 && latitude < 90 && longitude > 0 && longitude <= 180))
        throw Error("Invalid station");
      if (!points.has(name)) points.set(name, { name, longitude, latitude });
      const stop = { point: points.get(name), id, line: line.name, edges: [] };
      const same = nodes.get(name) || [];
      for (const other of same) {
        if (other.id === id) throw Error("Duplicate station");
        other.edges.push(stop);
        stop.edges.push(other);
      }
      same.push(stop);
      nodes.set(name, same);
      return stop;
    });
    if (line.loop) stops.push(stops[0]);
    for (let i = 1; i < stops.length; i++) {
      stops[i - 1].edges.push(stops[i]);
      stops[i].edges.push(stops[i - 1]);
    }
  }
  const names = [...nodes.keys()].sort((a, b) => b.length - a.length);
  function match(text, strict = false) {
    if (typeof text !== "string" || !text) return [];
    if (!strict && /在建|规划|拟建|待定|未开通|建设中/.test(text)) {
      return [
        ...new Set(
          text
            .split(/[；;，,]/u)
            .filter((part) => !/在建|规划|拟建|待定|未开通|建设中/.test(part))
            .flatMap((part) => match(part)),
        ),
      ];
    }
    if (strict && /在建|规划|未开通/.test(text)) return [];
    let value = text
      .replace(/\s/g, "")
      .replace(/上海虹桥站|虹桥高+铁站/g, "虹桥火车站")
      .replace(/上海站/g, "上海火车站");
    if (strict)
      value = value
        .replace(/^(?:改成|换成|改到|换到|我是说|目的地是|去|到)/, "")
        .replace(/[呢啊？?。！!]+$/, "");
    const found = [];
    for (const name of names) {
      if (!value.includes(name)) continue;
      if (
        strict &&
        value !== name &&
        !name.endsWith("站") &&
        !value.includes(name + "站") &&
        !value.includes(name + "地铁站") &&
        !value.includes("到" + name) &&
        !value.includes("去" + name)
      )
        continue;
      found.push(name);
      value = value.replaceAll(name, " ");
    }
    return found;
  }
  // Reverse search, minimizing changes first, then stop count. No distance
  // or time is inferred from a schematic line or a station name.
  function paths(end) {
    const queue = [];
    const best = new Map();
    function visit(node, cost, next) {
      if ((best.get(node)?.cost ?? Infinity) <= cost) return;
      const path = { node, cost, next };
      best.set(node, path);
      queue.push(path);
    }
    for (const node of nodes.get(end) || []) visit(node, 0);
    while (queue.length) {
      queue.sort((a, b) => b.cost - a.cost);
      const path = queue.pop();
      if (best.get(path.node) !== path) continue;
      for (const node of path.node.edges)
        visit(
          node,
          path.cost + (node.id === path.node.id ? 1 : nodes.size * lines.length + 1),
          path,
        );
    }
    return best;
  }
  function route(path) {
    const start = path.node.point;
    const legs = [];
    let stops = 0;
    while (path.next) {
      const a = path.node,
        b = path.next.node;
      path = path.next;
      if (a.id !== b.id) continue;
      if (legs.at(-1)?.id !== a.id) legs.push({ id: a.id, line: a.line, points: [a.point] });
      legs.at(-1).points.push(b.point);
      stops++;
    }
    return { start, stops, changes: Math.max(0, legs.length - 1), legs };
  }
  function plan(origins, destination = "") {
    const targets = match(destination, true);
    const end = targets.length === 1 ? points.get(targets[0]) : undefined;
    const best = end ? paths(end.name) : null;
    const rows = origins.map((s, index) => {
      const stations = match(s);
      const choices = stations
        .flatMap((name) => nodes.get(name))
        .map((n) => best?.get(n))
        .filter(Boolean)
        .sort((a, b) => a.cost - b.cost);
      return {
        index,
        start: points.get(stations[0]),
        ...(choices.length ? route(choices[0]) : {}),
      };
    });
    return { city, source, imported, end, rows, ambiguous: targets.length > 1 };
  }
  return { city, plan, match, hasStation: (name) => points.has(name), size: points.size };
}
let cached;
function localMetro() {
  if (cached === undefined) {
    const file = join(__dirname, "metro.json");
    if (!existsSync(file)) return null;
    const snapshot = JSON.parse(readFileSync(file, "utf8"));
    if (snapshot.license !== "https://opendatacommons.org/licenses/odbl/1-0/") return null;
    cached = { ...createMetro(snapshot), snapshot };
  }
  return cached;
}
function chatRoute(state, network, until) {
  const deck = state.propertyCards;
  if (
    !network ||
    state.assistant.role !== "buyer" ||
    !deck?.items?.length ||
    deck.applied?.city?.replace(/市$/, "") !== network.city
  )
    return;
  const from = state.messages.findIndex((m) => m.id === deck.messageId);
  const to = until ? state.messages.findIndex((m) => m.id === until) : state.messages.length - 1;
  if (from < 0 || to < from) return;
  for (let i = to; i >= from; i--) {
    const m = state.messages[i];
    if (m.kind !== "user" || !m.body) continue;
    const body = m.body
      .trim()
      .replace(/^(?:不去|不是|不要去)[^，,。]+[，,。]\s*(?=去|要去|改|换|是)/, "");
    if (/^(?:不去|不要去|不再去|不是去)/.test(body)) return;
    if (/不考虑通勤|通勤不限|取消通勤|开车|驾车|自驾|打车|骑行|骑车/.test(body)) return;
    if (
      /^(?:改成|换成|改到|换到|我是说|目的地是)/.test(body) &&
      network.match(body, true).length === 0
    )
      return;
    if (
      !/^(?:去|到|改成|换成|改到|换到|我是说|目的地是)/.test(body) &&
      !/通勤|最近|地铁|到.{1,14}站|离.{1,14}站|高铁站|怎么走|换乘|交通|坐车|车站|上班|目的地/.test(
        body,
      ) &&
      !/^.{1,16}站[啊呢。！]?$/.test(body) &&
      !network.hasStation(body)
    )
      continue;
    const destinations = body.split(/[，,。；;、或]/u).filter((s) => /站/.test(s));
    if (destinations.length > 1 && destinations.some((s) => !network.match(s, true).length)) return;
    const result = network.plan(
      deck.items.map((x) => x.station || x.attributes?.station),
      body,
    );
    if (result.end) return { messageId: m.id, ...result };
    if (result.ambiguous || /站|改到|换成|^(?:去|到)/.test(body)) return;
  }
  const demand = state.business?.demand;
  const changes = state.assistant.buyer_changes;
  const saved =
    (demand?.id && changes?.id === demand.id ? changes.fields?.commute : undefined) ??
    demand?.fields?.commute;
  if (typeof saved === "string" && !/不考虑|不限|开车|自驾|打车|骑行|骑车/.test(saved)) {
    const result = network.plan(
      deck.items.map((x) => x.station || x.attributes?.station),
      saved,
    );
    if (result.end) return { messageId: deck.messageId, ...result };
  }
}
function metroEvidence(state, jobId, network = localMetro()) {
  const id = state.runs?.find((r) => r.id === jobId)?.message_id;
  if (!id) return;
  const p = chatRoute(state, network, id);
  if (!p) return;
  const question = state.messages.find((m) => m.id === id)?.body || "";
  if (
    p.messageId !== id &&
    !/这几|哪[个套项]|换乘|地铁|交通|站|通勤|多久|多远|路线|怎么走|直达/.test(question)
  )
    return;
  const items = state.propertyCards.items;
  return {
    source: p.source,
    imported: p.imported,
    destination: p.end.name,
    routes: p.rows.map(({ index, start, stops, changes, legs }) => ({
      ord: items[index].ord,
      from: start?.name,
      stops,
      changes,
      via: legs?.map((l) => ({
        line: l.line,
        to: l.points.at(-1).name,
        stops: l.points.length - 1,
      })),
    })),
  };
}
module.exports = { createMetro, localMetro, chatRoute, metroEvidence };
