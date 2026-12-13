import { useLingui } from "@lingui/react/macro";
import { Button } from "@rakazo/ui-web";
import { useEffect, useState } from "react";
import { bootstrap, call, signedIn } from "./client";
import { Login } from "./Soulmate";
import type { Journey } from "./types";
import { useCloudAction } from "./use-cloud-action";

interface Home {
  listings: { id: string; title: string; revision: number }[];
  brokers: { account_id: string; name: string }[];
  cases: Journey[];
}
export function ReviewAdmin() {
  const { t } = useLingui();
  const [session, setSession] = useState(false),
    [allowed, setAllowed] = useState<boolean | null>(null),
    [home, setHome] = useState<Home | null>(null),
    [error, setError] = useState("");
  const action = useCloudAction("review-admin", setError);
  const load = async () => {
    setError("");
    const boot = await bootstrap();
    setAllowed(boot.review?.seat === "ops");
    if (boot.review?.seat === "ops") setHome(await call<Home>("reviewOpsHome"));
  };
  useEffect(() => {
    document.documentElement.dataset.soulmate = "true";
    void signedIn()
      .then(async (ok) => {
        setSession(ok);
        if (ok) await load();
      })
      .catch((e) => setError(e.message));
  }, []);
  const operate = (name: string, input: Record<string, unknown>) =>
    action.run(async (client) => {
      setError("");
      await client.call("reviewOperation", { action: name, input });
      setHome(await client.call<Home>("reviewOpsHome"));
    });
  if (!session)
    return (
      <Login
        after="/"
        onLogin={async () => {
          setSession(true);
          await load();
        }}
      />
    );
  return (
    <main className="sm-review-admin">
      <header>
        <span className="sm-review-badge">{t`隔离联调，无真实支付`}</span>
        <h1>{t`安家交易联调`}</h1>
        <p>{t`仅处理本轮联调账号的数据，正式账户和交易不进入此工作区。`}</p>
      </header>
      {error && <p role="alert">{error}</p>}
      {!allowed ? (
        <p>{allowed === null ? t`正在核对联调权限` : t`当前账号没有隔离联调运营权限。`}</p>
      ) : (
        <>
          <Button
            variant="outline"
            disabled={action.pending}
            onClick={() => action.run(() => load())}
          >{t`刷新进展`}</Button>
          {home?.brokers.map((b) => (
            <section key={b.account_id}>
              <h2>{b.name}</h2>
              <p>{t`经纪服务资料待核验`}</p>
              <Button
                disabled={action.pending}
                onClick={() =>
                  operate("reviewBroker", { id: b.account_id, approve: true, reason: "" })
                }
              >{t`通过联调资质`}</Button>
            </section>
          ))}
          {home?.listings.map((l) => (
            <section key={l.id}>
              <h2>{l.title}</h2>
              <p>
                {t`房源版本`} {l.revision}
              </p>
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
              >{t`通过联调房源`}</Button>
            </section>
          ))}
          {home?.cases.map((c) => (
            <section key={c.id}>
              <h2>{c.title}</h2>
              <p>
                {t`事项状态`}：{c.status}，{t`版本`} {c.revision}
              </p>
              <div className="sm-actions">
                {(["buyer", "seller"] as const).map((side) => (
                  <Button
                    key={side}
                    variant="outline"
                    disabled={action.pending || c.status === "completed"}
                    onClick={() =>
                      operate("testReceipt", {
                        case: c.id,
                        revision: c.revision,
                        data: { side, status: "paid", reference: `ISOLATED-${side}-${c.revision}` },
                      })
                    }
                  >
                    {side === "buyer" ? t`登记买家测试收据` : t`登记卖家测试收据`}
                  </Button>
                ))}
              </div>
              <p className="sm-muted">{t`测试收据仅验证状态流转，不产生订单或真实扣款。`}</p>
              <div className="sm-actions">
                {(["contract", "registration", "funds", "handover"] as const).map((kind, i) => (
                  <Button
                    key={kind}
                    variant="outline"
                    disabled={action.pending || c.status !== "consensus"}
                    onClick={() =>
                      operate("evidence", {
                        case: c.id,
                        revision: c.revision,
                        data: { kind, reference: `ISOLATED-${kind}-${c.revision}` },
                      })
                    }
                  >
                    {[t`登记测试合同`, t`登记测试登记`, t`登记测试资金`, t`登记测试交接`][i]}
                  </Button>
                ))}
              </div>
              <p>
                {t`已登记凭据`}：{c.evidence.length}/4
              </p>
            </section>
          ))}
        </>
      )}
    </main>
  );
}
