import { useLingui } from "@lingui/react/macro";
import type { CreditOpsEventCode, OpsCreditAccount } from "@rakazo/contracts/soulmate-client";
import { CREDIT_OPS_EVENTS } from "@rakazo/contracts/soulmate-client";
import { Button, Input, OptionSelect } from "@rakazo/ui-web";
import { useState } from "react";
import type { ReviewPanelProps } from "./shared";
import { formatTime } from "./shared";

export function CreditReviews({
  active,
  home,
  pending,
  operate,
}: ReviewPanelProps & { active: boolean }) {
  const { t } = useLingui();
  const [creditTargetId, setCreditTargetId] = useState("");
  const [appealNotes, setAppealNotes] = useState<Record<string, string>>({});
  if (!active) return null;
  return (
    <div className="ops-simple-list">
      <div className="ops-status-bar">
        <span className="ops-status-chip active">
          {t`待处理申诉`} <span>{home?.stats.pendingAppeals || 0}</span>
        </span>
        <span className="ops-status-chip">
          {t`受限账号`} <span>{home?.stats.restrictedAccounts || 0}</span>
        </span>
        <span className="ops-status-chip">
          {t`已清退账号`} <span>{home?.stats.expelledAccounts || 0}</span>
        </span>
      </div>

      {(home?.appeals || []).length > 0 && (
        <section style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <h3>{t`待审核信用申诉`}</h3>
          {(home?.appeals || []).map((ap) => (
            <article key={ap.id} className="ops-simple-card">
              <div className="ops-simple-card-head">
                <h3>
                  {ap.owner_hint}{" "}
                  <small className="sm-muted">
                    {ap.label}（{ap.delta}
                    {t`分`}）
                  </small>
                </h3>
                <span className="ops-badge status-pending">{t`待复核`}</span>
              </div>
              <p className="sm-muted" style={{ margin: 0 }}>
                {t`原裁定原因`}：{ap.reason || "—"}
              </p>
              <p style={{ margin: 0 }}>
                {t`用户申诉理由`}：{ap.appeal_reason}
              </p>
              <Input
                type="text"
                maxLength={300}
                aria-label={t`审核说明（驳回必填）`}
                placeholder={t`审核说明（驳回必填）`}
                value={appealNotes[ap.id] || ""}
                onChange={(e) => setAppealNotes((prev) => ({ ...prev, [ap.id]: e.target.value }))}
              />
              <div className="ops-card-actions">
                <Button
                  size="sm"
                  disabled={pending}
                  onClick={() =>
                    operate("creditAppealReview", {
                      ledgerId: ap.id,
                      approve: true,
                      reason: appealNotes[ap.id] || "",
                    })
                  }
                >
                  {t`撤销处理并重算`}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pending || !(appealNotes[ap.id] || "").trim()}
                  onClick={() =>
                    operate("creditAppealReview", {
                      ledgerId: ap.id,
                      approve: false,
                      reason: (appealNotes[ap.id] || "").trim(),
                    })
                  }
                >
                  {t`驳回申诉`}
                </Button>
              </div>
            </article>
          ))}
        </section>
      )}

      <section style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <h3>{t`主账号信用台账与裁定`}</h3>
        {!(home?.credits || []).length ? (
          <div className="ops-empty-panel">{t`暂无账号信用记录。`}</div>
        ) : (
          (home?.credits || []).map((acct) => (
            <article key={acct.account_id} className="ops-simple-card">
              <div className="ops-simple-card-head">
                <h3>
                  {acct.owner_hint}{" "}
                  <small className="sm-muted">
                    {acct.score_text}（{acct.tier_label}）
                  </small>
                </h3>
                <span
                  className={`ops-badge status-${acct.status === "expelled" ? "rejected" : acct.status === "restricted" ? "suspended" : "approved"}`}
                >
                  {acct.status === "expelled"
                    ? t`已清退`
                    : acct.status === "restricted"
                      ? t`受限`
                      : t`正常`}
                </span>
              </div>
              <p className="sm-muted flex flex-wrap gap-x-3" style={{ margin: 0 }}>
                <span>
                  {t`角色`}：{acct.roles.length ? acct.roles.join(" / ") : t`未建角`}
                </span>
                <span>
                  {t`公约`}：{acct.charter_accepted ? t`已同意` : t`未签署`}
                </span>
                <span>
                  {t`近 12 个月单方反悔`} {acct.regret_count_12m ?? 0} {t`次`}
                </span>
                <span>
                  {t`履约`} {acct.fulfillment_count ?? 0} {t`次`}
                </span>
              </p>
              <div className="ops-card-actions">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setCreditTargetId((cur) => (cur === acct.account_id ? "" : acct.account_id));
                  }}
                >
                  {creditTargetId === acct.account_id ? t`收起裁定` : t`核实信用事件`}
                </Button>
              </div>
              {acct.legacy_reviews?.map((item) => (
                <details key={item.id}>
                  <summary>
                    {t`旧反悔记录待核实`}（{item.delta}
                    {t`分`}）
                    <time className="sm-muted" dateTime={item.created_at}>
                      {formatTime(item.created_at)}
                    </time>
                  </summary>
                  <p>{item.reason}</p>
                  <p>{t`先撤销原处理并重算。确认负有责任后，按原发生时间重新核实。`}</p>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={pending}
                    onClick={() =>
                      operate("creditAppealReview", {
                        ledgerId: item.id,
                        approve: true,
                        reason: t`逐笔复核，撤销旧规则处理并重算。`,
                      })
                    }
                  >
                    {t`撤销旧处理并重算`}
                  </Button>
                </details>
              ))}
              {creditTargetId === acct.account_id && (
                <CreditDecisionForm
                  account={acct}
                  busy={pending}
                  submit={(input) => operate("creditAdjust", input, () => setCreditTargetId(""))}
                />
              )}
            </article>
          ))
        )}
      </section>
    </div>
  );
}

function CreditDecisionForm({
  account,
  busy,
  submit,
}: {
  account: OpsCreditAccount;
  busy: boolean;
  submit: (input: Record<string, unknown>) => void;
}) {
  const { t } = useLingui();
  const [code, setCode] = useState<CreditOpsEventCode>("chat_misconduct");
  const [subjectId, setSubjectId] = useState<string | null>(null);
  const subjects = (account.subjects ?? []).filter((item) => {
    if (code === "fake_info_expel") return !!item.listing_id;
    if (code === "info_inaccurate") return !!item.listing_id && !item.second_review;
    return code === "chat_misconduct" ? !!item.case_id : !!item.deal_id;
  });
  const choices = subjects.map((item) => ({
    value: item.deal_id ?? item.case_id ?? item.listing_id ?? "",
    label: `${item.title}（${formatTime(item.time)}）${item.second_review ? t`待独立复核` : ""}`,
    item,
  }));
  const subject = choices.find((choice) => choice.value === subjectId)?.item;
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!subject || busy) return;
        const data = new FormData(e.currentTarget);
        const value = (name: string) => String(data.get(name) || "").trim();
        const input = {
          accountId: account.account_id,
          eventCode: code,
          evidenceRef: value("evidenceRef"),
          reason: value("reason"),
          ...(subject.listing_id ? { listingId: subject.listing_id } : { caseId: subject.case_id }),
        };
        if (code === "deal_regret_repeat") {
          submit({
            ...input,
            occurredAt: new Date(value("occurredAt")).toISOString(),
            responsibility: "unilateral",
          });
        } else if (code === "chat_misconduct") {
          submit({
            ...input,
            buyerStatement: value("buyerStatement"),
            sellerStatement: value("sellerStatement"),
            unexcused: true,
          });
        } else if (code === "payment_overdue") {
          submit({
            ...input,
            dealId: subject.deal_id,
            writtenNotice: value("writtenNotice"),
            receiptChecked: true,
            objectionChecked: true,
            intentional: true,
          });
        } else if (code === "fake_info_expel") {
          submit({ ...input, intentional: true, severe: true });
        } else submit(input);
      }}
    >
      <div className="flex flex-col gap-1">
        <span>{t`信用事件`}</span>
        <OptionSelect<CreditOpsEventCode>
          aria-label={t`信用事件`}
          disabled={busy}
          value={code}
          options={CREDIT_OPS_EVENTS.map((event) => ({ value: event.code, label: event.label }))}
          onValueChange={(value) => {
            setCode(value);
            setSubjectId(null);
          }}
        />
      </div>
      <p className="sm-muted">{CREDIT_OPS_EVENTS.find((event) => event.code === code)?.hint}</p>
      {subjects.length === 0 ? (
        <p>{t`没有可核对的事项或房源。`}</p>
      ) : (
        <fieldset key={code} className="flex flex-col gap-2" disabled={busy}>
          <div className="flex flex-col gap-1">
            <span>{t`关联事项或房源`}</span>
            <OptionSelect
              aria-label={t`关联事项或房源`}
              placeholder={t`请选择`}
              disabled={busy}
              required
              value={subject ? subjectId : null}
              options={choices}
              onValueChange={setSubjectId}
            />
          </div>
          <div key={subjectId} className="flex flex-col gap-2">
            <label htmlFor="credit-evidenceRef" className="flex flex-col gap-1">
              {t`事实凭证编号`}
              <Input id="credit-evidenceRef" name="evidenceRef" required maxLength={200} />
            </label>
            {code === "deal_regret_repeat" && (
              <label htmlFor="credit-occurredAt" className="flex flex-col gap-1">
                {t`反悔发生时间`}
                <Input id="credit-occurredAt" name="occurredAt" type="datetime-local" required />
              </label>
            )}
            {code === "chat_misconduct" && (
              <>
                <label htmlFor="credit-buyerStatement" className="flex flex-col gap-1">
                  {t`买家说明`}
                  <Input
                    id="credit-buyerStatement"
                    name="buyerStatement"
                    required
                    maxLength={300}
                  />
                </label>
                <label htmlFor="credit-sellerStatement" className="flex flex-col gap-1">
                  {t`卖家说明`}
                  <Input
                    id="credit-sellerStatement"
                    name="sellerStatement"
                    required
                    maxLength={300}
                  />
                </label>
              </>
            )}
            {code === "payment_overdue" && (
              <label htmlFor="credit-writtenNotice" className="flex flex-col gap-1">
                {t`书面告知记录`}
                <Input id="credit-writtenNotice" name="writtenNotice" required maxLength={300} />
              </label>
            )}
            <label htmlFor="credit-reason" className="flex flex-col gap-1">
              {t`告知本人的处理依据`}
              <Input id="credit-reason" name="reason" required maxLength={300} />
            </label>
            {code !== "info_inaccurate" && (
              <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-1" required />
                {code === "fake_info_expel"
                  ? t`我已独立确认造假属故意且严重`
                  : code === "payment_overdue"
                    ? t`已核对回执和异议，证实故意拒付并书面告知`
                    : code === "chat_misconduct"
                      ? t`已核对双方说明，确认无故爽约`
                      : t`已核实单方反悔责任，排除协商解除及免责情形`}
              </label>
            )}
          </div>
          <Button type="submit" size="sm" disabled={busy || !subject}>{t`提交核实结果`}</Button>
        </fieldset>
      )}
    </form>
  );
}
