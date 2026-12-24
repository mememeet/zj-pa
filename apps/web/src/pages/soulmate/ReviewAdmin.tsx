import {
  IconAlertTriangle,
  IconCheckList,
  IconComment,
  IconCreditCard,
  IconExit,
  IconHome,
  IconIdCard,
  IconKanban,
  IconRefresh,
  IconShield,
  IconUserGroup,
} from "@douyinfe/semi-icons";
import { Banner, Button, Empty, Layout, Nav, Spin, Tag, Typography } from "@douyinfe/semi-ui-19";
import { useLingui } from "@lingui/react/macro";
import type { OpsBrokerDetail, OpsHome } from "@rakazo/contracts/soulmate-client";
import { SectionHeading } from "@rakazo/ui-web";
import { useCallback, useEffect, useRef, useState } from "react";
import { ContactFeedbackAdmin } from "./ContactFeedbackAdmin";
import { bootstrap, call, onSessionExpired, sessionScope, signedIn } from "./client";
import { IdentityReviews } from "./IdentityReviews";
import { NewHomeAdmin } from "./NewHomeAdmin";
import { BrokerReviews } from "./review-admin/BrokerReviews";
import { CreditReviews } from "./review-admin/CreditReviews";
import { DealReviews } from "./review-admin/DealReviews";
import { IsolatedCases, ListingReviews } from "./review-admin/ListingReviews";
import { OpsLogin } from "./review-admin/OpsLogin";
import type { AdminTabKey } from "./review-admin/OpsOverview";
import { OpsOverview } from "./review-admin/OpsOverview";
import type { BrokerFilters } from "./review-admin/shared";
import { useCloudAction } from "./use-cloud-action";

const { Header, Sider, Content } = Layout;
const { Title, Text } = Typography;

export function ReviewAdmin() {
  const { t } = useLingui();
  const [session, setSession] = useState(false);
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [opsMode, setOpsMode] = useState<"production" | "isolated">("production");
  const [home, setHome] = useState<OpsHome | null>(null);
  const [activeTab, setActiveTab] = useState<AdminTabKey>("overview");
  const [panelRefresh, setPanelRefresh] = useState(0);
  const [selectedId, setSelectedId] = useState<string>("");
  const [detail, setDetail] = useState<OpsBrokerDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState("");
  const [collapsed, setCollapsed] = useState(false);

  const filtersRef = useRef({
    status: "pending",
    brokerType: "",
    riskLevel: "",
    query: "",
  });
  const filterSeqRef = useRef(0);
  const action = useCloudAction("review-admin", setError);

  const detailSeqRef = useRef(0);
  const selectBroker = useCallback(async (id: string) => {
    const seq = ++detailSeqRef.current;
    setSelectedId(id);
    setDetail(null);
    setDetailLoading(!!id);
    if (!id) return;
    try {
      const next = await call<OpsBrokerDetail>("opsBrokerDetail", { id });
      if (seq === detailSeqRef.current) setDetail(next);
    } catch (e) {
      if (seq === detailSeqRef.current) {
        setError(e instanceof Error ? e.message : "无法读取经纪人详情。");
      }
    } finally {
      if (seq === detailSeqRef.current) setDetailLoading(false);
    }
  }, []);

  const fetchHome = useCallback(
    async (preferredId: string, overrides?: Partial<BrokerFilters>) => {
      const seq = ++filterSeqRef.current;
      const merged = { ...filtersRef.current, ...overrides };
      filtersRef.current = merged;
      let next: OpsHome;
      try {
        next = await call<OpsHome>("opsHome", merged);
      } catch (err) {
        if (seq !== filterSeqRef.current) return;
        throw err;
      }
      if (seq !== filterSeqRef.current) return;
      setHome(next);
      setOpsMode(next.mode);
      const keep = next.brokers.some((broker) => broker.account_id === preferredId);
      await selectBroker(keep ? preferredId : next.brokers[0]?.account_id || "");
    },
    [selectBroker],
  );

  const load = useCallback(async () => {
    setError("");
    const boot = await bootstrap();
    const isAllowed = !!(boot.ops?.allowed || boot.review?.seat === "ops");
    setAllowed(isAllowed);
    if (!isAllowed) return;
    const mode = boot.ops?.mode || (boot.review?.seat === "ops" ? "isolated" : "production");
    setOpsMode(mode);
    await fetchHome("");
  }, [fetchHome]);

  useEffect(() => {
    document.documentElement.dataset.soulmate = "true";
    const unsubscribe = onSessionExpired(() => {
      setSession(false);
      setAllowed(null);
      setHome(null);
      setDetail(null);
      setError("");
    });
    void signedIn()
      .then(async (ok) => {
        setSession(ok);
        if (ok) await load();
      })
      .catch((e) => setError(e instanceof Error ? e.message : "加载失败。"));
    return unsubscribe;
  }, [load]);

  const switchTab = (tab: AdminTabKey) => {
    setError("");
    setActiveTab(tab);
  };

  const applyFilters = async (overrides?: Partial<BrokerFilters>) => {
    setError("");
    try {
      await fetchHome(selectedId, overrides);
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载队列失败。");
    }
  };

  const operate = (name: string, input: Record<string, unknown>, after?: () => void) =>
    action.run(async (client) => {
      setError("");
      await client.call("opsOperation", { action: name, input });
      await fetchHome(
        name === "reviewBroker" && typeof input.id === "string" ? input.id : selectedId,
      );
      after?.();
    });

  if (!session) {
    return (
      <OpsLogin
        onLogin={async () => {
          setSession(true);
          await load();
        }}
      />
    );
  }

  if (!allowed) {
    return (
      <div className="dc-login-page">
        <div className="dc-denied-box">
          {allowed === null ? (
            <div className="dc-stack" style={{ alignItems: "center" }}>
              <Spin size="large" />
              <Title heading={5} style={{ margin: 0 }}>{t`正在核对运营权限`}</Title>
              <Text type="tertiary" size="small">
                {t`请稍候，正在校验正式运营或隔离联调运营身份。`}
              </Text>
            </div>
          ) : (
            <Empty
              title={t`无运营工作台访问权限`}
              description={t`请使用已获得审核权限的运营账号登录。`}
            >
              <Button
                theme="solid"
                type="primary"
                loading={action.pending}
                onClick={() =>
                  action.run(async (client) => {
                    await client.logout();
                    setAllowed(null);
                    setSession(false);
                    setError("");
                  })
                }
              >
                {t`切换账号`}
              </Button>
            </Empty>
          )}
        </div>
      </div>
    );
  }

  const panel = { home, pending: action.pending, operate };

  const badgeText = (label: string, count?: number) => (
    <span style={{ display: "inline-flex", alignItems: "center", width: "100%", gap: 8 }}>
      <span>{label}</span>
      {(count || 0) > 0 && <span className="dc-nav-badge">{count}</span>}
    </span>
  );

  const tabTitles: Record<AdminTabKey, string> = {
    overview: t`运营工作台`,
    brokers: t`经纪人入驻审核`,
    identity: t`实名复核`,
    listings: t`房源审核`,
    cases: t`联调交易事项`,
    credits: t`信用与申诉`,
    deals: t`成交核对`,
    newHome: t`新房接待`,
    contact: t`误判反馈`,
  };

  return (
    <Layout className="dc-layout">
      <Sider className="dc-sider" style={{ width: collapsed ? 64 : 232 }}>
        <Nav
          isCollapsed={collapsed}
          onCollapseChange={setCollapsed}
          selectedKeys={[activeTab]}
          onSelect={(data) => switchTab(data.itemKey as AdminTabKey)}
          defaultOpenKeys={["audit-group", "trade-group", "channel-group"]}
          header={{
            children: collapsed ? (
              <span className="dc-brand-mark" role="img" aria-label={t`安家运营工作台`}>
                安
              </span>
            ) : (
              <div className="dc-brand">
                <span className="dc-brand-mark" aria-hidden="true">
                  安
                </span>
                <div className="dc-brand-title">
                  <strong>{t`安家运营工作台`}</strong>
                  <span>{t`运营服务平台`}</span>
                </div>
              </div>
            ),
          }}
          footer={{ collapseButton: true }}
          items={[
            {
              itemKey: "overview",
              text: t`运营工作台`,
              icon: <IconKanban />,
            },
            {
              itemKey: "audit-group",
              text: t`审核中心`,
              icon: <IconUserGroup />,
              items: [
                {
                  itemKey: "brokers",
                  text: badgeText(t`经纪人入驻审核`, home?.stats.pending),
                  icon: <IconUserGroup />,
                },
                {
                  itemKey: "identity",
                  text: t`实名复核`,
                  icon: <IconIdCard />,
                },
                {
                  itemKey: "listings",
                  text: badgeText(t`房源审核`, home?.stats.pendingListings),
                  icon: <IconHome />,
                },
              ],
            },
            {
              itemKey: "trade-group",
              text: t`交易与风控`,
              icon: <IconShield />,
              items: [
                {
                  itemKey: "credits",
                  text: badgeText(t`信用与申诉`, home?.stats.pendingAppeals),
                  icon: <IconShield />,
                },
                {
                  itemKey: "deals",
                  text: badgeText(t`成交核对`, home?.stats.pendingDeals),
                  icon: <IconCreditCard />,
                },
                ...(opsMode === "isolated"
                  ? [
                      {
                        itemKey: "cases",
                        text: t`联调交易事项`,
                        icon: <IconAlertTriangle />,
                      },
                    ]
                  : []),
              ],
            },
            {
              itemKey: "channel-group",
              text: t`渠道与治理`,
              icon: <IconCheckList />,
              items: [
                {
                  itemKey: "newHome",
                  text: t`新房接待`,
                  icon: <IconCheckList />,
                },
                {
                  itemKey: "contact",
                  text: t`误判反馈`,
                  icon: <IconComment />,
                },
              ],
            },
          ]}
        />
      </Sider>

      <Layout>
        <Header className="dc-header">
          <div className="dc-header-left">
            <SectionHeading as="h2" variant="heading" className="dc-header-title">
              {tabTitles[activeTab]}
            </SectionHeading>
            <Tag color={opsMode === "isolated" ? "blue" : "green"} type="light" shape="circle">
              {opsMode === "isolated" ? t`隔离联调模式（无真实支付）` : t`正式运营模式`}
            </Tag>
          </div>
          <div className="dc-header-actions">
            <Button
              theme="light"
              type="tertiary"
              icon={<IconRefresh />}
              loading={action.pending}
              onClick={() => {
                setError("");
                if (
                  activeTab === "newHome" ||
                  activeTab === "contact" ||
                  activeTab === "identity"
                ) {
                  setPanelRefresh((n) => n + 1);
                } else {
                  void applyFilters();
                }
              }}
            >
              {t`刷新`}
            </Button>
            <Button
              theme="borderless"
              type="tertiary"
              icon={<IconExit />}
              disabled={action.pending}
              onClick={() =>
                action.run(async (client) => {
                  await client.logout();
                  setAllowed(null);
                  setSession(false);
                  setHome(null);
                  setDetail(null);
                  setError("");
                })
              }
            >
              {t`切换账号`}
            </Button>
          </div>
        </Header>

        <Content className="dc-content">
          {error && (
            <div style={{ marginBottom: 16 }}>
              <Banner type="danger" description={error} onClose={() => setError("")} />
            </div>
          )}

          {activeTab === "overview" && (
            <OpsOverview home={home} opsMode={opsMode} onNavigate={switchTab} />
          )}
          {activeTab === "identity" && (
            <IdentityReviews key={sessionScope()} refresh={panelRefresh} request={call} />
          )}
          {activeTab === "contact" && <ContactFeedbackAdmin refresh={panelRefresh} />}
          {activeTab === "newHome" && <NewHomeAdmin refresh={panelRefresh} />}
          <BrokerReviews
            {...panel}
            active={activeTab === "brokers"}
            applyFilters={applyFilters}
            selectedId={selectedId}
            selectBroker={selectBroker}
            detail={detail}
            detailLoading={detailLoading}
            onError={setError}
          />
          <ListingReviews {...panel} active={activeTab === "listings"} onError={setError} />
          {activeTab === "cases" && opsMode === "isolated" && <IsolatedCases {...panel} />}
          <CreditReviews {...panel} active={activeTab === "credits"} />
          {activeTab === "deals" && <DealReviews {...panel} />}
        </Content>
      </Layout>
    </Layout>
  );
}
