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

test("miniprogram shows exact participant credit scores, charter brief, payment deadline, and credit profile actions", async () => {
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
    regret_used: true,
    regret_remaining: 0,
    regret_used_at: "2026-12-15T00:00:00Z",
    next_fee_multiplier: 1,
  };
  const profile = {
    summary,
    quiz_eligible: true,
    ledger: [
      {
        id: "led-1",
        account_id: "acct-1",
        case_id: "case-1",
        role_context: "buyer",
        event_code: "deal_regret_first",
        label: "点击成交后单方毁约（消耗终身1次反悔机会）",
        base_points: -5,
        decay_factor: 1,
        delta: -5,
        score_before: 77,
        score_after: 72,
        reason: "个人计划变动",
        evidence_ref: "",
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
              score: 72,
              score_text: "72分",
              tier: "watch",
              tier_label: "信用一般",
              status: "active",
            },
            {
              role: "seller",
              label: "卖家",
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
    title: "【信用扣分通知】已消耗终身 1 次反悔机会（-5分）",
    body: "你在点击成交后发起单方毁约，轻扣 5 分（77分 → 72分）。",
    event_code: "deal_regret_first",
    ledger_id: "led-1",
    case_id: "case-1",
    meta: { delta: -5, can_appeal: true },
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
        if (op === "systemMessages") return { unread_count: 1, items: [sysMsgItem] };
        if (op === "markSystemMessagesRead")
          return { unread_count: 0, items: [{ ...sysMsgItem, read_at: new Date().toISOString() }] };
        if (op === "acceptCharter")
          return { credit: { ...summary, charter_accepted: true, charter_version: "v1" } };
        if (op === "completeCharterQuiz")
          return {
            ...profile,
            quiz_eligible: false,
            summary: { ...summary, score: 75, score_text: "75分" },
          };
        if (op === "submitCreditAppeal") return profile;
        return { state: thread, result: {} };
      },
    },
    boot,
    thread,
    () => {},
    async () => {},
    () => {},
    () => {},
  );

  // 1. "my" shows exact score entry & unread system messages
  await view.load("my");
  assert.ok(view.rows.some((r) => r.label.includes("72分")));
  assert.ok(view.rows.some((r) => r.label.includes("系统消息（1 条未读）")));

  // 1b. "systemMessages" lists credit deduction notice & marks read
  await view.load("systemMessages");
  assert.ok(view.rows.some((r) => r.label.includes("已消耗终身 1 次反悔机会")));
  const markAllBtn = [...view.actions.values()].find((a) => a.label === "全部标为已读");
  assert.ok(markAllBtn);
  await markAllBtn.run({});
  assert.ok(calls.some((c) => c.op === "markSystemMessagesRead"));

  // 2. "case" shows exact participant scores, charter brief, payment deadline, and post-consensus regret close form
  await view.load("case", "case-1");
  const participantRow = view.rows.find((r) => r.label === "参与方信用分");
  assert.ok(participantRow);
  assert.equal(participantRow.value, "买家 72分 · 卖家 86分 · 经纪人·张敏 91.8分");
  assert.ok(
    view.rows.some((r) => r.label === "平台付款提醒" && /3 天内平台付款/.test(r.value || "")),
  );
  const closeAction = [...view.actions.values()].find((a) => a.label === "成交后解除 / 反悔");
  assert.ok(closeAction);
  assert.match(closeAction.consent || "", /扣减 20 信用分/);
  await closeAction.run({ mutual_release: "false", text: "不买了" });
  assert.equal(calls.at(-1).input.input.data.mutual_release, false);
  assert.equal(calls.at(-1).input.input.data.reason, "不买了");

  // 3. "credit" loads profile, supports charter acceptance, quiz repair, and 7-day appeal
  await view.load("credit");
  assert.ok(view.rows.some((r) => r.kind === "summary" && r.label === "72分"));
  const acceptBtn = [...view.actions.values()].find((a) => a.label.includes("同意并签署"));
  assert.ok(acceptBtn);
  await acceptBtn.run({});
  assert.ok(calls.some((c) => c.op === "acceptCharter" && c.input.agreed === true));
  const quizBtn = [...view.actions.values()].find((a) => a.label.includes("公约学习修复"));
  assert.ok(quizBtn);
  await quizBtn.run({});
  assert.ok(calls.some((c) => c.op === "completeCharterQuiz"));
  const appealBtn = [...view.actions.values()].find((a) => a.label.startsWith("申诉："));
  assert.ok(appealBtn);
  await appealBtn.run({ reason: "确属不可抗力" });
  assert.ok(calls.some((c) => c.op === "submitCreditAppeal" && c.input.ledgerId === "led-1"));
});
