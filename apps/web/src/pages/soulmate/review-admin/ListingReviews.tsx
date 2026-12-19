import { useLingui } from "@lingui/react/macro";
import { Button } from "@rakazo/ui-web";
import { useState } from "react";
import type { ReviewPanelProps } from "./shared";

export function ListingReviews({
  active,
  home,
  pending,
  operate,
}: ReviewPanelProps & { active: boolean }) {
  const { t } = useLingui();
  const [listingRejectId, setListingRejectId] = useState<string>("");
  const [listingRejectReason, setListingRejectReason] = useState<string>("");
  if (!active) return null;
  return (
    <div className="ops-listing-grid">
      {!home?.listings.length ? (
        <p className="sm-muted">{t`当前没有待审核的房源。`}</p>
      ) : (
        home.listings.map((l) => (
          <article key={l.id} className="ops-card">
            <h3>{l.title}</h3>
            <div className="ops-queue-meta">
              <span>{l.city}</span>
              <span>{l.area}</span>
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
                    disabled={pending || !listingRejectReason.trim()}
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
                  disabled={pending}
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
                  disabled={pending}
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
  );
}

export function IsolatedCases({ home, pending, operate }: ReviewPanelProps) {
  const { t } = useLingui();
  return (
    <div className="ops-listing-grid">
      {!home?.cases.length ? (
        <p className="sm-muted">{t`当前没有进行中的联调交易事项。`}</p>
      ) : (
        home.cases.map((c) => (
          <article key={c.id} className="ops-card">
            <h3>{c.title}</h3>
            <div className="ops-queue-meta">
              <span>
                {t`事项状态`}：{c.status}
              </span>
              <span>
                {t`版本`} {c.revision}
              </span>
              <span>
                {t`已登记凭据`} {c.evidence.length}/4
              </span>
            </div>
            <div className="ops-card-actions">
              {(["buyer", "seller"] as const).map((side) => (
                <Button
                  key={side}
                  variant="outline"
                  size="sm"
                  disabled={pending || c.status === "completed"}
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
              {(["contract", "registration", "funds", "handover"] as const).map((kind, i) => (
                <Button
                  key={kind}
                  variant="outline"
                  size="sm"
                  disabled={pending || c.status !== "consensus"}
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
              ))}
            </div>
          </article>
        ))
      )}
    </div>
  );
}
