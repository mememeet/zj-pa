import { useLingui } from "@lingui/react/macro";
import type { OpsBrokerDetail } from "@rakazo/contracts/soulmate-client";
import { Button, OptionSelect } from "@rakazo/ui-web";
import { useState } from "react";
import { BrokerDossier } from "./BrokerDossier";
import type { BrokerFilters, ReviewPanelProps } from "./shared";
import { RISK_LABELS, STATUS_LABELS } from "./shared";

type BrokerReviewsProps = ReviewPanelProps & {
  active: boolean;
  selectedId: string;
  selectBroker: (id: string) => void;
  applyFilters: (filters: Partial<BrokerFilters>) => void;
  detail: OpsBrokerDetail | null;
  detailLoading: boolean;
  onError: (message: string) => void;
};

export function BrokerReviews({
  active,
  home,
  pending,
  operate,
  selectedId,
  selectBroker,
  applyFilters,
  detail,
  detailLoading,
  onError,
}: BrokerReviewsProps) {
  const { t } = useLingui();
  const [statusFilter, setStatusFilter] = useState<string>("pending");
  const [roleFilter, setRoleFilter] = useState<string>("");
  const [riskFilter, setRiskFilter] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState<string>("");
  return (
    <div hidden={!active}>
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
        <label className="ops-filter-group" htmlFor="broker-role">
          <span>{t`角色`}</span>
          <OptionSelect
            id="broker-role"
            aria-label={t`角色`}
            className="min-w-28 bg-background text-foreground"
            value={roleFilter}
            options={[
              { value: "", label: t`全部角色` },
              { value: "agency", label: t`房产中介` },
              { value: "individual", label: t`个人经纪人` },
            ]}
            onValueChange={(brokerType) => {
              setRoleFilter(brokerType);
              applyFilters({ brokerType });
            }}
          />
        </label>
        <label className="ops-filter-group" htmlFor="broker-risk">
          <span>{t`机审风险`}</span>
          <OptionSelect
            id="broker-risk"
            aria-label={t`机审风险`}
            className="min-w-24 bg-background text-foreground"
            value={riskFilter}
            options={[
              { value: "", label: t`全部风险` },
              { value: "high", label: t`高风险` },
              { value: "medium", label: t`需关注` },
              { value: "low", label: t`低风险` },
            ]}
            onValueChange={(riskLevel) => {
              setRiskFilter(riskLevel);
              applyFilters({ riskLevel });
            }}
          />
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
          disabled={pending}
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
            home.brokers.map((item) => (
              <button
                key={item.account_id}
                type="button"
                className={`ops-queue-item ${selectedId === item.account_id ? "selected" : ""}`}
                onClick={() => selectBroker(item.account_id)}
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
                  <span>{item.city}</span>
                  {item.service_area && <span>{item.service_area}</span>}
                  {item.broker_type === "agency" && item.organization && (
                    <span>
                      {item.organization}
                      {item.store_name ? ` (${item.store_name})` : ""}
                    </span>
                  )}
                </div>
                <div className="ops-queue-row">
                  <span className="ops-queue-meta">
                    <span>{item.cert_no ? t`证号 ${item.cert_no}` : t`旧版凭据`}</span>
                    {(item.submission_count || 1) > 1 && (
                      <span>{t`第${item.submission_count}次提交`}</span>
                    )}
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
          ) : !detail?.broker ? (
            <p className="sm-muted">{t`请在左侧选择一条经纪人入驻申请查看完整核验材料。`}</p>
          ) : (
            <BrokerDossier
              key={selectedId}
              detail={detail}
              pending={pending}
              operate={operate}
              onError={onError}
            />
          )}
        </section>
      </div>
    </div>
  );
}
