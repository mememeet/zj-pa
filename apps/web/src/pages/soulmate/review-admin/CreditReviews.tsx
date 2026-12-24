import {
  Banner,
  Button,
  Card,
  Checkbox,
  Collapsible,
  Empty,
  Input,
  Modal,
  Select,
  Table,
  Tag,
  Typography,
} from "@douyinfe/semi-ui-19";
import { useLingui } from "@lingui/react/macro";
import type { CreditOpsEventCode, OpsCreditAccount } from "@rakazo/contracts/soulmate-client";
import { CREDIT_OPS_EVENTS } from "@rakazo/contracts/soulmate-client";
import { useState } from "react";
import type { ReviewPanelProps } from "./shared";
import { formatTime } from "./shared";

const { Text, Title } = Typography;

export function CreditReviews({
  active,
  home,
  pending,
  operate,
}: ReviewPanelProps & { active: boolean }) {
  const { t } = useLingui();
  const [creditTarget, setCreditTarget] = useState<OpsCreditAccount | null>(null);
  const [appealNotes, setAppealNotes] = useState<Record<string, string>>({});
  const [legacyOpenId, setLegacyOpenId] = useState("");

  if (!active) return null;

  const accountColumns = [
    {
      title: t`主账号`,
      dataIndex: "owner_hint",
      render: (_: unknown, acct: OpsCreditAccount) => (
        <div>
          <Text strong>{acct.owner_hint}</Text>
          <div>
            <Text type="tertiary" size="small">
              {t`角色`}：{acct.roles.length ? acct.roles.join(" / ") : t`未建角`}
            </Text>
          </div>
        </div>
      ),
    },
    {
      title: t`信用分 / 等级`,
      dataIndex: "score_text",
      render: (_: unknown, acct: OpsCreditAccount) => (
        <div>
          <Text strong>{acct.score_text}</Text>
          <div>
            <Text type="tertiary" size="small">
              {acct.tier_label}
            </Text>
          </div>
        </div>
      ),
    },
    {
      title: t`账号状态`,
      dataIndex: "status",
      width: 100,
      render: (status: string) => (
        <Tag
          color={status === "expelled" ? "red" : status === "restricted" ? "orange" : "green"}
          type="light"
          size="small"
        >
          {status === "expelled" ? t`已停用` : status === "restricted" ? t`受限` : t`正常`}
        </Tag>
      ),
    },
    {
      title: t`公约 / 履约统计`,
      dataIndex: "fulfillment_count",
      render: (_: unknown, acct: OpsCreditAccount) => (
        <div className="dc-row" style={{ gap: 6 }}>
          <Tag color={acct.charter_accepted ? "green" : "grey"} type="light" size="small">
            {acct.charter_accepted ? t`已签公约` : t`未签公约`}
          </Tag>
          <Text type="tertiary" size="small">
            {t`本月反悔`} {acct.regret_count_month ?? 0}，{t`履约`} {acct.fulfillment_count ?? 0}
          </Text>
        </div>
      ),
    },
    {
      title: t`操作`,
      dataIndex: "ops",
      width: 200,
      render: (_: unknown, acct: OpsCreditAccount) => (
        <div className="dc-row" style={{ gap: 6 }}>
          <Button size="small" theme="light" type="primary" onClick={() => setCreditTarget(acct)}>
            {t`核实信用事件`}
          </Button>
          {!!acct.legacy_reviews?.length && (
            <Button
              size="small"
              theme="outline"
              onClick={() =>
                setLegacyOpenId((cur) => (cur === acct.account_id ? "" : acct.account_id))
              }
            >
              {t`旧记录`} ({acct.legacy_reviews.length})
            </Button>
          )}
        </div>
      ),
    },
  ];

  const legacyAccount = (home?.credits || []).find((a) => a.account_id === legacyOpenId);

  return (
    <div className="dc-stack">
      <div className="dc-row" style={{ gap: 12 }}>
        <Tag color="pink" type="light" size="large">
          {t`待处理申诉`} {home?.stats.pendingAppeals || 0}
        </Tag>
        <Tag color="orange" type="light" size="large">
          {t`受限账号`} {home?.stats.restrictedAccounts || 0}
        </Tag>
        <Tag color="red" type="light" size="large">
          {t`已停用账号`} {home?.stats.expelledAccounts || 0}
        </Tag>
      </div>

      {(home?.appeals || []).length > 0 && (
        <div className="dc-panel">
          <Title heading={5} style={{ margin: "0 0 14px" }}>
            {t`待审核信用申诉`}
          </Title>
          <div className="dc-card-grid">
            {(home?.appeals || []).map((ap) => (
              <Card
                key={ap.id}
                title={
                  <div className="dc-row-between">
                    <span>
                      <Text strong>{ap.owner_hint}</Text>{" "}
                      <Text type="tertiary" size="small">
                        {ap.label}（{ap.delta}
                        {t`分`}）
                      </Text>
                    </span>
                    <Tag color="blue" type="light" size="small">
                      {t`待复核`}
                    </Tag>
                  </div>
                }
                bodyStyle={{ padding: "14px 18px" }}
              >
                <div className="dc-stack" style={{ gap: 10 }}>
                  <Text type="tertiary" size="small">
                    {t`原裁定原因`}：{ap.reason || "—"}
                  </Text>
                  <Text size="small">
                    {t`用户申诉理由`}：{ap.appeal_reason}
                  </Text>
                  {!!ap.dialogue?.length && (
                    <details>
                      <summary>{t`关联交易对话（最近 50 条）`}</summary>
                      {ap.dialogue.map((line, index) => (
                        <p key={index}>
                          <strong>
                            {line.role === "buyer"
                              ? t`买方`
                              : line.role === "seller"
                                ? t`卖方`
                                : t`经纪人`}
                          </strong>{" "}
                          {line.text}
                        </p>
                      ))}
                    </details>
                  )}
                  <Input
                    maxLength={300}
                    aria-label={t`审核说明（驳回必填）`}
                    placeholder={t`审核说明（驳回必填）`}
                    value={appealNotes[ap.id] || ""}
                    onChange={(v) => setAppealNotes((prev) => ({ ...prev, [ap.id]: v }))}
                  />
                  <div className="dc-row">
                    <Button
                      theme="solid"
                      type="primary"
                      size="small"
                      loading={pending}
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
                      theme="light"
                      type="danger"
                      size="small"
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
                </div>
              </Card>
            ))}
          </div>
        </div>
      )}

      <div className="dc-panel">
        <Title heading={5} style={{ margin: "0 0 14px" }}>
          {t`主账号信用台账与裁定`}
        </Title>
        <Table
          rowKey="account_id"
          columns={accountColumns}
          dataSource={home?.credits || []}
          pagination={false}
          empty={<Empty description={t`暂无账号信用记录。`} />}
        />

        {legacyAccount && (
          <Collapsible isOpen>
            <div style={{ marginTop: 16 }}>
              <Banner
                type="warning"
                closeIcon={null}
                description={
                  <div className="dc-stack" style={{ gap: 10 }}>
                    <Text strong>
                      {legacyAccount.owner_hint} {t`旧反悔记录待逐笔核实`}
                    </Text>
                    {legacyAccount.legacy_reviews?.map((item) => (
                      <div key={item.id} className="dc-row-between">
                        <div>
                          <Text size="small">
                            {item.reason}（{item.delta}
                            {t`分`}，{formatTime(item.created_at)}）
                          </Text>
                        </div>
                        <Button
                          size="small"
                          theme="solid"
                          loading={pending}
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
                      </div>
                    ))}
                  </div>
                }
              />
            </div>
          </Collapsible>
        )}
      </div>

      <Modal
        title={creditTarget ? t`核实${creditTarget.owner_hint}的信用事件` : t`核实信用事件`}
        visible={!!creditTarget}
        footer={null}
        width={560}
        onCancel={() => setCreditTarget(null)}
      >
        {creditTarget && (
          <CreditDecisionForm
            key={creditTarget.account_id}
            account={creditTarget}
            busy={pending}
            submit={(input) => operate("creditAdjust", input, () => setCreditTarget(null))}
          />
        )}
      </Modal>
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
  const [subjectId, setSubjectId] = useState<string>("");
  const [evidenceRef, setEvidenceRef] = useState("");
  const [occurredAt, setOccurredAt] = useState("");
  const [buyerStatement, setBuyerStatement] = useState("");
  const [sellerStatement, setSellerStatement] = useState("");
  const [writtenNotice, setWrittenNotice] = useState("");
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);

  const subjects = (account.subjects ?? []).filter((item) => {
    if (code === "false_info") return item.reports?.some((v) => v.kind === "false_info");
    if (code === "concealed_deal") return !!item.case_id;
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

  const canSubmit =
    !busy &&
    !!subject &&
    !!evidenceRef.trim() &&
    !!reason.trim() &&
    (code === "info_inaccurate" || confirmed) &&
    (code !== "deal_regret_repeat" || !!occurredAt) &&
    (code !== "chat_misconduct" || (!!buyerStatement.trim() && !!sellerStatement.trim())) &&
    ((code !== "payment_overdue" && code !== "concealed_deal") || !!writtenNotice.trim());

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit || !subject) return;
    const input = {
      accountId: account.account_id,
      eventCode: code,
      evidenceRef: evidenceRef.trim(),
      reason: reason.trim(),
      ...(subject.listing_id ? { listingId: subject.listing_id } : { caseId: subject.case_id }),
    };
    if (code === "deal_regret_repeat") {
      submit({
        ...input,
        occurredAt: new Date(occurredAt).toISOString(),
        responsibility: "unilateral",
      });
    } else if (code === "chat_misconduct") {
      submit({
        ...input,
        buyerStatement: buyerStatement.trim(),
        sellerStatement: sellerStatement.trim(),
        unexcused: true,
      });
    } else if (code === "concealed_deal") {
      submit({
        ...input,
        writtenNotice: writtenNotice.trim(),
        receiptChecked: true,
        objectionChecked: true,
        intentional: true,
      });
    } else if (code === "payment_overdue") {
      submit({
        ...input,
        dealId: subject.deal_id,
        writtenNotice: writtenNotice.trim(),
        receiptChecked: true,
        objectionChecked: true,
        intentional: true,
      });
    } else if (code === "fake_info_expel") {
      submit({ ...input, intentional: true, severe: true });
    } else {
      submit(input);
    }
  };

  return (
    <form className="dc-stack" style={{ gap: 12, paddingBottom: 12 }} onSubmit={handleSubmit}>
      <div>
        <Text strong size="small" style={{ display: "block", marginBottom: 6 }}>
          {t`信用事件`}
        </Text>
        <Select
          style={{ width: "100%" }}
          disabled={busy}
          value={code}
          optionList={CREDIT_OPS_EVENTS.map((event) => ({ value: event.code, label: event.label }))}
          onChange={(v) => {
            setCode(v as CreditOpsEventCode);
            setSubjectId("");
            setConfirmed(false);
          }}
        />
      </div>

      <Text type="tertiary" size="small">
        {CREDIT_OPS_EVENTS.find((event) => event.code === code)?.hint}
      </Text>

      {subjects.length === 0 ? (
        <Empty description={t`没有可核对的事项或房源。`} style={{ padding: "16px 0" }} />
      ) : (
        <>
          <div>
            <Text strong size="small" style={{ display: "block", marginBottom: 6 }}>
              {t`关联事项或房源`}
            </Text>
            <Select
              style={{ width: "100%" }}
              placeholder={t`请选择`}
              disabled={busy}
              value={subject ? subjectId : undefined}
              optionList={choices.map((c) => ({ value: c.value, label: c.label }))}
              onChange={(v) => setSubjectId(String(v ?? ""))}
            />
          </div>

          <div>
            <Text strong size="small" style={{ display: "block", marginBottom: 6 }}>
              {t`事实凭证编号`}
            </Text>
            <Input value={evidenceRef} maxLength={200} disabled={busy} onChange={setEvidenceRef} />
          </div>

          {subject?.reports?.map((v) => (
            <p key={v.kind}>
              {v.kind === "regret" ? t`反悔扣分票` : t`失实扣分票`}{" "}
              <Text type="tertiary">{v.reason}</Text>
            </p>
          ))}
          {code === "deal_regret_repeat" && (
            <div>
              <Text strong size="small" style={{ display: "block", marginBottom: 6 }}>
                {t`反悔发生时间`}
              </Text>
              <input
                type="datetime-local"
                required
                value={occurredAt}
                onChange={(e) => setOccurredAt(e.target.value)}
                style={{
                  width: "100%",
                  height: 32,
                  padding: "0 10px",
                  borderRadius: 6,
                  border: "1px solid var(--semi-color-border)",
                  boxSizing: "border-box",
                }}
              />
            </div>
          )}

          {code === "chat_misconduct" && (
            <>
              <div>
                <Text strong size="small" style={{ display: "block", marginBottom: 6 }}>
                  {t`买家说明`}
                </Text>
                <Input
                  value={buyerStatement}
                  maxLength={300}
                  disabled={busy}
                  onChange={setBuyerStatement}
                />
              </div>
              <div>
                <Text strong size="small" style={{ display: "block", marginBottom: 6 }}>
                  {t`卖家说明`}
                </Text>
                <Input
                  value={sellerStatement}
                  maxLength={300}
                  disabled={busy}
                  onChange={setSellerStatement}
                />
              </div>
            </>
          )}

          {(code === "payment_overdue" || code === "concealed_deal") && (
            <div>
              <Text strong size="small" style={{ display: "block", marginBottom: 6 }}>
                {t`书面告知记录`}
              </Text>
              <Input
                value={writtenNotice}
                maxLength={300}
                disabled={busy}
                onChange={setWrittenNotice}
              />
            </div>
          )}

          <div>
            <Text strong size="small" style={{ display: "block", marginBottom: 6 }}>
              {t`告知本人的处理依据`}
            </Text>
            <Input value={reason} maxLength={300} disabled={busy} onChange={setReason} />
          </div>

          {code !== "info_inaccurate" && (
            <Checkbox
              checked={confirmed}
              disabled={busy}
              onChange={(e) => setConfirmed(!!e.target.checked)}
            >
              {code === "fake_info_expel"
                ? t`我已独立确认造假属故意且严重`
                : code === "concealed_deal"
                  ? t`已核实隐瞒成交并核对回执、异议及书面告知`
                  : code === "false_info"
                    ? t`已核实信息失实及对方投票`
                    : code === "payment_overdue"
                      ? t`已核对回执和异议，证实故意拒付并书面告知`
                      : code === "chat_misconduct"
                        ? t`已核对双方说明，确认无故爽约`
                        : t`已核实单方反悔责任，排除协商解除及免责情形`}
            </Checkbox>
          )}

          <div>
            <Button
              htmlType="submit"
              theme="solid"
              type="primary"
              loading={busy}
              disabled={!canSubmit}
            >
              {t`提交核实结果`}
            </Button>
          </div>
        </>
      )}
    </form>
  );
}
