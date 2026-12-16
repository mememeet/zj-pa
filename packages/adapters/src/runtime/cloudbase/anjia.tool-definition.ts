import type { ConnectorTool } from "@rakazo/adapter-kit";
export const actionDetails: Record<string, { label: string; channel: string; input: string }> = {
  create: { label: "保存找房需求", channel: "business", input: "{text:用户明确表达的需求原文}" },
  save: {
    label: "更新找房条件",
    channel: "business",
    input: "{demand:当前需求id,revision:当前需求版本,fields:{budget,rooms,commute,area}}",
  },
  confirm: {
    label: "共享找房需求",
    channel: "business",
    input: '{demand,revision,city,audience:"approved_city_brokers"}',
  },
  draftCreate: {
    label: "新建房屋草稿",
    channel: "journey",
    input: "{data:{title,city,area,rooms,price:万元数值,facts,evidence_ref,auto_reply:布尔}}",
  },
  draftSave: {
    label: "修改房屋草稿",
    channel: "journey",
    input: "{draft,revision,data:{title,city,area,rooms,price,facts,evidence_ref,auto_reply}}",
  },
  draftSubmit: {
    label: "提交房屋审核",
    channel: "journey",
    input: "{draft,revision,data:{}}；房屋身份、处置权、共享授权必须本人复核",
  },
  open: {
    label: "发起房源咨询",
    channel: "journey",
    input: "{listing,demand,demand_revision,data:{consult_consent:true,question}}",
  },
  book: {
    label: "提出看房预约",
    channel: "journey",
    input: "{case,revision,data:{time:含时区的未来ISO8601时间}}",
  },
  bookingReply: {
    label: "回复看房预约",
    channel: "journey",
    input: '{case,revision,data:{decision:"confirm"|"counter"|"cancel",time:改期时必填ISO8601}}',
  },
  bookingAccept: {
    label: "接受改期",
    channel: "journey",
    input: "{case,revision,data:{accept:true}}",
  },
  visit: { label: "提交看房反馈", channel: "journey", input: "{case,revision,data:{text}}" },
  humanAnswer: {
    label: "提交本人核实答复",
    channel: "journey",
    input:
      "{case,revision,data:{text,field_path?:关联房屋字段路径,structured_value?:结构化值,sync_to_profile?:布尔(默认true同步至房源档案)}}",
  },
  message: { label: "发送共同会话消息", channel: "journey", input: "{case,revision,data:{text}}" },
  terms: {
    label: "提出交易条件",
    channel: "journey",
    input: "{case,revision,data:{price:万元数值,conditions}}",
  },
  termsConfirm: {
    label: "确认同版交易条件",
    channel: "journey",
    input: "{case,revision,data:{version:当前terms.version}}",
  },
  delegate: {
    label: "授权经纪协助",
    channel: "journey",
    input: "{case,revision,data:{broker:审核经纪人id,consent:true}}",
  },
  jointConsent: {
    label: "授权共同会话",
    channel: "journey",
    input: "{case,revision,data:{consent:true}}",
  },
  revoke: { label: "撤回经纪授权", channel: "journey", input: "{case,revision,data:{reason}}" },
  resume: {
    label: "恢复自主找房",
    channel: "journey",
    input: "{case,revision,data:{consent:true}}",
  },
  connectConfirm: {
    label: "确认建立联系",
    channel: "journey",
    input: "{case,revision,data:{consent:true}}",
  },
  handling: {
    label: "选择办理方式",
    channel: "journey",
    input: '{case,revision,data:{mode:"self"|"broker",broker:经纪人id,scope,fee:服务费}}',
  },
  serviceReply: {
    label: "回复办理委托",
    channel: "journey",
    input: '{case,revision,data:{side:"buyer"|"seller",accept:布尔}}',
  },
  serviceProgress: {
    label: "更新办理进展",
    channel: "journey",
    input: '{case,revision,data:{side:"buyer"|"seller",text}}',
  },
  serviceAck: { label: "确认办理完成", channel: "journey", input: "{case,revision,data:{}}" },
  resultConfirm: {
    label: "确认交割结果",
    channel: "journey",
    input: "{case,revision,data:{}}；必须本人核实四项凭据",
  },
};
const object = (properties: Record<string, unknown> = {}, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const text = { type: "string" };
const sellerFields = object({
  city: text,
  area: text,
  block: text,
  community: text,
  size: text,
  rooms: text,
  features: text,
  plan: text,
  amount: { type: "string", description: "本轮明确说的总价，保留万单位；只补充价格类型时省略。" },
  priceKind: { type: "string", enum: ["到手价", "挂牌价"] },
  replaceFeatures: { type: "boolean" },
  orientation: { type: "string", description: "朝向与南北通透原文" },
  floor: { type: "string", description: "所在楼层/高中低区/总层高原文" },
  elevator: { type: "string", description: "电梯有无及梯户比原文" },
  kitchen: { type: "string", description: "厨房布局、明厨、通燃气或厨电原文" },
  bathroom: { type: "string", description: "卫生间明卫及干湿分离原文" },
  balcony: { type: "string", description: "单双阳台、封窗或上下水原文" },
  decoration: { type: "string", description: "装修等级与翻新年份原文" },
  sunlight: { type: "string", description: "实际采光与窗外遮挡原文" },
  noise: { type: "string", description: "早晚噪声及周边干扰原文" },
  leakage: { type: "string", description: "渗漏、返潮发霉或维修史原文" },
  communityEnv: { type: "string", description: "小区环境、绿化或人车分流原文" },
  parking: { type: "string", description: "车位与充电桩（已装/预留）原文" },
  propertyFee: { type: "string", description: "物业公司、物业费或能源费原文" },
  ownership: { type: "string", description: "产权性质及满二/满五/唯一原文" },
  hukouSchool: { type: "string", description: "户口在籍及学区名额占用原文" },
  mortgageLease: { type: "string", description: "抵押按揭及自住/空置/租赁原文" },
  includedItems: { type: "string", description: "是否含车位及留存家具家电原文" },
  showingTime: { type: "string", description: "可预约看房时段原文" },
});
export const proposalActions = {
  buyer: [
    "create",
    "save",
    "confirm",
    "accept",
    "withdraw",
    "ask",
    "open",
    "book",
    "bookingAccept",
    "visit",
    "terms",
    "termsConfirm",
    "delegate",
    "jointConsent",
    "revoke",
    "resume",
    "connectConfirm",
    "message",
    "handling",
    "serviceAck",
    "resultConfirm",
    "reconfirm",
    "close",
    "intent",
    "brokerConnect",
    "brokerConfirm",
    "brokerMessage",
  ],
  seller: [
    "answer",
    "unlist",
    "humanAnswer",
    "bookingReply",
    "visit",
    "terms",
    "termsConfirm",
    "delegate",
    "jointConsent",
    "revoke",
    "connectConfirm",
    "message",
    "handling",
    "serviceAck",
    "resultConfirm",
    "reconfirm",
    "close",
    "brokerConnect",
    "brokerConfirm",
    "brokerMessage",
  ],
  broker: [
    "applyBroker",
    "offer",
    "brokerUpdate",
    "draftCreate",
    "serviceReply",
    "serviceProgress",
    "brokerConfirm",
    "brokerMessage",
    "message",
  ],
} as const;
export function anjiaTools(
  role: "buyer" | "seller" | "broker",
  source: "chat" | "journey",
  capabilities?: {
    hasDemand: boolean;
    hasCases: boolean;
    automatic?: boolean;
    brokerApproved?: boolean;
  },
): ConnectorTool[] {
  if (source === "journey")
    return [
      {
        name: "read_authorized_context",
        label: "读取已授权资料",
        description:
          "读取当前事项、当前版本和有效授权限定的上下文。只使用这里的资料，未知信息交给本人核实。",
        inputSchema: object(),
        readOnly: true,
      },
      {
        name: "search_authorized_candidates",
        label: "查找授权候选",
        description: "读取本事项已授权的候选与条件，不扩大共享范围。",
        inputSchema: object(),
        readOnly: true,
      },
    ];
  const initialDemand = role === "buyer" && capabilities?.hasDemand === false;
  const actions = proposalActions[role].filter(
    (action) =>
      actionDetails[action] &&
      !(capabilities?.automatic && role === "buyer" && ["create", "save"].includes(action)) &&
      (!initialDemand || action === "create"),
  );
  const tools: ConnectorTool[] = [
    {
      name: "describe_action",
      label: "核对操作格式",
      description:
        "拟定操作前读取该动作的准确参数和确认事项。不能编造编号、版本或用户未提供的事实。",
      inputSchema: object(
        {
          action: {
            type: "string",
            enum: actions,
          },
        },
        ["action"],
      ),
      readOnly: true,
    },
    {
      name: "inspect_anjia",
      label: "查看安家进展",
      description:
        role === "seller"
          ? "每轮先把当前房屋本轮新增或修正的信息按原文填入 home，同时核对现有房屋。无补充传空对象。房屋随回复自动保存，禁止重复提议保存记忆。"
          : "先核对当前条件和审核进展。只将本人本轮新增或修改的条件原文填入 profile，无补充传空对象，临时查询传 temporary 为 true。",
      inputSchema:
        role === "seller"
          ? object({ home: sellerFields }, ["home"])
          : object(
              {
                profile: object({
                  city: text,
                  area: text,
                  temporary: { type: "boolean" },
                  ...(role === "buyer"
                    ? {
                        rooms: text,
                        budget: text,
                        size: text,
                        commute: text,
                        preferences: text,
                        dealBreakers: {
                          type: "string",
                          description: "明确避坑红线原文，如不要一楼/避开高架",
                        },
                        kitchenPref: {
                          type: "string",
                          description: "厨房偏好原文，如明厨/U型厨房",
                        },
                        orientationPref: { type: "string", description: "朝向与楼层偏好原文" },
                        communityPref: {
                          type: "string",
                          description: "小区环境、车位充电或物业偏好原文",
                        },
                        deferSearch: { type: "boolean", description: "本人要求先别查时填 true" },
                      }
                    : { name: text, organization: text }),
                }),
              },
              ["profile"],
            ),
      readOnly: true,
    },
    {
      name: "read_case",
      label: "查看事项",
      description: "读取当前助理可访问的具体事项与当前版本。",
      inputSchema: object({ id: text }, ["id"]),
      readOnly: true,
    },
    {
      name: "read_material",
      label: "读取素材",
      description: "读取当前助理拥有的文本素材。不可读格式会说明原因，不能假称已读。",
      inputSchema: object({ id: text }, ["id"]),
      readOnly: true,
    },
    {
      name: "propose_action",
      label: "整理待确认事项",
      description:
        "整理一个需要本人核对确认的动作。此工具只创建建议，不执行发布、共享、预约或交易确认。input 中使用 inspect_anjia/read_case 返回的当前编号与版本。支付、运营核验及交割凭据不能由工具代办。",
      inputSchema: object(
        {
          action: {
            type: "string",
            enum: actions,
          },

          assistantTitle: {
            type: "string",
            maxLength: 24,
            description:
              "自动概括这段讨论的简短助理名称，例如区域和找房偏好；不征询命名，不写建议状态。",
          },
          input: initialDemand
            ? object(
                {
                  text: {
                    type: "string",
                    maxLength: 1000,
                    description:
                      "用户明确表达的找房需求完整原文，包含城市、区域、预算、户型、通勤。",
                  },
                },
                ["text"],
              )
            : { type: "object", additionalProperties: true },
        },
        ["action", "input", "assistantTitle"],
      ),
      readOnly: false,
    },
    {
      name: "propose_memory",
      label: "整理记忆",
      description: "建议把用户明确提供的偏好存到当前助理的私人记忆，由本人确认后保存。",
      inputSchema: object(
        {
          text: { type: "string", maxLength: 1000 },
          assistantTitle: {
            type: "string",
            maxLength: 24,
            description: "自动概括当前讨论的简短助理名称，不向用户征询命名。",
          },
        },
        ["text", "assistantTitle"],
      ),
      readOnly: false,
    },
  ];
  if (role === "buyer")
    tools.push(
      {
        name: "find_properties",
        label: "查找房源",
        description:
          "仅在城市、预算、户型或面积齐备且有变化时主动查一次。提前查或临时查必须提供本人本轮明确要求查房的原话。参考资料不能当作已核实挂牌或直接预约对象。",
        inputSchema: object(
          {
            city: text,
            district: text,
            query: text,
            requestQuote: {
              type: "string",
              description: "主动要求看房源的原文，如先看看。只有地点或户型不算要求查询。",
            },
          },
          ["city"],
        ),
        readOnly: true,
      },
      {
        name: "read_property",
        label: "查看房源资料",
        description: "读取资料库房源的公开详情；使用 find_properties 返回的资料编号。",
        inputSchema: object({ key: text }, ["key"]),
        readOnly: true,
      },
    );
  if (
    capabilities?.automatic &&
    (initialDemand || (role === "broker" && !capabilities.brokerApproved))
  )
    return tools.filter((t) => !["describe_action", "propose_action"].includes(t.name));
  return tools;
}
