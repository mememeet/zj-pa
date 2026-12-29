import type { Role, Thread } from "@rakazo/contracts/soulmate-client";
import { intakeSummary, privateHomes } from "@rakazo/contracts/soulmate-client";

export const greetings = {
  buyer:
    "你好，我是安家小安。想买哪里的房子？随便聊聊城市、预算或在意的地方就行，不用填表，聊到的我帮你记下来。",
  seller:
    "你好，我是安家小安。想卖哪里的房子？随便说说小区、户型、面积或预期价格就行，说多少我记多少，不急着填表。",
  broker:
    "你好，我是安家小安。先聊聊你在哪个城市、负责哪些片区和怎么称呼就行，不用先填表；准备提交执业认证时我再带你补齐证照。",
};
const labels = {
  buyer: ["找房条件", "确认保存并找房", "私人偏好（仅自己可见）", "保存到我的需求并找房"],
  seller: ["房屋信息", "保存到我的房屋", "更多房屋情况（可稍后语音补充）", "保存到我的房屋"],
  broker: ["服务资料", "下一步，核对服务资料", "", "保存服务资料草稿"],
};
type Values = Record<string, string>;
type Field = [key: string, label: string, hint: string, wide?: boolean];
const basic: Record<Role, Field[]> = {
  buyer: [
    ["city", "城市", "如上海"],
    ["area", "区域", "区或板块"],
    ["budget", "预算", "500万左右或以内"],
    ["size", "面积", "100平左右或以上"],
    ["rooms", "户型", "如三房"],
    ["kind", "房源类型", "新房或二手房"],
    ["commute", "交通要求", "如地铁500米内、附近有公交", true],
  ],
  seller: [
    ["city", "城市", "选择城市"],
    ["area", "区域", "选择区域"],
    ["community", "小区或地址", "小区名或所在路段", true],
    ["size", "面积", "如120平"],
    ["rooms", "户型", "如三房两厅两卫"],
    ["floor", "楼层", "如8楼/共18层"],
    ["askingWan", "挂牌价", "对外报价（万）"],
    ["netWan", "到手价", "个人预期（万）"],
  ],
  broker: [
    ["city", "服务城市", "如上海"],
    ["area", "服务区域", "如宝山、杨浦"],
    ["name", "姓名", "从业姓名", true],
    ["organization", "所属机构", "个人选填，机构请填全称", true],
  ],
};
const optional: Record<Role, Field[]> = {
  buyer: [
    ["workArea", "工作片区", "只填片区即可"],
    ["commuteTime", "可接受通勤", "如45分钟内"],
    ["family", "家庭居住需要", "如无障碍、电梯", true],
    ["priority", "优先考虑", "环境或价格"],
    ["school", "学校", "如附近有小学"],
    ["preferences", "其他偏好", "如南北通透", true],
  ],
  seller: [
    ["orientation", "朝向", "选择朝向"],
    ["decoration", "装修", "选择装修"],
    ["viewingTime", "可看时间", "如周末下午，每次需提前一天确认", true],
    ["transport", "交通", "如步行到地铁"],
    ["surroundings", "周边", "如近公园/小学"],
  ],
  broker: [],
};
const allFields = (role: Role) => [...basic[role], ...optional[role]];
const notes = {
  buyer: "确认后保存到我的需求。共享基本条件前会另行确认，私人偏好仅自己可见。",
  seller: "保存后仅自己可见。看房需另行逐次确认。",
  broker: "证件照片在审核页单独上传，请勿在聊天中发送。",
};

export function hasContact(value: string) {
  const sanitized = value
    .replace(/\b\d{4}-\d{1,2}-\d{1,2}\b/g, " ")
    .replace(
      /\d+(?:\.\d+)?\s*[-–—~至到]\s*\d+(?:\.\d+)?\s*(?:万元?|平(?:方米|米)?|㎡|元|米|分钟)/g,
      " ",
    );
  return /[@＠]|https?:\/\/|(?:微信号?|wx|v信|qq)\s*[:：]?\s*[a-z0-9_-]+|身份证号|(?:[0-9０-９][ \t()（）-]*){7}/i.test(
    sanitized,
  );
}

export function buyerSummaryFields(values: Values) {
  const summary: Values = {};
  for (const [key] of basic.buyer) {
    const value = values[key]?.trim();
    if (value && !hasContact(value)) summary[key] = value;
  }
  return summary;
}

export function intakeForm(t: Thread, edits: Values = {}) {
  const { role } = t.assistant;
  const info = intakeSummary(t);
  const homes = privateHomes(t.journeys.drafts);
  const hasMessages = t.messages.some((m) => m.kind === "user");
  const personal = t.assistant.buyer_private;
  const source: Record<string, unknown> =
    role === "buyer"
      ? { ...info.fields }
      : role === "broker"
        ? { ...t.business.brokerDraft, ...info.service }
        : homes[0]?.body || (hasMessages ? t.assistant.facts : {});
  if (role === "buyer") {
    const saved = personal?.id && personal.id === t.business.demand?.id ? personal.fields : {};
    for (const [key] of optional.buyer) source[key] = saved[key] ?? t.business.demand?.fields[key];
  }
  const values: Values = {};
  for (const [key] of allFields(role)) {
    const saved = String(source[key] ?? "");
    values[key] = edits[key] ?? saved;
  }
  const [title, action, more] = labels[role];
  const describe = ([key, label, hint, wide]: Field) => ({ key, label, hint, wide: !!wide });
  const available =
    role === "seller"
      ? homes.length === 1
        ? !!homes[0].body.intake
        : !homes.length && !t.business.list?.length && !t.journeys.drafts?.length
      : role === "broker"
        ? info.editable
        : true;
  const fresh =
    available &&
    !hasMessages &&
    !t.journeys.cases.length &&
    !homes.length &&
    !t.business.demand &&
    !t.business.broker &&
    !info.started;
  return {
    role,
    title,
    action,
    more,
    note:
      role === "seller" && homes[0]?.body.viewingTime
        ? "仅自己可见，预约需逐次确认。要清空时段，请到「我的房屋」修改。"
        : notes[role],
    available,
    fresh,
    values,
    basic: basic[role].map(describe),
    optional: optional[role].map(describe),
  };
}
function intakeText(role: Role, values: Values) {
  const lines: string[] = [];
  for (const [key, label] of allFields(role)) {
    let v = values[key]?.trim().replace(/[\r\n]+/g, " ");
    if (!v) continue;
    if (role === "buyer" && key === "budget" && /^\d+(?:\.\d+)?(?:万元?)?$/.test(v))
      v = Number.parseFloat(v) + "万左右";
    if (role === "buyer" && key === "size" && /^\d+(?:\.\d+)?(?:平方米|平米|平|㎡)?$/.test(v))
      v = Number.parseFloat(v) + "平左右";
    if (/^\d+(?:\.\d+)?(?:[-至到~]\d+(?:\.\d+)?)?$/.test(v)) {
      if (key === "size") v += "平";
      if (["budget", "askingWan", "netWan"].includes(key)) v += "万";
      if (key === "rooms") v += "房";
      if (key === "commuteTime") v += "分钟";
    }
    lines.push(label + "：" + v);
  }
  return lines.length ? [labels[role][0], ...lines, labels[role][3]].join("\n") : "";
}

export function prepareIntake(role: Role, values: Values, count: number) {
  const invalid = (error: string) => ({ text: "", error });
  const text =
    intakeText(role, values) || (role === "seller" && count ? "房屋信息\n保存到我的房屋" : "");
  if (role === "buyer" && !values.city?.trim())
    return invalid("请填写找房城市，或直接告诉小安你想住哪里");
  if (
    role === "buyer" &&
    values.kind?.trim() &&
    !["不限", "新房", "二手房"].includes(values.kind.trim())
  )
    return invalid("房源类型请填新房、二手房或不限");
  if (
    role === "seller" &&
    [values.askingWan, values.netWan].some(
      (v) =>
        v?.trim() &&
        (!/^\d{1,6}(?:\.\d+)?\s*(?:万元?)?$/.test(v.trim()) || Number.parseFloat(v) <= 0),
    )
  )
    return invalid("挂牌价和到手价请按万元填写正数");
  if (role === "seller" && (values.viewingTime?.trim().length || 0) > 400)
    return invalid("可看时间请控制在 400 字以内");
  if (hasContact(text)) return invalid("请勿填写证件号码或联系方式");
  if (!text) return invalid("填一项就可以开始，也可以直接和小安聊");
  if (role === "broker" && count) return invalid("请移除附件，在审核页上传证件照片");

  return { text, error: "" };
}

export function sellerCompletenessHint(values: Values, attachmentCount: number): string {
  const filled = Object.values(values).some((v) => Boolean(v?.trim())) || attachmentCount > 0;
  if (!filled) return "";
  const missing: string[] = [];
  if (!values.city?.trim()) missing.push("城市");
  if (!values.community?.trim()) missing.push("小区/地址");
  if (!values.size?.trim()) missing.push("面积");
  if (!values.rooms?.trim()) missing.push("户型");
  if (!values.askingWan?.trim() && !values.netWan?.trim()) missing.push("挂牌或到手价");
  if (!attachmentCount) missing.push("实拍照片");
  if (missing.length < 2) return "";
  return `如果把${missing.slice(0, 3).join("、")}等更多卖房信息给到小安，小安可以帮你更快找到合适的买家哦`;
}
