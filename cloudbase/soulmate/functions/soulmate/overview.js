const crypto = require("node:crypto");
const { PublicError } = require("./business");
const { overviewInstructions } = require("./overview.prompt.ts");
const domains = [
  { id: "anjia", label: "我的安家知己", short: "安家", icon: "house", available: true },
  { id: "play", label: "休闲娱乐", short: "休闲娱乐", icon: "compass", available: true },
  {
    id: "work",
    label: "求职招聘",
    short: "求职招聘",
    icon: "briefcase-business",
    available: true,
  },
  { id: "friends", label: "交个朋友", short: "交个朋友", icon: "heart", available: true },
  { id: "food", label: "美食空间", short: "美食空间", icon: "utensils", available: true },
];
function requireValue(value, message = "暂时没能理解，请再说具体一点。") {
  if (!value) throw new PublicError(message);
}
function planFor(raw, context) {
  let plan;
  try {
    plan = JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    throw new PublicError("暂时没能理解，请保留想法后重试。");
  }
  requireValue(plan && ["route", "summary", "private", "chat", "clarify"].includes(plan.action));
  requireValue(domains.some((d) => d.id === plan.domain) || plan.domain === "none");
  requireValue(plan.role === null || ["buyer", "seller", "broker"].includes(plan.role));
  requireValue(typeof plan.city === "string" && plan.city.length <= 30);
  requireValue(typeof plan.forceNew === "boolean" && typeof plan.historyOnly === "boolean");
  requireValue(
    Array.isArray(plan.assistantIds) && plan.assistantIds.length <= context.assistants.length,
  );
  requireValue(plan.assistantIds.every((id) => context.assistants.some((a) => a.id === id)));
  requireValue(
    Array.isArray(plan.scopes) && plan.scopes.every((s) => ["messages", "memory"].includes(s)),
  );
  requireValue(typeof plan.reply === "string" && plan.reply.length <= 1000);
  return plan;
}
const clarifyTask = "你指的是哪件事？说一下之前的项目名、区域或预算就行。";
function homeRoute(plan, all, text, clarifying) {
  const { role, city } = plan;
  const compatible = all.filter(
    (a) => (!role || a.role === role) && (!city || !a.city || a.city === city),
  );
  const named = compatible.filter((a) => a.name && text.includes(a.name));
  const continuing =
    (clarifying && !/找房条件|新任务|另一个|重新找/.test(text)) ||
    (named.length && /打开|进入|回到|切到/.test(text)) ||
    /上次|之前的|之前我|原来那|接着|继续|刚才|那[套个几份批]|我挂的|我委托的|打开.*(?:聊天|知己|对话)|我的.*(?:进度|进展|带看|委托|挂牌)/u.test(
      text,
    );
  const separate =
    /另(?:外一|开|建)|重新开始|之前.*(?:都不要|不算)|不接续|新建|不要继续|不接着|(?:帮|替|给)(?:我)?(?:朋友|同事|家人)/u.test(
      text,
    );
  if (!plan.forceNew && !separate && continuing) {
    const matches = named.length
      ? named
      : compatible.filter((a) => plan.assistantIds.includes(a.id));
    const navigation =
      /^(?:请)?(?:继续|接着|打开)(?:上次|之前)(?:的)?(?:对话|聊天)[。！]?$/u.test(text) ||
      (named.length === 1 &&
        /^(?:请)?(?:打开|进入|回到|切到)(?:对话|聊天)?[。！]?$/.test(
          text.replace(named[0].name, "").trim(),
        ));
    const candidates =
      navigation && !named.length && !plan.assistantIds.length ? compatible : matches;
    if (candidates.length === 1)
      return {
        kind: "route",
        assistantId: candidates[0].id,
        historyOnly: navigation || plan.historyOnly,
      };
    return { kind: "chat", reply: clarifyTask };
  }
  if (!role) return { kind: "chat", reply: "这次想买房、卖房，还是处理经纪服务？" };
  return { kind: "route", create: true, role, city, historyOnly: false };
}
function decisionFor(plan, context, homeText) {
  const domain = domains.find((d) => d.id === plan.domain);
  if (domain && !domain.available)
    return { kind: "notice", reply: `${domain.short}领域暂未开通。` };
  if (domain && domain.id !== "anjia")
    return {
      kind: "space",
      domain: domain.id,
      label: domain.label,
      text: homeText || "",
      reply: plan.reply || `正在为你打开「${domain.label}」探索空间。`,
    };
  const all = context.assistants;
  let found = plan.assistantIds.map((id) => all.find((a) => a.id === id));
  if (plan.action === "chat" || plan.action === "clarify")
    return { kind: "chat", reply: plan.reply || "想先做哪件事？" };
  if (plan.action === "summary")
    return {
      kind: "summary",
      reply: "这是目前可以继续的进展。",
      sources: found.length ? found : all,
    };
  if (plan.action === "private") {
    requireValue(plan.scopes.length > 0);
    if (!found.length) found = all;
    if (found.length === 1)
      return {
        kind: "permission",
        assistantId: found[0].id,
        sourceName: found[0].name,
        scopes: [...new Set(plan.scopes)],
        reply: "查看具体内容前，请确认来源和读取范围。",
      };
    return found.length
      ? {
          kind: "choice",
          purpose: "permission",
          choices: found,
          scopes: [...new Set(plan.scopes)],
          reply: "你想查看哪位知己？",
        }
      : { kind: "notice", reply: "还没有可查看的领域知己。" };
  }
  requireValue(plan.domain === "anjia");
  if (plan.role === "broker") {
    const brokers = all.filter((a) => a.role === "broker");
    const named = brokers.filter((a) => plan.assistantIds.includes(a.id));
    const choices = named.length === 1 ? named : brokers;
    if (choices.length === 1)
      return { kind: "route", assistantId: choices[0].id, historyOnly: plan.historyOnly };
    if (choices.length > 1)
      return {
        kind: "choice",
        purpose: "route",
        choices,
        historyOnly: plan.historyOnly,
        reply: "要继续哪段经纪服务对话？",
      };
  }
  if (homeText)
    return homeRoute(plan, all, homeText, context.history?.at(-1)?.body === clarifyTask);
  if (!plan.role && !plan.historyOnly && !found.length)
    return { kind: "chat", reply: "这次想买房、卖房，还是处理经纪服务？" };
  found = found.filter(
    (a) => (!plan.role || a.role === plan.role) && (!plan.city || !a.city || a.city === plan.city),
  );
  if (!found.length && !plan.forceNew)
    found = all.filter(
      (a) =>
        (!plan.role || a.role === plan.role) && (!plan.city || !a.city || a.city === plan.city),
    );
  if (plan.forceNew) found = [];
  if (found.length > 1)
    return {
      kind: "choice",
      purpose: "route",
      choices: found,
      historyOnly: plan.historyOnly,
      reply: "想接着哪位安家知己聊？",
    };
  if (found.length === 1)
    return { kind: "route", assistantId: found[0].id, historyOnly: plan.historyOnly };
  if (plan.historyOnly && !plan.forceNew)
    return { kind: "notice", reply: "还没有找到这段历史对话，可以新建一位知己开始。" };
  requireValue(["buyer", "seller", "broker"].includes(plan.role));
  return { kind: "route", create: true, role: plan.role, city: plan.city, historyOnly: false };
}
function createOverview({ rpc, complete, defaultConnection, box, ensureDefaultConnection }) {
  const pending = new Map();
  async function send(owner, arg, requestId) {
    const fingerprint = crypto
      .createHash("sha256")
      .update(JSON.stringify(["overviewSend", arg]))
      .digest("hex");
    const receipt = await rpc(owner, "overviewReceipt", { fingerprint }, requestId);
    if (receipt?.kind) {
      if (receipt.kind === "route" && receipt.created) await ensureDefaultConnection(owner);
      return receipt;
    }
    const context = await rpc(owner, "overviewContext", {});
    requireValue(context.name, "请先为总览知己命名。");
    const config = await defaultConnection?.();
    requireValue(
      config?.settings && config.encryptedSecret,
      "总览知己的模型连接尚未配置，请联系管理员。",
    );
    requireValue(
      typeof arg.text === "string" && arg.text.trim().length > 0 && arg.text.length <= 6000,
      "请填写1到6000字的想法。",
    );
    let raw;
    try {
      raw = await complete(config.settings, box.open(config.encryptedSecret), [
        { role: "system", content: overviewInstructions },
        {
          role: "user",
          content: JSON.stringify({ context, text: arg.text, home: arg.entry === "home" }),
        },
      ]);
    } catch (error) {
      throw new PublicError(error.message);
    }
    const decision = decisionFor(
      planFor(raw, context),
      context,
      arg.entry === "home" ||
        (context.history?.at(-1)?.kind === "assistant" &&
          context.history.at(-1).body === clarifyTask)
        ? arg.text.trim()
        : undefined,
    );
    const result = await rpc(
      owner,
      "overviewApply",
      { text: arg.text.trim(), decision, _fingerprint: fingerprint },
      requestId,
    );
    if (result.kind === "route" && result.created) await ensureDefaultConnection(owner);
    return result;
  }
  async function dispatch(owner, op, arg, requestId) {
    if (op === "overviewState")
      return {
        ...(await rpc(owner, op, { useDefaultName: arg.useDefaultName === true })),
        domains,
      };
    if (op === "overviewSend") {
      const key = `${owner}:${requestId}`,
        fingerprint = JSON.stringify(arg),
        previous = pending.get(key);
      if (previous) {
        requireValue(previous.fingerprint === fingerprint, "操作编号已用于其他内容。");
        return previous.promise;
      }
      const promise = send(owner, arg, requestId);
      pending.set(key, { fingerprint, promise });
      try {
        return await promise;
      } finally {
        pending.delete(key);
      }
    }
    return rpc(owner, op, arg, requestId);
  }
  return { dispatch };
}
module.exports = { createOverview, planFor, decisionFor, domains };
