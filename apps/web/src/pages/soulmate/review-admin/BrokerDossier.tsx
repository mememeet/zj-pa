import { useLingui } from "@lingui/react/macro";
import { useTimeout } from "@rakazo/chat-ui/hooks";
import type { BrokerReturnField, OpsBrokerDetail } from "@rakazo/contracts/soulmate-client";
import { Button } from "@rakazo/ui-web";
import { ExternalLink } from "lucide-react";
import { useState } from "react";
import { AffectedClients } from "../IdentityReviews";
import { BrokerMaterials } from "./BrokerMaterials";
import type { ReviewPanelProps } from "./shared";
import { formatTime, RISK_LABELS, STATUS_LABELS } from "./shared";

const CERT_LABELS: Record<string, string> = {
  national_broker: "全国房地产经纪人职业资格证",
  national_associate: "全国房地产经纪人协理职业资格证",
  local_card: "地方房地产经纪行业从业信息卡",
};

const RETURN_FIELD_OPTIONS: { key: BrokerReturnField; label: string }[] = [
  { key: "basic_info", label: "基础信息" },
  { key: "id_card_front", label: "身份证人像面" },
  { key: "id_card_back", label: "身份证国徽面" },
  { key: "face_snapshot", label: "实人核身照" },
  { key: "qualification_cert", label: "行业资格证" },
  { key: "business_license", label: "机构营业执照" },
  { key: "agency_filing", label: "机构备案证明" },
  { key: "employment_proof", label: "机构接单授权书" },
];

const QUICK_REASONS = [
  "身份证照片模糊或存在反光遮挡，请重新拍摄清晰原件。",
  "行业资格证编号在中国人事考试网/中房学平台未查到有效执业记录，请核实后补正。",
  "行业资格证持证人姓名与实名身份证不一致，请上传本人证书。",
  "营业执照经营范围未含房地产经纪，或机构名称与执照不符。",
  "机构接单授权书缺少盖章或无法确认归属关系，请补充上传。",
];

const DECISION_LABELS: Record<string, string> = {
  approved: "审核通过",
  returned: "退回补正",
  rejected: "拒绝入驻",
  suspended: "暂停资格",
  restored: "恢复资格",
};

type BrokerDossierProps = Pick<ReviewPanelProps, "operate" | "pending"> & {
  detail: OpsBrokerDetail;
  onError: (message: string) => void;
};

export function BrokerDossier({ detail, pending, operate, onError }: BrokerDossierProps) {
  const { t } = useLingui();
  const [decisionMode, setDecisionMode] = useState<"approved" | "returned" | "rejected">(
    "approved",
  );
  const [decisionReason, setDecisionReason] = useState("");
  const [returnFields, setReturnFields] = useState<BrokerReturnField[]>([]);
  const [suspendReason, setSuspendReason] = useState("");
  const [showAudit, setShowAudit] = useState(false);
  const [copied, setCopied] = useState<{ text: string } | null>(null);
  useTimeout(() => setCopied(null), copied ? 1800 : null, copied);
  const toggleReturnField = (field: BrokerReturnField) => {
    setReturnFields((prev) =>
      prev.includes(field) ? prev.filter((x) => x !== field) : [...prev, field],
    );
  };

  const copyValue = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied({ text });
    } catch {
      onError(t`复制失败，请手动复制。`);
    }
  };
  const { broker } = detail;
  const verification = broker.verification;
  return (
    <>
      <div className="ops-dossier-head">
        <div>
          <div className="ops-dossier-title">
            <h2>{broker.name}</h2>
            <span className="ops-badge">
              {broker.broker_type === "individual" ? t`个人经纪人` : t`房产中介`}
            </span>
            <span className={`ops-badge ops-badge-${broker.status}`}>
              {STATUS_LABELS[broker.status] || broker.status}
            </span>
            {verification?.risk_level && (
              <span
                className={`ops-badge ${
                  verification.risk_level === "high"
                    ? "ops-badge-high"
                    : verification.risk_level === "medium"
                      ? "ops-badge-warning"
                      : "ops-badge-approved"
                }`}
              >
                {t`机审`}：{RISK_LABELS[verification.risk_level]}
              </span>
            )}
          </div>
          <div className="ops-queue-meta mt-1.5">
            <span>{broker.city}</span>
            {broker.service_area && <span>{broker.service_area}</span>}
            <span>
              {t`提交轮次`} #{broker.submission_count || 1}
            </span>
            <span>
              {t`提交时间`} {formatTime(broker.submitted_at || broker.applied_at)}
            </span>
            {broker.reviewed_at && (
              <span>
                {t`最近审核`} {formatTime(broker.reviewed_at)}
              </span>
            )}
          </div>
        </div>
      </div>

      <AffectedClients clients={detail.affectedClients} />
      <div className="ops-section">
        <div className="ops-section-head">
          <h3>{t`前台机审初核报告`}</h3>
          <div className="ops-queue-meta">
            {verification?.provider ? (
              <>
                <span>
                  {t`核验通道`}：{verification.provider}
                </span>
                <span>{formatTime(verification.checked_at)}</span>
              </>
            ) : (
              t`旧版入驻提交（无机审结构化报告）`
            )}
          </div>
        </div>
        {verification?.identity ? (
          <div className="ops-verify-grid">
            <div className="ops-verify-tile">
              <div className="ops-verify-tile-head">
                <span>{t`身份证与实人核验`}</span>
                <span
                  className={`ops-badge ${
                    verification.identity.status === "passed"
                      ? "ops-badge-approved"
                      : verification.identity.status === "warning"
                        ? "ops-badge-warning"
                        : "ops-badge-high"
                  }`}
                >
                  {verification.identity.status === "passed"
                    ? t`通过`
                    : verification.identity.status === "warning"
                      ? t`需关注`
                      : t`未通过`}
                </span>
              </div>
              <ul className="ops-check-list">
                {(verification.identity.checks || []).map((c) => (
                  <li key={c.code}>
                    <span className={`ops-dot ops-dot-${c.status}`} />
                    <span>
                      <strong>{c.label}</strong>：{c.detail}
                    </span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="ops-verify-tile">
              <div className="ops-verify-tile-head">
                <span>{t`行业资格证核验`}</span>
                <span
                  className={`ops-badge ${
                    verification.qualification?.status === "passed"
                      ? "ops-badge-approved"
                      : verification.qualification?.status === "warning"
                        ? "ops-badge-warning"
                        : "ops-badge-high"
                  }`}
                >
                  {verification.qualification?.status === "passed"
                    ? t`通过`
                    : verification.qualification?.status === "warning"
                      ? t`需人工复核`
                      : t`未通过`}
                </span>
              </div>
              <ul className="ops-check-list">
                {(verification.qualification?.checks || []).map((c) => (
                  <li key={c.code}>
                    <span className={`ops-dot ops-dot-${c.status}`} />
                    <span>
                      <strong>{c.label}</strong>：{c.detail}
                    </span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="ops-verify-tile">
              <div className="ops-verify-tile-head">
                <span>{t`中介机构资质核验`}</span>
                <span
                  className={`ops-badge ${
                    verification.agency?.status === "passed" ||
                    verification.agency?.status === "skipped"
                      ? "ops-badge-approved"
                      : verification.agency?.status === "warning"
                        ? "ops-badge-warning"
                        : "ops-badge-high"
                  }`}
                >
                  {verification.agency?.status === "skipped"
                    ? t`个人免检`
                    : verification.agency?.status === "passed"
                      ? t`通过`
                      : verification.agency?.status === "warning"
                        ? t`需关注`
                        : t`未通过`}
                </span>
              </div>
              <ul className="ops-check-list">
                {(verification.agency?.checks || []).map((c) => (
                  <li key={c.code}>
                    <span className={`ops-dot ops-dot-${c.status}`} />
                    <span>
                      <strong>{c.label}</strong>：{c.detail}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        ) : (
          <p className="sm-muted">
            {t`该申请由旧版简表提交，核验凭据`}：{broker.verification_ref || "—"}
          </p>
        )}
      </div>

      {/* 2. Profile & Credentials + Official Lookup Links */}
      <div className="ops-section">
        <div className="ops-section-head">
          <h3>{t`执业档案与官方核验入口`}</h3>
        </div>
        <div className="ops-facts-grid">
          <div className="ops-fact">
            <span className="ops-fact-label">{t`脱敏身份证号 / 有效期`}</span>
            <span className="ops-fact-val">
              {broker.id_card_masked || "—"}
              {broker.id_card_valid_until && (
                <span className="sm-muted">{broker.id_card_valid_until}</span>
              )}
            </span>
          </div>
          <div className="ops-fact">
            <span className="ops-fact-label">{t`联系电话 / 从业年限`}</span>
            <span className="ops-fact-val">
              {broker.phone || "—"}
              {broker.years_experience != null && (
                <span className="sm-muted">{t`${broker.years_experience}年`}</span>
              )}
            </span>
          </div>
          <div className="ops-fact">
            <span className="ops-fact-label">{t`行业资格证类型`}</span>
            <span className="ops-fact-val">
              {CERT_LABELS[broker.cert_type || ""] || broker.cert_type || "—"}
            </span>
          </div>
          <div className="ops-fact">
            <span className="ops-fact-label">{t`资格证书编号 / 有效期`}</span>
            <span className="ops-fact-val">
              {broker.cert_no || broker.verification_ref || "—"}
              {broker.cert_valid_until ? ` (${broker.cert_valid_until})` : ""}
              {broker.cert_no && (
                <button
                  type="button"
                  className="ops-copy-btn"
                  onClick={() => void copyValue(broker.cert_no || "")}
                >
                  {copied?.text === broker.cert_no ? t`已复制` : t`复制编号`}
                </button>
              )}
            </span>
          </div>
          {broker.broker_type === "agency" && (
            <>
              <div className="ops-fact">
                <span className="ops-fact-label">{t`所属经纪机构 / 门店`}</span>
                <span className="ops-fact-val">
                  {broker.organization || "—"}
                  {broker.store_name && <span className="sm-muted">{broker.store_name}</span>}
                </span>
              </div>
              <div className="ops-fact">
                <span className="ops-fact-label">{t`统一社会信用代码 / 备案号`}</span>
                <span className="ops-fact-val">
                  {broker.license_credit_code || "—"}
                  {broker.filing_no && (
                    <span className="sm-muted">{t`备案 ${broker.filing_no}`}</span>
                  )}
                  {broker.license_credit_code && (
                    <button
                      type="button"
                      className="ops-copy-btn"
                      onClick={() => void copyValue(broker.license_credit_code || "")}
                    >
                      {copied?.text === broker.license_credit_code ? t`已复制` : t`复制代码`}
                    </button>
                  )}
                </span>
              </div>
            </>
          )}
        </div>

        <div className="ops-links">
          <a
            className="ops-ext-link"
            href="https://www.cpta.com.cn/"
            target="_blank"
            rel="noreferrer"
          >
            <ExternalLink size={12} />
            {t`在中国人事考试网核验证书`}
          </a>
          <a
            className="ops-ext-link"
            href="https://www.cirea.org.cn/"
            target="_blank"
            rel="noreferrer"
          >
            <ExternalLink size={12} />
            {t`在中房学查验执业信用档案`}
          </a>
          {broker.broker_type === "agency" && (
            <a
              className="ops-ext-link"
              href="https://www.gsxt.gov.cn/"
              target="_blank"
              rel="noreferrer"
            >
              <ExternalLink size={12} />
              {t`国家企业信用信息公示系统`}
            </a>
          )}
        </div>
      </div>

      <BrokerMaterials broker={broker} onError={onError} />
      <div className="ops-section">
        <div className="ops-section-head">
          <h3>{t`运营终审操作`}</h3>
        </div>

        {broker.status === "pending" && broker.account_id && (
          <div className="ops-decision-box">
            <div className="ops-decision-modes">
              <button
                type="button"
                className={`ops-mode-btn ${decisionMode === "approved" ? "active" : ""}`}
                onClick={() => setDecisionMode("approved")}
              >
                {t`审核通过`}
              </button>
              <button
                type="button"
                className={`ops-mode-btn ${decisionMode === "returned" ? "active" : ""}`}
                onClick={() => setDecisionMode("returned")}
              >
                {t`退回补正`}
              </button>
              <button
                type="button"
                className={`ops-mode-btn danger ${decisionMode === "rejected" ? "active" : ""}`}
                onClick={() => setDecisionMode("rejected")}
              >
                {t`拒绝入驻`}
              </button>
            </div>

            {decisionMode === "returned" && (
              <>
                <div>
                  <span className="ops-fact-label">{t`勾选需要经纪人补正的具体项目`}</span>
                  <div className="ops-return-checks" style={{ marginTop: 6 }}>
                    {RETURN_FIELD_OPTIONS.filter(
                      (opt) =>
                        broker.broker_type === "agency" ||
                        !["business_license", "agency_filing", "employment_proof"].includes(
                          opt.key,
                        ),
                    ).map((opt) => (
                      <label key={opt.key} className="ops-return-check">
                        <input
                          type="checkbox"
                          checked={returnFields.includes(opt.key)}
                          onChange={() => toggleReturnField(opt.key)}
                        />
                        {opt.label}
                      </label>
                    ))}
                  </div>
                </div>
                <div className="ops-quick-reasons">
                  {QUICK_REASONS.map((tpl) => (
                    <button
                      key={tpl}
                      type="button"
                      className="ops-quick-chip"
                      onClick={() => setDecisionReason((prev) => (prev ? `${prev}\n${tpl}` : tpl))}
                    >
                      + {tpl.slice(0, 18)}…
                    </button>
                  ))}
                </div>
              </>
            )}

            <textarea
              className="ops-textarea"
              value={decisionReason}
              onChange={(e) => setDecisionReason(e.target.value)}
              placeholder={
                decisionMode === "approved"
                  ? t`填写核验渠道与复核依据`
                  : decisionMode === "returned"
                    ? t`请填写明确退回补正说明（必填，经纪人端直接可见）`
                    : t`请填写拒绝入驻原因（必填，例如：涉嫌虚假证件或行业失信）`
              }
            />

            <div>
              <Button
                disabled={pending || !decisionReason.trim()}
                onClick={() =>
                  operate("reviewBroker", {
                    id: broker.account_id,
                    decision: decisionMode,
                    reason: decisionReason.trim(),
                    returnFields: decisionMode === "returned" ? returnFields : [],
                  })
                }
              >
                {decisionMode === "approved"
                  ? t`确认审核通过`
                  : decisionMode === "returned"
                    ? t`确认退回补正`
                    : t`确认拒绝入驻`}
              </Button>
            </div>
          </div>
        )}

        {broker.status === "approved" && broker.account_id && (
          <div className="ops-decision-box">
            <span className="ops-fact-label">
              {t`该经纪人已通过认证。如发现违规或资质失效，可暂停其接单与服务权限：`}
            </span>
            <textarea
              className="ops-textarea"
              value={suspendReason}
              onChange={(e) => setSuspendReason(e.target.value)}
              placeholder={t`填写暂停资格原因（必填）`}
            />
            <div>
              <Button
                variant="outline"
                disabled={pending || !suspendReason.trim()}
                onClick={() =>
                  operate("reviewBroker", {
                    id: broker.account_id,
                    decision: "suspended",
                    reason: suspendReason.trim(),
                  })
                }
              >
                {t`暂停经纪资格`}
              </Button>
            </div>
          </div>
        )}

        {broker.status === "suspended" && broker.account_id && (
          <div className="ops-decision-box">
            <p style={{ margin: 0 }}>
              {t`当前暂停原因`}：{broker.review_note || "—"}
            </p>
            <div>
              <Button
                disabled={pending}
                onClick={() =>
                  operate("reviewBroker", {
                    id: broker.account_id,
                    decision: "restored",
                    reason: "运营复核恢复经纪服务资格",
                  })
                }
              >
                {t`恢复经纪资格`}
              </Button>
            </div>
          </div>
        )}

        {(broker.status === "returned" || broker.status === "rejected") && (
          <div className="ops-decision-box">
            <p style={{ margin: 0 }}>
              <strong>{broker.status === "returned" ? t`当前退回说明` : t`拒绝原因`}：</strong>
              {broker.review_note || "—"}
            </p>
            {!!broker.return_fields?.length && (
              <p className="sm-muted" style={{ margin: 0 }}>
                {t`指定补正项`}：
                {broker.return_fields
                  .map((f) => RETURN_FIELD_OPTIONS.find((x) => x.key === f)?.label || f)
                  .join("、")}
              </p>
            )}
          </div>
        )}
      </div>

      {/* 5. Collapsible Audit Log & Submission History */}
      <div className="ops-section">
        <div className="ops-section-head">
          <h3>
            {t`审核留痕与提交历史`} ({detail.events.length || 0} {t`条审核`} /{" "}
            {detail.history.length || 0} {t`次提交`})
          </h3>
          <button
            type="button"
            className="ops-audit-toggle"
            onClick={() => setShowAudit((v) => !v)}
          >
            {showAudit ? t`收起记录` : t`展开记录`}
          </button>
        </div>

        {showAudit && (
          <div className="ops-timeline">
            {(detail.events || []).map((ev) => (
              <div key={ev.id} className="ops-timeline-item">
                <div>
                  <strong>{DECISION_LABELS[ev.decision] || ev.decision}</strong>{" "}
                  <span className="sm-muted">{formatTime(ev.created_at)}</span>
                </div>
                {ev.reason && <div>{ev.reason}</div>}
                {!!ev.meta?.return_fields?.length && (
                  <div className="sm-muted">
                    {t`补正项`}：
                    {ev.meta.return_fields
                      .map((f) => RETURN_FIELD_OPTIONS.find((x) => x.key === f)?.label || f)
                      .join("、")}
                  </div>
                )}
              </div>
            ))}
            {(detail.history || []).map((h) => (
              <div key={h.id} className="ops-timeline-item">
                <div>
                  <strong>
                    {t`第`} {h.submission_no} {t`次提交入驻申请`}
                  </strong>{" "}
                  <span className="sm-muted inline-flex flex-wrap gap-x-2">
                    <span>{h.broker_type === "individual" ? t`个人经纪人` : t`房产中介`}</span>
                    <time dateTime={h.created_at}>{formatTime(h.created_at)}</time>
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
