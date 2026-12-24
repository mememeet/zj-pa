export interface Point {
  name: string;
  longitude: number;
  latitude: number;
}
export interface MetroItem {
  ord?: number;
  title: string;
  city: string;
  station: string;
  marker: Omit<Point, "name"> | null;
}
export interface Route {
  index: number;
  start?: Point;
  changes?: number;
  stops?: number;
  legs?: { line: string; points: Point[] }[];
}
export interface Plan {
  source: string;
  imported: string;
  rows: Route[];
  end?: Point;
  ambiguous?: boolean;
}
// Keep the full journey visible in a compact sheet, allowing room for callouts.
function viewport(points: Point[]) {
  if (!points.length) return null;
  const xs = points.map((p) => p.longitude),
    ys = points.map((p) => p.latitude);
  const north = Math.max(...ys),
    south = Math.min(...ys),
    west = Math.min(...xs),
    east = Math.max(...xs);
  const latitude = (south + north) / 2;
  const span = Math.max(
    (east - west) / 210,
    (north - south) / Math.cos((latitude * Math.PI) / 180) / 106,
  );
  return {
    longitude: (east + west) / 2,
    latitude: latitude + (north - south) * 0.13,
    scale: Math.max(4, Math.min(15, Math.floor(Math.log2(360 / (256 * span))))),
  };
}
export function routeView(items: MetroItem[], plan: Plan, selected?: number, overview = false) {
  const rows = plan.rows
    .map((row) => ({
      ...row,
      title: items[row.index].title,
      ord: items[row.index].ord || row.index + 1,
      location: items[row.index].marker
        ? "项目位置已核实"
        : row.start
          ? "参考地铁站 · " + row.start.name
          : items[row.index].station
            ? "参考地铁站 · " + items[row.index].station
            : "位置待核实",
      label:
        row.stops === 0
          ? "同站"
          : row.stops === undefined
            ? row.start
              ? "路线待核实"
              : "站点待核实"
            : `${row.changes ? row.changes + " 次换乘" : "直达"} · ${row.stops} 站`,
    }))
    .sort(
      (a, b) =>
        (a.changes ?? Infinity) - (b.changes ?? Infinity) ||
        (a.stops ?? Infinity) - (b.stops ?? Infinity) ||
        a.index - b.index,
    );
  const current = rows.find((x) => x.index === selected) || rows[0];
  const legs = (current?.legs || []).map((leg) => ({
    line: leg.line,
    stops: leg.points.length - 1,
    from: leg.points[0].name,
    to: leg.points[leg.points.length - 1].name,
  }));
  const pins: (Point & {
    indices: number[];
    width?: number;
    height?: number;
    zIndex?: number;
    id: number;
    title: string;
    callout: { content: string; display: string; padding: number; borderRadius: number };
  })[] = [];
  const add = (p: Point, label: string, always = true, index?: number) => {
    const existing = pins.find((x) => x.latitude === p.latitude && x.longitude === p.longitude);
    if (existing) {
      if (index !== undefined) existing.indices.push(index);
      return;
    }
    pins.push({
      ...p,
      id: pins.length + 1,
      indices: index === undefined ? [] : [index],
      title: label,
      callout: {
        content: label,
        display: always ? "ALWAYS" : "BYCLICK",
        padding: 4,
        borderRadius: 5,
      },
    });
  };
  if (plan.end && current?.start) {
    add(current.start, current.start.name);
    add(plan.end, plan.end.name);
  } else if (!plan.end) {
    for (const row of rows) {
      const item = items[row.index];
      if (item.marker)
        add({ ...item.marker, name: item.title }, item.title, items.length === 1, row.index);
      else if (row.start) add(row.start, `地铁 · ${row.start.name}`, items.length === 1, row.index);
    }
  }
  // Show one label at a time so adjacent stations do not cover each other.
  const focus =
    selected !== undefined && pins.some((pin) => pin.indices.includes(selected))
      ? selected
      : (pins[0]?.indices[0] ?? -1);
  if (overview) {
    for (const pin of pins) {
      const numbers = pin.indices.map((i) => items[i].ord || i + 1).join("、");
      pin.callout.content = numbers + " · " + pin.title;
      const active = pin.indices.includes(focus);
      pin.width = active ? 22 : 15;
      pin.height = active ? 27 : 19;
      pin.zIndex = active ? 2 : 1;
      pin.callout.display = active ? "ALWAYS" : "BYCLICK";
    }
  }
  const lines = (current?.legs || []).map((leg, i) => ({
    points: leg.points,
    color: i % 2 ? "#50879a" : "#334f9d",
    width: 4,
    dottedLine: true,
  }));
  const points = lines.length ? lines.flatMap((l) => l.points) : pins;
  const selectedIndex = overview ? focus : (current?.index ?? -1);
  const selectedRow = rows.find((x) => x.index === selectedIndex) || current;
  return {
    rows,
    selected: selectedIndex,
    selectedOrd: selectedRow?.ord || 1,
    legs,
    pins,
    lines,
    center: viewport(points),
  };
}
