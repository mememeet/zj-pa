import { IconSearch } from "@douyinfe/semi-icons";
import {
  Button,
  Empty,
  Input,
  Select,
  SideSheet,
  Spin,
  Table,
  TabPane,
  Tabs,
  Tag,
  Typography,
} from "@douyinfe/semi-ui-19";
import { useLingui } from "@lingui/react/macro";
import type { OpsBrokerDetail, OpsBrokerSummary } from "@rakazo/contracts/soulmate-client";
import { useState } from "react";
import { BrokerDossier } from "./BrokerDossier";
import type { BrokerFilters, ReviewPanelProps } from "./shared";
import { formatTime, RISK_LABELS, STATUS_LABELS } from "./shared";

const { Text } = Typography;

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
  const [drawerOpen, setDrawerOpen] = useState(false);

  if (!active) return null;

  const openDossier = (id: string) => {
    setDrawerOpen(true);
    selectBroker(id);
  };

  const statusTabs = [
    { key: "pending", label: `${t`待审核`} (${home?.stats.pending || 0})` },
    { key: "returned", label: `${t`待补正`} (${home?.stats.returned || 0})` },
    { key: "approved", label: `${t`已通过`} (${home?.stats.approved || 0})` },
    { key: "suspended", label: `${t`已暂停`} (${home?.stats.suspended || 0})` },
    { key: "rejected", label: `${t`已拒绝`} (${home?.stats.rejected || 0})` },
    { key: "all", label: `${t`全部`} (${home?.stats.total || 0})` },
  ];

  const columns = [
    {
      title: t`经纪人`,
      dataIndex: "name",
      render: (_: unknown, item: OpsBrokerSummary) => (
        <div>
          <div className="dc-row" style={{ gap: 6 }}>
            <Text strong>{item.name}</Text>
            <Tag size="small" color="grey" type="light">
              {item.broker_type === "individual" ? t`个人` : t`房产中介`}
            </Tag>
          </div>
          {item.broker_type === "agency" && item.organization && (
            <Text type="tertiary" size="small">
              {item.organization}
              {item.store_name ? ` (${item.store_name})` : ""}
            </Text>
          )}
        </div>
      ),
    },
    {
      title: t`服务城市 / 区域`,
      dataIndex: "city",
      render: (_: unknown, item: OpsBrokerSummary) => (
        <Text size="small">
          {[item.city, item.service_area].filter(Boolean).join(" · ") || "—"}
        </Text>
      ),
    },
    {
      title: t`资格证与轮次`,
      dataIndex: "cert_no",
      render: (_: unknown, item: OpsBrokerSummary) => (
        <div>
          <Text size="small">{item.cert_no ? item.cert_no : t`旧版凭据`}</Text>
          {(item.submission_count || 1) > 1 && (
            <div>
              <Text type="tertiary" size="small">{t`第 ${item.submission_count} 次提交`}</Text>
            </div>
          )}
        </div>
      ),
    },
    {
      title: t`机审风险`,
      dataIndex: "verification_risk",
      width: 110,
      render: (risk?: string) =>
        risk ? (
          <Tag size="small" color={RISK_TAG_COLOR[risk] || "grey"} type="light">
            {RISK_LABELS[risk] || risk}
          </Tag>
        ) : (
          <Text type="tertiary" size="small">
            —
          </Text>
        ),
    },
    {
      title: t`审核状态`,
      dataIndex: "status",
      width: 100,
      render: (status: string) => (
        <Tag size="small" color={STATUS_TAG_COLOR[status] || "grey"} type="light">
          {STATUS_LABELS[status] || status}
        </Tag>
      ),
    },
    {
      title: t`提交时间`,
      dataIndex: "submitted_at",
      width: 150,
      render: (_: unknown, item: OpsBrokerSummary) => (
        <Text type="tertiary" size="small">
          {formatTime(item.submitted_at || item.applied_at)}
        </Text>
      ),
    },
    {
      title: t`操作`,
      dataIndex: "ops",
      width: 120,
      render: (_: unknown, item: OpsBrokerSummary) => (
        <Button
          size="small"
          theme="light"
          type="primary"
          onClick={(e) => {
            e.stopPropagation();
            openDossier(item.account_id);
          }}
        >
          {t`核验档案`}
        </Button>
      ),
    },
  ];

  return (
    <div className="dc-panel">
      <Tabs
        type="line"
        activeKey={statusFilter || "all"}
        onChange={(key) => {
          const next = key === "all" ? "" : key;
          setStatusFilter(next);
          applyFilters({ status: next });
        }}
      >
        {statusTabs.map((tab) => (
          <TabPane key={tab.key} itemKey={tab.key} tab={tab.label} />
        ))}
      </Tabs>

      <div className="dc-filter-bar" style={{ marginTop: 14 }}>
        <Select
          aria-label={t`角色`}
          prefix={t`角色`}
          style={{ width: 175 }}
          value={roleFilter}
          optionList={[
            { value: "", label: t`全部角色` },
            { value: "agency", label: t`房产中介` },
            { value: "individual", label: t`个人经纪人` },
          ]}
          onChange={(v) => {
            const brokerType = String(v ?? "");
            setRoleFilter(brokerType);
            applyFilters({ brokerType });
          }}
        />

        <Select
          aria-label={t`机审风险`}
          prefix={t`机审风险`}
          style={{ width: 175 }}
          value={riskFilter}
          optionList={[
            { value: "", label: t`全部风险` },
            { value: "high", label: t`高风险` },
            { value: "medium", label: t`需关注` },
            { value: "low", label: t`低风险` },
          ]}
          onChange={(v) => {
            const riskLevel = String(v ?? "");
            setRiskFilter(riskLevel);
            applyFilters({ riskLevel });
          }}
        />

        <Input
          prefix={<IconSearch />}
          showClear
          style={{ flex: 1, minWidth: 240 }}
          value={searchQuery}
          placeholder={t`搜索姓名 / 机构 / 门店 / 城市 / 资格证编号`}
          onChange={(v) => setSearchQuery(v)}
          onEnterPress={() => applyFilters({ query: searchQuery })}
        />

        <Button
          theme="solid"
          type="primary"
          disabled={pending}
          onClick={() => applyFilters({ query: searchQuery })}
        >
          {t`筛选`}
        </Button>
      </div>

      <Table
        rowKey="account_id"
        columns={columns}
        dataSource={home?.brokers || []}
        pagination={false}
        empty={
          <Empty
            title={t`当前筛选条件下暂无经纪人申请`}
            description={t`可切换上方状态分栏或调整筛选条件查看其他记录。`}
          />
        }
        onRow={(record) => ({
          style: { cursor: "pointer" },
          onClick: () => record && openDossier(record.account_id),
        })}
      />

      <SideSheet
        title={detail?.broker ? `${detail.broker.name} · ${t`入驻核验档案`}` : t`入驻核验档案`}
        visible={drawerOpen}
        width={860}
        onCancel={() => setDrawerOpen(false)}
        bodyStyle={{ padding: "20px 24px 36px" }}
      >
        {detailLoading ? (
          <div style={{ padding: "48px 0", textAlign: "center" }}>
            <Spin tip={t`正在加载审核档案…`} />
          </div>
        ) : !detail?.broker ? (
          <Empty description={t`请选择一条经纪人入驻申请查看完整核验材料。`} />
        ) : (
          <BrokerDossier
            key={selectedId}
            detail={detail}
            pending={pending}
            operate={operate}
            onError={onError}
          />
        )}
      </SideSheet>
    </div>
  );
}
