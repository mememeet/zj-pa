import {
  IconAlertTriangle,
  IconArrowRight,
  IconCheckList,
  IconComment,
  IconCreditCard,
  IconHome,
  IconIdCard,
  IconShield,
  IconUserGroup,
} from "@douyinfe/semi-icons";
import { Button, Card, Empty, List, Tag, Typography } from "@douyinfe/semi-ui-19";
import { useLingui } from "@lingui/react/macro";
import type { OpsHome } from "@rakazo/contracts/soulmate-client";
import { formatTime } from "./shared";

const { Title, Text } = Typography;

export type AdminTabKey =
  | "overview"
  | "brokers"
  | "identity"
  | "listings"
  | "cases"
  | "credits"
  | "deals"
  | "newHome"
  | "contact";

export function OpsOverview({
  home,
  opsMode,
  onNavigate,
}: {
  home: OpsHome | null;
  opsMode: "production" | "isolated";
  onNavigate: (tab: AdminTabKey) => void;
}) {
  const { t } = useLingui();
  const stats = home?.stats;
  const kpis = [
    {
      key: "brokers" as const,
      label: t`待审核经纪人`,
      value: stats?.pending || 0,
      sub: t`累计申请 ${stats?.total || 0}，已通过 ${stats?.approved || 0}`,
      icon: <IconUserGroup style={{ color: "var(--dc-brand)" }} />,
    },
    {
      key: "listings" as const,
      label: t`待审核房源`,
      value: stats?.pendingListings || 0,
      sub: t`含产权核验原件核对`,
      icon: <IconHome style={{ color: "var(--semi-color-link)" }} />,
    },
    {
      key: "credits" as const,
      label: t`待处理信用申诉`,
      value: stats?.pendingAppeals || 0,
      sub: t`受限 ${stats?.restrictedAccounts || 0}，停用 ${stats?.expelledAccounts || 0}`,
      icon: <IconShield style={{ color: "var(--semi-color-warning)" }} />,
    },
    {
      key: "deals" as const,
      label: t`待核对成交`,
      value: stats?.pendingDeals || 0,
      sub: t`全部登记 ${(home?.deals || []).length} 笔`,
      icon: <IconCreditCard style={{ color: "var(--semi-color-success)" }} />,
    },
  ];

  const todoItems: Array<{
    key: string;
    tag: string;
    color: "pink" | "blue" | "orange" | "green";
    title: string;
    meta: string;
    tab: AdminTabKey;
  }> = [];

  for (const b of (home?.brokers || []).filter((x) => x.status === "pending").slice(0, 4)) {
    todoItems.push({
      key: `broker-${b.account_id}`,
      tag: t`经纪人入驻`,
      color: "pink",
      title: `${b.name}（${b.city}）`,
      meta: `${b.broker_type === "individual" ? t`个人经纪人` : b.organization || t`房产中介`}（${formatTime(b.submitted_at || b.applied_at)}）`,
      tab: "brokers",
    });
  }
  for (const l of (home?.listings || []).slice(0, 4)) {
    todoItems.push({
      key: `listing-${l.id}`,
      tag: t`房源上架`,
      color: "blue",
      title: `${l.title}（${l.price_wan} 万）`,
      meta: `${l.city} ${l.area} ${l.rooms}，${l.evidence?.kind === "asset" ? t`附产权证原件` : l.evidence?.kind === "text" ? t`附产权证号` : t`无附件`}`,
      tab: "listings",
    });
  }
  for (const ap of (home?.appeals || []).slice(0, 3)) {
    todoItems.push({
      key: `appeal-${ap.id}`,
      tag: t`信用申诉`,
      color: "orange",
      title: `${ap.owner_hint} ${ap.label}`,
      meta: ap.appeal_reason || t`待运营复核`,
      tab: "credits",
    });
  }
  for (const d of (home?.deals || [])
    .filter((x) => x.disputed || x.status === "disputed" || x.status === "proposed")
    .slice(0, 3)) {
    todoItems.push({
      key: `deal-${d.id}`,
      tag: t`成交核对`,
      color: "green",
      title: `${d.listing_title}（${d.deal_price_wan} 万）`,
      meta: d.disputed ? t`有异议，待核对` : t`待双方核价`,
      tab: "deals",
    });
  }

  const shortcuts: Array<{
    key: AdminTabKey;
    label: string;
    desc: string;
    icon: React.ReactNode;
  }> = [
    {
      key: "identity",
      label: t`实名复核`,
      desc: t`查看实名认证核验回执与复核队列`,
      icon: <IconIdCard />,
    },
    {
      key: "newHome",
      label: t`新房接待`,
      desc: t`管理项目授权、接待指派与渠道台账`,
      icon: <IconCheckList />,
    },
    {
      key: "contact",
      label: t`误判反馈`,
      desc: t`处理联系信息拦截的脱敏申诉片段`,
      icon: <IconComment />,
    },
    ...(opsMode === "isolated"
      ? [
          {
            key: "cases" as const,
            label: t`联调交易事项`,
            desc: t`隔离联调收据与合同/登记/资金/交接凭据`,
            icon: <IconAlertTriangle />,
          },
        ]
      : []),
  ];

  return (
    <div className="dc-stack">
      <div className="dc-kpi-grid">
        {kpis.map((item) => (
          <button
            type="button"
            key={item.key}
            className="text-left"
            onClick={() => onNavigate(item.key)}
          >
            <Card className="dc-kpi-card" bodyStyle={{ padding: "18px 20px" }}>
              <div className="dc-kpi-label">
                <span>{item.label}</span>
                {item.icon}
              </div>
              <div className={`dc-kpi-value ${item.value > 0 ? "accent" : ""}`}>{item.value}</div>
              <div className="dc-kpi-foot">
                <span>{item.sub}</span>
                <IconArrowRight size="small" />
              </div>
            </Card>
          </button>
        ))}
      </div>

      <div className="dc-overview-grid">
        <Card
          title={
            <div className="dc-row-between">
              <Title heading={5} style={{ margin: 0 }}>
                {t`待办审核任务`}
              </Title>
              <Tag color={todoItems.length ? "pink" : "green"} type="light">
                {todoItems.length ? t`${todoItems.length} 项待处理` : t`已清零`}
              </Tag>
            </div>
          }
          bodyStyle={{ padding: todoItems.length ? "4px 20px 12px" : "28px 20px" }}
        >
          {todoItems.length === 0 ? (
            <Empty
              title={t`当前全部审核待办已清零`}
              description={t`经纪人入驻、房源审核、信用申诉与成交核对均暂无积压任务。`}
            />
          ) : (
            <List
              dataSource={todoItems}
              renderItem={(item) => (
                <List.Item
                  key={item.key}
                  main={
                    <div>
                      <div className="dc-row" style={{ marginBottom: 4 }}>
                        <Tag color={item.color} size="small" type="light">
                          {item.tag}
                        </Tag>
                        <Text strong>{item.title}</Text>
                      </div>
                      <Text type="tertiary" size="small">
                        {item.meta}
                      </Text>
                    </div>
                  }
                  extra={
                    <Button
                      size="small"
                      theme="light"
                      type="primary"
                      onClick={() => onNavigate(item.tab)}
                    >
                      {t`去处理`}
                    </Button>
                  }
                />
              )}
            />
          )}
        </Card>

        <div className="dc-stack">
          <Card
            title={
              <Title heading={5} style={{ margin: 0 }}>
                {t`常用运营入口`}
              </Title>
            }
            bodyStyle={{ padding: "8px 16px" }}
          >
            <List
              dataSource={shortcuts}
              renderItem={(s) => (
                <List.Item
                  key={s.key}
                  header={
                    <span
                      style={{
                        width: 34,
                        height: 34,
                        borderRadius: 8,
                        background: "var(--dc-canvas)",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        color: "var(--dc-ink)",
                      }}
                    >
                      {s.icon}
                    </span>
                  }
                  main={
                    <div>
                      <Text strong style={{ display: "block" }}>
                        {s.label}
                      </Text>
                      <Text type="tertiary" size="small">
                        {s.desc}
                      </Text>
                    </div>
                  }
                  extra={
                    <Button
                      size="small"
                      theme="borderless"
                      type="tertiary"
                      icon={<IconArrowRight />}
                      onClick={() => onNavigate(s.key)}
                    />
                  }
                  onClick={() => onNavigate(s.key)}
                  style={{ cursor: "pointer" }}
                />
              )}
            />
          </Card>

          <Card
            title={
              <Title heading={5} style={{ margin: 0 }}>
                {t`经纪人状态分布`}
              </Title>
            }
            bodyStyle={{ padding: "14px 20px" }}
          >
            <div className="dc-row" style={{ gap: 10 }}>
              <Tag color="green" type="light" size="large">
                {t`已通过`} {stats?.approved || 0}
              </Tag>
              <Tag color="orange" type="light" size="large">
                {t`待补正`} {stats?.returned || 0}
              </Tag>
              <Tag color="red" type="light" size="large">
                {t`已暂停`} {stats?.suspended || 0}
              </Tag>
              <Tag color="grey" type="light" size="large">
                {t`已拒绝`} {stats?.rejected || 0}
              </Tag>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
