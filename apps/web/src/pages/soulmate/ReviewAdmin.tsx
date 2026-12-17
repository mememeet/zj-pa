import { useLingui } from "@lingui/react/macro";
import type {
  BrokerMaterialSlot,
  BrokerReturnField,
  CreditOpsEventCode,
  OpsBrokerDetail,
  OpsBrokerSummary,
  OpsHome,
} from "@rakazo/contracts/soulmate-client";
import { CREDIT_OPS_EVENTS } from "@rakazo/contracts/soulmate-client";
import { Button } from "@rakazo/ui-web";
import { ExternalLink, RefreshCw, RotateCw, ZoomIn, ZoomOut } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { bootstrap, call, opsBrokerMaterialLink, signedIn } from "./client";
import { Login } from "./Soulmate";
import { useCloudAction } from "./use-cloud-action";
import "./review-admin.css";

const STATUS_LABELS: Record<string, string> = {
  pending: "待审核",
  approved: "已通过",
  returned: "待补正",
  rejected: "已拒绝",
  suspended: "已暂停",
};

const RISK_LABELS: Record<string, string> = {
  low: "低风险",
  medium: "需关注",
  high: "高风险",
};

const CERT_LABELS: Record<string, string> = {
  national_broker: "全国房地产经纪人职业资格证",
  national_associate: "全国房地产经纪人协理职业资格证",
  local_card: "地方房地产经纪行业从业信息卡",
};

const MATERIAL_LABELS: Record<BrokerMaterialSlot, string> = {
  id_card_front: "身份证人像面",
  id_card_back: "身份证国徽面",
  face_snapshot: "实人核身照",
  qualification_cert: "行业资格证",
  business_license: "机构营业执照",
  agency_filing: "机构备案证明",
  employment_proof: "门店在职/挂靠证明",
};

const RETURN_FIELD_OPTIONS: { key: BrokerReturnField; label: string }[] = [
  { key: "basic_info", label: "基础信息" },
  { key: "id_card_front", label: "身份证人像面" },
  { key: "id_card_back", label: "身份证国徽面" },
  { key: "face_snapshot", label: "实人核身照" },
  { key: "qualification_cert", label: "行业资格证" },
  { key: "business_license", label: "机构营业执照" },
  { key: "agency_filing", label: "机构备案证明" },
  { key: "employment_proof", label: "门店在职/挂靠证明" },
];

const QUICK_REASONS = [
  "身份证照片模糊或存在反光遮挡，请重新拍摄清晰原件。",
  "行业资格证编号在中国人事考试网/中房学平台未查到有效执业记录，请核实后补正。",
  "行业资格证持证人姓名与实名身份证不一致，请上传本人证书。",
  "营业执照经营范围未含房地产经纪，或机构名称与执照不符。",
  "门店在职/挂靠证明缺少盖章或无法确认归属关系，请补充上传。",
];

const DECISION_LABELS: Record<string, string> = {
  approved: "审核通过",
  returned: "退回补正",
  rejected: "拒绝入驻",
  suspended: "暂停资格",
  restored: "恢复资格",
};

function formatTime(value?: string) {
  if (!value) return "—";
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return value;
  return new Date(dt.getTime() + 8 * 3600 * 1000).toISOString().replace("T", " ").slice(0, 16);
}

export function ReviewAdmin() {
  const { t } = useLingui();
  const [session, setSession] = useState(false);
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [opsMode, setOpsMode] = useState<"production" | "isolated">("production");
  const [home, setHome] = useState<OpsHome | null>(null);
  const [activeTab, setActiveTab] = useState<
    "brokers" | "listings" | "cases" | "credits" | "deals"
  >("brokers");
  const [creditTargetId, setCreditTargetId] = useState("");
  const [creditEventCode, setCreditEventCode] = useState<CreditOpsEventCode>("chat_misconduct");
  const [creditReason, setCreditReason] = useState("");
  const [appealNotes, setAppealNotes] = useState<Record<string, string>>({});
  const [dealNotes, setDealNotes] = useState<Record<string, string>>({});
  const [dealPrices, setDealPrices] = useState<Record<string, string>>({});
  const [statusFilter, setStatusFilter] = useState<string>("pending");
  const [roleFilter, setRoleFilter] = useState<string>("");
  const [riskFilter, setRiskFilter] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [selectedId, setSelectedId] = useState<string>("");
  const [detail, setDetail] = useState<OpsBrokerDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [materialUrls, setMaterialUrls] = useState<Record<string, { url: string; mime?: string }>>(
    {},
  );
  const [loadingSlot, setLoadingSlot] = useState<string>("");
  const [lightbox, setLightbox] = useState<{
    title: string;
    url: string;
    zoom: number;
    rotate: number;
  } | null>(null);
  const [decisionMode, setDecisionMode] = useState<"approved" | "returned" | "rejected">(
    "approved",
  );
  const [decisionReason, setDecisionReason] = useState("");
  const [returnFields, setReturnFields] = useState<BrokerReturnField[]>([]);
  const [suspendReason, setSuspendReason] = useState("");
  const [listingRejectId, setListingRejectId] = useState<string>("");
  const [listingRejectReason, setListingRejectReason] = useState<string>("");
  const [showAudit, setShowAudit] = useState(false);
  const [copiedText, setCopiedText] = useState("");
  const [error, setError] = useState("");

  const filtersRef = useRef({
    status: "pending",
    brokerType: "",
    riskLevel: "",
    query: "",
  });
  const filterSeqRef = useRef(0);
  const action = useCloudAction("review-admin", setError);

  const fetchHome = useCallback(
    async (
      overrides?: Partial<{
        status: string;
        brokerType: string;
        riskLevel: string;
        query: string;
      }>,
    ) => {
      const merged = { ...filtersRef.current, ...overrides };
      filtersRef.current = merged;
      const next = await call<OpsHome>("opsHome", merged);
      setHome(next);
      setOpsMode(next.mode);
      return next;
    },
    [],
  );

  const loadBrokerDetail = useCallback(async (brokerId: string) => {
    if (!brokerId) {
      setDetail(null);
      return;
    }
    setDetailLoading(true);
    setMaterialUrls({});
    setDecisionMode("approved");
    setDecisionReason("");
    setReturnFields([]);
    setSuspendReason("");
    setShowAudit(false);
    try {
      const next = await call<OpsBrokerDetail>("opsBrokerDetail", { id: brokerId });
      setDetail(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : "无法读取经纪人详情。");
    } finally {
      setDetailLoading(false);
    }
  }, []);

  const load = useCallback(async () => {
    setError("");
    const boot = await bootstrap();
    const isAllowed = !!(boot.ops?.allowed || boot.review?.seat === "ops");
    setAllowed(isAllowed);
    if (!isAllowed) return;
    const mode = boot.ops?.mode || (boot.review?.seat === "ops" ? "isolated" : "production");
    setOpsMode(mode);
    const data = await fetchHome({ status: "pending", brokerType: "", riskLevel: "", query: "" });
    const first = data.brokers[0]?.account_id || "";
    setSelectedId(first);
    if (first) await loadBrokerDetail(first);
  }, [fetchHome, loadBrokerDetail]);

  useEffect(() => {
    document.documentElement.dataset.soulmate = "true";
    void signedIn()
      .then(async (ok) => {
        setSession(ok);
        if (ok) await load();
      })
      .catch((e) => setError(e instanceof Error ? e.message : "加载失败。"));
  }, [load]);

  const applyFilters = async (
    overrides?: Partial<{ status: string; brokerType: string; riskLevel: string; query: string }>,
  ) => {
    const seq = ++filterSeqRef.current;
    setError("");
    try {
      const data = await fetchHome(overrides);
      if (seq !== filterSeqRef.current) return;
      const stillPresent = data.brokers.some((b) => b.account_id === selectedId);
      const nextId = stillPresent ? selectedId : data.brokers[0]?.account_id || "";
      setSelectedId(nextId);
      if (nextId) await loadBrokerDetail(nextId);
      else setDetail(null);
    } catch (e) {
      if (seq === filterSeqRef.current) {
        setError(e instanceof Error ? e.message : "加载队列失败。");
      }
    }
  };

  const operate = (name: string, input: Record<string, unknown>, after?: () => void) =>
    action.run(async (client) => {
      setError("");
      await client.call("opsOperation", { action: name, input });
      const data = await fetchHome();
      const targetId =
        name === "reviewBroker" && typeof input.id === "string"
          ? data.brokers.some((b) => b.account_id === input.id)
            ? input.id
            : data.brokers[0]?.account_id || ""
          : selectedId;
      setSelectedId(targetId);
      if (targetId) await loadBrokerDetail(targetId);
      else setDetail(null);
      after?.();
    });

  const loadMaterial = async (brokerId: string, slot: BrokerMaterialSlot) => {
    setLoadingSlot(slot);
    try {
      const signed = await opsBrokerMaterialLink(brokerId, slot);
      setMaterialUrls((prev) => ({ ...prev, [slot]: signed }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "证照加载失败。");
    } finally {
      setLoadingSlot("");
    }
  };

  const toggleReturnField = (field: BrokerReturnField) => {
    setReturnFields((prev) =>
      prev.includes(field) ? prev.filter((x) => x !== field) : [...prev, field],
    );
  };

  const copyValue = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedText(text);
      setTimeout(() => setCopiedText(""), 1800);
    } catch {}
  };

  if (!session)
    return (
      <Login
        after="/admin/soulmate/"
        onLogin={async () => {
          setSession(true);
          await load();
        }}
      />
    );

  const broker = detail?.broker;
  const verification = broker?.verification;
  const materialEntries = Object.entries(broker?.materials || {}).filter(
    ([, ref]) => !!ref?.file_id,
  ) as [
    BrokerMaterialSlot,
    NonNullable<NonNullable<typeof broker>["materials"]>[BrokerMaterialSlot],
  ][];

  return (
    <div className="ops-shell">
      <header className="ops-topbar">
        <div className="ops-brand">
          <h1>{t`安家运营审核工作台`}</h1>
          <span className={`ops-mode-pill ${opsMode === "isolated" ? "isolated" : ""}`}>
            {opsMode === "isolated" ? t`隔离联调模式 · 无真实支付` : t`正式运营模式`}
          </span>
        </div>

        {allowed && (
          <div className="ops-top-actions">
            <nav className="ops-tabs" aria-label={t`审核模块切换`}>
              <button
                type="button"
                className={`ops-tab ${activeTab === "brokers" ? "active" : ""}`}
                onClick={() => setActiveTab("brokers")}
              >
                {t`经纪人入驻审核`}
                {(home?.stats.pending || 0) > 0 && (
                  <span className="ops-count">{home?.stats.pending}</span>
                )}
              </button>
              <button
                type="button"
                className={`ops-tab ${activeTab === "listings" ? "active" : ""}`}
                onClick={() => setActiveTab("listings")}
              >
                {t`房源审核`}
                {(home?.stats.pendingListings || 0) > 0 && (
                  <span className="ops-count">{home?.stats.pendingListings}</span>
                )}
              </button>
              {opsMode === "isolated" && (
                <button
                  type="button"
                  className={`ops-tab ${activeTab === "cases" ? "active" : ""}`}
                  onClick={() => setActiveTab("cases")}
                >
                  {t`联调交易事项`}
                </button>
              )}
              <button
                type="button"
                className={`ops-tab ${activeTab === "credits" ? "active" : ""}`}
                onClick={() => setActiveTab("credits")}
              >
                {t`信用与申诉`}
                {(home?.stats.pendingAppeals || 0) > 0 && (
                  <span className="ops-count">{home?.stats.pendingAppeals}</span>
                )}
              </button>
              <button
                type="button"
                className={`ops-tab ${activeTab === "deals" ? "active" : ""}`}
                onClick={() => setActiveTab("deals")}
              >
                {t`1‰ 成交复核`}
                {(home?.stats.pendingDeals || 0) > 0 && (
                  <span className="ops-count">{home?.stats.pendingDeals}</span>
                )}
              </button>
            </nav>

            <Button
              variant="outline"
              size="sm"
              disabled={action.pending}
              onClick={() => applyFilters()}
            >
              <RefreshCw size={14} />
              {t`刷新`}
            </Button>
          </div>
        )}
      </header>

      {error && (
        <div className="ops-banner-error" role="alert">
          {error}
        </div>
      )}

      {!allowed ? (
        <div className="ops-denied">
          <h2>{allowed === null ? t`正在核对运营权限` : t`无审核工作台访问权限`}</h2>
          <p className="sm-muted">
            {allowed === null
              ? t`请稍候，正在校验正式运营或隔离联调运营身份。`
              : t`当前账号未登记为正式运营人员（anjia.operator）或隔离联调运营账号。`}
          </p>
        </div>
      ) : (
        <main className="ops-main">
          {activeTab === "brokers" && (
            <>
              <div className="ops-status-bar">
                {(
                  [
                    { key: "pending", label: t`待审核`, count: home?.stats.pending || 0 },
                    { key: "returned", label: t`待补正`, count: home?.stats.returned || 0 },
                    { key: "approved", label: t`已通过`, count: home?.stats.approved || 0 },
                    { key: "suspended", label: t`已暂停`, count: home?.stats.suspended || 0 },
                    { key: "rejected", label: t`已拒绝`, count: home?.stats.rejected || 0 },
                    { key: "", label: t`全部`, count: home?.stats.total || 0 },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.key || "all"}
                    type="button"
                    className={`ops-status-chip ${statusFilter === item.key ? "active" : ""}`}
                    onClick={() => {
                      setStatusFilter(item.key);
                      applyFilters({ status: item.key });
                    }}
                  >
                    {item.label}
                    <span>{item.count}</span>
                  </button>
                ))}
              </div>

              <div className="ops-filters">
                <label className="ops-filter-group">
                  <span>{t`角色`}</span>
                  <select
                    value={roleFilter}
                    onChange={(e) => {
                      setRoleFilter(e.target.value);
                      applyFilters({ brokerType: e.target.value });
                    }}
                  >
                    <option value="">{t`全部角色`}</option>
                    <option value="agency">{t`房产中介`}</option>
                    <option value="individual">{t`个人经纪人`}</option>
                  </select>
                </label>

                <label className="ops-filter-group">
                  <span>{t`机审风险`}</span>
                  <select
                    value={riskFilter}
                    onChange={(e) => {
                      setRiskFilter(e.target.value);
                      applyFilters({ riskLevel: e.target.value });
                    }}
                  >
                    <option value="">{t`全部风险`}</option>
                    <option value="high">{t`高风险`}</option>
                    <option value="medium">{t`需关注`}</option>
                    <option value="low">{t`低风险`}</option>
                  </select>
                </label>

                <label className="ops-filter-group ops-filter-search">
                  <span>{t`搜索`}</span>
                  <input
                    type="search"
                    value={searchQuery}
                    placeholder={t`姓名 / 机构 / 门店 / 城市 / 资格证编号`}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") applyFilters({ query: searchQuery });
                    }}
                  />
                </label>

                <Button
                  variant="outline"
                  size="sm"
                  disabled={action.pending}
                  onClick={() => applyFilters({ query: searchQuery })}
                >
                  {t`筛选`}
                </Button>
              </div>

              <div className="ops-workbench">
                <aside className="ops-queue" aria-label={t`经纪人审核队列`}>
                  {!home?.brokers.length ? (
                    <div className="ops-queue-empty">{t`当前筛选条件下暂无经纪人申请。`}</div>
                  ) : (
                    home.brokers.map((item: OpsBrokerSummary) => (
                      <button
                        key={item.account_id}
                        type="button"
                        className={`ops-queue-item ${selectedId === item.account_id ? "selected" : ""}`}
                        onClick={() => {
                          setSelectedId(item.account_id);
                          void loadBrokerDetail(item.account_id);
                        }}
                      >
                        <div className="ops-queue-row">
                          <span className="ops-queue-name">
                            {item.name}
                            <span className="ops-badge">
                              {item.broker_type === "individual" ? t`个人` : t`房产中介`}
                            </span>
                          </span>
                          <span className={`ops-badge ops-badge-${item.status}`}>
                            {STATUS_LABELS[item.status] || item.status}
                          </span>
                        </div>
                        <div className="ops-queue-meta">
                          <span>
                            {item.city}
                            {item.service_area ? ` · ${item.service_area}` : ""}
                          </span>
                          {item.broker_type === "agency" && item.organization && (
                            <span>
                              {item.organization}
                              {item.store_name ? ` (${item.store_name})` : ""}
                            </span>
                          )}
                        </div>
                        <div className="ops-queue-row">
                          <span className="sm-muted">
                            {item.cert_no ? `证号 ${item.cert_no}` : t`旧版凭据`}
                            {(item.submission_count || 1) > 1
                              ? ` · 第${item.submission_count}次提交`
                              : ""}
                          </span>
                          {item.verification_risk && (
                            <span
                              className={`ops-badge ${
                                item.verification_risk === "high"
                                  ? "ops-badge-high"
                                  : item.verification_risk === "medium"
                                    ? "ops-badge-warning"
                                    : "ops-badge-approved"
                              }`}
                            >
                              {RISK_LABELS[item.verification_risk] || item.verification_risk}
                            </span>
                          )}
                        </div>
                      </button>
                    ))
                  )}
                </aside>

                <section className="ops-dossier" aria-label={t`经纪人审核详情`}>
                  {detailLoading ? (
                    <p className="sm-muted">{t`正在加载审核档案…`}</p>
                  ) : !broker ? (
                    <p className="sm-muted">{t`请在左侧选择一条经纪人入驻申请查看完整核验材料。`}</p>
                  ) : (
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
                          <p className="sm-muted" style={{ marginTop: 6, marginBottom: 0 }}>
                            {broker.city}
                            {broker.service_area ? ` · ${broker.service_area}` : ""} · {t`提交轮次`}{" "}
                            #{broker.submission_count || 1} · {t`提交时间`}{" "}
                            {formatTime(broker.submitted_at || broker.applied_at)}
                            {broker.reviewed_at
                              ? ` · 最近审核 ${formatTime(broker.reviewed_at)}`
                              : ""}
                          </p>
                        </div>
                      </div>

                      {/* 1. Auto-Verification Report */}
                      <div className="ops-section">
                        <div className="ops-section-head">
                          <h3>{t`前台机审初核报告`}</h3>
                          <span className="sm-muted">
                            {verification?.provider
                              ? `${t`核验通道`}：${verification.provider} · ${formatTime(verification.checked_at)}`
                              : t`旧版入驻提交（无机审结构化报告）`}
                          </span>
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
                              {broker.id_card_valid_until ? ` · ${broker.id_card_valid_until}` : ""}
                            </span>
                          </div>
                          <div className="ops-fact">
                            <span className="ops-fact-label">{t`联系电话 / 从业年限`}</span>
                            <span className="ops-fact-val">
                              {broker.phone || "—"}
                              {broker.years_experience != null
                                ? ` · ${broker.years_experience}年`
                                : ""}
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
                                  {copiedText === broker.cert_no ? t`已复制` : t`复制编号`}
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
                                  {broker.store_name ? ` · ${broker.store_name}` : ""}
                                </span>
                              </div>
                              <div className="ops-fact">
                                <span className="ops-fact-label">{t`统一社会信用代码 / 备案号`}</span>
                                <span className="ops-fact-val">
                                  {broker.license_credit_code || "—"}
                                  {broker.filing_no ? ` · 备案 ${broker.filing_no}` : ""}
                                  {broker.license_credit_code && (
                                    <button
                                      type="button"
                                      className="ops-copy-btn"
                                      onClick={() =>
                                        void copyValue(broker.license_credit_code || "")
                                      }
                                    >
                                      {copiedText === broker.license_credit_code
                                        ? t`已复制`
                                        : t`复制代码`}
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
                            {t`中国人事考试网 · 核验证书`}
                          </a>
                          <a
                            className="ops-ext-link"
                            href="https://www.cirea.org.cn/"
                            target="_blank"
                            rel="noreferrer"
                          >
                            <ExternalLink size={12} />
                            {t`中房学 · 查验执业信用档案`}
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

                      {/* 3. Private Signed Material Gallery */}
                      <div className="ops-section">
                        <div className="ops-section-head">
                          <h3>
                            {t`证照原件核验`} ({materialEntries.length})
                          </h3>
                          {materialEntries.length > 0 && (
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={!!loadingSlot}
                              onClick={async () => {
                                if (!broker.account_id) return;
                                for (const [slot] of materialEntries) {
                                  if (!materialUrls[slot]) {
                                    await loadMaterial(broker.account_id, slot);
                                  }
                                }
                              }}
                            >
                              {t`全部加载原件预览`}
                            </Button>
                          )}
                        </div>

                        {!materialEntries.length ? (
                          <p className="sm-muted">{t`该申请未附带私有证照文件。`}</p>
                        ) : (
                          <div className="ops-materials-grid">
                            {materialEntries.map(([slot, ref]) => {
                              const loaded = materialUrls[slot];
                              return (
                                <div key={slot} className="ops-material-card">
                                  <span className="ops-material-title">
                                    {MATERIAL_LABELS[slot] || slot}
                                  </span>
                                  {loaded ? (
                                    loaded.mime === "application/pdf" ? (
                                      <a
                                        className="ops-material-placeholder"
                                        href={loaded.url}
                                        target="_blank"
                                        rel="noreferrer"
                                      >
                                        {t`打开 PDF 原件`}
                                      </a>
                                    ) : (
                                      <button
                                        type="button"
                                        className="ops-material-preview-btn"
                                        onClick={() =>
                                          setLightbox({
                                            title: MATERIAL_LABELS[slot] || slot,
                                            url: loaded.url,
                                            zoom: 1,
                                            rotate: 0,
                                          })
                                        }
                                      >
                                        <img
                                          className="ops-material-preview"
                                          src={loaded.url}
                                          alt={MATERIAL_LABELS[slot] || slot}
                                        />
                                      </button>
                                    )
                                  ) : (
                                    <button
                                      type="button"
                                      className="ops-material-placeholder"
                                      disabled={loadingSlot === slot}
                                      onClick={() =>
                                        broker.account_id &&
                                        void loadMaterial(broker.account_id, slot)
                                      }
                                    >
                                      {loadingSlot === slot ? t`获取签名中…` : t`点击查看原件`}
                                    </button>
                                  )}
                                  <span className="sm-muted">{ref?.name || slot}</span>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      {/* 4. Ops Decision Panel */}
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
                                        ![
                                          "business_license",
                                          "agency_filing",
                                          "employment_proof",
                                        ].includes(opt.key),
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
                                      onClick={() =>
                                        setDecisionReason((prev) =>
                                          prev ? `${prev}\n${tpl}` : tpl,
                                        )
                                      }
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
                                  ? t`审核备注（选填，例如：人事考试网与营业执照均核验一致）`
                                  : decisionMode === "returned"
                                    ? t`请填写明确退回补正说明（必填，经纪人端直接可见）`
                                    : t`请填写拒绝入驻原因（必填，例如：涉嫌虚假证件或行业失信）`
                              }
                            />

                            <div>
                              <Button
                                disabled={
                                  action.pending ||
                                  (decisionMode !== "approved" && !decisionReason.trim())
                                }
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
                                disabled={action.pending || !suspendReason.trim()}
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
                                disabled={action.pending}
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
                              <strong>
                                {broker.status === "returned" ? t`当前退回说明` : t`拒绝原因`}：
                              </strong>
                              {broker.review_note || "—"}
                            </p>
                            {!!broker.return_fields?.length && (
                              <p className="sm-muted" style={{ margin: 0 }}>
                                {t`指定补正项`}：
                                {broker.return_fields
                                  .map(
                                    (f) =>
                                      RETURN_FIELD_OPTIONS.find((x) => x.key === f)?.label || f,
                                  )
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
                            {t`审核留痕与提交历史`} ({detail?.events.length || 0} {t`条审核`} /{" "}
                            {detail?.history.length || 0} {t`次提交`})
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
                            {(detail?.events || []).map((ev) => (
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
                                      .map(
                                        (f) =>
                                          RETURN_FIELD_OPTIONS.find((x) => x.key === f)?.label || f,
                                      )
                                      .join("、")}
                                  </div>
                                )}
                              </div>
                            ))}
                            {(detail?.history || []).map((h) => (
                              <div key={h.id} className="ops-timeline-item">
                                <div>
                                  <strong>
                                    {t`第`} {h.submission_no} {t`次提交入驻申请`}
                                  </strong>{" "}
                                  <span className="sm-muted">
                                    {h.broker_type === "individual" ? t`个人经纪人` : t`房产中介`} ·{" "}
                                    {formatTime(h.created_at)}
                                  </span>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </section>
              </div>
            </>
          )}

          {activeTab === "listings" && (
            <div className="ops-listing-grid">
              {!home?.listings.length ? (
                <p className="sm-muted">{t`当前没有待审核的房源。`}</p>
              ) : (
                home.listings.map((l) => (
                  <article key={l.id} className="ops-card">
                    <h3>{l.title}</h3>
                    <div className="ops-queue-meta">
                      <span>
                        {l.city} · {l.area}
                      </span>
                      <span>{l.rooms}</span>
                      <span>{l.price_wan} 万</span>
                      <span>
                        {t`版本`} {l.revision}
                      </span>
                    </div>
                    {l.facts && <p style={{ margin: 0, fontSize: 13 }}>{l.facts}</p>}

                    {listingRejectId === l.id ? (
                      <>
                        <textarea
                          className="ops-textarea"
                          value={listingRejectReason}
                          onChange={(e) => setListingRejectReason(e.target.value)}
                          placeholder={t`填写房源退回原因（必填）`}
                        />
                        <div className="ops-card-actions">
                          <Button
                            disabled={action.pending || !listingRejectReason.trim()}
                            onClick={() =>
                              operate(
                                "reviewListing",
                                {
                                  id: l.id,
                                  revision: l.revision,
                                  approve: false,
                                  reason: listingRejectReason.trim(),
                                },
                                () => {
                                  setListingRejectId("");
                                  setListingRejectReason("");
                                },
                              )
                            }
                          >
                            {t`确认退回`}
                          </Button>
                          <Button
                            variant="outline"
                            onClick={() => {
                              setListingRejectId("");
                              setListingRejectReason("");
                            }}
                          >
                            {t`取消`}
                          </Button>
                        </div>
                      </>
                    ) : (
                      <div className="ops-card-actions">
                        <Button
                          disabled={action.pending}
                          onClick={() =>
                            operate("reviewListing", {
                              id: l.id,
                              revision: l.revision,
                              approve: true,
                              reason: "",
                            })
                          }
                        >
                          {t`通过上架`}
                        </Button>
                        <Button
                          variant="outline"
                          disabled={action.pending}
                          onClick={() => {
                            setListingRejectId(l.id);
                            setListingRejectReason("");
                          }}
                        >
                          {t`退回房源`}
                        </Button>
                      </div>
                    )}
                  </article>
                ))
              )}
            </div>
          )}

          {activeTab === "cases" && opsMode === "isolated" && (
            <div className="ops-listing-grid">
              {!home?.cases.length ? (
                <p className="sm-muted">{t`当前没有进行中的联调交易事项。`}</p>
              ) : (
                home.cases.map((c) => (
                  <article key={c.id} className="ops-card">
                    <h3>{c.title}</h3>
                    <p className="sm-muted" style={{ margin: 0 }}>
                      {t`事项状态`}：{c.status} · {t`版本`} {c.revision} · {t`已登记凭据`}{" "}
                      {c.evidence.length}/4
                    </p>
                    <div className="ops-card-actions">
                      {(["buyer", "seller"] as const).map((side) => (
                        <Button
                          key={side}
                          variant="outline"
                          size="sm"
                          disabled={action.pending || c.status === "completed"}
                          onClick={() =>
                            operate("testReceipt", {
                              case: c.id,
                              revision: c.revision,
                              data: {
                                side,
                                status: "paid",
                                reference: `ISOLATED-${side}-${c.revision}`,
                              },
                            })
                          }
                        >
                          {side === "buyer" ? t`登记买家测试收据` : t`登记卖家测试收据`}
                        </Button>
                      ))}
                    </div>
                    <div className="ops-card-actions">
                      {(["contract", "registration", "funds", "handover"] as const).map(
                        (kind, i) => (
                          <Button
                            key={kind}
                            variant="outline"
                            size="sm"
                            disabled={action.pending || c.status !== "consensus"}
                            onClick={() =>
                              operate("evidence", {
                                case: c.id,
                                revision: c.revision,
                                data: { kind, reference: `ISOLATED-${kind}-${c.revision}` },
                              })
                            }
                          >
                            {[t`测试合同`, t`测试登记`, t`测试资金`, t`测试交接`][i]}
                          </Button>
                        ),
                      )}
                    </div>
                  </article>
                ))
              )}
            </div>
          )}

          {activeTab === "credits" && (
            <div className="ops-simple-list">
              <div className="ops-status-bar">
                <span className="ops-status-chip active">
                  {t`待处理申诉`} <span>{home?.stats.pendingAppeals || 0}</span>
                </span>
                <span className="ops-status-chip">
                  {t`受限账号`} <span>{home?.stats.restrictedAccounts || 0}</span>
                </span>
                <span className="ops-status-chip">
                  {t`已清出账号`} <span>{home?.stats.expelledAccounts || 0}</span>
                </span>
              </div>

              {(home?.appeals || []).length > 0 && (
                <section style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  <h3>{t`待审核信用申诉`}</h3>
                  {(home?.appeals || []).map((ap) => (
                    <article key={ap.id} className="ops-simple-card">
                      <div className="ops-simple-card-head">
                        <h3>
                          {ap.owner_hint} · {ap.label} ({ap.delta}分)
                        </h3>
                        <span className="ops-badge status-pending">{t`待复核`}</span>
                      </div>
                      <p className="sm-muted" style={{ margin: 0 }}>
                        {t`原裁定原因`}：{ap.reason || "—"}
                      </p>
                      <p style={{ margin: 0 }}>
                        {t`用户申诉理由`}：{ap.appeal_reason}
                      </p>
                      <input
                        type="text"
                        placeholder={t`审核说明（驳回必填）`}
                        value={appealNotes[ap.id] || ""}
                        onChange={(e) =>
                          setAppealNotes((prev) => ({ ...prev, [ap.id]: e.target.value }))
                        }
                      />
                      <div className="ops-card-actions">
                        <Button
                          size="sm"
                          disabled={action.pending}
                          onClick={() =>
                            operate("creditAppealReview", {
                              ledgerId: ap.id,
                              approve: true,
                              reason: appealNotes[ap.id] || "",
                            })
                          }
                        >
                          {t`通过申诉并冲正恢复`}
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={action.pending || !(appealNotes[ap.id] || "").trim()}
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
                          {acct.owner_hint} · {acct.score_text}（{acct.tier_label}）
                        </h3>
                        <span
                          className={`ops-badge status-${acct.status === "expelled" ? "rejected" : acct.status === "restricted" ? "suspended" : "approved"}`}
                        >
                          {acct.status === "expelled"
                            ? t`已清出`
                            : acct.status === "restricted"
                              ? t`受限`
                              : t`正常`}
                        </span>
                      </div>
                      <p className="sm-muted" style={{ margin: 0 }}>
                        {t`角色`}：{acct.roles.length ? acct.roles.join(" / ") : t`未建角`} ·{" "}
                        {t`公约`}：{acct.charter_accepted ? t`已同意` : t`未签署`} · {t`终身反悔`}：
                        {acct.regret_used ? t`已用尽` : t`剩 1 次`} · {t`违约次数`}{" "}
                        {acct.violation_count}
                      </p>
                      <div className="ops-card-actions">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setCreditTargetId((cur) =>
                              cur === acct.account_id ? "" : acct.account_id,
                            );
                            setCreditReason("");
                          }}
                        >
                          {creditTargetId === acct.account_id ? t`收起裁定` : t`信用裁定 / 加分`}
                        </Button>
                      </div>
                      {creditTargetId === acct.account_id && (
                        <div
                          style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}
                        >
                          <select
                            value={creditEventCode}
                            onChange={(e) =>
                              setCreditEventCode(e.target.value as CreditOpsEventCode)
                            }
                          >
                            {CREDIT_OPS_EVENTS.map((ev) => (
                              <option key={ev.code} value={ev.code}>
                                {ev.label}（
                                {ev.basePoints > 0 ? `+${ev.basePoints}` : ev.basePoints}
                                分）
                              </option>
                            ))}
                          </select>
                          <p className="sm-muted" style={{ margin: 0 }}>
                            {CREDIT_OPS_EVENTS.find((ev) => ev.code === creditEventCode)?.hint}
                          </p>
                          <input
                            type="text"
                            placeholder={t`必填：裁定依据或突出贡献说明`}
                            value={creditReason}
                            onChange={(e) => setCreditReason(e.target.value)}
                          />
                          <div className="ops-card-actions">
                            <Button
                              size="sm"
                              disabled={action.pending || !creditReason.trim()}
                              onClick={() => {
                                operate("creditAdjust", {
                                  accountId: acct.account_id,
                                  eventCode: creditEventCode,
                                  reason: creditReason.trim(),
                                });
                                setCreditTargetId("");
                                setCreditReason("");
                              }}
                            >
                              {creditEventCode === "fake_info_expel"
                                ? t`确认核实虚假并清出账号`
                                : t`确认执行信用裁定`}
                            </Button>
                          </div>
                        </div>
                      )}
                    </article>
                  ))
                )}
              </section>
            </div>
          )}

          {activeTab === "deals" && (
            <div className="ops-simple-list">
              <div className="ops-status-bar">
                <span className="ops-status-chip active">
                  {t`全部成交登记`} <span>{(home?.deals || []).length}</span>
                </span>
                <span className="ops-status-chip">
                  {t`待确认 / 待结算`} <span>{home?.stats.pendingDeals || 0}</span>
                </span>
              </div>
              {(home?.deals || []).length === 0 ? (
                <div className="ops-empty-state">
                  <p>{t`暂无 1‰ 成交登记或异议记录。`}</p>
                </div>
              ) : (
                (home?.deals || []).map((deal) => (
                  <article key={deal.id} className="ops-simple-card">
                    <div className="ops-simple-card-head">
                      <h3>
                        {deal.listing_title} ·{" "}
                        {deal.target_kind === "direct_connect" ? t`无经纪人直连` : t`经纪人三方撮合`}
                      </h3>
                      <span
                        className={`ops-badge status-${deal.status === "paid" ? "approved" : deal.status === "no_deal" ? "rejected" : "pending"}`}
                      >
                        {deal.status === "paid"
                          ? t`已结清`
                          : deal.status === "no_deal"
                            ? t`未成交（¥0）`
                            : deal.status === "confirmed_unpaid"
                              ? t`已核价待支付`
                              : t`待双方核价`}
                      </span>
                    </div>
                    <p style={{ margin: 0 }}>
                      {t`登记成交价`}：<strong>{deal.deal_price_wan} 万元</strong> ·{" "}
                      {t`1‰ 平台费`}：<strong>¥{(deal.commission_cents / 100).toFixed(2)}</strong>
                    </p>
                    <p className="sm-muted" style={{ margin: 0 }}>
                      {t`买家`}：{deal.buyer_confirmed ? t`已确认` : t`待确认`}（
                      {deal.buyer_applies ? deal.buyer_payment_status : t`订阅免付`}） · {t`卖家`}
                      ：{deal.seller_confirmed ? t`已确认` : t`待确认`}（
                      {deal.seller_applies ? deal.seller_payment_status : t`订阅免付`}）
                    </p>
                    {deal.status !== "paid" && (
                      <div className="ops-credit-form">
                        <input
                          type="number"
                          placeholder={t`复核成交价（万元，默认 ${deal.deal_price_wan}）`}
                          value={dealPrices[deal.id] ?? ""}
                          onChange={(e) =>
                            setDealPrices((prev) => ({ ...prev, [deal.id]: e.target.value }))
                          }
                        />
                        <input
                          type="text"
                          placeholder={t`必填：网签凭证核验或裁定说明`}
                          value={dealNotes[deal.id] ?? ""}
                          onChange={(e) =>
                            setDealNotes((prev) => ({ ...prev, [deal.id]: e.target.value }))
                          }
                        />
                        <div className="ops-card-actions">
                          <Button
                            size="sm"
                            disabled={action.pending || !(dealNotes[deal.id] || "").trim()}
                            onClick={() =>
                              operate("resolveDeal", {
                                dealId: deal.id,
                                decision: "confirm_price",
                                dealPriceWan: dealPrices[deal.id]
                                  ? Number(dealPrices[deal.id])
                                  : deal.deal_price_wan,
                                reason: (dealNotes[deal.id] || "").trim(),
                              })
                            }
                          >
                            {t`核定成交价并生成结算`}
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={action.pending || !(dealNotes[deal.id] || "").trim()}
                            onClick={() =>
                              operate("resolveDeal", {
                                dealId: deal.id,
                                decision: "mark_no_deal",
                                reason: (dealNotes[deal.id] || "").trim(),
                              })
                            }
                          >
                            {t`裁定未成交（¥0）`}
                          </Button>
                        </div>
                      </div>
                    )}
                  </article>
                ))
              )}
            </div>
          )}
        </main>
      )}

      {lightbox && (
        <div
          className="ops-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={lightbox.title}
          onKeyDown={(e) => {
            if (e.key === "Escape") setLightbox(null);
          }}
        >
          <div className="ops-lightbox-bar">
            <span>{lightbox.title}</span>
            <button
              type="button"
              onClick={() =>
                setLightbox((prev) =>
                  prev ? { ...prev, zoom: Math.min(3, prev.zoom + 0.25) } : null,
                )
              }
            >
              <ZoomIn size={13} /> {t`放大`}
            </button>
            <button
              type="button"
              onClick={() =>
                setLightbox((prev) =>
                  prev ? { ...prev, zoom: Math.max(0.5, prev.zoom - 0.25) } : null,
                )
              }
            >
              <ZoomOut size={13} /> {t`缩小`}
            </button>
            <button
              type="button"
              onClick={() =>
                setLightbox((prev) => (prev ? { ...prev, rotate: (prev.rotate + 90) % 360 } : null))
              }
            >
              <RotateCw size={13} /> {t`旋转`}
            </button>
            <button type="button" onClick={() => setLightbox(null)}>
              {t`关闭`}
            </button>
          </div>
          <div className="ops-lightbox-stage">
            <img
              src={lightbox.url}
              alt={lightbox.title}
              style={{ transform: `scale(${lightbox.zoom}) rotate(${lightbox.rotate}deg)` }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
