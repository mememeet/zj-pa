import { useLingui } from "@lingui/react/macro";
import type {
  CreditFeedback,
  CreditFeedbackResult,
  CreditProfile,
  CreditSummary,
} from "@rakazo/contracts/soulmate-client";
import { COMMUNITY_CHARTER, formatCreditScore } from "@rakazo/contracts/soulmate-client";
import { Button, OptionSelect, Textarea } from "@rakazo/ui-web";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { CharterRules } from "./CharterRules";
import { call } from "./client";
import type { Bootstrap } from "./types";
import type { CloudClient } from "./use-cloud-action";

interface Props {
  boot: Bootstrap;
  caseId?: string;
  busy: boolean;
  run: (action: (client: CloudClient) => Promise<void>) => void;
  updateBoot: (boot: Bootstrap) => void;
}

function formatDateTime(value?: string | null) {
  if (!value) return "";
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return value;
  return dt.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
}

export function CreditPanel({ boot, busy, run, updateBoot, caseId }: Props) {
  const { t } = useLingui();
  const [profile, setProfile] = useState<CreditProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);

  const [feedbackId, setFeedbackId] = useState(caseId ?? "");
  const [facts, setFacts] = useState("");
  const [feedbackMessage, setFeedbackMessage] = useState("");
  const [appealId, setAppealId] = useState<string | null>(null);
  const [appealReason, setAppealReason] = useState("");

  const load = async () => {
    setLoading(true);
    setLoadFailed(false);
    try {
      const next = await call<CreditProfile>("creditProfile");
      setProfile(next);
      updateBoot({ ...boot, credit: next.summary });
    } catch {
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const summary: CreditSummary | undefined = profile?.summary || boot.credit;
  const ledger = profile?.ledger || [];

  const feedbackCases = profile?.feedback_cases ?? [];
  const selected =
    feedbackCases.length === 1 && !feedbackId
      ? feedbackCases[0]
      : feedbackCases.find((item) => item.case_id === feedbackId);

  const submitFeedback = () => {
    if (!selected || !facts.trim()) return;
    const input = {
      kind: "fulfillment",
      caseId: selected.case_id,
      reason: facts.trim(),
    } satisfies CreditFeedback;
    run(async (client) => {
      const result = await client.call<CreditFeedbackResult>("creditFeedback", input);
      setProfile(result.profile);
      updateBoot({ ...boot, credit: result.profile.summary });
      setFacts("");
      setFeedbackMessage(result.recorded ? t`已收到履约反馈` : t`已收到相同内容，无需重复提交`);
    });
  };

  const [report, setReport] = useState<{ caseId: string; kind: "regret" | "false_info" } | null>(
    null,
  );
  const [reason, setReason] = useState("");
  const community = (op: string, input: Record<string, unknown>) => {
    run(async (client) => {
      const next = await client.call<CreditProfile>(op, input);
      setProfile(next);
      updateBoot({ ...boot, credit: next.summary });
      setReport(null);
      setReason("");
    });
  };
  const acceptCharter = () => {
    run(async (client) => {
      const res = await client.call<{ credit: CreditSummary }>("acceptCharter", {
        version: COMMUNITY_CHARTER.version,
        agreed: true,
      });
      updateBoot({ ...boot, credit: res.credit });
      await load();
    });
  };

  const submitAppeal = (ledgerId: string, newEvidence: boolean) => {
    if (!appealReason.trim()) return;
    run(async (client) => {
      const next = await client.call<CreditProfile>("submitCreditAppeal", {
        ledgerId,
        newEvidence,
        reason: appealReason.trim(),
      });
      setProfile(next);
      updateBoot({ ...boot, credit: next.summary });
      setAppealId(null);
      setAppealReason("");
    });
  };

  return (
    <div className="sm-credit-panel">
      <div className={`sm-credit-hero is-${summary?.tier || "good"}`}>
        <div className="sm-credit-score-row">
          <div>
            <small className="sm-muted">{t`各角色共用主账号信用分`}</small>
            <strong className="sm-credit-score">
              {summary ? summary.score_text : formatCreditScore(80)}
            </strong>
          </div>
          <span className="sm-credit-tier">
            {summary?.status === "expelled" || summary?.status === "restricted" ? (
              <ShieldAlert size={15} />
            ) : (
              <ShieldCheck size={15} />
            )}
            {summary?.tier_label || t`信用良好`}
          </span>
        </div>
        <div className="sm-credit-meta">
          <span>
            {t`累计履约`} {summary?.fulfillment_count ?? 0} {t`次`}
          </span>
          <span>
            {t`本月单方反悔`} {summary?.regret_count_month ?? 0} {t`次`}
          </span>
        </div>
        {summary?.status === "expelled" && (
          <p className="sm-inline-error" role="alert">
            {t`账号已停用。仍可查账、退款或申请复核。`}
          </p>
        )}
        {summary?.status === "restricted" && (
          <p className="sm-inline-error" role="alert">
            {t`仅暂停新收费对接。结清或纠错后解除，原有事项仍可办理。`}
          </p>
        )}
      </div>
      <section className="flex flex-col gap-3">
        <h2>{COMMUNITY_CHARTER.title}</h2>
        <CharterRules />
        {summary && !summary.charter_accepted && (
          <Button disabled={busy} onClick={acceptCharter}>{t`同意并继续`}</Button>
        )}
      </section>

      {profile?.jury?.map((task) => (
        <section key={task.seatId} className="flex flex-col gap-2">
          <h2>
            {t`匿名陪审`} <span className="text-muted-foreground">{task.label}</span>
          </h2>
          <p>{task.facts}</p>
          <p>
            {task.delta} {t`分`}{" "}
            <span className="text-muted-foreground">
              {t`关联对话`} {task.messages}，{t`凭据`} {task.evidence}
            </span>{" "}
            {task.hasVote ? t`有对方投票` : ""}
          </p>
          <p>
            {t`截止`} {formatDateTime(task.deadline)}
          </p>
          <div className="flex gap-2">
            {[true, false].map((approve) => (
              <Button
                key={String(approve)}
                variant="outline"
                disabled={busy}
                onClick={() => community("juryVote", { seatId: task.seatId, approve })}
              >
                {approve ? t`支持纠正` : t`维持原处理`}
              </Button>
            ))}
          </div>
        </section>
      ))}
      {profile?.community_cases
        ?.filter((item) => !caseId || caseId === item.caseId)
        .map((item) => (
          <details key={item.caseId} className="sm-credit-feedback">
            <summary>
              {item.title}{" "}
              <span className="text-muted-foreground">
                {formatDateTime(item.at)} {t`交易与互评`}
              </span>
            </summary>
            <div className="flex flex-col gap-2">
              {item.canCancel && (
                <details>
                  <summary>{t`取消承诺`}</summary>
                  <p>{t`取消将结束这笔交易。每月首次免责，再次取消对方可投票，核实后扣 1 分。`}</p>
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      community("cancelCommitment", {
                        caseId: item.caseId,
                        version: item.version,
                        confirmed: true,
                      })
                    }
                  >{t`确认取消承诺`}</Button>
                </details>
              )}
              {item.completed && (
                <Button
                  disabled={busy || item.voted.includes("approve")}
                  onClick={() =>
                    community("communityVote", { caseId: item.caseId, kind: "approve" })
                  }
                >
                  {item.voted.includes("approve") ? t`已认可对方履约` : t`认可对方履约`}
                </Button>
              )}
              {(["false_info", "regret"] as const).map(
                (kind) =>
                  (kind === "false_info" || item.canReportRegret) && (
                    <Button
                      key={kind}
                      variant="outline"
                      disabled={busy || item.voted.includes(kind)}
                      onClick={() => {
                        setReason("");
                        setReport({ caseId: item.caseId, kind });
                      }}
                    >
                      {kind === "regret" ? t`再次反悔` : t`信息失实`}{" "}
                      {item.voted.includes(kind) ? t`已投票` : t`投扣分票`}
                    </Button>
                  ),
              )}
              {report?.caseId === item.caseId && (
                <>
                  <Textarea
                    aria-label={t`事实与依据`}
                    placeholder={t`请说明事实与依据`}
                    value={reason}
                    maxLength={500}
                    onChange={(e) => setReason(e.target.value)}
                  />
                  <Button
                    disabled={busy || !reason.trim()}
                    onClick={() => community("communityVote", { ...report, reason })}
                  >{t`提交核实`}</Button>
                </>
              )}
            </div>
          </details>
        ))}
      {feedbackCases.length > 0 && (
        <details
          open={!!caseId}
          className="sm-credit-feedback"
          onToggle={(event) => {
            if (!event.currentTarget.open) setFeedbackMessage("");
          }}
        >
          <summary>{t`履约反馈（自愿）`}</summary>
          <div className="sm-appeal-box">
            {(!selected || feedbackCases.length > 1) && (
              <div className="flex flex-col gap-1">
                <span>{t`成交事项`}</span>
                <OptionSelect
                  aria-label={t`成交事项`}
                  placeholder={t`请选择成交事项`}
                  disabled={busy}
                  value={selected?.case_id ?? null}
                  options={feedbackCases.map((item) => ({
                    value: item.case_id,
                    label: `${item.title}（${formatDateTime(item.occurred_at)}）`,
                  }))}
                  onValueChange={(value) => {
                    setFeedbackId(value);
                    setFacts("");
                    setFeedbackMessage("");
                  }}
                />
              </div>
            )}
            {selected && (
              <>
                {feedbackCases.length === 1 && <strong>{selected.title}</strong>}
                {feedbackMessage ? (
                  <p role="status">{feedbackMessage}</p>
                ) : (
                  <>
                    {selected.submitted_at && (
                      <p className="sm-muted">
                        {t`上次提交`} {formatDateTime(selected.submitted_at)}
                      </p>
                    )}
                    <Textarea
                      rows={3}
                      maxLength={500}
                      disabled={busy}
                      aria-label={t`履约事实`}
                      placeholder={t`请描述交割或履约情况，限 500 字`}
                      value={facts}
                      onChange={(event) => setFacts(event.target.value)}
                    />
                    <p className="sm-muted">{t`补充履约事实不会代替互评或直接改变信用分。`}</p>
                    <div className="sm-actions">
                      <Button size="sm" disabled={busy || !facts.trim()} onClick={submitFeedback}>
                        {selected.submitted_at ? t`补充反馈` : t`提交履约反馈`}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={(event) => {
                          setFacts("");
                          event.currentTarget.closest("details")?.removeAttribute("open");
                        }}
                      >
                        {t`取消`}
                      </Button>
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        </details>
      )}

      <section className="flex flex-col gap-3">
        <h2>{t`信用明细`}</h2>
        {loadFailed ? (
          <Button variant="outline" size="sm" onClick={load}>{t`重新加载信用记录`}</Button>
        ) : loading && ledger.length === 0 ? (
          <p className="sm-muted">{t`正在加载信用记录…`}</p>
        ) : ledger.length === 0 ? (
          <p className="sm-muted">{t`暂无信用记录。`}</p>
        ) : (
          <div className="sm-credit-ledger wrap-anywhere">
            {ledger.map((item) => {
              const stage = profile?.appealStages?.[item.id];
              const canAppeal = !stage && (item.can_appeal || item.can_supplement);
              const supplement = !item.can_appeal && !!item.can_supplement;
              const delta = item.effective_delta ?? item.delta;
              return (
                <article key={item.id} className="sm-ledger-row">
                  <div className="sm-ledger-top">
                    <strong>{item.label}</strong>
                    <span className={delta > 0 ? "is-gain" : delta < 0 ? "is-loss" : ""}>
                      {delta > 0 ? `+${delta}` : delta}分
                    </span>
                  </div>
                  <p className="sm-muted flex flex-wrap gap-x-3">
                    {item.counted && <span>{t`计入次数`}</span>}
                    <span>
                      {delta === item.delta ? (
                        `${formatCreditScore(item.score_before)} → ${formatCreditScore(item.score_after)}`
                      ) : (
                        <>
                          {t`已重算`}（{t`原记录`} {item.delta}
                          {t`分`}）
                        </>
                      )}
                    </span>
                    <time dateTime={item.occurred_at ?? item.created_at}>
                      {formatDateTime(item.occurred_at ?? item.created_at)}
                    </time>
                  </p>
                  {item.recovery && <p>{item.recovery}</p>}
                  {item.can_appeal && item.appeal_deadline && (
                    <p className="sm-muted">
                      {t`复核截止`} {formatDateTime(item.appeal_deadline)}
                    </p>
                  )}
                  {item.review_reason && <p>{item.review_reason}</p>}
                  {item.reason && <p className="sm-ledger-reason">{item.reason}</p>}
                  {item.appeal_status !== "none" && (
                    <p className="sm-muted">
                      {t`申诉状态`}：
                      {
                        {
                          pending: t`已受理，复核中`,
                          approved: t`已撤销原处理`,
                          rejected: t`维持原判`,
                        }[item.appeal_status]
                      }
                    </p>
                  )}
                  {stage === "eligible" && (
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() => community("requestJury", { ledgerId: item.id })}
                    >{t`申请匿名陪审`}</Button>
                  )}
                  {stage === "waiting" && <p>{t`已邀请 3 位陪审员，等待陪审意见。`}</p>}
                  {stage === "offline" && <p>{t`如仍有异议，请整理证据向线下司法机关提出。`}</p>}
                  {canAppeal && appealId !== item.id && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="self-start"
                      onClick={() => {
                        setAppealId(item.id);
                        setAppealReason("");
                      }}
                    >
                      {supplement ? t`补交重大新证据` : t`申请复核`}
                    </Button>
                  )}
                  {appealId === item.id && (
                    <div className="sm-appeal-box">
                      <Textarea
                        rows={3}
                        aria-label={supplement ? t`重大新证据` : t`复核说明`}
                        maxLength={500}
                        placeholder={supplement ? t`请补充重大新证据` : t`请说明事实与依据`}
                        value={appealReason}
                        onChange={(e) => setAppealReason(e.target.value)}
                      />
                      <p className="sm-muted">{t`由其他工作人员复核，目标在 2 个工作日内首次回应。`}</p>
                      <div className="sm-actions">
                        <Button
                          size="sm"
                          disabled={busy || !appealReason.trim()}
                          onClick={() => submitAppeal(item.id, supplement)}
                        >
                          {supplement ? t`提交证据` : t`提交复核申请`}
                        </Button>
                        <Button variant="outline" size="sm" onClick={() => setAppealId(null)}>
                          {t`取消`}
                        </Button>
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
