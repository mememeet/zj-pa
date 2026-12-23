import { IconCopy, IconExternalOpen, IconHistory } from "@douyinfe/semi-icons";
import {
  Button,
  Card,
  Checkbox,
  CheckboxGroup,
  Collapsible,
  Descriptions,
  Divider,
  Radio,
  RadioGroup,
  Tag,
  TextArea,
  Timeline,
  Toast,
  Typography,
} from "@douyinfe/semi-ui-19";
import { useLingui } from "@lingui/react/macro";
import type { BrokerReturnField, OpsBrokerDetail } from "@rakazo/contracts/soulmate-client";
import { useState } from "react";
import { AffectedClients } from "../IdentityReviews";
import { BrokerMaterials } from "./BrokerMaterials";
import type { ReviewPanelProps } from "./shared";
import { formatTime, RISK_LABELS, STATUS_LABELS } from "./shared";

const { Text, Title } = Typography;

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

const STATUS_TAG_COLOR: Record<string, "blue" | "green" | "orange" | "red" | "grey"> = {
  pending: "blue",
  approved: "green",
  returned: "orange",
  rejected: "red",
  suspended: "red",
};

const RISK_TAG_COLOR: Record<string, "green" | "orange" | "red"> = {
  low: "green",
  medium: "orange",
  high: "red",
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

  const copyValue = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      Toast.success(t`已复制到剪贴板`);
    } catch {
      onError(t`复制失败，请手动复制。`);
    }
  };

  const { broker } = detail;
  const verification = broker.verification;

  const verifyBadge = (status?: string, skipText?: string) => {
    if (status === "skipped")
      return (
        <Tag color="green" type="light" size="small">
          {skipText || t`免检`}
        </Tag>
      );
    if (status === "passed")
      return (
        <Tag color="green" type="light" size="small">
          {t`通过`}
        </Tag>
      );
    if (status === "warning")
      return (
        <Tag color="orange" type="light" size="small">
          {t`需关注`}
        </Tag>
      );
    return (
      <Tag color="red" type="light" size="small">
        {t`未通过`}
      </Tag>
    );
  };

  const factData = [
    {
      key: t`脱敏身份证号 / 有效期`,
      value: (
        <span className="dc-row" style={{ gap: 6 }}>
          <span>{broker.id_card_masked || "—"}</span>
          {broker.id_card_valid_until && <Text type="tertiary">{broker.id_card_valid_until}</Text>}
        </span>
      ),
    },
    {
      key: t`联系电话 / 从业年限`,
      value: (
        <span className="dc-row" style={{ gap: 6 }}>
          <span>{broker.phone || "—"}</span>
          {broker.years_experience != null && (
            <Text type="tertiary">{t`${broker.years_experience}年`}</Text>
          )}
        </span>
      ),
    },
    {
      key: t`行业资格证类型`,
      value: CERT_LABELS[broker.cert_type || ""] || broker.cert_type || "—",
    },
    {
      key: t`资格证书编号 / 有效期`,
      value: (
        <span className="dc-row" style={{ gap: 6 }}>
          <span>
            {broker.cert_no || broker.verification_ref || "—"}
            {broker.cert_valid_until ? ` (${broker.cert_valid_until})` : ""}
          </span>
          {broker.cert_no && (
            <Button
              size="small"
              theme="borderless"
              icon={<IconCopy />}
              onClick={() => void copyValue(broker.cert_no || "")}
            >
              {t`复制`}
            </Button>
          )}
        </span>
      ),
    },
    ...(broker.broker_type === "agency"
      ? [
          {
            key: t`所属经纪机构 / 门店`,
            value: (
              <span className="dc-row" style={{ gap: 6 }}>
                <span>{broker.organization || "—"}</span>
                {broker.store_name && <Text type="tertiary">{broker.store_name}</Text>}
              </span>
            ),
          },
          {
            key: t`统一社会信用代码 / 备案号`,
            value: (
              <span className="dc-row" style={{ gap: 6 }}>
                <span>{broker.license_credit_code || "—"}</span>
                {broker.filing_no && <Text type="tertiary">{t`备案 ${broker.filing_no}`}</Text>}
                {broker.license_credit_code && (
                  <Button
                    size="small"
                    theme="borderless"
                    icon={<IconCopy />}
                    onClick={() => void copyValue(broker.license_credit_code || "")}
                  >
                    {t`复制`}
                  </Button>
                )}
              </span>
            ),
          },
        ]
      : []),
  ];

  return (
    <div className="dc-stack" style={{ gap: 20 }}>
      {/* Header summary */}
      <div>
        <div className="dc-row" style={{ marginBottom: 8 }}>
          <Title heading={4} style={{ margin: 0 }}>
            {broker.name}
          </Title>
          <Tag color="grey" type="light">
            {broker.broker_type === "individual" ? t`个人经纪人` : t`房产中介`}
          </Tag>
          <Tag color={STATUS_TAG_COLOR[broker.status] || "grey"} type="light">
            {STATUS_LABELS[broker.status] || broker.status}
          </Tag>
          {verification?.risk_level && (
            <Tag color={RISK_TAG_COLOR[verification.risk_level] || "grey"} type="light">
              {t`机审`}：{RISK_LABELS[verification.risk_level]}
            </Tag>
          )}
        </div>
        <Text type="tertiary" size="small">
          {[
            broker.city,
            broker.service_area,
            t`提交轮次 #${broker.submission_count || 1}`,
            `${t`提交时间`} ${formatTime(broker.submitted_at || broker.applied_at)}`,
            broker.reviewed_at ? `${t`最近审核`} ${formatTime(broker.reviewed_at)}` : "",
          ]
            .filter(Boolean)
            .join(" · ")}
        </Text>
      </div>

      <AffectedClients clients={detail.affectedClients} />

      {/* 1. Machine verification report */}
      <div className="dc-stack" style={{ gap: 10 }}>
        <div className="dc-row-between">
          <Title heading={6} style={{ margin: 0 }}>
            {t`前台机审初核报告`}
          </Title>
          <Text type="tertiary" size="small">
            {verification?.provider
              ? `${t`核验通道`}：${verification.provider} · ${formatTime(verification.checked_at)}`
              : t`旧版入驻提交（无机审结构化报告）`}
          </Text>
        </div>

        {verification?.identity ? (
          <div className="dc-verify-grid">
            <Card bodyStyle={{ padding: 14 }} style={{ background: "var(--dc-canvas)" }}>
              <div className="dc-row-between" style={{ marginBottom: 10 }}>
                <Text strong size="small">{t`身份证与实人核验`}</Text>
                {verifyBadge(verification.identity.status)}
              </div>
              <ul className="dc-check-list">
                {(verification.identity.checks || []).map((c) => (
                  <li key={c.code}>
                    <span className={`dc-dot dc-dot-${c.status}`} />
                    <span>
                      <strong>{c.label}</strong>：{c.detail}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>

            <Card bodyStyle={{ padding: 14 }} style={{ background: "var(--dc-canvas)" }}>
              <div className="dc-row-between" style={{ marginBottom: 10 }}>
                <Text strong size="small">{t`行业资格证核验`}</Text>
                {verifyBadge(verification.qualification?.status)}
              </div>
              <ul className="dc-check-list">
                {(verification.qualification?.checks || []).map((c) => (
                  <li key={c.code}>
                    <span className={`dc-dot dc-dot-${c.status}`} />
                    <span>
                      <strong>{c.label}</strong>：{c.detail}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>

            <Card bodyStyle={{ padding: 14 }} style={{ background: "var(--dc-canvas)" }}>
              <div className="dc-row-between" style={{ marginBottom: 10 }}>
                <Text strong size="small">{t`中介机构资质核验`}</Text>
                {verifyBadge(verification.agency?.status, t`个人免检`)}
              </div>
              <ul className="dc-check-list">
                {(verification.agency?.checks || []).map((c) => (
                  <li key={c.code}>
                    <span className={`dc-dot dc-dot-${c.status}`} />
                    <span>
                      <strong>{c.label}</strong>：{c.detail}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          </div>
        ) : (
          <Text type="tertiary" size="small">
            {t`该申请由旧版简表提交，核验凭据`}：{broker.verification_ref || "—"}
          </Text>
        )}
      </div>

      {/* 2. Profile & official lookup links */}
      <div className="dc-stack" style={{ gap: 10 }}>
        <Title heading={6} style={{ margin: 0 }}>
          {t`执业档案与官方核验入口`}
        </Title>
        <Card bodyStyle={{ padding: "14px 18px" }}>
          <Descriptions data={factData} row size="small" />
        </Card>
        <div className="dc-row">
          <Button
            size="small"
            theme="light"
            type="secondary"
            icon={<IconExternalOpen />}
            onClick={() => window.open("https://www.cpta.com.cn/", "_blank", "noopener,noreferrer")}
          >
            {t`在中国人事考试网核验证书`}
          </Button>
          <Button
            size="small"
            theme="light"
            type="secondary"
            icon={<IconExternalOpen />}
            onClick={() =>
              window.open("https://www.cirea.org.cn/", "_blank", "noopener,noreferrer")
            }
          >
            {t`在中房学查验执业信用档案`}
          </Button>
          {broker.broker_type === "agency" && (
            <Button
              size="small"
              theme="light"
              type="secondary"
              icon={<IconExternalOpen />}
              onClick={() =>
                window.open("https://www.gsxt.gov.cn/", "_blank", "noopener,noreferrer")
              }
            >
              {t`国家企业信用信息公示系统`}
            </Button>
          )}
        </div>
      </div>

      {/* 3. Materials */}
      <BrokerMaterials broker={broker} onError={onError} />

      <Divider margin="4px" />

      {/* 4. Final review decision */}
      <div className="dc-stack" style={{ gap: 12 }}>
        <Title heading={6} style={{ margin: 0 }}>
          {t`运营终审操作`}
        </Title>

        {broker.status === "pending" && broker.account_id && (
          <Card bodyStyle={{ padding: 16 }} style={{ background: "var(--dc-canvas)" }}>
            <div className="dc-stack" style={{ gap: 12 }}>
              <RadioGroup
                type="button"
                value={decisionMode}
                onChange={(e) =>
                  setDecisionMode(e.target.value as "approved" | "returned" | "rejected")
                }
              >
                <Radio value="approved">{t`审核通过`}</Radio>
                <Radio value="returned">{t`退回补正`}</Radio>
                <Radio value="rejected">{t`拒绝入驻`}</Radio>
              </RadioGroup>

              {decisionMode === "returned" && (
                <>
                  <div>
                    <Text
                      type="tertiary"
                      size="small"
                      style={{ display: "block", marginBottom: 8 }}
                    >
                      {t`勾选需要经纪人补正的具体项目`}
                    </Text>
                    <CheckboxGroup
                      direction="horizontal"
                      value={returnFields}
                      onChange={(vals) => setReturnFields(vals as BrokerReturnField[])}
                    >
                      {RETURN_FIELD_OPTIONS.filter(
                        (opt) =>
                          broker.broker_type === "agency" ||
                          !["business_license", "agency_filing", "employment_proof"].includes(
                            opt.key,
                          ),
                      ).map((opt) => (
                        <Checkbox key={opt.key} value={opt.key}>
                          {opt.label}
                        </Checkbox>
                      ))}
                    </CheckboxGroup>
                  </div>
                  <div className="dc-quick-chips">
                    {QUICK_REASONS.map((tpl) => (
                      <Tag
                        key={tpl}
                        color="grey"
                        type="light"
                        style={{ cursor: "pointer" }}
                        onClick={() =>
                          setDecisionReason((prev) => (prev ? `${prev}\n${tpl}` : tpl))
                        }
                      >
                        + {tpl.slice(0, 18)}…
                      </Tag>
                    ))}
                  </div>
                </>
              )}

              <TextArea
                rows={3}
                value={decisionReason}
                onChange={(v) => setDecisionReason(v)}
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
                  theme="solid"
                  type={decisionMode === "rejected" ? "danger" : "primary"}
                  loading={pending}
                  disabled={!decisionReason.trim()}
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
          </Card>
        )}

        {broker.status === "approved" && broker.account_id && (
          <Card bodyStyle={{ padding: 16 }} style={{ background: "var(--dc-canvas)" }}>
            <div className="dc-stack" style={{ gap: 12 }}>
              <Text type="tertiary" size="small">
                {t`该经纪人已通过认证。如发现违规或资质失效，可暂停其接单与服务权限：`}
              </Text>
              <TextArea
                rows={2}
                value={suspendReason}
                onChange={(v) => setSuspendReason(v)}
                placeholder={t`填写暂停资格原因（必填）`}
              />
              <div>
                <Button
                  type="danger"
                  theme="light"
                  loading={pending}
                  disabled={!suspendReason.trim()}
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
          </Card>
        )}

        {broker.status === "suspended" && broker.account_id && (
          <Card bodyStyle={{ padding: 16 }} style={{ background: "var(--dc-canvas)" }}>
            <div className="dc-stack" style={{ gap: 12 }}>
              <Text>
                <strong>{t`当前暂停原因`}：</strong>
                {broker.review_note || "—"}
              </Text>
              <div>
                <Button
                  theme="solid"
                  type="primary"
                  loading={pending}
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
          </Card>
        )}

        {(broker.status === "returned" || broker.status === "rejected") && (
          <Card bodyStyle={{ padding: 16 }} style={{ background: "var(--dc-canvas)" }}>
            <div className="dc-stack" style={{ gap: 6 }}>
              <Text>
                <strong>{broker.status === "returned" ? t`当前退回说明` : t`拒绝原因`}：</strong>
                {broker.review_note || "—"}
              </Text>
              {!!broker.return_fields?.length && (
                <Text type="tertiary" size="small">
                  {t`指定补正项`}：
                  {broker.return_fields
                    .map((f) => RETURN_FIELD_OPTIONS.find((x) => x.key === f)?.label || f)
                    .join("、")}
                </Text>
              )}
            </div>
          </Card>
        )}
      </div>

      {/* 5. Collapsible audit trail */}
      <div className="dc-stack" style={{ gap: 10 }}>
        <div className="dc-row-between">
          <Title heading={6} style={{ margin: 0 }}>
            {t`审核留痕与提交历史`}（{detail.events.length || 0} {t`条审核`} /{" "}
            {detail.history.length || 0} {t`次提交`}）
          </Title>
          <Button
            size="small"
            theme="borderless"
            icon={<IconHistory />}
            onClick={() => setShowAudit((v) => !v)}
          >
            {showAudit ? t`收起记录` : t`展开记录`}
          </Button>
        </div>
        <Collapsible isOpen={showAudit}>
          <Card bodyStyle={{ padding: "14px 18px" }}>
            <Timeline>
              {(detail.events || []).map((ev) => (
                <Timeline.Item key={ev.id} time={formatTime(ev.created_at)}>
                  <div>
                    <Text strong>{DECISION_LABELS[ev.decision] || ev.decision}</Text>
                    {ev.reason && (
                      <div style={{ marginTop: 2 }}>
                        <Text size="small">{ev.reason}</Text>
                      </div>
                    )}
                    {!!ev.meta?.return_fields?.length && (
                      <Text type="tertiary" size="small">
                        {t`补正项`}：
                        {ev.meta.return_fields
                          .map((f) => RETURN_FIELD_OPTIONS.find((x) => x.key === f)?.label || f)
                          .join("、")}
                      </Text>
                    )}
                  </div>
                </Timeline.Item>
              ))}
              {(detail.history || []).map((h) => (
                <Timeline.Item key={h.id} time={formatTime(h.created_at)} type="ongoing">
                  <Text strong>{t`第 ${h.submission_no} 次提交入驻申请`}</Text>{" "}
                  <Text type="tertiary" size="small">
                    {h.broker_type === "individual" ? t`个人经纪人` : t`房产中介`}
                  </Text>
                </Timeline.Item>
              ))}
            </Timeline>
          </Card>
        </Collapsible>
      </div>
    </div>
  );
}
