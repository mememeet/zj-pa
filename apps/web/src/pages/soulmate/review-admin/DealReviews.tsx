import { useLingui } from "@lingui/react/macro";
import type { OpsDealSummary } from "@rakazo/contracts/soulmate-client";
import { Button } from "@rakazo/ui-web";
import { useState } from "react";
import type { ReviewPanelProps } from "./shared";
import { formatTime } from "./shared";

export function DealReviews({ home, pending, operate }: ReviewPanelProps) {
  const { t } = useLingui();
  return (
    <div className="ops-section">
      <div className="ops-status-bar">
        <span className="ops-status-chip active">
          {t`全部成交登记`} <span>{(home?.deals || []).length}</span>
        </span>
        <span className="ops-status-chip">
          {t`待核对或结算`} <span>{home?.stats.pendingDeals || 0}</span>
        </span>
      </div>
      {(home?.deals || []).length === 0 ? (
        <div className="ops-empty-state">
          <p>{t`暂无成交登记或异议记录。`}</p>
        </div>
      ) : (
        <div className="ops-listing-grid">
          {(home?.deals || []).map((deal) => (
            <DealReviewCard
              key={`${deal.id}-${deal.version}`}
              deal={deal}
              pending={pending}
              onRequest={(reason, done) =>
                operate(
                  "resolveDeal",
                  { dealId: deal.id, decision: "request_reconfirm", reason },
                  done,
                )
              }
            />
          ))}
        </div>
      )}
    </div>
  );
}

function DealReviewCard({
  deal,
  pending,
  onRequest,
}: {
  deal: OpsDealSummary;
  pending: boolean;
  onRequest: (reason: string, done: () => void) => void;
}) {
  const { t } = useLingui();
  const [note, setNote] = useState("");
  const disputed = deal.disputed || deal.status === "disputed";
  const settled = deal.status === "paid" || deal.status === "confirmed_free";
  const labels = {
    proposed: t`待双方核价`,
    disputed: t`有异议，待核对`,
    confirmed_unpaid: t`已核价`,
    confirmed_free: t`已成交，双方无需付款`,
    paid: t`已结清`,
    no_deal: t`未成交`,
  };
  const payments: Record<string, string> = {
    unpaid: t`待付款`,
    pending: t`回执核对中`,
    paid: t`已结清`,
    paused: t`暂停计时`,
    refund_review: t`退款核对中`,
    refunded: t`已退款`,
  };
  function side(role: "buyer" | "seller") {
    const confirmed = deal[`${role}_confirmed`];
    const payment = deal[`${role}_payment_status`];
    const due = deal[`${role}_due_cents`];
    const dueAt = deal[`${role}_due_at`];
    const refund = deal[`${role}_refund_cents`];
    if (refund && refund > 0)
      return (
        <>
          <span>{t`待退 ¥${(refund / 100).toFixed(2)}`}</span>
          <span className="sm-muted">{t`核对中`}</span>
        </>
      );
    if (deal.status === "no_deal") return t`无需付款`;
    if (deal.status === "disputed" || deal.status === "proposed" || !confirmed) {
      return confirmed ? t`已确认` : t`待确认`;
    }
    if (!deal[`${role}_applies`] || deal.status === "confirmed_free") return t`订阅覆盖，¥0`;
    if (payment === "unpaid" && due && due > 0 && dueAt) {
      const amount = (due / 100).toFixed(2);
      const deadline = formatTime(dueAt);
      return (
        <>
          <span>{due < deal.commission_cents ? t`待补 ¥${amount}` : t`应付 ¥${amount}`}</span>
          <span className="sm-muted">{t`截止 ${deadline}（北京时间）`}</span>
        </>
      );
    }
    const status = payments[payment] || t`待核对`;
    const fee = (deal.commission_cents / 100).toFixed(2);
    return (
      <>
        <span>{t`服务费 ¥${fee}`}</span>
        <span className="sm-muted">{status}</span>
      </>
    );
  }
  return (
    <article className="ops-card">
      <div className="ops-section-head">
        <h3>{deal.listing_title}</h3>
        <span className={`ops-badge ops-badge-${settled && !disputed ? "approved" : "pending"}`}>
          {disputed ? labels.disputed : labels[deal.status]}
        </span>
      </div>
      <div className="flex flex-wrap items-baseline gap-x-3">
        <span>{t`申报总价 ${deal.deal_price_wan} 万元`}</span>
        <span className="sm-muted">
          {deal.target_kind === "direct_connect" ? t`买卖直连` : t`经纪人撮合`}
        </span>
        {deal.version && <span className="sm-muted">{t`第 ${deal.version} 版`}</span>}
      </div>
      {(["buyer", "seller"] as const).map((role) => (
        <div className="flex flex-wrap gap-x-2" key={role}>
          <span className="sm-muted">{role === "buyer" ? t`买家` : t`卖家`}</span>
          {side(role)}
        </div>
      ))}
      {(disputed || deal.status === "proposed") && (
        <div className="ops-card-actions">
          <textarea
            className="ops-textarea"
            aria-label={t`协调说明`}
            placeholder={t`请说明需要双方核对的内容`}
            maxLength={300}
            disabled={pending}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
          <Button
            variant="secondary"
            size="sm"
            disabled={pending || !note.trim()}
            onClick={() => onRequest(note.trim(), () => setNote(""))}
          >
            {t`请双方重新确认`}
          </Button>
        </div>
      )}
    </article>
  );
}
