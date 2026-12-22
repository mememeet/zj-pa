const { districts, blocks } = require("./intake-location");

const numbers = "零一二三四五六七八九";
function number(raw) {
  if (!raw) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(raw)) return Number(raw);
  let sum = 0,
    value = 0;
  for (const token of raw.replaceAll("两", "二")) {
    const unit = { 十: 10, 百: 100, 千: 1000 }[token];
    if (unit) {
      sum += (value || 1) * unit;
      value = 0;
    } else value = 10 * value + numbers.indexOf(token);
  }
  return sum + value;
}
const amount = /[零一二两三四五六七八九十百千]+|\d+(?:\.\d+)?/gu;
const budget =
  /(?:至少|最多|约|不超(?:过)?|不能超过|不得超过|上限(?:是|为)?|不低于|最低|不高于)?[ \t]*(?:[零一二两三四五六七八九十百千\d.]+万?(?:到|至|[-~～—]))?[零一二两三四五六七八九十百千\d.]+[ \t]*万(?:元)?(?:左右|上下|以上|以内|以下|封顶)?/u;
const size =
  /(?:至少|最多|约|不超(?:过)?|不能超过|不得超过|不小于|不低于|最低|不高于|上限)?[ \t]*(?:[零一二两三四五六七八九十百千\d.]+平?(?:到|至|[-~～—]))?[零一二两三四五六七八九十百千\d.]+[ \t]*(?:平(?:方米|米)?|㎡|m²)(?:左右|上下|以上|以内|以下|封顶|起)?/iu;
const rooms =
  /[一二两三四五六七八九1-9](?:房|室|居)?(?:或者|或|、|和|\/|到|至)[一二两三四五六七八九1-9](?:房|室|居)(?:[一二两三123]厅)?|[一二两三四五六七八九1-9](?:房|室|居)(?:[一二两三123]厅)?/u;
const roomConstraint = new RegExp(
  `(?:只要|只看|仅限|必须(?:是)?|至少|最少|不少于|不低于)?(?:${rooms.source})(?:及?以上|起步?)?`,
  "u",
);
const lowerBound = /至少|以上|起步|起$|不小于|不低于|最低/;
const upperBound = /以内|以下|不超|不能超过|不得超过|最多|上限|封顶|不高于/;
function range(text, low, high, target, approximate) {
  const [a, b] = (text?.match(amount) || []).map(number);
  if (!a) return {};
  if (b && /到|至|[-~～—]/.test(text)) return { [low]: Math.min(a, b), [high]: Math.max(a, b) };
  if (lowerBound.test(text)) return { [low]: a };
  if (upperBound.test(text)) return { [high]: a };
  return { [/左右|大约|约|上下/.test(text) || approximate ? target : high]: a };
}
function criteria(fields) {
  const result = {
    ...range(fields.budget, "min_price_wan", "max_price_wan", "target_price_wan", false),
    ...range(fields.size, "min_area_sqm", "max_area_sqm", "target_area_sqm", true),
  };
  const layout = fields.rooms?.match(rooms)?.[0]?.replace(/[一二两三123]厅/g, "");
  const counts = [...new Set((layout?.match(amount) || []).map(number))];
  if (counts.length === 1) result.bedrooms = counts[0];
  if (counts.length > 1) result.room_options = counts;
  if (fields.area && !/不限|待确认|不考虑|全市/.test(fields.area))
    result.district = fields.area.split(/附近|[，,、]/)[0].replace(/区$/, "");
  return result;
}

function selection(text, previous) {
  const n = text.match(/^(?:选|选择|第)?([123一二三])(?:项|个|吧)?[。！]?$/u);
  if (!n) return text;
  const options = [...previous.matchAll(/(?:^|\n)\s*([123])[.、．)）]\s*([^\n]+)/gu)];
  const choice = options.find((o) => Number(o[1]) === number(n[1]))?.[2];
  if (!choice || options.length < 2 || !/放宽|扩大|调整|重查|再查|不限|再搜|改为/.test(choice))
    return "";
  return choice;
}
function propertyKind(label) {
  return label === "新房" ? "new_home_product" : label === "二手房" ? "resale_listing" : "";
}
const formKeys = {
  城市: "city",
  区域: "area",
  房源类型: "kind",
  户型: "rooms",
  面积: "size",
  预算: "budget",
  交通要求: "commute",
  通勤: "commute",
};
const privateKeys = {
  其他偏好: "preferences",
  工作片区: "workArea",
  可接受通勤: "commuteTime",
  家庭居住需要: "family",
  优先考虑: "priority",
  学校: "school",
};
function preferenceOrder(value) {
  if (/^(?:更看重|优先)?(?:价格|总价|低价)(?:优先)?$/.test(value)) return "price";
  if (/^(?:更看重|优先)?环境(?:优先)?$/.test(value)) return "environment";
}
function privateChecks(fields) {
  const active = (v) => v && !/不限|不考虑|^无$/.test(v);
  return [
    (active(fields.commuteTime) || active(fields.workArea)) && "通勤",
    active(fields.school) && "学校",
    active(fields.preferences) && (/学区/.test(fields.preferences) ? "学区" : "配套"),
    active(fields.family) && "居住需要",
    preferenceOrder(fields.priority) === "environment" && "居住环境",
  ].filter(Boolean);
}
function savedPrivate(assistant, demand) {
  const draft = assistant.buyer_private;
  return demand?.id && draft?.id === demand.id ? draft.fields : {};
}
// A confirmed form is a fresh set of conditions. Never infer a search location,
// price or room count from the free text of an auxiliary field.
function buyerForm(text) {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.shift() !== "找房条件" || lines.pop() !== "保存到我的需求并找房") return null;
  const profile = {},
    privateFields = {};
  for (const line of lines) {
    const parts = line.match(/^([^：:]+)[：:]\s*(.*)$/u);
    if (!parts) return null;
    const [, label, value] = parts;
    const privateKey = privateKeys[label];
    const key = privateKey || formKeys[label];
    const to = privateKey ? privateFields : profile;
    if (
      typeof key !== "string" ||
      Object.hasOwn(to, key) ||
      value.length > (privateKey ? 240 : ["city", "area"].includes(key) ? 30 : 80) ||
      /\d{7,}/.test(value)
    )
      return null;
    if (value) to[key] = value;
  }
  if (!profile.city || (profile.kind && !/^(新房|二手房|不限)$/.test(profile.kind))) return null;
  return { search: profileSearch(profile, privateFields), profile, privateFields };
}
function profileSearch(profile, privateFields) {
  const { kind, ...fields } = profile;
  const search = {
    fields,
    kind: propertyKind(kind),
    districts: [],
    checks: privateChecks(privateFields),
    priority: preferenceOrder(privateFields.priority),
  };
  const area = fields.area;
  if (area) {
    const { areas, block } = readLocation(area, fields.city);
    if (areas.length > 1) {
      search.districts = areas;
      delete fields.area;
    } else if (/不限|全市/.test(area)) delete fields.area;
    else fields.area = block || areas[0] || criteria(fields).district;
    const scope = area.match(/(?:内环|中环|外环)(?:以)?[内外]/);
    if (scope) fields.scope = scope[0];
  }
  return search;
}
function saveBuyerForm(reply, state, runId) {
  if (state.assistant.role !== "buyer") return reply;
  const turn = parseTurn(state, runId);
  if (!turn?.privateFields) return reply;
  const profilePatch = { ...turn.profile };
  // The form omits blank inputs. Clear formerly saved values on resubmission.
  for (const key of Object.keys(previousFields(state)))
    if (!(key in profilePatch)) profilePatch[key] = "";
  return { ...reply, profilePatch, buyerPrivate: turn.privateFields };
}
const clears = {
  rooms: /(?:户型|房型|几房|房间数)(?:都)?不限|不限(?:制)?(?:户型|房型)|不(?:再)?考虑户型/,
  size: /面积不限|不限(?:制)?面积|不(?:再)?考虑面积/,
  budget: /(?:预算|价格|总价)不限|不限(?:制)?(?:预算|价格|总价)|不(?:再)?考虑(?:预算|价格)/,
  area: /(?:区域|地段|位置)不限|不限(?:制)?(?:区域|地段)|全市|整个上海/,
  commute:
    /不限(?:通勤|地铁|公交|交通)|(?:通勤|地铁|公交|交通要求)(?:距离)?不限|不(?:再)?考虑(?:通勤|地铁|公交|交通)|不用靠近(?:地铁|公交)/,
  preferences: /不(?:再)?考虑学区|学区不限|不限学区/,
};
function normalizeOptOut(text) {
  const normalized = text
    .replace(/(?:去掉|取消|清除|清空|不要再限制)(?:对)?/g, "不限")
    .replace(/(?:临时|暂时|先)?(?:都|均)?不限(?:制)?/g, "不限");
  // Apply a shared “不限” to every field in a list, in either word order.
  return normalized.replace(
    /(不限)?((?:户型|房型|预算|价格|总价|面积)(?:[、和及与](?:户型|房型|预算|价格|总价|面积))+)(不限)?/g,
    (list, before, keys, after) =>
      before || after ? keys.replace(/[^、和及与]+/g, "$&不限") : list,
  );
}
function previousFields(state) {
  const saved = state.business?.demand;
  const changes = state.assistant.buyer_changes;
  const fields = {
    ...saved?.fields,
    ...(saved?.id && changes?.id === saved.id ? changes.fields : {}),
  };
  return Object.fromEntries(
    ["city", "area", "rooms", "size", "budget", "commute", "preferences", "kind"]
      .filter((key) => typeof fields[key] === "string")
      .map((key) => [key, fields[key]]),
  );
}
function districtOf(city, block) {
  const key = Object.keys(blocks).find(
    (k) => k.startsWith(city) && blocks[k].split(" ").includes(block),
  );
  return key?.slice(city.length);
}
function readLocation(text, oldCity) {
  const place = text
    .replace(/[^，,。；\n]*(?:上班|工作地|工作片区)[^，,。；\n]*/gu, "")
    .replace(/(?:通勤|离|距离|地铁站|公交站)[^，,。；\n]*/gu, "");
  const city = Object.keys(districts).find((c) => place.includes(c)) || oldCity;
  const areas = (districts[city] || "")
    .split(" ")
    .filter((d) => d && place.includes(d) && !(d === "浦东" && place.includes("浦东新区")))
    .sort((a, b) => place.indexOf(a) - place.indexOf(b));
  const block = Object.entries(blocks)
    .filter(([k]) => k.startsWith(city))
    .flatMap(([, v]) => v.split(" "))
    .find((b) => place.includes(b));
  return { city, areas, block };
}
const restore =
  /(?:^|[，,。；;！!？?\s])(?:我|请|麻烦|帮我|现在|还是|继续|再|想|要|那|就|这次|重新)*(?:恢复到?|切回|改回|换回|回到|沿用|用回|按(?:照)?)(?:我(?:的)?)?(?:原来|原先|原本|之前|以前|最初|原|已保存|保存|长期)的?(?:(?:买房|购房|找房|筛选|搜索)?(?:条件|需求|要求)|(?=找|查|搜|看))/u;
const revisit =
  /^(?:请|帮我)?(?:回看|再看|查看|重查|再查)(?:一下|看)?(?:上次|刚才|之前)?的?临时(?:查询|查找|搜索|放宽)?的?(?:房源|结果)?[吧。！]?$/u;
function savedTurn(state) {
  const fields = previousFields(state);
  if (!fields.city) return null;
  const search = profileSearch(fields, savedPrivate(state.assistant, state.business?.demand));
  search.restored = true;
  // Keep only the last temporary criteria. Recheck availability on a revisit.
  const prior = state.lastSearch;
  if (prior?.temporary) {
    const { messageId, hasPublished, ...snapshot } = prior;
    search.lastTemporary = snapshot;
  } else if (prior?.lastTemporary) search.lastTemporary = prior.lastTemporary;
  return { search, profile: { temporary: true } };
}
function parseTurn(state, runId) {
  const id = state.runs?.find((r) => r.id === runId)?.message_id;
  if (!id) return null;
  const index = state.messages.findIndex((m) => m.id === id && m.kind === "user");
  if (index < 0) return null;
  const original = state.messages[index].body.trim();
  if (/^找房条件\r?\n/.test(original) && /保存到我的需求并找房$/.test(original))
    return buyerForm(original);
  const previous =
    state.messages.slice(0, index).findLast((m) => m.kind === "assistant")?.body || "";
  const text = selection(original, previous);
  if (
    !text ||
    text.length > 600 ||
    /(?:不要|先不|不用|别|暂不|不必)(?:再|重新)?(?:查|搜|找)|不找了|不搜|暂停/.test(text)
  )
    return null;
  const prior = state.lastSearch;
  if (revisit.test(text) && prior?.lastTemporary)
    return { search: { ...prior.lastTemporary }, profile: { temporary: true } };
  // Resolve an explicit return before interpreting rejected homes or follow-up questions.
  if (
    restore.test(text) ||
    (prior?.restored && /^(?:再查|重查|再搜|重新查|重新搜)(?:一次|一下)?[吧。！]?$/.test(text))
  )
    return savedTurn(state);
  if (
    /暂不|办理|流程|政策|手续|资格|材料|如何|怎么|为什么|配套有哪些|共享|委托|提交|预约|交易|税费|首付|贷款|注意什么|有什么区别|推荐理由|这里面|这几[个套项]|这[些套]|这批|第[一二三123][个套]|对比|对口哪|图片|户型图|哪[个里]近|通勤到/.test(
      text,
    )
  )
    return null;
  const old = { ...(prior?.fields ?? previousFields(state)) };
  const savedKind = propertyKind(old.kind);
  delete old.kind;
  if (old.area) old.area = criteria(old).district;
  const { city, areas, block } = readLocation(text, old.city);
  if (!city) return null;
  const patch = {};
  if (text.includes(city)) patch.city = city;
  if (areas.length === 1) patch.area = areas[0];
  for (const [key, re] of Object.entries({
    budget,
    size,
    rooms: roomConstraint,
    commute:
      /(?:离|距离|靠近)?(?:地铁站?|公交站?|通勤)(?:(?:距离)?(?:放宽到|改成|调整到|不超过|最多)?[零一二两三四五六七八九十百千\d.]+(?:公里|米|分钟)(?:以内|内|以下)?|很?近|方便)|(?:靠近|近)(?:地铁站?|公交站?)/u,
    preferences: /(?:要有|有|带|最好有)学区/u,
  })) {
    const match = text.match(re);
    if (match) patch[key] = match[0].trim();
  }
  if (
    /不(?:要|看|考虑)[一二两三四1-4][房室居]|不要新房|不看新房|不考虑新房|不要二手房|不看二手房|不考虑二手房/.test(
      text,
    )
  )
    return null;
  const optOut = text.match(/不考虑通勤|通勤不限|不考虑地铁/);
  if (optOut) patch.commute = optOut[0];
  const reset = /重新找|重置|之前.*(?:不要|不算)|清空(?:所有|全部|条件)|从头找/.test(text);
  const broad =
    /扩大|放宽|放松|周边区域|邻近区域|附近区域/.test(text) ||
    (text !== original && /调整/.test(text));
  const explicit =
    /其他(?:的)?(?:条件)?不变|其他照旧|保持|保留|还是|只改|换成|改成|改到|改为|也看|再看|再加|增加/.test(
      text,
    );
  const bothKinds = /新房.*二手房|二手房.*新房|房源类型[：:]?不限/.test(text);
  const kind = /二手房/.test(text)
    ? "resale_listing"
    : /新房|新楼盘/.test(text)
      ? "new_home_product"
      : "";
  const namedPlace = patch.city || areas.length || block;
  const browse =
    namedPlace &&
    /房子|新房|二手房|楼盘|房源|有哪些[一二两三四1-4][房室居]/.test(text) &&
    !explicit &&
    !broad;
  const normalized = normalizeOptOut(text);
  const clearScope = /不限(?:外环|环线)|不考虑环线|环线不限/.test(normalized);
  const removed = Object.keys(clears).filter((k) => clears[k].test(normalized));
  const hasCriteria =
    patch.rooms || patch.size || patch.budget || patch.commute || patch.preferences;
  const fragment = text.replace(/[。！]$/, "");
  const locationOnly =
    areas.some((d) => fragment === d || fragment === d + "区") ||
    fragment === block ||
    fragment === city;
  const fieldOnly =
    Object.values(patch).includes(fragment) ||
    /^(?:房源类型[：:]?)?(?:新房|二手房)$/.test(fragment);
  const flexible = /(?:不用|不要|别|不必)(?:那么|太|这么)?严格|接受相近|也可以推荐相近/.test(text);
  const similarOnly =
    /^(?:请|麻烦)?(?:帮我|给我|再)?(?:只看|看看|看下|有|有没有|推荐|还有|展示|查看)?(?:一些|一下|点)?(?:条件)?(?:相近|类似|差不多)(?:的|推荐)?(?:房子|楼盘|房源|项目)?(?:呢|吗|吧)?[？?。！]?$/u.test(
      text,
    );
  const allTiers = /^(?:再看|查看|显示|恢复|看看|回到)?全部(?:结果|房源|推荐)[。！]?$/u.test(text);
  const changed =
    (prior && (similarOnly || allTiers || flexible || /只看完全匹配|严格匹配/.test(text))) ||
    removed.length ||
    clearScope ||
    broad ||
    reset ||
    text !== original ||
    /再查|重查|再搜|重新查|重新搜/.test(text) ||
    (explicit && (hasCriteria || namedPlace || kind)) ||
    (prior && namedPlace && /看看|只看|改看|换到/.test(text)) ||
    (prior && (locationOnly || fieldOnly || bothKinds)) ||
    (prior &&
      (hasCriteria || kind) &&
      /可以|都行|换|加|找|看|调整|预算|面积|以后|只要|如果|假如|假设/.test(text));
  const form =
    patch.budget &&
    (namedPlace || prior) &&
    (patch.rooms || patch.size) &&
    (/找房条件|：|[到至~～—-]|或/.test(text) || (patch.commute && !/[?？]/.test(text)));
  if (
    !browse &&
    !form &&
    !changed &&
    !(namedPlace && /找|看|查|搜/.test(text) && (kind || patch.budget))
  )
    return null;
  if (!prior && !old.city && !namedPlace) return null;
  if (/^(?:如果|假设|假如)/.test(text) && !/看|找|查|买到/.test(text)) return null;
  const clear = reset || browse || (patch.city && old.city !== patch.city);
  const expanding = !clear && (broad || /也看|再加|增加/.test(text));
  const fields = { ...(clear ? {} : old), city, ...patch };
  let districtsList = clear || areas.length || block ? [] : prior?.districts || [];
  let preferredDistrict = !clear && !areas.length && !block && prior?.preferredDistrict;
  if (locationOnly && fragment === city) {
    districtsList = [];
    delete fields.area;
  }
  if (areas.length > 1 || (expanding && areas.length)) {
    const previousAreas = old.area
      ? [districtOf(city, old.area) || old.area]
      : prior?.districts || [];
    districtsList = [...new Set([...(expanding ? previousAreas : []), ...areas])];
    delete fields.area;
  }
  if (block && !districtsList.length) fields.area = block;
  if (broad && !areas.length && !block) {
    if (/预算|面积|地铁|公交|通勤/.test(text) || removed.includes("rooms")) {
      if (/预算/.test(text) && !patch.budget) {
        const { min_price_wan: min, max_price_wan: max } = criteria(old);
        // Allow lower-priced homes without silently exceeding a ceiling.
        if (min && max) fields.budget = max + "万以内";
        else if (min) delete fields.budget;
      }
      if (/面积/.test(text) && !patch.size) delete fields.size;
      if (/地铁|公交|通勤/.test(text) && !patch.commute) delete fields.commute;
    } else if (districtOf(city, old.area)) fields.area = districtOf(city, old.area);
    else if (city === "上海" && old.area === "宝山" && !/全市/.test(text)) {
      preferredDistrict = "宝山";
      districtsList = ["宝山", "普陀", "虹口"];
      delete fields.area;
    } else {
      delete fields.area;
      districtsList = [];
    }
  }
  for (const key of removed) {
    delete fields[key];
    if (key === "area") districtsList = [];
  }
  if (!fields.area || old.area !== fields.area) delete fields.scope;
  const scope = text.match(/(?:内环|中环|外环)(?:以)?[内外]|附近/u);
  if (scope && !broad)
    fields.scope = text.match(/(?:内环|中环|外环)(?:以)?[内外]/)?.[0] || scope[0];
  if (patch.area && !scope && !explicit) delete fields.scope;
  if (clearScope) delete fields.scope;
  const checks = clear
    ? []
    : prior
      ? prior.checks || []
      : privateChecks(savedPrivate(state.assistant, state.business?.demand));
  const strict =
    !flexible &&
    (/只看完全匹配|严格|不要推荐其他|不接受|不放宽|不能放宽|只要完全/.test(text) ||
      (!clear && !broad && !removed.length && prior?.strict === true));
  const search = {
    ...(strict ? { strict: true } : {}),
    ...(similarOnly || (prior?.similarOnly && /^(?:再查|重查|再搜)/.test(text))
      ? { similarOnly: true }
      : {}),
    fields,
    districts: districtsList,
    ...(checks.length
      ? {
          checks: checks.filter(
            (key) =>
              !(removed.includes("preferences") && ["学区", "学校"].includes(key)) &&
              !(removed.includes("commute") && key === "通勤"),
          ),
        }
      : {}),
    ...(!clear && {
      priority: prior
        ? prior.priority
        : preferenceOrder(savedPrivate(state.assistant, state.business?.demand).priority),
    }),
    ...(preferredDistrict && districtsList.includes(preferredDistrict)
      ? { preferredDistrict }
      : {}),
    kind: bothKinds ? "" : kind || (clear ? "" : (prior?.kind ?? savedKind)),
  };
  const permanent =
    /以后|今后|长期|更新我的需求|保存到我的需求/.test(original) ||
    /^(?:我的)?(?:预算|面积|户型)?改(?:成|到|为)[^，。]*?(?:万|平|房)[。！]?$/.test(original) ||
    (!prior && patch.budget && optOut && !browse);
  const exploratory = /如果|假设|假如|临时|暂时|本次|这次|比价|先看看|朋友|同事|客户/.test(
    original,
  );
  if (permanent && !exploratory) {
    for (const key of removed) if (!patch[key]) patch[key] = original.match(clears[key])?.[0];
  }
  const temporary =
    exploratory ||
    (!permanent && (prior || state.business?.demand?.id || changed || text !== original));
  if (temporary) search.temporary = true;
  return { search, profile: temporary ? { temporary: true } : patch };
}
function recommendationRules(fields, search) {
  const rules = { _tiered: true };
  if (search?.priority) rules.priority = search.priority;
  if (search?.strict) rules.strict = true;
  if (search?.similarOnly) rules.similar_only = true;
  if (search?.preferredDistrict && search.districts?.includes(search.preferredDistrict))
    rules.preferred_district = search.preferredDistrict;
  if (lowerBound.test(fields.budget) || upperBound.test(fields.budget)) rules.fixed_price = true;
  if (lowerBound.test(fields.size) || upperBound.test(fields.size)) rules.fixed_area = true;
  if (/左右|上下|约/.test(fields.size)) rules.approx_area = true;
  if (/至少|最少|不少于|不低于|以上|起步?$/.test(fields.rooms)) rules.min_rooms = true;
  else if (/只要|必须|仅限|只看/.test(fields.rooms)) rules.fixed_rooms = true;
  const traffic = fields.commute && !/不限|不考虑/.test(fields.commute) ? fields.commute : "";
  const transport = [];
  for (const [mode, key] of [
    ["地铁", "metro"],
    ["公交", "bus"],
  ]) {
    if (!traffic.includes(mode)) continue;
    transport.push(mode + "距离");
    const distance = traffic
      .split(mode)[1]
      .split(/地铁|公交/)[0]
      .match(/([零一二两三四五六七八九十百千\d.]+)\s*(公里|米)/u);
    if (distance && !/或/.test(traffic))
      rules[key + "_max_m"] = number(distance[1]) * (distance[2] === "公里" ? 1000 : 1);
  }
  const checks = [
    fields.scope && fields.scope !== "附近" && "环线",
    /厅/.test(fields.rooms) && "厅数",
    ...transport,
    traffic && (!transport.length || /通勤|分钟/.test(traffic)) && "通勤",
    ...(search?.checks || []),
    fields.preferences &&
      !/不限|不考虑/.test(fields.preferences) &&
      (/学区/.test(fields.preferences) ? "学区" : "配套"),
  ].filter(Boolean);
  if (checks.length) rules.checks = [...new Set(checks)];
  return rules;
}
// Describe only facts checked against this search. A project starting price
// cannot establish the price of a specific layout.
function explainMatches(groups, filters) {
  for (const row of [
    ...(groups.list || []),
    ...(groups.pending || []),
    ...(groups.similar || []),
  ]) {
    const fit = row.fit;
    if (!fit || row.availability) continue;
    const basis = [];
    const price = row.price_min_wan ?? row.price_wan;
    const priceLabel =
      row.kind === "new_home_product" ? "起价" : row.price_wan != null ? "业主报价" : "参考总价";
    const rooms = filters.room_options || [filters.bedrooms];
    const goal = filters.target_area_sqm;
    const size = fit.area;
    const upper = fit.largest ?? size;
    const close = goal && size && Math.max(size - goal, goal - upper, 0) <= goal * 0.1;
    const layout = fit.rooms && rooms.includes(fit.rooms);
    if (layout && close) basis.push(`${fit.rooms}房面积接近目标`);
    else if (layout) basis.push(`有${fit.rooms}房`);
    else if (close) basis.push("面积接近目标");
    if (
      price &&
      filters.max_price_wan &&
      price <= filters.max_price_wan &&
      price >= (filters.min_price_wan || 0)
    )
      basis.push(priceLabel + "在预算内");
    if (price && price === filters.target_price_wan) basis.push(priceLabel + "符合目标");
    for (const [key, mode] of [
      ["metro", "地铁"],
      ["bus", "公交"],
    ]) {
      const metres = row.attributes?.[key + "_distance_m"];
      if (filters[key + "_max_m"] && metres != null && !fit.checks?.includes(mode + "距离"))
        basis.push(mode + "距离" + metres + "米");
    }
    if (
      filters.priority === "environment" &&
      /^([0-9]{1,2}([.][0-9]+)?|100)$/.test(row.attributes?.green_ratio_pct)
    )
      basis.push("绿地率" + row.attributes.green_ratio_pct + "%");
    if (basis.length) fit.basis = basis;
  }
  return groups;
}
function splitListings(rows) {
  const similar = [],
    pending = [],
    list = [];
  for (const row of rows.list || []) {
    if (row.fit?.tier === "similar") similar.push(row);
    else if (row.fit?.tier === "pending") pending.push(row);
    else list.push(row);
  }
  return { ...rows, list, pending, similar };
}
module.exports = {
  criteria,
  parseTurn,
  saveBuyerForm,
  propertyKind,
  savedPrivate,
  privateChecks,
  preferenceOrder,
  previousFields,
  recommendationRules,
  splitListings,
  explainMatches,
};
