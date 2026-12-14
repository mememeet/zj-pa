const { displayedItems, propertyOrder, selectPictures } = require("./property-visuals");
const { PublicError, normalize } = require("./business");
// The rules route questions to reviewed fields. Unknowns and compound requests
// remain with the agent, which has access to the same project evidence.
const topics = [
  ["物业费", /物业费|物业管理费/],
  ["物业公司", /哪家物业|物业公司|物业是谁|谁管物业/],
  ["车位", /车位|停车位|停车场/],
  ["充电", /充电|装桩/],
  ["地库", /地下几层|地下车库|地库/],
  ["交付", /交房|交付|什么时候拿房/],
  ["交通", /地铁|轨交|地铁站|交通/],
  ["地址", /地址|具体位置|在哪儿|在哪里/],
  ["开发商", /开发商|谁开发/],
  ["楼间距", /楼间距|栋距/],
  ["层高", /层高/],
  ["容积率", /容积率/],
  ["绿化", /绿地率|绿化/],
  ["楼栋", /楼栋|几栋|多少栋|多少户|总户数|栋数|几幢/],
  ["电梯", /电梯|梯户/],
  ["得房率", /得房率/],
  ["阳台", /阳台|露台|飘窗/],
  ["人车分流", /人车分流/],
  ["出入口", /出入口|大门|几个门/],
  ["园林", /园林|绿植|树种|景观/],
  ["建筑设计", /建筑设计/],
  ["外立面", /外立面/],
  ["施工", /施工单位|谁施工|承建/],
  ["配套", /商业配套|邻里中心/],
  ["会所", /会所/],
  ["保障房", /保障房/],
  ["无障碍", /无障碍/],
  ["保修", /保修/],
  ["装修", /毛坯|装修|精装/],
  ["学区", /对口|学校|学区/],
  ["产权", /产权年限|土地年限/],
  ["面积", /占地|总建面|总建筑面积/],
  ["厨房", /厨房/],
  ["主卧", /主卧/],
  ["户型", /户型|房型|几房|几室|[三四34]房|[三四34]室/],
];
function resolveGuide(text, state, guides) {
  if (!text || !guides?.length) return;
  const matches = (s) =>
    guides.filter((g) => [g.name, ...g.aliases].some((a) => a && s.includes(a)));
  const named = matches(text);
  const ord = propertyOrder(text);
  if (named.length > 1 || ord === null) return;
  const items = displayedItems(state);
  if (ord) {
    const card = items.find((item) => item.ord === ord);
    return guides.find(
      (g) => card && g.item_key === card.key && (!named.length || named.includes(g)),
    );
  }
  if (named.length) return named[0];
  const last = state.messages.findLast((m) => m.kind === "assistant");
  const previous = matches(last?.body || "");
  if (previous.length > 1) return;
  const selected = items.find((i) => i.focus_id) || (items.length === 1 ? items[0] : undefined);
  if (previous.length) {
    if (selected && previous[0].item_key !== selected.key) return;
    if (
      items.some(
        (i) =>
          i.key !== previous[0].item_key && i.title && last.body.includes(i.title.split(" · ")[0]),
      )
    )
      return;
    return previous[0];
  }
  return selected && guides.find((g) => g.item_key === selected.key);
}

// A known topic in a longer request is insufficient. Only answer from the
// guide when every part is a subject, field, or simple factual qualifier.
function simpleFact(text, guide) {
  let rest = text;
  for (const name of [guide.name, ...(guide.aliases || [])].sort((a, b) => b.length - a.length))
    rest = rest.replace(name, "");
  rest = rest.replace(/第[一二两三123](?:个|套|项|处|家|款|间|座|盘)/gu, "");
  for (const [, topic] of topics) rest = rest.replace(new RegExp(topic.source, "gu"), "");
  return !rest.replace(
    /(?:这个|那个|这套|那套|它|项目|楼盘|小区|这里|请问|再问|想知道|想看|看看|看下|一下|还有|有多少|多少|什么|时候|哪里|在哪|何时|哪家|哪种|哪些|几种|几平|几卫|几层|几套|几个|多大|多高|有没有|是|有|能看|和|及|跟|与|的|呢|吗|啊|那|这|图|照片|示意|分布|总数|面积|朝向|约|\d{2,3}(?:\.\d+)?\s*(?:平米?|㎡)|[\s，、。！？,?！])/gu,
    "",
  );
}
function guideAnswer(text, guide) {
  if (!guide?.facts || !Array.isArray(guide.units) || !guide.citation || !text || text.length > 82)
    return;
  const scoped = scopedAnswer(text, guide);
  if (scoped) return scoped;
  if (
    !simpleFact(text, guide) ||
    /预约|联系|帮我找|查查|找房|委托|申请|提交|发给|挂牌|我的|不想|不要|暂时|对比|比较|哪个好|值不值|最新政策|首付|贷款|税费|中介费|备案|合同条款|[0-9]{7}|在售|库存|还有房|实拍|视频|外观图/.test(
      text,
    )
  )
    return;
  const facts = guide.facts;
  let keys = topics.filter(([, re]) => re.test(text)).map(([key]) => key);
  if (!keys.length || keys.length > 4) return;
  if (
    /预算|不考虑|通勤|能买|总共要|推荐|选哪|有哪几个|找一|看看别的|换一|我要|我想买|我想卖|有房源|付款|贷款|转让|提交|房价|月供/.test(
      text,
    )
  )
    return;
  if (
    /三[房室]|四[房室]|[34][房室]/.test(text) &&
    !/户型|几平|面积|多大|哪种|哪些|有没有|有吗|有三房|有四房|多少平|有几种|几卫/.test(text)
  )
    return;
  if (
    /地铁|交通|楼栋|层高|交付|地址|物业费|物业公司|几栋|车位|容积率|绿化率|开发商|得房率/.test(
      text,
    ) &&
    !/户型|房型|几室|几房/.test(text)
  )
    keys = keys.filter((k) => k !== "户型");
  // A count of parking spaces and an accessible entrance provide no
  // evidence about accessible parking spaces.
  if (keys.includes("无障碍") && keys.includes("车位")) return;
  if (keys.includes("学区") && !facts["学区"] && keys.length === 1)
    return {
      view: "facts",
      reply: guide.name + "暂无可核实的对口学校资料。请按具体门牌核对当年区教育部门公示。",
    };
  if (/(?:费用|租金|价格|多少钱|买断|月租|售价|单价|总价)/.test(text) && !keys.includes("物业费"))
    return;
  if (/^(?:.{0,30})[几多]分钟|步行|公交|路线|几号口/.test(text)) return;
  if (keys.includes("厨房") || keys.includes("主卧")) {
    if (
      !facts["厨房"] ||
      !/在哪|位置|朝向|哪边/.test(text) ||
      /(?:1[1-9]\d|[2-9]\d{2})\s*(?:平|㎡)|[AB]\s*户型/i.test(text)
    )
      return;
    keys = keys.filter((x) => !["地址", "户型"].includes(x));
  }
  if (keys.includes("充电") && /充电车位/.test(text) && !text.includes("总数"))
    keys = keys.filter((k) => k !== "车位");
  if (
    /图|照片|相册|示意/.test(text) &&
    !keys.some((k) => ["交通", "户型", "厨房", "主卧", "楼栋"].includes(k))
  )
    return;
  const areas = [...text.matchAll(/(\d{2,3}(?:\.\d+)?)\s*(?:平|㎡)/g)];
  if (areas.length > 1) return;
  let view =
    keys.includes("厨房") || keys.includes("主卧")
      ? "plan_rooms"
      : keys.includes("楼栋")
        ? "site"
        : keys.includes("户型")
          ? "floorplan"
          : keys.includes("交通") || keys.includes("地址")
            ? "location"
            : keys.includes("外立面")
              ? "rendering"
              : "facts";
  const lines = keys.map((k) => {
    let value = facts[k];
    if (k === "户型" && guide.units.length) {
      const count = /三[房室]|3[房室]/.test(text) ? 3 : /四[房室]|4[房室]/.test(text) ? 4 : null;
      const size = Number(areas[0]?.[1]);
      const candidates = guide.units.filter((u) => !count || u.rooms === count);
      const units = candidates.filter((u) => !size || (size >= u.min && size <= u.max));
      if (view === "floorplan" && (size || count || units.some((u) => u.picture !== undefined))) {
        // Persist the selected sizes with the read so earlier turns keep their own images.
        view = planView(guide, units);
      }
      const historic =
        /旧稿|早期/.test(text) ||
        (!units.length && facts["户型"]?.includes("早期") && facts["户型"].includes(String(size)));
      if (!units.length && facts["面积差异"] && /95|97/.test(text)) return facts["面积差异"];
      if (!units.length && !historic) return "没有对应面积和房数的已核资料，不能据此判断是否在售";
      if ((count || size) && units.length && !historic)
        value = units
          .map(
            (u) =>
              u.code +
              " " +
              u.min +
              (u.max !== u.min ? "–" + u.max : "") +
              "㎡ " +
              u.rooms +
              "房" +
              u.halls +
              "厅" +
              u.baths +
              "卫" +
              (u.citation ? "（" + u.citation + "）" : ""),
          )
          .join("、");
      if (facts["面积差异"] && /95|97/.test(text)) value += "。" + facts["面积差异"];
    }
    if (!value) return k + "尚未核实";
    if (
      value.startsWith(k) ||
      [
        "厨房",
        "主卧",
        "绿化",
        "交付",
        "车位",
        "地库",
        "户型",
        "楼栋",
        "交通",
        "出入口",
        "得房率",
        "面积",
        "人车分流",
        "学区",
        "无障碍",
        "配套",
      ].includes(k)
    )
      return value;
    return (
      k +
      (/^(?:以|按|待|暂无|尚未|尚待)/.test(value)
        ? ""
        : /^(?:历史资料|资料存在)/.test(value)
          ? " · "
          : "为") +
      value
    );
  });
  if (
    !keys.some((k) => facts[k]) &&
    !keys.some((k) => ["物业费", "学区", "交付", "车位", "物业公司"].includes(k))
  )
    return;

  if (facts.供应) lines.push(facts.供应);
  return {
    view,
    reply: guide.name + "\n" + lines.join("。") + "。\n资料来自" + guide.citation + "。",
  };
}
const knowledgeTopics = [
  ...topics.map(([key]) => key),
  "厨房开窗",
  "采光",
  "朝向",
  "暗卫",
  "价格",
  "供应",
  "面积差异",
];

function planView(guide, units) {
  // Existing media matches size ranges, not layout codes. A shared range
  // cannot identify a specific plan. A null picture explicitly opts out.
  const sizes = units
    .filter(
      (u) =>
        u.picture !== null &&
        !guide.units.some((other) => other !== u && u.min === other.min && u.max === other.max),
    )
    .map((u) => u.min + "-" + u.max);
  return sizes.length ? "floorplan:" + sizes.join(",") : "facts";
}

const exactTopics = topics.map(([topic, re]) => [
  topic,
  new RegExp("^(?:" + re.source + ")(?:多少|是多少|在哪|在哪里|怎么样)?$", "u"),
]);
const questions = [
  ["厨房开窗", /^厨房(?:有无|有没有|有|带|是否有|是否带|能否开|能开|开)窗(?:户)?$/u],
  ["暗卫", /^(?:有无|有没有|有|是不是|是否有)?(?:暗卫|明卫)$|^卫生间(?:有没有|有|带)窗(?:户)?$/u],
  ["采光", /^(?:采光|日照)(?:如何|怎么样|好吗|好不好)?$/u],
  ["朝向", /^(?:朝向|朝哪边|朝哪个方向|什么朝向|朝向如何|朝向是什么)$/u],
  [
    "供应",
    /^(?:现在|目前|今天)?(?:还有房|还有房源|有房源|有房|还在售|在售|还在卖|是否在售|卖完了)$/u,
  ],
  ["价格", /^(?:现在|目前|今天)?(?:房价|价格|单价|总价|售价|报价)(?:多少|是多少|多少钱)?$/u],
  ["联系", /^(?:能|可以|能不能|能否)联系(?:房东|业主|卖家)$/u],
  ["学区", /^(?:有|能保证|能否保证)?(?:学校|对口学校|对口哪所学校|入学|学区资格|学区)$/u],
  ["装修", /^(?:装修|装修标准|装修怎么样)$/u],
  ["配套", /^(?:周边)?配套(?:有哪些|怎么样)?$/u],
];

function scopedAnswer(text, guide) {
  let q = text.trim();
  for (const name of [guide.name, ...(guide.aliases || [])].sort((a, b) => b.length - a.length))
    if (name && q.startsWith(name)) {
      q = q.slice(name.length);
      break;
    }
  q = q
    .replace(
      /^(?:第[一二两三123](?:个|套|项|处|家|款|间|座|盘)|这个项目|这个楼盘|这个户型|这套房|这套|它|项目)?的?/u,
      "",
    )
    .replace(/[？?。！!]+$/u, "")
    .replace(/[吗呢啊]$/u, "")
    .replace(/\s+/gu, "");
  const subject = q.match(
    /^(?:(\d{1,4})号楼|([A-Z][A-Z0-9-]{0,11})户型|(?:约)?(\d{2,4}(?:\.\d+)?)(?:平米?|㎡)(?:户型)?)的?/iu,
  );
  if (subject) q = q.slice(subject[0].length);
  const [, building, code, size] = subject || [];
  const layout = !!(size || code);
  const units = layout
    ? guide.units.filter((u) =>
        code ? u.code === code.toUpperCase() : +size >= u.min && +size <= u.max,
      )
    : [];
  const unit = units.length === 1 ? units[0] : undefined;
  const scope = building
    ? building + "号楼"
    : unit
      ? unit.code + "户型"
      : layout
        ? subject[0].replace(/的$/u, "")
        : "";
  const { facts } = guide;
  const answer = (line, view = "facts") => ({
    view,
    reply:
      guide.name +
      (scope ? " · " + scope : "") +
      "\n" +
      line +
      "。\n资料来自" +
      guide.citation +
      "。",
  });
  if (
    layout &&
    /^(?:户型图|房型图|图|几房|几室|几卫|户型|房型)?$/u.test(q) &&
    (code || q || /户型/.test(subject[0]))
  ) {
    if (!unit) return answer("没有唯一匹配的已核户型，请确认户型编号");
    return answer(
      unit.min +
        (unit.min === unit.max ? "" : "–" + unit.max) +
        "㎡ " +
        unit.rooms +
        "房" +
        unit.halls +
        "厅" +
        unit.baths +
        "卫" +
        (unit.citation ? "（" + unit.citation + "）" : ""),
      planView(guide, units),
    );
  }
  let topic = questions.find(([, re]) => re.test(q))?.[0];
  if (!topic) {
    const match = exactTopics.find(([, re]) => re.test(q))?.[0];
    if (match && (subject || facts["本套·" + match])) topic = match;
  }
  if (!topic) return;
  if (topic === "联系") return answer("项目资料无法确认房东联系方式，请先核实在售情况和授权联系人");
  if (topic === "学区")
    return answer(
      (!subject && facts.学区 ? facts.学区 + "。" : "") +
        "学校配套不能确认入学资格，请按具体门牌核实当年区教育部门公示",
    );
  if (topic === "供应" || topic === "价格")
    return answer(
      (facts.供应 ? "历史记录仅供核对。" : "") +
        "项目资料无法确认当前" +
        (topic === "供应" ? "在售情况" : "报价") +
        "，请按具体房号核实最新销控和报价",
    );
  const field = scope ? scope + "·" + topic : topic;
  const value =
    layout && !unit ? undefined : !subject ? facts["本套·" + topic] || facts[field] : facts[field];
  const view = unit ? planView(guide, units) : "facts";
  if (value) return answer(topic + " · " + value, view);
  const next = building
    ? "请核对该楼栋的设计资料"
    : layout && !unit
      ? "请确认户型编号"
      : topic === "采光"
        ? "请核对楼层、遮挡和日照报告"
        : topic === "装修"
          ? "请核对交付标准和合同附件"
          : topic === "配套"
            ? "请核实现有设施及开放情况"
            : "请按具体户型核对标注图或现场确认";
  return answer(topic + "尚未核实，" + next, view);
}

async function dispatch(owner, op, arg, requestId, rpc) {
  if (
    op !== "projectQuestion" ||
    typeof owner !== "string" ||
    !owner.trim() ||
    owner.length >= 300 ||
    !arg ||
    typeof arg !== "object" ||
    Array.isArray(arg) ||
    !Object.keys(arg).every((k) => ["assistantId", "key", "question"].includes(k)) ||
    typeof arg.assistantId !== "string" ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(arg.assistantId) ||
    typeof arg.question !== "string" ||
    !arg.question.trim() ||
    arg.question.length > 82
  )
    throw new PublicError("请核对项目和问题。");
  const { assistantId, question } = arg;
  const { key } = normalize("catalogDetail", { key: arg.key });
  const state = await rpc(owner, "state", { assistantId }, requestId);
  if (state?.assistant?.id !== assistantId || state.assistant.role !== "buyer")
    throw new PublicError("请在自己的买房知己中查看。");
  const { result } = await rpc(
    owner,
    "businessRead",
    { assistantId, channel: "catalog", action: "catalogDetail", input: { key } },
    requestId,
  );
  if (result?.key !== key || result.status === "withdrawn")
    throw new PublicError("暂无可查的项目资料。");
  const guide = result.guide;
  const answer =
    propertyOrder(question) === undefined && guide?.citation && guideAnswer(question, guide);
  if (!answer)
    return { reply: "暂无可核实的对应资料，请确认项目和具体问题。", view: "facts", pictures: [] };
  const pictures = selectPictures(result.media || [], answer.view).map(({ kind, caption }) => ({
    kind,
    caption: caption || "",
  }));
  if (!pictures.length && (answer.view.startsWith("floorplan") || /图|照片|示意/.test(question)))
    answer.reply += "\n暂无对应的已核图片。";
  return { ...answer, pictures };
}
module.exports = { resolveGuide, guideAnswer, dispatch, knowledgeTopics };
