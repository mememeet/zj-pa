const { homes } = require("./seller-home");
const { brokerTurn } = require("./proposal");

const alerts = /提醒|推送|通知/u;
const privacy = /手机|电话|号码|虚拟号|隐私|联系方|可见|谁.{0,4}能看|公开|透露|隐藏|约看|预约/u;
const budget = /预算|购房款|购房总价|只接待.{0,10}万/u;
const deadline =
  /(?:买房|购房|买入|买下|下定|签约|成交)(?:时间|周期|计划|期限)|(?:天|周|月|年|月底|年底)(?:[以之]?内|前|底).{0,12}(?:买|购|定|签|成交)|(?:买家|客户).{0,12}(?:天|周|月|年)(?:[以之]?内|前|底)/u;
const slot =
  /周[一二三四五六日天末]|星期[一二三四五六日天]|工作日|节假日|[上中下]午|晚上|明天|今天|后天|\d{1,2}[:：]\d{2}|[一二两三四五六七八九十\d]点/u;
function availability(text) {
  return (
    /(?:可看房?|看房|带看|约看|约房)的?(?:时间|时段)|预留.{0,12}(?:时间|时段)|(?:核对|保存|记下|修改|填写).{0,12}时段/u.test(
      text,
    ) ||
    (slot.test(text) && /时段|可看|看房|带看|约看|预留|只接待|核对|存了/u.test(text)) ||
    /(?:周[一二三四五六日天末]|星期.|[上中下]午|晚上).{0,18}(?:点|[:：]\d)/u.test(text)
  );
}

function receiptTopic(role, text) {
  if (
    role === "buyer" &&
    ((alerts.test(text) && /站内|房子|匹配|挂牌|房源|看房|合适|新房|找房/u.test(text)) ||
      /虚拟号|隐私号|号码保护|可见范围/u.test(text) ||
      (isInquiry(text) && /手机号?|电话|号码|联系方式|隐私|谁.{0,4}(?:可见|能看)/u.test(text)))
  )
    return "contact";
  if (role === "seller" && availability(text)) return "availability";
}

function isInquiry(text) {
  return /[?？]|吗[。！]?$|能否|能不能|可否|可不可以|有没有|是否|哪些|核对|查一下|只问|只聊|只在聊天|预留|暂不|先别|不要|不想|假设|如果|比如|取消|[不别](?:改|存|保存)|怎么|如何|会不会|谁能|存了|记了|已保存|是什么/u.test(
    text,
  );
}

// History can clarify a follow-up, never grant permission or establish a saved value.
function receiptTurn(state, runId) {
  const id = state.runs?.find((run) => run.id === runId)?.message_id;
  if (!id) return { readOnly: true };
  const index = state.messages.findIndex((m) => m.id === id && m.kind === "user");
  if (index < 0) return { readOnly: true };
  const text = state.messages[index].body?.trim() || "";
  const role = state.assistant.role;
  if (role === "seller" && /^房屋信息\r?\n/u.test(text) && text.endsWith("保存到我的房屋"))
    return {};
  if (role === "buyer" && /^找房条件\r?\n/u.test(text) && text.endsWith("保存到我的需求并找房"))
    return {};
  const followUp = /刚才|前面|上面|之前|上一|这份|这张|这几|哪些|核对|存了|记了|^那/u.test(text);
  if (role === "broker") {
    const prior = state.messages.slice(0, index).findLast((m) => m.kind === "user")?.body || "";
    const broker = brokerTurn(text);
    const retain =
      /保存|保留|留存|留一份|存下|存成|存为|存到|存进|存不了|找回|回看|下次|备忘|草稿/u.test(text);
    if (
      retain &&
      !broker.draft &&
      !/房屋|房源|挂牌|服务资料/u.test(text) &&
      (/清单|核对单/u.test(text) || (followUp && brokerTurn(prior).checklist))
    )
      broker.checklist = true;
    return {
      text,
      broker,
      retain: broker.checklist && retain,
      topic: broker.checklist ? "checklist" : undefined,
      readOnly:
        !broker.draft &&
        !broker.decline &&
        /同城线索|线索收件箱|开放.{0,6}买家需求|共享.{0,6}需求/u.test(text) &&
        /只查|只看|只核对|查一下|看看|有没有|有几|多少条/u.test(text),
    };
  }
  let topic = receiptTopic(role, text);
  if (role === "seller") {
    const previous = followUp ? viewingHistory(state.messages, index) : [];
    if (previous.length && /时段|筛选|预算|期限|保存|存了|记了|聊天/u.test(text))
      topic = "availability";
    if (topic === "availability") {
      const { multiple, submitted } = homeStatus(state);
      const readOnly =
        isInquiry(text) ||
        previous.length > 0 ||
        budget.test(text) ||
        deadline.test(text) ||
        multiple ||
        submitted;
      return { text, topic, previous, readOnly };
    }
  }
  return { text, topic, readOnly: topic === "contact" };
}

// A time and its screening conditions may span adjacent turns. Stop at a form,
// another topic or the latest concrete slot, so an older request cannot fill gaps.
function viewingHistory(messages, index) {
  const history = [];
  for (let i = index - 1; i >= 0; i--) {
    if (messages[i].kind !== "user") continue;
    const text = messages[i].body?.trim() || "";
    if (/^房屋信息\r?\n|另一套|假设|假如|比如|举例/u.test(text)) break;
    if (!availability(text) && !budget.test(text) && !deadline.test(text)) break;
    history.push(text);
    if (slot.test(text)) break;
  }
  return history.some(availability) ? history : [];
}

function homeStatus(state) {
  const drafts = homes(state);
  const listed = new Set((state.business?.list || []).map((l) => l.id));
  for (const d of state.journeys?.drafts || []) if (d.listing_id) listed.add(d.listing_id);
  return {
    multiple: drafts.length + listed.size > 1,
    submitted: !drafts.length && listed.size > 0,
    draft: drafts[0],
  };
}

// Quote short user clauses, retaining limits and negations. Never infer a buyer's
// budget from the asking price or their purchase deadline from the seller's plan.
function chatConditions({ text = "", previous = [] }, saved, multiple) {
  const lines = [];
  const parts = (s) =>
    s
      .split(/[，,。；;！？!?、\n]/u)
      .map((part) => part.trim())
      .filter(
        (part) =>
          part &&
          part.length <= 60 &&
          !/[<>@＠[\]{}]|(?:\d[\s-]*){7}|微信|电话|手机|联系方/u.test(part),
      );
  const turns = [text, ...previous];
  const clauses = turns.map(parts);
  const notes = saved.flatMap(parts);
  for (const [label, subject, value] of [
    ["时段", slot, /./u],
    ["预算筛选", budget, /万|亿|不限|够|匹配|接受|达到|符合|到位|明确|充足/u],
    ["购房期限", deadline, /天|周|月|年/u],
  ]) {
    const match = (part) => subject.test(part) && value.test(part);
    const mentions = clauses.find((turn) => turn.some(match))?.filter(match) || [];
    if (!mentions.length && subject !== slot && subject.test(text)) {
      const recorded = notes.filter(match);
      if (multiple) lines.push(`${label}需按房屋核对是否已存。`);
      else if (recorded.length)
        lines.push(`房屋资料中有${label}相关备注「${recorded.join("、")}」。`);
      else lines.push(`当前房屋资料中未查到已保存的${label}。`);
    }
    for (const part of new Set(mentions.slice(0, 3))) {
      // A fragment (e.g. 4点 inside 14点) is not a confirmed match.
      if (multiple) lines.push(`${label}「${part}」需按房屋核对是否已存。`);
      else if (notes.includes(part)) lines.push(`${label}「${part}」已写在房屋资料中。`);
      else if (notes.some((note) => part.includes(note) || note.includes(part)))
        lines.push(`${label}「${part}」本次仅核对，未另存。`);
      else lines.push(`${label}「${part}」仅在聊天中提及。`);
    }
  }
  if (turns.some((s) => budget.test(s) || deadline.test(s)))
    lines.push("聊天或房屋备注不会自动筛选买家。");
  return lines;
}

function viewingReceipt(state, change, turn = {}) {
  const { multiple, submitted, draft } = homeStatus(state);
  const updated = !multiple && !submitted && change?.data?.viewingTime;
  const lines = [];
  const saved = [];
  if (multiple) {
    lines.push(
      "这里有多套房屋，无法确定你指的是哪一套。本次未修改。请在「我的房屋」按房屋逐套核对。",
    );
  } else if (!draft && !updated && !submitted) {
    lines.push(
      "还没有房屋草稿，本次没有保存。可在聊天下方点「编辑房屋信息」，填写可看时间后点「保存到我的房屋」。",
    );
  } else {
    const body = { ...(draft || state.journeys?.drafts?.[0])?.body, ...change?.data };
    const when = body.viewingTime;
    const shared = body.profile?.transaction?.transactionTermsAndShowing?.showingAvailability;
    const price = body.askingWan ?? (!body.intake && body.price);
    const fields = [
      body.community || (body.title !== "我的房屋" && body.title),
      body.size,
      body.rooms,
      price && `挂牌价 ${price} 万元`,
      body.netWan && `到手价 ${body.netWan} 万元`,
    ].filter(Boolean);
    if (submitted) lines.push("房屋已提交，目前没有可编辑的草稿。本次未修改。");
    else lines.push(updated ? "已保存到「我的房屋」。" : "本次没有更改可看时间。");
    if (fields.length) lines.push(`已保存的房屋资料包括${fields.join("，")}。`);
    if (when) lines.push(`已保存的可看时间（仅自己可见）为「${when}」。`);
    else lines.push(submitted ? "未查到已保存的私人可看时间。" : "草稿未填写可看时间。");
    if (shared) lines.push(`授权咨询可见的时段为「${shared}」。`);
    saved.push(
      ...[when, shared, body.plan, body.facts, body.features].filter((v) => typeof v === "string"),
    );
    if (!submitted && !updated) {
      const edit = when ? "修改可看时间" : "填写可看时间";
      lines.push(
        !when && body.intake && !body.community
          ? "如需填写，点「编辑房屋信息」，填写可看时间后点「保存到我的房屋」。"
          : `如需调整，在「我的房屋」点「${edit}」，再点「保存可看时间」。`,
      );
    }
  }
  lines.push(...chatConditions(turn, saved, multiple));
  lines.push("本次没有锁定时段或通知买家，预约仍需双方确认。");
  return lines.join("\n");
}

function contactGuidance(text) {
  const notes = [];
  if (alerts.test(text))
    notes.push(
      "本次没有开通新房源提醒。「我的」→「通知」里的「保存事项通知偏好」只涉及事项进展。已填城市可点「我的购房需求」查看匹配房源。",
    );
  if (privacy.test(text) && /(?:找|买).{0,8}房|(?:万|平米|㎡).{0,14}房/u.test(text))
    notes.push(
      "本次只核对共享范围，未保存条件或联系卖家。要继续找房，请点「编辑找房条件」核对预算、面积和户型，再确认找房。",
    );
  if (privacy.test(text))
    notes.push(
      "保存条件后，点聊天顶部的知己名称 →「我的购房需求」。在「共享找房需求」里核对所选城市、已审核经纪人和条件摘要。已共享时可查看「撤回共享」。",
      "向卖家咨询前，在已审核挂牌详情点「联系卖家」，核对接收方、本次问题和需求摘要。两处都不含私人偏好和对话。范围不清楚就先别确认。",
      "请勿填写联系方式，无法确认有虚拟号码保护。共同会话开通后可在站内提出看房时间，仍需双方确认。",
    );
  return notes.join("\n");
}
function checklistGuidance(state) {
  const approved = state.business?.broker?.status === "approved";
  return (
    "这里不能把带看清单单独存为草稿。本次没有关联委托、代约或外发。可长按选中清单文字，复制到自己的备忘录，或从侧栏「我的安家事项」回到这段经纪服务对话查看。" +
    (approved ? "点顶部知己名称，进「经纪服务」可查看通用的「接待与带看核对单」。" : "")
  );
}

// Walking time is a route measurement. A station name or a straight-line distance
// in a public listing cannot establish it.
function walkingQuestion(text) {
  if (
    !/地铁/u.test(text) ||
    !/(?:走|步行).{0,24}(?:几分钟|多少分钟|多久|多长时间)/u.test(text) ||
    /再找|帮我找|筛选|换成|修改|改成|预约|约看|发给|预算|对比|推荐|请联系|帮我联系/u.test(text)
  )
    return;
  return text.match(
    /^(?:请问|想问下|帮我核对一下)?([\p{Script=Han}A-Za-z0-9]{2,24}?)(?:这套|这栋|这个小区)/u,
  )?.[1];
}

function walkingReceipt(name, result) {
  const rows = [...(result.list || []), ...(result.pending || []), ...(result.similar || [])];
  const matches = rows.filter((row) => row.title?.split(/[\s·（(]/u)[0] === name);
  if (matches.length !== 1)
    return "当前匹配结果里还无法确定你问的是哪一套。请从房源详情核对小区和户型，再确认到地铁站的步行路线。";
  const price = Number(matches[0].price_wan);
  const label = Number.isFinite(price) && price > 0 ? `（挂牌 ${price} 万元）` : "";
  return `查到了「${name}」的挂牌${label}。现有资料无法核实从小区出入口步行到最近地铁站要几分钟，建议用对应出入口核对步行路线。`;
}

function leadReceipt(overview) {
  if (!overview.approved) return "当前未取得同城线索查看权限。请在「经纪服务」核对入驻审核状态。";
  const buyers = overview.demands || [];
  const areas = [...new Set(buyers.map((d) => d.summary?.area).filter(Boolean))];
  const sample = areas.length ? `（区域包括${areas.slice(0, 5).join("、")}）` : "";
  return (
    `同城线索收件箱目前可见买家需求 ${buyers.length} 条${sample}，卖家房源 ${overview.listings?.length || 0} 套。\n` +
    "这是全市可见的摘要。可见不代表可代办，双方都开启接收推荐且条件匹配后才会出现撮合建议。本次没有发出邀请或联系客户。"
  );
}

function readOnlyReceipt(state, turn, search) {
  if (turn.readOnly && turn.topic === "availability") return viewingReceipt(state, null, turn);
  if (turn.topic === "contact" && !search) return contactGuidance(turn.text);
  if (
    turn.broker &&
    !turn.broker.draft &&
    !turn.broker.decline &&
    isInquiry(turn.text) &&
    /仅供查看|只读|只能看|仅可查看/u.test(turn.text) &&
    /推荐|撮合|权限|授权/u.test(turn.text)
  ) {
    if (state.business?.broker?.status !== "approved")
      return "本次没有发出邀请。请先在「经纪服务」核对入驻审核状态，审核通过后再查看同城线索。";
    return (
      "「仅供查看」只说明这里展示的是房源摘要，不能据此判断哪一方还没授权。本次没有发出邀请。\n" +
      "卖家需允许同城经纪人查看房源，买家需共享找房需求，双方还要分别开启「接收经纪推荐」。" +
      "回到经纪服务对话的「同城线索收件箱」核对。出现匹配建议后，再由你决定是否发起撮合。推荐权限不包含代发或代约。"
    );
  }
  if (
    turn.retain &&
    !turn.broker.decline &&
    !/整理|列出|列一|列个|写一|写个|补充|更新|生成|做一|做个|建一/u.test(turn.text)
  )
    return checklistGuidance(state);
}

module.exports = {
  receiptTopic,
  receiptTurn,
  readOnlyReceipt,
  leadReceipt,
  walkingQuestion,
  walkingReceipt,
  isInquiry,
  viewingReceipt,
  contactGuidance,
  checklistGuidance,
};
