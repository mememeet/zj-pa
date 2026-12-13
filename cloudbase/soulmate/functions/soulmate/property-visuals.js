// Resolve only explicit visual follow-ups. A broader question still goes to the agent.
const views = [
  [/厨房/u, "kitchen"],
  [/主卧|卧室/u, "bedroom"],
  [/客厅/u, "living"],
  [/车库|地库/u, "garage"],
  [/样板间/u, "showroom"],
  [/实拍|实景/u, "actual"],
  [/户型|房型/u, "floorplan"],
  [/位置|区位|周边|地图|地铁/u, "location"],
  [/楼栋|沙盘|总平/u, "site"],
  [/视频/u, "video"],
  [/外立面/u, "rendering"],
  [/图片|照片|看图|相册/u, "album"],
];
function viewFor(text) {
  if (/视频/u.test(text)) return "video";
  if (/实拍|实景/u.test(text)) {
    const room = views.slice(0, 4).find(([re]) => re.test(text));
    return room ? "actual_" + room[1] : "actual";
  }
  return views.find(([re]) => re.test(text))?.[1] || "overview";
}
function pickProperty(text, items) {
  if (!items?.length || !text || text.length > 64) return;
  const named = items.filter((x) => x.title && text.includes(x.title.split(" · ")[0]));
  const ord = text.match(/第([一二三123])(?:个|套|项|处|家)/u);
  if (named.length > 1 || (ord && named.length)) return;
  if ((text.match(/第[一二三123](?:个|套|项|处|家)/gu) || []).length > 1) return;
  const chosen = ord
    ? items.find((x) => x.ord === ("一二三123".indexOf(ord[1]) % 3) + 1)
    : named[0] || items.find((x) => x.focus_id) || (items.length === 1 ? items[0] : undefined);
  if (!chosen) return;
  const rest = text
    .replace(chosen.title?.split(" · ")[0] || "", "")
    .replace(/第[一二三123](?:个|套|项|处|家)/u, "")
    .replace(
      /(?:这个|这套|这个项目|这家|它|项目|楼盘|房子|的|请|可以|想|我|给|帮|再|一下|一张|看看|看|打开|发|有|吗|呢|哪里|在哪|怎么走|什么样|介绍|详情|详细|说说|资料|来|图片|照片|看图|相册|厨房|主卧|卧室|客厅|车库|地库|样板间|实拍|实景|户型图?|房型图?|位置|区位图?|周边|地图|地铁|楼栋(?:分布)?图?|沙盘图?|总平图?|视频|外立面|图|[\s，。！？?、,])/gu,
      "",
    );
  if (rest || (viewFor(text) === "overview" && !ord && !named.length)) return;
  return chosen.key;
}
function selectPictures(media, view) {
  if (view?.startsWith("floorplan:")) {
    const sizes = new Set(view.slice("floorplan:".length).split(","));
    return media.filter((m) => {
      if (m.kind !== "floorplan") return false;
      const area = m.caption?.match(/(\d+(?:\.\d+)?)\s*(?:[–—~-]\s*(\d+(?:\.\d+)?))?\s*㎡/u);
      if (!area) return false;
      return sizes.has(Number(area[1]) + "-" + Number(area[2] ?? area[1]));
    });
  }
  if (view === "plan_rooms")
    return media.filter((m) => m.kind === "floorplan" && /厨房|主卧/.test(m.note || ""));
  if (view?.startsWith("actual_"))
    return selectPictures(
      media.filter((m) => m.kind === "actual"),
      view.slice(7),
    );
  const keyword = {
    kitchen: "厨房",
    bedroom: "卧",
    living: "客厅",
    garage: "车库",
  }[view];
  if (keyword) return media.filter((m) => m.caption?.includes(keyword));
  if (!view || ["album", "overview"].includes(view)) return media;
  return media.filter((m) => m.kind === view);
}
function describeProperty(detail) {
  if (!detail?.key || detail.ok === false) return "这条资料暂时无法打开，请重新查询。";
  const name = detail.project_name || detail.title;
  const pics = selectPictures(detail.pictures || [], detail.view);
  const station = detail.attributes?.station;
  if (detail.view === "overview")
    return (
      [name, station && "交通参考：" + station, "具体房型、总价和在售状态需进一步核实"]
        .filter(Boolean)
        .join("。") + "。"
    );
  if (!pics.length)
    return (
      name +
      "暂时没有对应的已核" +
      (detail.view === "video" ? "视频" : "图片") +
      "。" +
      (detail.view === "location" && station
        ? "资料提到" + station + "。"
        : "可以先看已有的项目资料。")
    );
  if (pics.length > 12)
    return name + "有" + pics.length + "张相关资料图，先展示12张，点项目名称可看完整相册。";
  const labels = pics
    .slice(0, 4)
    .map((p) => p.caption)
    .filter(Boolean);
  return (
    name +
    "有" +
    pics.length +
    "张相关资料图。" +
    (detail.view === "location" && station
      ? "交通参考：" + station + "。"
      : detail.view === "floorplan" && labels.length
        ? labels.join("、") + "，需核对具体批次。"
        : "点图可放大查看。")
  );
}
module.exports = { viewFor, pickProperty, selectPictures, describeProperty };
