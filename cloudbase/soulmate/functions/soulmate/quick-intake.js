const { guideAnswer, resolveGuide } = require("./project-guide");
const { pickProperty } = require("./property-visuals");
const { profilePatch, lookupReady } = require("./intake");
const { homes, sellerReply } = require("./seller-home");
const { extractionMessages } = require("./quick-intake.prompt");

const { locationPrefix, knownBlock } = require("./intake-location");
const layout = /^[一二两三四五六七八九1-9][房室](?:[零一二两三四0-4]厅)?(?:[一二两三四1-4]卫)?$/u;

// Preserve the quoted values, including separators between consecutive features.
const feature =
  /^(?:南北通透|朝(?:南|东|西|北|东南|西南)|双阳台|有电梯|采光(?:好|很好)|(?:今年|去年|前年|20\d\d年)?(?:刚刚?|新近)?(?:精装(?:修)?|简装(?:修)?|装修(?:过|好|完)?|翻新(?:过)?))$/u;
function brokerAnswer(text) {
  const source = text.replace(/。$/, "");
  const identity = source.match(
    /^(?:我叫|我的姓名是|姓名[：:])([\p{Script=Han}]{2,5})[，,、\s]+(?:所属机构|所在公司|所属公司|公司|机构)(?:是|为|[：:])([\p{Script=Han}A-Za-z]{2,30}(?:公司|地产|房产|置业|机构|门店))$/u,
  );
  if (identity && !/不|或者|可能|还没|原来|之前/.test(source))
    return { name: identity[1], organization: identity[2] };
  return locationPrefix(source);
}

// Accept the complete answer or none of it. Ranges, corrections and ambiguous places need context.
function structuredAnswer(role, text, old) {
  if (role === "broker") return brokerAnswer(text);
  const fields = {};
  const source = old.size
    ? text.replace(
        /^((?:建筑)?面积)(?:说错|填错|写错|记错)了?[，,、\s]+(?:实际|应该)?(?:是|为)?(?=\d)/u,
        "$1",
      )
    : text;
  const parts = source.replace(/[。！]$/u, "").split(/[、，,；;。\s]+/u);
  if (
    role === "buyer" &&
    parts.length > 1 &&
    /^(?:请|帮我|麻烦)?(?:看看|查查|找找|查一下|找一下)(?:有没有|有)?(?:合适的|匹配的)?(?:房源)?吗?[？?]?$/.test(
      parts.at(-1),
    )
  )
    fields.search = parts.pop();
  if (role === "seller" && old.intake) {
    let start = parts.length;
    while (start > 0 && feature.test(parts[start - 1])) start--;
    if (start < parts.length) {
      if (old.features) return null;
      const features = parts.splice(start);
      fields.features = text.slice(
        text.indexOf(features[0]),
        text.lastIndexOf(features.at(-1)) + features.at(-1).length,
      );
      if (!parts.length) return fields;
    }
  }
  const [place, rooms, ...rest] = parts[0].split("的");
  const location = locationPrefix(place);
  if (location) {
    if (rest.length || (rooms !== undefined && !layout.test(rooms))) return null;
    if (
      old.city &&
      (old.city !== location.city ||
        (role === "seller" && old.area && location.area && old.area !== location.area))
    )
      return null;
    Object.assign(fields, location);
    if (rooms) fields.rooms = rooms;
    parts.shift();
  } else if (role === "seller" && !old.block && !old.community && knownBlock(old, parts[0])) {
    fields.block = parts.shift();
  }
  for (const part of parts) {
    let key;
    let value = part;
    if (layout.test(part)) key = "rooms";
    else if (role === "buyer" && /^[1-9]\d{0,3}(?:\.\d+)?(?:平米?|平方米|㎡|m²)左右$/iu.test(part))
      key = "size";
    else if (
      /^(?:建筑)?面积(?:是|为|改成|改为|调整到|更正为)?[1-9]\d{0,3}(?:\.\d+)?(?:平米?|平方米|㎡|m²)$/iu.test(
        part,
      ) ||
      /^[1-9]\d{0,3}(?:\.\d+)?(?:平米?|平方米|㎡|m²)$/iu.test(part)
    ) {
      key = "size";
      value = part.replace(/^\D+/u, "");
    } else if (
      role === "buyer" &&
      /^(?:(?:总价预算|预算|总价)(?:是|为|改成|改为|调整到|更正为)?)?[1-9]\d{0,5}(?:\.\d+)?万元?$/u.test(
        part,
      )
    ) {
      key = "budget";
      value = part.replace(/^\D+/u, "");
    } else if (role === "seller" && /^(到手价|挂牌价)[1-9]\d{0,5}(?:\.\d+)?万元?$/u.test(part)) {
      if (fields.priceKind) return null;
      fields.priceKind = part.slice(0, 3);
      key = "amount";
      value = part.slice(3);
    } else if (role === "seller" && /^[1-9]\d{0,5}(?:\.\d+)?万元?$/u.test(part)) key = "amount";
    else if (role === "seller" && /^(到手价|挂牌价)$/u.test(part)) key = "priceKind";
    else if (role === "buyer" && /^(?:不考虑通勤|通勤不限|通勤不限制)$/u.test(part))
      key = "commute";
    else return null;
    if (fields[key]) return null;
    fields[key] = value;
  }
  return fields;
}
function nextQuestion(role, f) {
  if (role === "broker") {
    if (!f.city) return "你主要在哪个城市、哪些区域提供经纪服务？";
    if (!f.area) return "你主要服务哪些区域？";
    if (!f.name && !f.organization) return "你的姓名和所属机构是？";
    if (!f.name) return "你的姓名是？";
    if (!f.organization) return "你在哪家机构工作？";
    return "姓名和机构已填好，无需重填。点「补充核验资料」，填好核验凭据并同意服务约定，再点「提交审核」。";
  }
  if (role === "buyer") {
    if (!f.city) return "你想在哪个城市买房？";
    if (!f.rooms && !f.size) return "想要几房，面积大概多大？";
    if (!f.budget) return "总价预算大概多少？";
    return "要按这些条件看看房源吗？";
  }
  if (!f.city) return "这套房在哪个城市？";
  if (!f.block && !f.community)
    return f.size ? "房子在哪个板块或小区？" : "房子在哪个板块或小区，面积大概多少？";
  if (!f.size) return "这套房面积大概多少？";
  if (!f.rooms) return "房子的户型是怎样的？";
  if (f.unclassifiedWan) return `${f.unclassifiedWan}万是你希望的到手价，还是对外挂牌价？`;
  if (!f.netWan && !f.askingWan) return "你打算卖多少钱？请注明是到手价还是挂牌价。";
  if (!f.features) return "这套房有哪些你想重点介绍的优点？";
  return "你希望什么时候卖出这套房？";
}
function lookupText(result) {
  if (result?.ok === false || result?.deferred) return "这次没查到结果，请稍后重试。";
  const counts = [];
  if (result?.notice) return "匹配资料较多，可以在找房需求里查看。";
  const refs = result?.reference?.total ?? result?.reference?.list?.length;
  const listings = result?.authorizedListings?.length;
  if (
    refs &&
    !listings &&
    result.reference.list?.length &&
    result.reference.list.every((x) => x.availability)
  )
    return "这批资料有售完提示，不能确认仍有房源。可以调整找房条件再看。";
  if (refs) counts.push(`${refs}条参考资料`);
  if (listings) counts.push(`${listings}套授权挂牌房源`);
  const pending = result?.reference?.pending || [];
  if (
    refs &&
    !listings &&
    result.applied?.bedrooms &&
    result.reference.list?.some((x) => x.units?.length)
  ) {
    return (
      "查到" +
      refs +
      "条含" +
      result.applied.bedrooms +
      "房的项目资料。起价是项目参考价，具体户型总价和在售情况待核实。"
    );
  }
  if (counts.length) return `查到${counts.join("和")}。${refs ? "实际在售情况待核实。" : ""}`;
  if (pending.length) {
    const missing = new Set();
    for (const row of pending) {
      if (result.applied?.bedrooms && !row.bedrooms) missing.add("户型");
      if (result.applied?.max_price_wan && !row.price_min_wan) missing.add("价格");
      if (
        (result.applied?.min_area_sqm && !row.area_max_sqm) ||
        (result.applied?.max_area_sqm && !row.area_min_sqm)
      )
        missing.add("面积");
    }
    return `${result.applied?.district || result.applied?.city || "当地"}有${pending.length}条资料可以先看，${[...missing].join("、") || "部分条件"}还需核实。`;
  }
  if (refs === 0 && listings === 0)
    return result.applied?.district
      ? "当前资料里暂时没有匹配的房源。要看看邻近区域吗？"
      : "当前资料里暂时没有匹配的房源。要调整找房条件吗？";
  return "房源查询暂时没有返回完整结果，请稍后再试。";
}
async function quickIntake({ job, context }, extract) {
  if (job.source !== "chat" || job.checkpoint || !context.connection) return null;
  const state = context.state,
    { role } = state.assistant;
  const { business, journeys } = state;
  if (
    !["buyer", "seller", "broker"].includes(role) ||
    journeys?.cases?.length ||
    state.assets?.length ||
    state.proposals?.some((p) => p.status === "pending") ||
    state.steps?.some((s) => s.job_id === job.id)
  )
    return null;
  const questionId = state.runs.find((r) => r.id === job.id)?.message_id;
  const question = state.messages
    .find((m) => m.kind === "user" && m.id === questionId)
    ?.body?.trim();
  const selectedGuide = resolveGuide(question, state, context.guides);
  const answer = guideAnswer(question, selectedGuide);
  if (answer) {
    return {
      direct: true,
      payload: {},
      readKey: role === "buyer" ? selectedGuide.item_key : undefined,
      guideView: answer.view,
      wantsPicture: /图|照片|相册|示意/.test(question),
      answer: { reply: answer.reply },
    };
  }
  if (
    selectedGuide?.item_key &&
    role === "buyer" &&
    /图|照片|样板间|相册|实景|实拍/.test(question) &&
    pickProperty(question, [{ title: selectedGuide.name, key: selectedGuide.item_key, ord: 1 }]) &&
    !/第[一二三123]/.test(question)
  )
    return {
      direct: true,
      payload: {},
      readKey: selectedGuide.item_key,
      answer: { reply: "" },
    };
  const drafts = homes(state);
  if (
    role === "seller" &&
    (drafts.length > 1 ||
      (drafts.length && !drafts[0].body?.intake) ||
      business.list?.length ||
      journeys?.drafts?.some((d) => d.listing_id))
  )
    return null;
  if (role === "buyer" && (business.demand?.handoff?.id || state.assistant.buyer_changes?.id))
    return null;
  if (role === "broker" && business.broker?.status) return null;
  const id = state.runs.find((r) => r.id === job.id)?.message_id;
  const index = state.messages.findIndex((m) => m.id === id && m.kind === "user");
  const text = state.messages[index]?.body?.trim();
  if (
    role === "broker" &&
    text &&
    text.length <= 52 &&
    /入驻|服务资料|经纪人|审核/.test(text) &&
    /准备|哪些资料|怎么提交|如何提交|需要什么/.test(text) &&
    !/我叫|公司是|我是|我的姓名|帮我提交|代我|直接提交|费用|取消|被拒|为何|为什么/.test(text)
  ) {
    const fields = business.brokerDraft || {};
    const missing = [
      !fields.city && "服务城市",
      !fields.name && "姓名",
      !fields.organization && "所属机构",
    ].filter(Boolean);
    const reply =
      (missing.length ? "先补充" + missing.join("、") + "。" : "已有的姓名、机构和城市不用重填。") +
      "在服务资料里填写核验凭据并确认服务约定，再点「提交审核」。请勿在聊天中发送证件号码。";
    return {
      direct: true,
      payload: {},
      answer: { reply, summaryTopic: "service" },
    };
  }
  if (
    role === "buyer" &&
    !state.propertyCards?.items?.length &&
    /^第[一二三123](?:个|套|家)(?:项目|楼盘|房子)?(?:离哪个地铁站近|附近有地铁吗|的户型图|在哪里|的位置|有图吗)[，,？?。]*(?:有图吗[？?。]*)?$/u.test(
      text,
    )
  )
    return {
      direct: true,
      payload: {},
      answer: { reply: "这次没有可按序号查看的房源。告诉我项目名称，或先查一批房源吧。" },
    };
  const visualKey = role === "buyer" && pickProperty(text, state.propertyCards?.items);
  if (visualKey)
    return {
      direct: true,
      payload: {},
      readKey: visualKey,
      answer: { reply: "" },
    };
  if (
    !text ||
    text.length > 120 ||
    /\d{7}|[{}<>@]|https?:|记住|删除|取消|先不|暂不|别查|不要|只是|假设|如果|比如|举例|朋友|客户|别人|另一|第二套|换一套|分享|共享|委托|咨询|预约|带看|看房|签约|发布|上架|比较|对比|授权|申请|证件|身份证/u.test(
      text,
    )
  )
    return null;
  if (role !== "broker" && /提交|审核|经纪人|挂牌(?!价)/u.test(text)) return null;
  if (role === "broker" && /帮我提交|替我提交|代我|直接提交/u.test(text)) return null;
  const old =
    (role === "buyer"
      ? business.demand?.fields
      : role === "broker"
        ? business.brokerDraft
        : drafts[0]?.body) || {};
  if (role === "buyer") {
    const requested = text.match(
      /^(?:请|麻烦)?(?:帮我|给我|我想)?(?:看看|看下|找找|查一下|查查)(.{2,12}?)(?:的)?(?:房子|房源|楼盘)[吧。？?]?$/u,
    );
    const broad = text.match(
      /^(?:请|帮我)?(.{2,10}?)(?:有哪[些几]|有什么|都有什么|有没有)(?:可看的|合适的)?(?:房子|房源|楼盘)[吗呢？?。]*$/u,
    );
    const byRooms = text.match(
      /^(?:请|帮我)?(.{2,10}?)(?:有哪些|有什么|有没有)([一二两三四五六七八九1-9][房室])(?:可以看|可看|的房子|的房源)?[吗呢？?。]*$/u,
    );
    const query = byRooms || requested || broad;
    const place = query && locationPrefix(query[1]);
    if (
      place &&
      (!old.city || (old.city === place.city && (!old.area || old.area === place.area)))
    ) {
      return {
        direct: true,
        payload: { profile: byRooms ? { ...place, rooms: byRooms[2] } : place },
        search: {
          city: place.city,
          district: place.area || "",
          requestQuote: text,
        },
        answer: {
          reply: "",
          title: [place.city, place.area, "找房"].join(""),
          summaryTopic: "properties",
        },
      };
    }
  }
  const previous =
    state.messages.slice(0, index).findLast((m) => m.kind === "assistant")?.body || "";
  // A procedure question can be answered from the persisted application state alone.
  const guide =
    role === "broker" &&
    /^(?:(?:姓名|名字)和(?:公司|机构)(?:还要|需要)(?:再填|重填)吗[？?，,])?(?:我|下一步|然后)?(?:现在)?(?:要|该)?(?:怎么|如何|在哪里|在哪|点哪里|点什么)(?:操作|点击?|提交)?(?:服务资料|资料|审核|按钮)?[呢啊]?[？?。]?$/.test(
      text,
    );
  if (
    !guide &&
    (/估价|税费|贷款|首付|房价|政策|分析|推荐|流程|行情|均价|走势|成交|资格|值得|为什么|区别|原因|你好|谢谢/.test(
      text,
    ) ||
      (role !== "broker" &&
        /[?？]|吗|呢/.test(text) &&
        !(role === "buyer" && /查|找|合适|匹配|看看/.test(text))))
  )
    return null;
  const direct = guide ? { guide: true } : structuredAnswer(role, text, old);
  let input = direct;
  if (!direct) {
    const raw = await extract(extractionMessages(role, old, previous, text));
    try {
      input = JSON.parse(raw.trim().replace(/^```\w*\s*|\s*```$/gu, ""));
    } catch {
      return null;
    }
  }
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  let fields,
    payload,
    search,
    guidanceOnly = false;
  if (role === "seller") {
    if (
      Object.keys(input).some(
        (k) =>
          ![
            "city",
            "area",
            "block",
            "community",
            "rooms",
            "size",
            "features",
            "amount",
            "priceKind",
          ].includes(k),
      )
    )
      return null;
    if (Object.values(input).some((v) => typeof v !== "string" || !v.trim() || !text.includes(v)))
      return null;
    const home = sellerReply({ home: input }, state, job.id).sellerHome;
    if (!home) return null;
    fields = { ...old, ...home.data };
    payload = { home: input };
  } else {
    const { search: quote, ...values } = input;
    guidanceOnly = role === "broker" && input.guide === true && Object.keys(input).length === 1;
    const profile = profilePatch(state, job.id, values);
    if (
      !guidanceOnly &&
      (!Object.keys(profile).length || Object.keys(profile).length !== Object.keys(values).length)
    )
      return null;
    if (
      quote !== undefined &&
      (role !== "buyer" || typeof quote !== "string" || !text.includes(quote))
    )
      return null;
    fields = { ...old, ...profile };
    payload = { profile };
    if (role === "buyer" && fields.city && lookupReady(state, job.id, profile, quote))
      search = { city: fields.city, ...(quote ? { requestQuote: quote } : {}) };
  }
  const title = [
    fields.city,
    fields.area,
    role === "broker" ? "经纪服务" : fields.rooms,
    role === "seller" ? "出售" : role === "buyer" ? "找房" : "",
  ]
    .filter(Boolean)
    .join("")
    .slice(0, 24);
  return {
    payload,
    search,
    direct: !!direct,
    answer: {
      reply:
        guidanceOnly && fields.city && fields.area && fields.name && fields.organization
          ? "点下方「补充核验资料」就能继续。姓名和机构不用重填，补好凭据、同意服务约定后，点「提交审核」。"
          : nextQuestion(role, fields),
      title,
      summaryTopic: role === "broker" ? "service" : "requirements",
    },
  };
}
module.exports = { quickIntake, lookupText };
