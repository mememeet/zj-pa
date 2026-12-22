import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

async function load(file, globals = {}) {
  const result = await build({
    entryPoints: [new URL(`../src/${file}`, import.meta.url).pathname],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "neutral",
    define: {
      __SOULMATE_ENV__: '"fixture"',
      __SOULMATE_FUNCTION__: '"fixture-function"',
      __SOULMATE_HTTP_AUTH__: "false",
    },
  });
  const exports = {};
  const context = { module: { exports }, exports, ...globals };
  vm.runInNewContext(result.outputFiles[0].text, context);
  return context.module.exports;
}

test("miniprogram protects counterpart scores and offers zero-point review without legacy deadlines", async () => {
  const { Details } = await load("lib/details.ts");
  const calls = [];
  const summary = {
    account_id: "acct-1",
    score: 72,
    score_text: "72分",
    tier: "watch",
    tier_label: "信用一般",
    status: "active",
    restricted_until: null,
    charter_version: "",
    charter_accepted: false,
    charter_accepted_at: null,
    fulfillment_count: 7,
    regret_count_12m: 1,
    regret_used: true,
    regret_remaining: 0,
    regret_used_at: "2026-12-15T00:00:00Z",
    next_fee_multiplier: 1,
  };
  const profile = {
    summary,
    quiz_eligible: false,
    ledger: [
      {
        id: "led-1",
        account_id: "acct-1",
        case_id: "case-1",
        role_context: "buyer",
        event_code: "deal_regret_first",
        label: "核实单方反悔",
        base_points: 0,
        decay_factor: 1,
        delta: 0,
        score_before: 72,
        score_after: 72,
        reason: "个人计划变动",
        evidence_ref: "",
        counted: true,
        can_appeal: true,
        appeal_deadline: "2027-01-01T00:00:00Z",
        appeal_status: "none",
        appeal_reason: "",
        reversal_of: null,
        created_at: new Date().toISOString(),
      },
    ],
  };
  const thread = {
    credit: summary,
    assistant: { id: "bot", role: "buyer", name: "安家", facts: {}, draft: "", updated_at: "" },
    business: {},
    journeys: {
      brokers: [],
      cases: [
        {
          id: "case-1",
          title: "浦东两居",
          revision: 4,
          side: "buyer",
          status: "consensus",
          price_wan: 400,
          data: {
            conversation_open: true,
            consensus_at: new Date().toISOString(),
            terms: { version: 1, price: 400, conditions: "正常过户" },
          },
          payment_due_at: new Date(Date.now() + 48 * 3600 * 1000).toISOString(),
          participant_credits: [
            {
              role: "buyer",
              label: "买家",
              is_self: true,
              score: 72,
              score_text: "72分",
              tier: "watch",
              tier_label: "信用一般",
              status: "active",
            },
            {
              role: "seller",
              label: "卖家",
              can_serve: false,
              score: 86,
              score_text: "86分",
              tier: "good",
              tier_label: "信用良好",
              status: "active",
            },
            {
              role: "broker",
              label: "经纪人·张敏",
              score: 91.8,
              score_text: "91.8分",
              tier: "great",
              tier_label: "信用优秀",
              status: "active",
            },
          ],
          messages: [],
          evidence: [],
        },
      ],
    },
    assets: [],
  };
  const sysMsgItem = {
    id: "sm-1",
    account_id: "acct-1",
    category: "credit",
    severity: "warning",
    title: "已核实单方反悔（0分）",
    body: "本次计次，不扣分。",
    event_code: "deal_regret_first",
    ledger_id: "led-1",
    case_id: "case-1",
    meta: { delta: 0, can_appeal: true },
    read_at: null,
    created_at: new Date().toISOString(),
  };
  const boot = {
    credit: summary,
    system_messages: { unread_count: 1, latest_unread: sysMsgItem },
    assistants: [],
    connections: [],
    memories: [],
    preferences: {},
  };
  const view = new Details(
    {
      call: async (op, input) => {
        calls.push({ op, input });
        if (op === "creditProfile") return profile;
        if (op === "creditFeedback")
          return {
            recorded: true,
            profile: {
              ...profile,
              feedback_cases: profile.feedback_cases.map((item) => ({
                ...item,
                submitted_at: "2026-12-17T00:00:00Z",
              })),
            },
          };
        if (op === "systemMessages") return { unread_count: 1, items: [sysMsgItem] };
        if (op === "markSystemMessagesRead")
          return { unread_count: 0, items: [{ ...sysMsgItem, read_at: new Date().toISOString() }] };
        if (op === "acceptCharter")
          return { credit: { ...summary, charter_accepted: true, charter_version: "v2" } };
        if (op === "submitCreditAppeal") return profile;
        return { state: thread, result: {} };
      },
    },
    boot,
    thread,
    () => {},
    async (kind, id) => view.load(kind, id),
    () => {},
    () => {},
  );

  // 1. "my" shows exact score entry & unread system messages
  await view.load("my");
  assert.ok(view.rows.some((r) => r.label.includes("72分")));
  assert.ok(view.rows.some((r) => r.label.includes("系统消息（1 条未读）")));

  // 1b. "systemMessages" lists credit deduction notice & marks read
  await view.load("systemMessages");
  assert.ok(view.rows.some((r) => r.label.includes("已核实单方反悔")));
  const markAllBtn = [...view.actions.values()].find((a) => a.label === "全部标为已读");
  assert.ok(markAllBtn);
  await markAllBtn.run({});
  assert.ok(calls.some((c) => c.op === "markSystemMessagesRead"));

  await view.load("case", "case-1");
  const participantRow = view.rows.find((r) => r.label === "参与方信用");
  assert.match(participantRow.value, /买家 72分/);
  assert.match(participantRow.value, /卖家 信用良好 · 服务受限/);
  assert.doesNotMatch(participantRow.value, /86分|91.8分/);
  assert.ok(!view.rows.some((r) => r.label === "平台付款提醒"));
  const close = [...view.actions.values()].find((a) => a.label === "关闭本次对接");
  assert.match(close.consent, /不会自动扣分/);
  await close.run({ mutual_release: "true", text: "协商解除" });
  assert.equal(calls.at(-1).input.input.data.mutual_release, true);

  const cases = thread.journeys.cases;
  cases.push({
    ...cases[0],
    id: "new-request",
    side: "seller",
    status: "consulting",
    data: { question: "可以看房吗？" },
  });
  await view.load("case", "new-request");
  const choices = [...view.actions.values()];
  const accept = choices.findIndex((a) => a.label === "确认本次对接");
  assert.ok(accept >= 0);
  const decline = choices[accept + 1];
  assert.equal(decline.label, "婉拒本次咨询");
  assert.ok(!choices.some((a) => a.label === "关闭本次对接"));
  await decline.run({ text: "暂不约看" });
  const declined = calls.at(-1).input.input;
  assert.equal(declined.case, "new-request");
  assert.equal(declined.revision, 4);
  assert.equal(declined.data.reason, "暂不约看");
  Object.assign(cases.at(-1), { status: "closed", data: { close_reason: "暂不约看" } });
  await view.load("case", "new-request");
  assert.equal(view.rows.find((r) => r.label === "结束原因")?.value, "暂不约看");
  cases.pop();

  await view.load("credit");
  const action = (word) => [...view.actions.values()].find((a) => a.label.startsWith(word));
  assert.ok(view.rows.some((r) => r.label === "累计履约" && r.value === "7 次"));
  assert.ok(view.rows.some((r) => r.label.includes("单方反悔（0分）")));
  assert.ok(!action("完成公约学习"));
  assert.ok(!action("查看完整公约"));
  assert.ok(view.rows.some((r) => r.label.startsWith("12.")));
  await action("我已阅读并同意").run({});
  assert.ok(
    calls.some((c) => c.op === "acceptCharter" && c.input.agreed && c.input.version === "v2"),
  );
  profile.summary.charter_accepted = true;
  await view.load("credit");
  assert.ok(!action("我已阅读并同意"));
  await action("查看完整公约").run({});
  assert.ok(view.rows.some((r) => r.label.startsWith("12.")));
  await action("申请复核").run({ reason: "核对情况" });
  assert.equal(calls.at(-1).input.ledgerId, "led-1");
  assert.equal(calls.at(-1).input.newEvidence, false);
  Object.assign(profile.ledger[0], {
    can_appeal: false,
    can_supplement: true,
    appeal_status: "rejected",
  });
  await view.load("credit");
  assert.ok(!action("申请复核"));
  await action("补交重大新证据").run({ reason: "新材料" });
  assert.equal(calls.at(-1).input.newEvidence, true);

  assert.ok(!action("履约反馈"));
  await view.load("case", "case-1");
  assert.ok(!action("反馈履约事实"));
  thread.journeys.cases[0].data.can_feedback = true;
  profile.feedback_cases = [
    {
      case_id: "case-1",
      title: "浦东两居",
      occurred_at: "2026-12-15T00:00:00Z",
      submitted_at: null,
    },
    {
      case_id: "case-2",
      title: "示例三居",
      occurred_at: "2026-12-14T00:00:00Z",
      submitted_at: null,
    },
  ];
  await view.load("credit");
  assert.ok(!action("反馈履约事实"));
  await action("履约反馈").run({});
  assert.ok(action("反馈履约事实 · 示例三居"));
  await view.load("case", "case-1");
  await action("反馈履约事实（自愿）").run({});
  assert.ok(!action("反馈履约事实 · 示例三居"));
  assert.ok(!calls.some((c) => c.op === "creditFeedback"));
  const feedback = action("反馈履约事实 · 浦东两居");
  assert.ok(view.rows.some((r) => r.label.includes("无需评分")));
  assert.equal(feedback.consent, undefined);
  assert.equal(feedback.fields[0].sensitive, true);
  await assert.rejects(feedback.run({ reason: "字".repeat(501) }), /500/);
  assert.ok(!calls.some((c) => c.op === "creditFeedback"));
  assert.equal(feedback.fields.length, 1);
  await feedback.run({ reason: "  已交接钥匙  " });
  assert.equal(calls.at(-1).op, "creditFeedback");
  assert.deepEqual(
    { ...calls.at(-1).input },
    { kind: "fulfillment", caseId: "case-1", reason: "已交接钥匙" },
  );
  view.render();
  assert.equal(view.boot.credit.score, 72);
  assert.ok(view.rows.some((r) => r.label === "已收到履约反馈"));
  assert.ok(action("补充反馈 · 浦东两居"));
});
