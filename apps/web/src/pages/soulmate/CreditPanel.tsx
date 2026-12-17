import { useLingui } from "@lingui/react/macro";
import type { CreditProfile, CreditSummary } from "@rakazo/contracts/soulmate-client";
import { COMMUNITY_CHARTER, formatCreditScore } from "@rakazo/contracts/soulmate-client";
import { Button, Textarea } from "@rakazo/ui-web";
import { Check, ShieldAlert, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { call } from "./client";
import type { Bootstrap } from "./types";
import type { CloudClient } from "./use-cloud-action";

interface Props {
  boot: Bootstrap;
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

export function CreditPanel({ boot, busy, run, updateBoot }: Props) {
  const { t } = useLingui();
  const [profile, setProfile] = useState<CreditProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [showRules, setShowRules] = useState(false);
  const [appealId, setAppealId] = useState<string | null>(null);
  const [appealReason, setAppealReason] = useState("");
  const [agreeCharter, setAgreeCharter] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const next = await call<CreditProfile>("creditProfile");
      setProfile(next);
      updateBoot({ ...boot, credit: next.summary });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const summary: CreditSummary | undefined = profile?.summary || boot.credit;
  const ledger = profile?.ledger || [];

  const acceptCharter = () => {
    if (!agreeCharter) return;
    run(async (client) => {
      const res = await client.call<{ credit: CreditSummary }>("acceptCharter", {
        version: COMMUNITY_CHARTER.version,
        agreed: true,
      });
      updateBoot({ ...boot, credit: res.credit });
      await load();
    });
  };

  const submitAppeal = (ledgerId: string) => {
    if (!appealReason.trim()) return;
    run(async (client) => {
      const next = await client.call<CreditProfile>("submitCreditAppeal", {
        ledgerId,
        reason: appealReason.trim(),
      });
      setProfile(next);
      updateBoot({ ...boot, credit: next.summary });
      setAppealId(null);
      setAppealReason("");
    });
  };

  const completeQuiz = () => {
    run(async (client) => {
      const next = await client.call<CreditProfile>("completeCharterQuiz", {});
      setProfile(next);
      updateBoot({ ...boot, credit: next.summary });
    });
  };

  return (
    <div className="sm-credit-panel">
      <div className={`sm-credit-hero is-${summary?.tier || "good"}`}>
        <div className="sm-credit-score-row">
          <div>
            <small className="sm-muted">{t`个人主账号信用分（全角色共用）`}</small>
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
            {t`满分 100 分`} · {t`初始 80 分`}
          </span>
          <span>
            {t`终身反悔机会`}：
            <strong>{summary?.regret_used ? t`已使用（0/1）` : t`剩余 1/1 次`}</strong>
          </span>
        </div>
        {summary?.status === "expelled" && (
          <p className="sm-inline-error" role="alert">
            {t`该账号因发布虚假信息等严重违约已被清出平台；如认为误判，可在下方对应记录 7 日内提交申诉。`}
          </p>
        )}
        {summary?.status === "restricted" && (
          <p className="sm-inline-error" role="alert">
            {t`当前账号处于信用受限状态，暂时无法发起新发布、新对接或新成交。`}
            {summary.restricted_until
              ? ` ${t`预计恢复时间`}：${formatDateTime(summary.restricted_until)}`
              : ""}
          </p>
        )}
      </div>

      {summary && !summary.charter_accepted && (
        <section className="sm-charter-card">
          <h3>{COMMUNITY_CHARTER.title}</h3>
          <ol className="sm-charter-list">
            {COMMUNITY_CHARTER.rules.map((r) => (
              <li key={r.index}>
                <strong>{r.title}</strong>
                <span>{r.detail}</span>
              </li>
            ))}
          </ol>
          <p className="sm-muted">{COMMUNITY_CHARTER.paymentRule}</p>
          <label className="sm-check">
            <input
              type="checkbox"
              checked={agreeCharter}
              onChange={(e) => setAgreeCharter(e.target.checked)}
              disabled={busy}
            />
            {t`我已阅读并承诺遵守《安家社区公约》`}
          </label>
          <Button
            size="lg"
            disabled={busy || !agreeCharter}
            onClick={acceptCharter}
          >{t`同意公约并生效`}</Button>
        </section>
      )}

      {profile?.quiz_eligible && (
        <section className="sm-detail-section">
          <h2>{t`低分修复`}</h2>
          <p className="sm-muted">
            {t`当前信用分低于 75 分，完成社区公约守约学习可回升 3 分（最高修复至 75 分，每年限 1 次）。`}
          </p>
          <Button variant="outline" disabled={busy} onClick={completeQuiz}>
            <Check size={15} />
            {t`完成公约学习并修复 +3 分`}
          </Button>
        </section>
      )}

      <section className="sm-detail-section">
        <div className="sm-section-head">
          <h2>{COMMUNITY_CHARTER.title}</h2>
          <Button variant="text" size="sm" onClick={() => setShowRules((v) => !v)}>
            {showRules ? t`收起规则` : t`查看完整公约与计分规则`}
          </Button>
        </div>
        {showRules ? (
          <div className="sm-charter-card">
            <ol className="sm-charter-list">
              {COMMUNITY_CHARTER.rules.map((r) => (
                <li key={r.index}>
                  <strong>{r.title}</strong>
                  <span>{r.detail}</span>
                </li>
              ))}
            </ol>
            <p className="sm-muted">{COMMUNITY_CHARTER.paymentRule}</p>
            <p className="sm-muted">{COMMUNITY_CHARTER.decaySummary}</p>
          </div>
        ) : (
          <p className="sm-muted">{COMMUNITY_CHARTER.chatBrief}</p>
        )}
      </section>

      <section className="sm-detail-section">
        <h2>{t`信用变动明细`}</h2>
        {loading && ledger.length === 0 ? (
          <p className="sm-muted">{t`正在加载信用记录…`}</p>
        ) : ledger.length === 0 ? (
          <p className="sm-muted">{t`暂无加扣分记录。当前保持初始 80 分良好信用。`}</p>
        ) : (
          <div className="sm-credit-ledger">
            {ledger.map((item) => {
              const canAppeal =
                item.delta < 0 &&
                item.appeal_status === "none" &&
                Date.now() - Date.parse(item.created_at) <= 7 * 86400 * 1000;
              return (
                <article key={item.id} className="sm-ledger-row">
                  <div className="sm-ledger-top">
                    <strong>{item.label}</strong>
                    <span className={item.delta >= 0 ? "is-gain" : "is-loss"}>
                      {item.delta >= 0 ? `+${item.delta}` : item.delta}分
                    </span>
                  </div>
                  <p className="sm-muted">
                    {formatCreditScore(item.score_before)} → {formatCreditScore(item.score_after)} ·{" "}
                    {formatDateTime(item.created_at)}
                  </p>
                  {item.reason && <p className="sm-ledger-reason">{item.reason}</p>}
                  {item.appeal_status !== "none" && (
                    <p className="sm-muted">
                      {t`申诉状态`}：
                      {
                        {
                          pending: t`审核中`,
                          approved: t`申诉已通过并冲正`,
                          rejected: t`申诉已驳回`,
                        }[item.appeal_status]
                      }
                    </p>
                  )}
                  {canAppeal && appealId !== item.id && (
                    <Button
                      variant="text"
                      size="sm"
                      onClick={() => {
                        setAppealId(item.id);
                        setAppealReason("");
                      }}
                    >
                      {t`对此扣分发起申诉`}
                    </Button>
                  )}
                  {appealId === item.id && (
                    <div className="sm-appeal-box">
                      <Textarea
                        rows={3}
                        placeholder={t`请说明事实与依据（7日内可提交申诉，由运营复核）`}
                        value={appealReason}
                        onChange={(e) => setAppealReason(e.target.value)}
                      />
                      <div className="sm-actions">
                        <Button
                          size="sm"
                          disabled={busy || !appealReason.trim()}
                          onClick={() => submitAppeal(item.id)}
                        >
                          {t`提交申诉`}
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
