import type {
  Bootstrap,
  CreditProfile,
  CreditSummary,
  OverviewState,
} from "@rakazo/contracts/soulmate-client";
import { COMMUNITY_CHARTER } from "./credit";
import type { Details, Field } from "./details";

export function createConnectionForm(view: Details, id?: string) {
  const c = view.boot.connections.find((c) => c.id === id),
    local = c?.settings.execution === "local";
  const form: Field[] = [
    { key: "label", label: "连接名称", value: c?.label, required: true },
    ...(!local
      ? [
          {
            key: "baseUrl",
            label: "服务地址",
            value: c?.settings.baseUrl,
            required: true,
            type: "url",
          },
        ]
      : []),
    {
      key: "model",
      label: "模型名称",
      value: c?.settings.model,
      required: true,
    },
    ...(!local
      ? [
          {
            key: "contextWindow",
            label: "上下文容量（按模型支持填写）",
            value: String(c?.settings.contextWindow || 16384),
            type: "number",
          },
          ...(c?.settings.reasoningEffort
            ? [
                {
                  key: "reasoningEffort",
                  label: "思考强度（需模型支持）",
                  value: c.settings.reasoningEffort,
                  options: [
                    { value: "low", label: "低" },
                    { value: "high", label: "高" },
                    { value: "max", label: "最高" },
                  ],
                },
              ]
            : [
                {
                  key: "thinkingMode",
                  label: "思考模式（需模型支持）",
                  value: c?.settings.thinkingMode || "default",
                  options: [
                    { value: "default", label: "使用模型默认值" },
                    { value: "disabled", label: "关闭思考" },
                    { value: "enabled", label: "开启思考" },
                  ],
                },
              ]),
          {
            key: "secret",
            label: c ? "新密钥（留空保留）" : "连接密钥",
            type: "password",
            required: !c,
            sensitive: true,
          },
        ]
      : []),
    {
      key: "scope",
      label: "允许使用的知己",
      value: c ? "current" : "all",
      required: true,
      options: [
        ...(c ? [{ value: "current", label: "保留当前授权范围" }] : []),
        { value: "all", label: "当前所有知己" },
        ...view.boot.assistants.map((a) => ({ value: a.id, label: a.name })),
      ],
    },
  ];
  return view.command(
    c ? "编辑连接" : "添加模型连接",
    async (values) => {
      const settings = {
        ...c?.settings,
        execution: local ? "local" : "cloud",
        baseUrl: values.baseUrl || c?.settings.baseUrl,
        model: values.model,
        contextWindow: Number(values.contextWindow) || c?.settings.contextWindow,
      } as Bootstrap["connections"][number]["settings"];
      delete settings.thinkingMode;
      delete settings.reasoningEffort;
      if (values.thinkingMode && values.thinkingMode !== "default")
        settings.thinkingMode = values.thinkingMode as "enabled" | "disabled";
      if (values.reasoningEffort)
        settings.reasoningEffort = values.reasoningEffort as "low" | "high" | "max";
      await view.refreshBoot("saveConnection", {
        ...(c ? { id: c.id } : {}),
        label: values.label,
        settings,
        secret: values.secret || "",
        assistantIds:
          values.scope === "current"
            ? c?.assistant_ids || []
            : values.scope === "all"
              ? view.boot.assistants.map((a) => a.id)
              : [values.scope],
      });
    },
    form,
  );
}

export function renderOverviewPermissions(view: Details) {
  const { boot } = view;
  view.heading("默认可读");
  view.text("本人各领域的已确认信息与会话状态。");
  view.heading("按需授权");
  view.text("聊天原文与私人记忆，仅按你确认的来源、范围和时效读取。");
  for (const grant of view.overview?.grants || []) {
    const source = boot.assistants.find((a) => a.id === grant.assistantId);
    view.row(
      "fact",
      source?.name || "安家知己",
      `${grant.scopes.map((s) => (s === "memory" ? "私人记忆" : "聊天原文")).join("、")} · ${grant.active ? "授权中" : grant.revoked ? "已撤销" : "已失效"}`,
    );
    if (grant.active)
      view.button(
        "撤销这条授权",
        async () => {
          view.overview = await view.client.call<OverviewState>("overviewRevoke", {
            grantId: grant.id,
          });
        },
        [],
        undefined,
        "shield-check",
        "outline",
      );
  }
  if (!view.overview?.grants.length) view.text("还没有额外授权记录。");
}

export function renderAccount(view: Details) {
  const { boot } = view;
  const unreadCount = boot.system_messages?.unread_count || 0;
  view.link(
    boot.credit
      ? `我的信用分（${boot.credit.score_text} · ${boot.credit.tier_label}）`
      : "我的信用分（80分 · 信用良好）",
    "credit",
  );
  view.link(unreadCount > 0 ? `系统消息（${unreadCount} 条未读）` : "系统消息", "systemMessages");
  view.link("实名核验状态", "identity");
  if (boot.brokerReviewer)
    view.action(
      "经纪人入驻审核",
      async () => {
        await wx.navigateTo({ url: "/pages/admin/index" });
      },
      [],
      undefined,
      "briefcase-business",
    );
  view.action(
    "修改总览知己名称",
    async (values) => {
      await view.client.call("overviewName", { name: values.name });
      await view.refreshBoot("bootstrap", {});
    },
    [
      {
        key: "name",
        label: "知己的名字",
        value: boot.overview?.name || "",
        required: true,
      },
    ],
    undefined,
    "pencil",
  );
  view.link("数据与授权", "overviewPermissions");
  for (const [label, kind] of [
    ["我的记忆", "memories"],
    ["我的素材", "assets"],
    ["外观", "appearance"],
    ["通知偏好", "notifications"],
  ])
    view.link(label, kind);
  view.button(
    "退出当前工作区",
    async () => view.logout(),
    [],
    "退出后将返回首页。",
    "log-out",
    "text",
  );
}

export function renderCharterSection(view: Details, accepted: boolean) {
  view.heading(COMMUNITY_CHARTER.title);
  view.text(COMMUNITY_CHARTER.shortText);
  if (accepted) {
    view.button(
      view.showCharter ? "收起完整公约" : "查看完整公约",
      async () => {
        view.showCharter = !view.showCharter;
        view.render();
      },
      [],
      undefined,
      "shield-check",
      "outline",
    );
    if (view.showCharter) {
      for (const rule of COMMUNITY_CHARTER.rules)
        view.row("fact", `${rule.index}. ${rule.title}`, rule.detail);
    }
    return;
  }
  for (const rule of COMMUNITY_CHARTER.rules)
    view.row("fact", `${rule.index}. ${rule.title}`, rule.detail);
  view.button(
    "我已阅读并同意",
    async () => {
      const res = await view.client.call<{ credit: CreditSummary }>("acceptCharter", {
        version: COMMUNITY_CHARTER.version,
        agreed: true,
      });
      view.boot = { ...view.boot, credit: res.credit };
      view.creditProfile = await view.client.call<CreditProfile>("creditProfile");
      view.notifyBoot();
    },
    [],
    "我已完整阅读并同意《知己社区公约》。",
    "shield-check",
    "primary",
  );
}

export function renderAppearance(view: Details) {
  const { boot } = view;
  view.text("选择外观");
  for (const [value, label] of [
    ["light", "白色"],
    ["dark", "深色"],
    ["system", "跟随系统"],
  ]) {
    const key = view.command(label, async () => {
      await view.refreshBoot("preferences", { appearance: value });
      view.preference(value);
    });
    view.rows.push({
      key,
      kind: "radio",
      label,
      selected: (boot.preferences.appearance || "light") === value,
      icon: { light: "sun", dark: "moon", system: "monitor" }[value],
    });
  }
}

export function renderNotifications(view: Details) {
  const { boot } = view;
  view.text("重新进入或切回小程序时，自动更新事项进展。");
  const key = view.command("保存事项通知偏好", async () =>
    view.refreshBoot("preferences", {
      notifications: !boot.preferences.notifications,
    }),
  );
  view.rows.push({
    key,
    kind: "toggle",
    label: "保存事项通知偏好",
    selected: !!boot.preferences.notifications,
  });
  view.text("微信订阅通知尚未开通。");
}

export function renderModels(view: Details) {
  const { boot } = view;
  view.text("选择可使用连接的知己。保存配置不会发起模型请求。");
  for (const c of boot.connections) {
    const edit = view.connectionForm(c.id);
    const remove = view.command(
      "移除连接",
      () => view.refreshBoot("deleteConnection", { id: c.id }),
      [],
      "我确认移除此连接，已授权的知己将不能继续使用它。",
    );
    view.rows.push({
      key: `connection-${c.id}`,
      kind: "record",
      label: c.label,
      caption: c.settings.model,
      body:
        c.assistant_ids
          .map((id) => boot.assistants.find((a) => a.id === id)?.name)
          .filter(Boolean)
          .join(" · ") || "尚未授权知己",
      actions: [
        { key: edit, label: "编辑" },
        { key: remove, label: "移除", destructive: true },
      ],
    });
  }
  const add = view.connectionForm();
  view.rows.push({
    key: add,
    kind: "action",
    label: "添加连接",
    icon: "plus",
    variant: "outline",
  });
}

export function renderMemories(view: Details) {
  const { boot } = view;
  view.text("小安只使用你允许的全局记忆和当前知己的记忆。");
  for (const m of boot.memories) {
    const edit = view.command(
      "编辑记忆",
      async (v) =>
        view.refreshBoot("saveMemory", {
          id: m.id,
          text: v.text,
          ...(m.assistant_id ? { assistantId: m.assistant_id } : {}),
        }),
      [
        {
          key: "text",
          label: "记忆内容",
          type: "textarea",
          required: true,
          value: m.body,
        },
      ],
    );
    const remove = view.command(
      "删除记忆",
      async () => view.refreshBoot("deleteMemory", { id: m.id }),
      [],
      "删除后，小安将不再使用这条记忆。",
    );
    view.rows.push({
      key: `memory-${m.id}`,
      kind: "record",
      label: "",
      caption: m.assistant_id
        ? boot.assistants.find((a) => a.id === m.assistant_id)?.name || "知己"
        : "所有知己",
      body: m.body,
      actions: [
        { key: edit, label: "编辑" },
        { key: remove, label: "删除", destructive: true },
      ],
    });
  }
  view.button(
    "添加记忆",
    async (v) =>
      view.refreshBoot("saveMemory", {
        text: v.text,
        ...(v.scope !== "all" ? { assistantId: v.scope } : {}),
      }),
    [
      { key: "text", label: "记忆内容", type: "textarea", required: true },
      {
        key: "scope",
        label: "使用范围",
        value: view.thread?.assistant.id || "all",
        required: true,
        options: [
          { value: "all", label: "所有知己" },
          ...boot.assistants.map((a) => ({ value: a.id, label: a.name })),
        ],
      },
    ],
    undefined,
    "plus",
    "outline",
  );
}

export interface IdentityInfo {
  realName: string;
  authorized?: boolean;
  isolated?: boolean;
  channel?: string;
  maskedName?: string;
  maskedId?: string;
  maskedPhone?: string;
}

export interface DirectInfo {
  hasDemand?: boolean;
  sellerVisible?: boolean;
  exactCount?: number;
  relaxedCount?: number;
}

export function renderProgressDirect(view: Details) {
  const t = view.thread;
  if (!t || t.assistant.role !== "buyer" || !t.business.demand) return;
  const info = view.directInfo;
  const visible = Boolean(info?.sellerVisible);
  const exact = info?.exactCount || 0;
  const relaxed = info?.relaxedCount || 0;
  const statusText = exact
    ? `当前匹配 ${exact} 套同城直售房源`
    : relaxed
      ? `当前有 ${relaxed} 套相近直售房源`
      : "暂无同城直售房源";
  view.heading("房东直售设置");
  view.row("fact", "同城直售状态", statusText);
  const key = view.command("允许同城在售卖家看到我的公开需求", async () => {
    const next = !view.directInfo?.sellerVisible;
    const res = await view.client.call<{ sellerVisible: boolean }>("directConnect", {
      assistantId: t.assistant.id,
      action: "toggleSellerShare",
      sellerVisible: next,
    });
    view.directInfo = { ...view.directInfo, hasDemand: true, sellerVisible: !!res.sellerVisible };
    view.onDirectChange?.(!!res.sellerVisible);
    view.render();
  });
  view.rows.push({
    key,
    kind: "toggle",
    label: "允许同城在售卖家看到我的公开需求",
    selected: visible,
  });
  view.text(
    "开启后，新上架同城房东可看到你的城市、户型与预算等公开条件并主动投递，不公开私人备注。",
  );
}

export function renderIdentity(view: Details) {
  const info = view.identityInfo || { realName: "unverified" };
  const labelMap: Record<string, string> = {
    verified: "已通过实名核验",
    pending: "实名审核中",
    unverified: "尚未实名核验",
    expired: "实名核验已过期",
    failed: "实名核验未通过",
    revoked: "实名核验已撤销",
  };
  const descMap: Record<string, string> = {
    verified: "你的主账号已完成实名核验，可正常发起直连、公开需求、看房预约与交易授权。",
    pending: "你的实名核验申请已提交，系统或审核人员正在核验中，完成后即可继续相关操作。",
    unverified:
      "浏览房源与找房咨询无需实名；仅在向同城卖家/经纪人公开需求、发起直连或看房签约等关键操作前需要完成实名核验。",
    expired: "之前的实名核验已超过有效期，请重新完成核验。",
    failed: "上一次核验信息未能匹配，请核对姓名、身份证号和本人实名手机号后重新提交。",
    revoked: "当前实名状态已撤销，请重新完成核验。",
  };
  const channelLabel: Record<string, string> = {
    tencent_phone_3elem: "运营商三要素自动实名核验",
    manual_review: "实名核验专员复核",
    isolated_sample: "隔离联调样例核验",
  };
  const statusLabel = labelMap[info.realName] || "实名状态待核实";
  view.rows.push({
    key: "identity-summary",
    kind: "summary",
    label: statusLabel,
    caption: "个人主账号实名核验（全角色共用）",
    value: descMap[info.realName] || "请刷新查看最新实名核验状态。",
  });
  view.row("fact", "当前状态", statusLabel);
  if (info.maskedName) view.row("fact", "实名姓名", info.maskedName);
  if (info.maskedId) view.row("fact", "证件号码", info.maskedId);
  if (info.maskedPhone) view.row("fact", "实名手机号", info.maskedPhone);
  view.row(
    "fact",
    "核验方式",
    (info.channel && channelLabel[info.channel]) ||
      (info.isolated ? "隔离联调样例核验" : "三要素实名核验 / 人工复核"),
  );
  view.text("证件信息仅用于当次实名核验，采用加密与单向脱敏处理，平台不保存身份证号明文。");
  if (info.realName !== "verified") {
    view.button(
      info.realName === "unverified"
        ? "去实名认证"
        : info.realName === "pending"
          ? "提交三要素实名核验"
          : "重新实名认证",
      async (values) => {
        const name = (values.name || "").trim();
        const idNumber = (values.idNumber || "").trim().toUpperCase();
        const phone = (values.phone || "").trim();
        if (name.length < 2 || name.length > 30) throw new Error("请填写本人真实姓名。");
        if (!/^\d{17}[\dX]$/.test(idNumber))
          throw new Error("请输入有效的 18 位中国大陆身份证号。");
        if (!/^1[3-9]\d{9}$/.test(phone)) throw new Error("请输入有效的 11 位实名手机号。");
        view.identityInfo = await view.client.call<IdentityInfo>("submitKyc", {
          name,
          idNumber,
          phone,
          agreed: true,
        });
        view.render();
      },
      [
        { key: "name", label: "真实姓名", required: true },
        { key: "idNumber", label: "身份证号（18位）", required: true, sensitive: true },
        { key: "phone", label: "本人实名手机号", type: "phone", required: true },
      ],
      "我确认以上为本人真实身份信息，同意授权知己平台进行实名核验（仅用于身份真实性核验，不保存明文证件号）。",
      "user-round",
      "primary",
    );
  }
  if (info.realName === "pending") {
    view.button(
      "刷新核验状态",
      async () => {
        view.identityInfo = await view.client.call<IdentityInfo>("identityStatus");
        view.render();
      },
      [],
      undefined,
      "refresh-cw",
      "outline",
    );
  }
}
