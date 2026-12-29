import type {
  Bootstrap,
  CreditProfile,
  CreditSummary,
  OverviewState,
} from "@rakazo/contracts/soulmate-client";
import { COMMUNITY_CHARTER } from "./credit";
import { beijingTime } from "./detail-values";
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
            key: "webSearch",
            label: "联网搜索（需模型支持内置联网）",
            value: c?.settings.webSearch ? "enabled" : "disabled",
            options: [
              { value: "disabled", label: "关闭" },
              { value: "enabled", label: "开启联网搜索" },
            ],
          },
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
      delete settings.webSearch;
      if (values.thinkingMode && values.thinkingMode !== "default")
        settings.thinkingMode = values.thinkingMode as "enabled" | "disabled";
      if (values.reasoningEffort)
        settings.reasoningEffort = values.reasoningEffort as "low" | "high" | "max";
      if (values.webSearch === "enabled") settings.webSearch = true;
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
  view.link("真我空间", "trueSelfSpace");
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
  if (!accepted || view.showCharter) {
    view.text(COMMUNITY_CHARTER.shortText);
    for (const rule of COMMUNITY_CHARTER.rules) {
      const title = rule.index + ". " + rule.title;
      if (view.showCharter) view.row("fact", title, rule.detail);
      else {
        view.action(title, async () => {
          view.charterRule = view.charterRule === rule.index ? 0 : rule.index;
          view.render();
        });
        if (view.charterRule === rule.index) view.text(rule.detail);
      }
    }
    if (view.showCharter) view.text(COMMUNITY_CHARTER.closing);
  }
  view.button(
    view.showCharter ? "收起完整公约" : "查看完整公约",
    async () => {
      view.showCharter = !view.showCharter;
      view.charterRule = 0;
      view.render();
    },
    [],
    undefined,
    "shield-check",
    "outline",
  );
  if (accepted) return;
  view.button(
    "同意并继续",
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
    undefined,
    "shield-check",
  );
}

export function renderCommunity(view: Details) {
  const profile = view.creditProfile;
  if (!profile) return;
  const submit = async (op: string, input: Record<string, unknown>) => {
    const result = await view.client.call<CreditProfile>(op, input);
    view.creditProfile = result;
    view.boot = { ...view.boot, credit: result.summary };
    view.notifyBoot();
    view.render();
  };
  for (const task of profile.jury || []) {
    view.heading("匿名陪审 · " + task.label);
    view.text(task.facts + "。请在 " + beijingTime(task.deadline) + " 前投票。");
    view.text(
      "本次 " +
        task.delta +
        " 分，关联对话 " +
        task.messages +
        " 条、凭据 " +
        task.evidence +
        " 份。" +
        (task.hasVote ? "有对方投票。" : ""),
    );
    for (const approve of [true, false])
      view.button(
        approve ? "支持纠正" : "维持原处理",
        () => submit("juryVote", { seatId: task.seatId, approve }),
        [],
        "陪审意见提交后无法更改。",
        undefined,
        "outline",
      );
  }
  const cases = (profile.community_cases || []).filter((c) => !view.id || c.caseId === view.id);
  if (!cases.length) return;
  view.heading("交易与互评");
  for (const item of cases) {
    const { caseId, title, voted } = item;
    if (!view.id) {
      view.action(title + " · " + beijingTime(item.at), async () => {
        view.communityId = view.communityId === caseId ? "" : caseId;
        view.render();
      });
      if (view.communityId !== caseId) continue;
    } else view.text(title);
    if (item.canCancel)
      view.button(
        "取消承诺",
        () => submit("cancelCommitment", { caseId, version: item.version, confirmed: true }),
        [],
        "确认取消这笔承诺并结束交易。本月首次免责，再次取消时对方可投票，核实后扣 1 分。",
        undefined,
        "outline",
      );
    if (item.completed && !voted.includes("approve"))
      view.button(
        "认可对方履约",
        () => submit("communityVote", { caseId, kind: "approve" }),
        [],
        "确认对方已按约履行，双方认可且合规交割后各加 1 分。",
        undefined,
        "outline",
      );
    if (voted.includes("approve")) view.text("已认可对方履约");
    for (const kind of ["false_info", "regret"] as const) {
      if (kind === "regret" && !item.canReportRegret) continue;
      const name = kind === "regret" ? "再次反悔" : "信息失实";
      if (voted.includes(kind)) {
        view.text(name + " · 已投票");
        continue;
      }
      view.button(
        name + " · 投扣分票",
        ({ reason }) => submit("communityVote", { caseId, kind, reason }),
        [{ key: "reason", label: "事实与依据", type: "textarea", required: true, sensitive: true }],
        "确认提交核实，属实后扣 1 分。每月首次反悔免责。",
        undefined,
        "outline",
      );
    }
  }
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
      caption: c.settings.model + (c.settings.webSearch ? " · 已开启联网" : ""),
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
  view.text(
    "小安只使用你允许的全局记忆和当前知己的记忆；本轮明确要求优先于历史记忆，删除后下一轮立即不再引用。",
  );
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
    const scopeName = m.assistant_id
      ? `仅「${boot.assistants.find((a) => a.id === m.assistant_id)?.name || "当前知己"}」可见`
      : "所有知己共享";
    const createdDate =
      typeof (m as { created_at?: string }).created_at === "string"
        ? (m as { created_at?: string }).created_at!.slice(0, 10)
        : "";
    view.rows.push({
      key: `memory-${m.id}`,
      kind: "record",
      label: "",
      caption: [scopeName, createdDate ? `${createdDate} 本人授权` : "本人授权"]
        .filter(Boolean)
        .join(" · "),
      body: m.body,
      actions: [
        { key: edit, label: "更正" },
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

export interface KycCapabilities {
  eid: boolean;
  eidAppId?: string;
  phone3Elem: boolean;
  phone3ElemRealtime?: boolean;
  wechatPhone?: boolean;
  defaultMethod: "eid" | "phone_3elem";
}

export interface IdentityInfo {
  realName: string;
  authorized?: boolean;
  isolated?: boolean;
  channel?: string;
  authLevel?: "eid_face" | "phone_3elem" | "idcard_ocr" | "manual";
  verifiedName?: string;
  maskedName?: string;
  maskedId?: string;
  maskedPhone?: string;
  idCardValidUntil?: string;
  hasIdMaterials?: boolean;
  capabilities?: KycCapabilities;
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
  if (t.business.demand.fields?.kind === "新房") return;
  const info = view.directInfo;
  const visible = Boolean(info?.sellerVisible);
  const exact = info?.exactCount || 0;
  const relaxed = info?.relaxedCount || 0;
  const statusText = exact
    ? `匹配 ${exact} 套直售`
    : relaxed
      ? `${relaxed} 套相近直售`
      : "暂无同城直售";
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
    key: "direct-setting-card",
    kind: "directSetting",
    label: "房东直售",
    badge: statusText,
    value: "允许同城在售房东看到我的公开需求",
    body: "开启后仅展示城市、户型与预算等公开条件，不公开私人备注。",
    selected: visible,
    actionKey: key,
  });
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
    failed: "上一次实名核验未通过，请重新发起核验或核对本人身份信息后重试。",
    revoked: "当前实名状态已撤销，请重新完成核验。",
  };
  const channelLabel: Record<string, string> = {
    tencent_eid: "微信实人核身（eID数字身份）",
    tencent_phone_3elem: "运营商三要素自动实名核验",
    tencent_idcard_ocr: "身份证OCR与实名核验",
    broker_kyc: "身份证OCR与实名核验",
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
  if (info.verifiedName || info.maskedName)
    view.row("fact", "实名姓名", info.verifiedName || info.maskedName || "");
  if (info.maskedId) view.row("fact", "证件号码", info.maskedId);
  if (info.idCardValidUntil) view.row("fact", "证件有效期", info.idCardValidUntil);
  if (info.maskedPhone) view.row("fact", "实名手机号", info.maskedPhone);
  view.row(
    "fact",
    "核验方式",
    (info.channel && channelLabel[info.channel]) ||
      (info.isolated
        ? "隔离联调样例核验"
        : info.capabilities?.eid
          ? "微信实人核身（eID数字身份）"
          : "运营商三要素实名核验"),
  );
  view.text("实名核验通过微信生态权威通道完成，无需上传身份证照片，平台不保存证件原图与人脸影像。");
  if (info.realName !== "verified") {
    const kycKey = view.button(
      info.realName === "unverified" ? "去实名认证" : "重新实名认证",
      async () => {},
      [],
      undefined,
      "user-round",
      "primary",
    );
    const action = view.actions.get(kycKey);
    if (action) {
      action.formId = "kyc-verify";
      action.submitLabel = "确认并核验";
    }
  } else if (info.capabilities?.eid && info.channel !== "tencent_eid") {
    const upgradeKey = view.button(
      "升级微信实人核身（eID）",
      async () => {},
      [],
      undefined,
      "shield-check",
      "outline",
    );
    const action = view.actions.get(upgradeKey);
    if (action) {
      action.formId = "kyc-verify";
      action.submitLabel = "开始实人认证";
    }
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
