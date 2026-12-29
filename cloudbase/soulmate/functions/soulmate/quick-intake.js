const { parseTurn } = require("./buyer-search");
const { guideAnswer, resolveGuide } = require("./project-guide");
const { displayedItems, pickProperty } = require("./property-visuals");
const { privateForm, profilePatch, lookupReady } = require("./intake");
const { homes, sellerReply } = require("./seller-home");
const { receiptTurn, readOnlyReceipt, walkingQuestion } = require("./chat-receipts");
const { chooseBuyerNextQuestion } = require("./market-data/market-evidence");

const { locationPrefix, knownBlock } = require("./intake-location");
const layout = /^[一二两三四五六七八九1-9][房室](?:[零一二两三四0-4]厅)?(?:[一二两三四1-4]卫)?$/u;
// When webSearch is enabled, yield compound external-lookup questions (e.g. "预算450万，查上海前滩百合园开发商和物业")
// to the agent runtime instead of short-circuiting into a pure catalog search.
const externalWebQuery =
  /联网|上网查|网上查|搜一下|搜索一下|开发商|物业公司|物业费|交房|交付时间|房龄|学区|划片|限购|限售|税费|满五唯一|\bLPR\b|贷款利率|备案名|周边配套|口碑/iu;

// Preserve the quoted values, including separators between consecutive features.
const feature =
  /^(?:(?:楼下|小区里|小区内|门口)有(?:一?个)?(?:很大|很小|大|小)?的?(?:花园|公园|露台|阳台|院子)|南北通透|朝(?:南|东|西|北|东南|西南)|双阳台|有电梯|采光(?:好|很好)|(?:今年|去年|前年|20\d\d年)?(?:刚刚?|新近)?(?:精装(?:修)?|简装(?:修)?|装修(?:过|好|完)?|翻新(?:过)?))$/u;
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
      if (old.features && !/^(楼下|小区里|小区内|门口)有/.test(parts[start])) return null;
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
    const declaredPrice =
      role === "seller" &&
      part.match(/^([1-9]\d{0,5}(?:\.\d+)?万元?)(?:是|为)(?:我的)?(到手价|挂牌价)$/u);
    if (declaredPrice) {
      if (fields.priceKind) return null;
      fields.priceKind = declaredPrice[2];
      key = "amount";
      value = declaredPrice[1];
    } else if (layout.test(part)) key = "rooms";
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
      /^(?:(?:总价预算|预算|总价)(?:是|为|改成|改为|调整到|更正为)?)?[1-9]\d{0,5}(?:\.\d+)?万元?(?:左右)?$/u.test(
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
    if (!f.name) return "你的姓名是？";
    return "已有信息不用重填。点「补充核验资料」，在审核页上传身份证正反面和资格证，机构另附营业执照。核对服务约定后点「提交审核」。";
  }
  if (role === "buyer") {
    if (!f.city) return "你想在哪个城市买房？";
    if (!f.rooms && !f.size) return "想要几房，面积大概多大？";
    if (!f.budget) return "总价预算大概多少？";
    return "要按这些条件看看房源吗？";
  }

  if (!f.block && !f.community) return "这套房在哪个小区？也可以告诉我大致地址。";
  if (!f.size) return "这套房面积大概多少？";
  if (!f.rooms) return "房子的户型是怎样的？";
  if (f.unclassifiedWan) return `${f.unclassifiedWan}万是你希望的到手价，还是对外挂牌价？`;
  if (!f.netWan && !f.askingWan) return "你打算卖多少钱？请注明是到手价还是挂牌价。";
  if (!f.features) return "这套房有哪些你想重点介绍的优点？";
  return "你希望什么时候卖出这套房？";
}
function lookupText(result) {
  const text = describeResults(result);
  if (!result?.search || result.ok === false || result.notice) return text;
  const { fields, districts, kind, temporary, restored } = result.search;
  const region = fields.area || districts.join("、");
  const location = temporary || restored || !region ? fields.city + (region || "全市") : region;
  const type = kind === "new_home_product" ? "新房" : kind === "resale_listing" ? "二手房" : "";
  const summary = [
    location + type,
    fields.rooms || (temporary && "户型不限"),
    fields.size,
    fields.budget || (temporary && "预算不限"),
  ]
    .filter(Boolean)
    .join("，");
  const scope = temporary ? "临时查找 · " : restored ? "已按原条件查找 · " : "本次查找：";
  const allRows = [
    ...(result.reference?.list || []),
    ...(result.authorizedListings || []),
    ...(result.reference?.pending || []),
    ...(result.pendingListings || []),
  ];
  const candidatePrices = allRows
    .map((r) => Number(r.price_wan ?? r.price_min_wan))
    .filter((n) => Number.isFinite(n) && n > 0);
  const followUp =
    !temporary && !restored && allRows.length >= 2 && !fields.budget
      ? chooseBuyerNextQuestion({ fields, candidatePrices })
      : null;
  const nudge = followUp?.field === "budget" ? `\n${followUp.question}` : "";
  return `${scope}${summary}。
${text}${nudge}`;
}
function describeResults(result) {
  if (result?.ok === false) return result.error || "房源查询暂时失败，请稍后重试。";
  if (result?.deferred) return "你想先看哪个城市的房源？";
  const counts = [];
  if (result?.notice) return "匹配资料较多，可以在找房需求里查看。";
  const refs = result?.reference?.total ?? result?.reference?.list?.length;
  const listings = result?.listingCounts?.match ?? result?.authorizedListings?.length;
  if (
    refs &&
    !listings &&
    result.reference.list?.length &&
    result.reference.list.every((x) => x.availability)
  )
    return "这批资料有售完提示，不能确认仍有房源。可以调整找房条件再看。";
  if (refs) counts.push(`${refs}条参考资料`);
  if (listings) counts.push(`${listings}套授权挂牌房源`);
  const pending = [...(result?.reference?.pending || []), ...(result?.pendingListings || [])];
  const similar = [...(result?.reference?.similar || []), ...(result?.similarListings || [])];
  if (counts.length || pending.length || similar.length) {
    const rows = [
      ...(result.reference?.list || []),
      ...(result.authorizedListings || []),
      ...pending,
      ...similar,
    ];
    const checks = new Set(rows.flatMap((r) => r.fit?.checks || []));
    const missing = new Set(pending.flatMap((r) => r.fit?.missing || []));
    const pendingCount =
      (result.referenceCounts?.pending ?? result.reference?.pending?.length ?? 0) +
      (result.listingCounts?.pending ?? result.pendingListings?.length ?? 0);
    const similarCount =
      (result.referenceCounts?.similar ?? result.reference?.similar?.length ?? 0) +
      (result.listingCounts?.similar ?? result.similarListings?.length ?? 0);
    const parts = [];
    if (counts.length) parts.push(`基础条件匹配${counts.join("和")}。`);
    if (pending.length)
      parts.push(`有${pendingCount}条${[...missing].join("、") || "资料"}待核实。`);
    if (similar.length) {
      const first = similar[0];
      parts.push(
        `${parts.length ? "另有" : "找到"}${similarCount}条相近推荐。${first.title || "第一条"}，${first.fit.reason}。`,
      );
    }
    if (checks.size) parts.push([...checks].join("、") + "还需单独核实。");
    if (
      (refs || result.reference?.pending?.length || result.reference?.similar?.length) &&
      rows.some((r) => r.kind === "new_home_product")
    )
      parts.push("项目起价仅供参考，具体户型总价和在售情况待核实。");
    else if (refs) parts.push("实际在售情况待核实。");
    return parts.join("");
  }
  if (refs === 0 && listings === 0 && result.search?.similarOnly)
    return "这次没有只差一项的相近房源。可以说“查看全部结果”回到原来的查询。";
  if (refs === 0 && listings === 0 && result.search) {
    const { fields, districts } = result.search;
    const options = [];
    if (fields.area === "宝山" && fields.city === "上海")
      options.push("扩大到邻近区域（普陀、虹口）");
    else if (fields.area || districts.length) options.push("扩大到全市");
    if (result.applied.min_area_sqm || result.applied.max_area_sqm) options.push("面积不限");
    if (fields.rooms) options.push("户型不限");
    if (result.applied.min_price_wan || result.applied.max_price_wan) options.push("预算不限");
    if (options.length < 2) options.push("再查一次");
    return (
      "目前没有匹配的房源。" +
      (options.length > 1
        ? "可以选一个方向再查：" +
          options
            .slice(0, 3)
            .map((s, i) => "\n" + (i + 1) + ". " + s)
            .join("")
        : "")
    );
  }
  if (refs === 0 && listings === 0)
    return result.applied?.district
      ? "当前资料里暂时没有匹配的房源。要看看邻近区域吗？"
      : "当前资料里暂时没有匹配的房源。要调整找房条件吗？";
  return "房源查询暂时没有返回完整结果，请稍后再试。";
}
function searchPlan(turn, text) {
  const { city, area } = turn.search.fields;
  return {
    direct: true,
    payload: { profile: turn.profile },
    search: turn.privateFields ? { city } : { city, district: area || "", requestQuote: text },
    answer: {
      reply: "",
      title: [city, area, turn.search.kind === "new_home_product" ? "新房" : "找房"].join(""),
      summaryTopic: "properties",
    },
  };
}
function quickIntake({ job, context }) {
  if (job.source !== "chat" || job.checkpoint || !context.connection) return null;
  const state = context.state,
    { role } = state.assistant;
  const { business, journeys } = state;
  if (
    !["buyer", "seller", "broker"].includes(role) ||
    state.steps?.some((s) => s.job_id === job.id)
  )
    return null;
  const id = state.runs.find((r) => r.id === job.id)?.message_id;
  const index = state.messages.findIndex((m) => m.id === id && m.kind === "user");
  const text = state.messages[index]?.body?.trim();
  if (!text) return null;
  const form = privateForm(state, job.id);
  if (form)
    return {
      direct: true,
      payload: form.profilePatch ? { profile: form.profilePatch } : {},
      answer: { reply: form.text, summaryTopic: role === "broker" ? "service" : "requirements" },
    };
  if (
    context.connection?.settings?.webSearch === true &&
    !/^找房条件\r?\n/.test(text) &&
    externalWebQuery.test(text)
  ) {
    return null;
  }
  const receiptInput = receiptTurn(state, job.id);
  if (receiptInput.broker && receiptInput.readOnly)
    return { direct: true, payload: {}, leads: true, answer: {} };
  const turn = role === "buyer" ? parseTurn(state, job.id) : null;
  if (turn?.search.restored) return searchPlan(turn, text);
  if (role === "buyer" && /^找房条件\r?\n/.test(text) && text.endsWith("保存到我的需求并找房")) {
    if (turn) return searchPlan(turn, text);
    return { direct: true, payload: {}, answer: { reply: "请核对城市和找房条件，再确认找房。" } };
  }
  if (
    role === "buyer" &&
    business.demand?.fields?.city &&
    !state.assets?.length &&
    !receiptInput.topic
  ) {
    const walking = walkingQuestion(text);
    if (walking) return { direct: true, payload: {}, walking, answer: {} };
  }
  if (
    journeys?.cases?.length ||
    state.assets?.length ||
    state.proposals?.some((p) => p.status === "pending")
  )
    return null;
  const receipt = readOnlyReceipt(state, receiptInput, turn);
  if (receipt) return { direct: true, payload: {}, answer: { reply: receipt } };
  if (role === "buyer") {
    const place = locationPrefix(text.replace(/[。！]$/u, ""));
    if (place && !place.area) {
      return {
        direct: true,
        payload: { profile: place },
        answer: {
          reply: nextQuestion(role, { ...business.demand?.fields, ...place }),
          summaryTopic: "location",
        },
      };
    }
  }
  const history = state.messages.slice(0, index);
  const previous = history.findLast((m) => m.kind === "assistant")?.body || "";
  const selectedGuide = resolveGuide(text, { ...state, messages: history }, context.guides);
  const answer = guideAnswer(text, selectedGuide);
  if (answer) {
    return {
      direct: true,
      payload: {},
      readKey: role === "buyer" ? selectedGuide.item_key : undefined,
      guideView: answer.view,
      wantsPicture: /图|照片|相册|示意/.test(text),
      answer: { reply: answer.reply },
    };
  }
  if (
    selectedGuide?.item_key &&
    role === "buyer" &&
    /图|照片|样板间|相册|实景|实拍/.test(text) &&
    pickProperty(text, [{ title: selectedGuide.name, key: selectedGuide.item_key, ord: 1 }]) &&
    !/第[一二三123]/.test(text)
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
  if (
    role === "broker" &&
    /^(?:经纪人)?(?:入驻|申请入驻|服务资料|入驻审核)(?:要|需要)?(?:准备|提供|提交)?(?:哪些|什么)资料(?:[，,、]?(?:怎么|如何)提交审核)?[呢吗？?。]*$/u.test(
      text,
    )
  ) {
    const fields = business.brokerDraft || {};
    const missing = [
      !fields.city && "服务城市",
      !fields.name && "姓名",
      !fields.area && "服务区域",
    ].filter(Boolean);
    const reply =
      (missing.length ? "先补充" + missing.join("、") + "。" : "已有的服务信息不用重填。") +
      "在审核页上传身份证正反面和资格证，机构另附营业执照。确认服务约定，再点「提交审核」。请勿在聊天中发送证件号码。";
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
  const visualKey = role === "buyer" && pickProperty(text, displayedItems(state));
  if (visualKey)
    return {
      direct: true,
      payload: {},
      readKey: visualKey,
      answer: { reply: "" },
    };
  if (turn) return searchPlan(turn, text);
  if (text.length > 120 || /\d{7}|[{}<>@]/u.test(text)) return null;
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
      (!byRooms || !old.rooms || old.rooms === byRooms[2]) &&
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
  // A procedure question can be answered from the persisted application state alone.
  const guide =
    role === "broker" &&
    (/提交|服务资料|审核/.test(text) ||
      previous === nextQuestion(role, old) ||
      /核验资料|提交审核/.test(previous)) &&
    /^(?:(?:姓名|名字)和(?:公司|机构)(?:还要|需要)(?:再填|重填)吗[？?，,])?(?:我|下一步|然后)?(?:现在)?(?:要|该)?(?:怎么|如何|在哪里|在哪|点哪里|点什么)(?:操作|点击?|提交)?(?:服务资料|资料|审核|按钮)?[呢啊]?[？?。]?$/.test(
      text,
    );
  // A quoted fragment doesn't establish intake intent. Only consume a turn when
  // the entire utterance has a known meaning. Let the agent handle the rest once.
  const input = guide ? {} : structuredAnswer(role, text, old);
  if (!input) return null;
  const declaresOwnPrice =
    role === "seller" &&
    input.priceKind &&
    input.amount &&
    /(?:是|为)我的(?:到手价|挂牌价)/u.test(text);
  // A bare amount or district may be an answer to a question about some
  // other property. After an interruption, let the agent resolve the subject.
  if (
    !guide &&
    !input.search &&
    history.some((m) => m.kind === "user") &&
    previous !== nextQuestion(role, old) &&
    !declaresOwnPrice &&
    !/改成|改为|调整到|更正为|说错|填错|写错|记错/.test(text)
  )
    return null;
  let fields, payload, search;
  if (role === "seller") {
    const home = sellerReply({ home: input }, state, job.id).sellerHome;
    if (!home) return null;
    fields = { ...old, ...home.data };
    payload = { home: input };
  } else {
    const { search: quote, ...values } = input;
    const profile = profilePatch(state, job.id, values);
    if (
      !guide &&
      (!Object.keys(profile).length || Object.keys(profile).length !== Object.keys(values).length)
    )
      return null;
    fields = { ...old, ...profile };
    payload = { profile };
    if (role === "buyer" && fields.city && lookupReady(state, job.id, profile, quote))
      search = { city: fields.city, ...(quote ? { requestQuote: quote } : {}) };
  }
  let reply =
    guide && fields.city && fields.area && fields.name
      ? "点下方「补充核验资料」就能继续。已有信息不用重填，在审核页上传证件照片、同意服务约定后，点「提交审核」。"
      : nextQuestion(role, fields);
  if (!guide && !search) {
    if (role === "buyer" && state.propertyCards?.items?.length) return null;
    if (declaresOwnPrice) {
      reply = `这套房的${input.priceKind}已记为${input.amount}。`;
    } else if (previous.includes(reply)) {
      if (role !== "seller" || !input.features) return null;
      reply = `这套房的特点还包括${input.features}。`;
    }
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
    direct: true,
    answer: {
      reply,
      title,
      summaryTopic: role === "broker" ? "service" : "requirements",
    },
  };
}
module.exports = { quickIntake, lookupText };
