import type { Field } from "./details";

export const status = (value: string) =>
  ({
    draft: "草稿",
    pending: "待审核",
    published: "在售",
    withdrawn: "已下架",
    waiting: "等待对方",
    active: "进行中",
    consensus: "已达成共识",
    completed: "已完成",
    closed: "已结束",
    dispute: "核查中",
    approved: "已通过",
    returned: "待补正",
    suspended: "已暂停",
    rejected: "未通过",
    proposed: "待确认",
    countered: "待确认改期",
    confirmed: "已确认",
    canceled: "已取消",
    paid: "已支付",
    processing: "处理中",
    refund_review: "退款核查中",
    offered: "待接单",
    accepted: "已接单",
    declined: "未接单",
    queued: "等待执行",
    running: "正在处理",
    failed: "暂未完成",
  })[value] || "待核实";
export const names: Record<string, string> = {
  city: "城市",
  budget: "预算",
  rooms: "户型",
  commute: "交通要求",
  area: "区域",
  size: "面积",
  preferences: "其他偏好",
  dealBreakers: "避坑红线",
  kitchenPref: "厨房偏好",
  orientationPref: "朝向与楼层偏好",
  communityPref: "小区与车位偏好",
  price: "总价（万元）",
  conditions: "具体交易条件",
  scope: "服务范围",
  fee: "约定费用（元）",
  text: "内容",
  time: "预约时间（北京时间）",
  place: "会合地点",
  note: "补充说明",
  title: "房屋名称",
  facts: "已核实的房屋情况",
  name: "姓名",
  phone: "联系电话",
  visitTime: "方便看房时间",
  inquiryNote: "想咨询的问题",
  organization: "所属机构",
  verificationRef: "核验资料凭据",
  question: "想向卖家核实什么？",
  answer: "我的核实答复",
  reference: "凭据说明",
};
export const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
export const beijingTime = (value: unknown) => {
  const date = new Date(String(value));
  if (!Number.isFinite(date.getTime())) return "时间待核实";
  return (
    new Date(date.getTime() + 8 * 60 * 60 * 1000).toISOString().replace("T", " ").slice(0, 16) +
    "（北京时间）"
  );
};
export const fields = (keys: string[], values: Record<string, unknown> = {}): Field[] =>
  keys.map((key) => ({
    key,
    label: names[key] || "内容",
    value: String(values[key] ?? ""),
    required: true,
    type: ["price", "fee"].includes(key)
      ? "number"
      : key === "city"
        ? "city"
        : key === "area"
          ? "area"
          : key === "phone"
            ? "phone"
            : key === "time"
              ? "datetime"
              : [
                    "text",
                    "conditions",
                    "note",
                    "facts",
                    "answer",
                    "question",
                    "inquiryNote",
                  ].includes(key)
                ? "textarea"
                : "text",
  }));

export const titles: Record<string, string> = {
  my: "我的",
  trueSelfSpace: "真我空间",
  spaceRoom: "供需对接对话",
  credit: "我的信用分与社区公约",
  identity: "实名核验状态",
  systemMessages: "系统消息",
  overviewPermissions: "数据与授权",
  memories: "我的记忆",
  connections: "连接器",
  models: "模型服务",
  connector: "连接器",
  appearance: "外观",
  notifications: "通知偏好",
  progress: "安家事项",
  demand: "找房条件",
  properties: "匹配房源",
  propertyMap: "地图看房",
  listing: "房源详情",
  selected: "已选房源",
  verify: "核实在售情况",
  compare: "房源对比",
  mortgage: "房贷试算",
  seller: "我的房屋",
  brokerReviews: "经纪人入驻审核",
  broker: "经纪服务",
  case: "事项详情",
  assets: "我的素材",
};

export const linkIcons: Record<string, string> = {
  memories: "brain",
  trueSelfSpace: "compass",
  spaceRoom: "message-circle",
  appearance: "palette",
  notifications: "clock",
  connections: "grid-2x2",
  models: "plug",
  assets: "file-text",
  credit: "shield-check",
  identity: "user-round",
  systemMessages: "bell",
  overviewPermissions: "check-check",
  demand: "house",
  properties: "grid-2x2",
  seller: "building-2",
  broker: "briefcase-business",
  mortgage: "house",
};
