import type { Thread } from "./api";
export type Choice = { key: string; title: string; kind: string; revision: string | number };
export function choiceAction(
  t: Thread | null,
  text: string,
  current?: Choice,
  comparison?: Choice[],
) {
  if (
    t?.assistant.role !== "buyer" ||
    /不选|别选|不要|不用|取消|先不|对比|比较|哪套|怎么样|为什么|能否/.test(text)
  )
    return;
  const mortgage = /月供|房贷试算|算(?:一下|下)?贷款/.test(text);
  const contact = /联系(?:房东|业主|卖家|经纪人)|预约看房|约看|想去看/.test(text);
  if (
    !contact &&
    !mortgage &&
    /户型|厨房|图片|地图|交通|位置|房型|地铁|照片|详情|采光|在哪|阳台|学区|卫生间|周边|路线|视频|环境|朝向|多少钱/.test(
      text,
    )
  )
    return;
  const index = text.match(/第(\d+|[一二两三四五六七八九十])(?:套|个|项|处)/);
  if (index && !/选|就要|就第|想看|看中|想去看/.test(text) && !mortgage && !contact) return;
  if (!index && !mortgage && !contact) return;
  if ((text.match(/第[\d一二两三四五六七八九十]+/g) || []).length > 1) return;
  let target = current;
  if (index) {
    const n = Number(index[1]) || "零一二三四五六七八九十".indexOf(index[1].replace("两", "二"));
    const item = t.propertyCards?.items[n - 1];
    if (comparison?.length) target = comparison[n - 1];
    else {
      if (!item) return { error: "当前结果里没有这一套，请从房源详情选定。" };
      target = {
        key: item.key,
        title: item.title || item.name || "房源详情",
        kind: item.kind || "",
        revision: item.source_as_of || "",
      };
    }
    if (!target) return { error: "当前对比中没有这一套。" };
  } else if (
    !current ||
    !/这套|刚才|选中|选定|^(?:请|帮我|我想|想|给我|我要|算一下|算下|查下|试算|算|看看|看下|月供|房贷试算|联系|约看|预约)/.test(
      text,
    )
  )
    return;
  return { target, kind: mortgage ? "mortgage" : "selected", contact };
}
