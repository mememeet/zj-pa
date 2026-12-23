import { useLingui } from "@lingui/react/macro";
import type { OpsBrokerDetail, OpsHome } from "@rakazo/contracts/soulmate-client";
import { Button } from "@rakazo/ui-web";
import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ContactFeedbackAdmin } from "./ContactFeedbackAdmin";
import { bootstrap, call, onSessionExpired, sessionScope, signedIn } from "./client";
import { IdentityReviews } from "./IdentityReviews";
import { NewHomeAdmin } from "./NewHomeAdmin";
import { BrokerReviews } from "./review-admin/BrokerReviews";
import { CreditReviews } from "./review-admin/CreditReviews";
import { DealReviews } from "./review-admin/DealReviews";
import { IsolatedCases, ListingReviews } from "./review-admin/ListingReviews";
import type { BrokerFilters } from "./review-admin/shared";
import { Login } from "./Soulmate";
import { useCloudAction } from "./use-cloud-action";
import "./review-admin.css";

export function ReviewAdmin() {
  const { t } = useLingui();
  const [session, setSession] = useState(false);
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [opsMode, setOpsMode] = useState<"production" | "isolated">("production");
  const [home, setHome] = useState<OpsHome | null>(null);
  const [activeTab, setActiveTab] = useState<
    "brokers" | "listings" | "cases" | "credits" | "deals" | "newHome" | "contact" | "identity"
  >("brokers");
  const [panelRefresh, setPanelRefresh] = useState(0);
  const [selectedId, setSelectedId] = useState<string>("");
  const [detail, setDetail] = useState<OpsBrokerDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState("");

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
      } catch (error) {
        if (seq !== filterSeqRef.current) return;
        throw error;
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

  const switchTab = (tab: typeof activeTab) => {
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

  const panel = { home, pending: action.pending, operate };

  return (
    <div className="ops-shell">
      <header className="ops-topbar">
        <div className="ops-brand">
          <h1>{t`安家运营审核工作台`}</h1>
          {allowed && (
            <span className={`ops-mode-pill ${opsMode === "isolated" ? "isolated" : ""}`}>
              {opsMode === "isolated" ? (
                <>
                  {t`隔离联调模式`}
                  <span className="ml-2">{t`无真实支付`}</span>
                </>
              ) : (
                t`正式运营模式`
              )}
            </span>
          )}
        </div>

        {allowed && (
          <div className="ops-top-actions">
            <nav className="ops-tabs" aria-label={t`审核模块切换`}>
              <button
                type="button"
                className={`ops-tab ${activeTab === "brokers" ? "active" : ""}`}
                onClick={() => switchTab("brokers")}
              >
                {t`经纪人入驻审核`}
                {(home?.stats.pending || 0) > 0 && (
                  <span className="ops-count">{home?.stats.pending}</span>
                )}
              </button>
              <button
                type="button"
                className={`ops-tab ${activeTab === "identity" ? "active" : ""}`}
                onClick={() => switchTab("identity")}
              >
                {t`实名复核`}
              </button>
              <button
                type="button"
                className={`ops-tab ${activeTab === "listings" ? "active" : ""}`}
                onClick={() => switchTab("listings")}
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
                  onClick={() => switchTab("cases")}
                >
                  {t`联调交易事项`}
                </button>
              )}
              <button
                type="button"
                className={`ops-tab ${activeTab === "credits" ? "active" : ""}`}
                onClick={() => switchTab("credits")}
              >
                {t`信用与申诉`}
                {(home?.stats.pendingAppeals || 0) > 0 && (
                  <span className="ops-count">{home?.stats.pendingAppeals}</span>
                )}
              </button>
              <button
                type="button"
                className={`ops-tab ${activeTab === "deals" ? "active" : ""}`}
                onClick={() => switchTab("deals")}
              >
                {t`成交核对`}
                {(home?.stats.pendingDeals || 0) > 0 && (
                  <span className="ops-count">{home?.stats.pendingDeals}</span>
                )}
              </button>
              <button
                type="button"
                className={`ops-tab ${activeTab === "newHome" ? "active" : ""}`}
                onClick={() => switchTab("newHome")}
              >
                {t`新房接待`}
              </button>
              <button
                type="button"
                className={`ops-tab ${activeTab === "contact" ? "active" : ""}`}
                onClick={() => switchTab("contact")}
              >
                {t`误判反馈`}
              </button>
            </nav>

            <Button
              variant="outline"
              size="sm"
              disabled={action.pending}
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
              <RefreshCw size={14} />
              {t`刷新`}
            </Button>
            <Button
              variant="outline"
              size="sm"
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
              : t`请使用已获得审核权限的运营账号登录。`}
          </p>
          {allowed === false && (
            <Button
              variant="outline"
              disabled={action.pending}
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
          )}
        </div>
      ) : (
        <main className="ops-main">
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
        </main>
      )}
    </div>
  );
}
