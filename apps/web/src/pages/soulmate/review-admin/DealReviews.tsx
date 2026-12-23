import { Button, Card, Descriptions, Empty, Tag, TextArea, Typography } from "@douyinfe/semi-ui-19";
import { useLingui } from "@lingui/react/macro";
import type { OpsDealSummary } from "@rakazo/contracts/soulmate-client";
import { useState } from "react";
import type { ReviewPanelProps } from "./shared";
import { formatTime } from "./shared";

const { Text, Title } = Typography;

export function DealReviews({ home, pending, operate }: ReviewPanelProps) {
  const { t } = useLingui();
  return (
    <div className="dc-stack">
      <div className="dc-row" style={{ gap: 12 }}>
        <Tag color="grey" type="light" size="large">
          {t`全部成交登记`} {(home?.deals || []).length}
        </Tag>
        <Tag color="pink" type="light" size="large">
          {t`待核对或结算`} {home?.stats.pendingDeals || 0}
        </Tag>
      </div>

      {(home?.deals || []).length === 0 ? (
        <div className="dc-panel">
          <Empty
            title={t`暂无成交登记或异议记录`}
            description={t`买卖双方提交成交申报或触发服务费异议后，将在此集中核对。`}
          />
        </div>
      ) : (
        <div className="dc-card-grid">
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
    if (refund && refund > 0) {
      return `${t`待退 ¥${(refund / 100).toFixed(2)}`} · ${t`核对中`}`;
    }
    if (deal.status === "no_deal") return t`无需付款`;
    if (deal.status === "disputed" || deal.status === "proposed" || !confirmed) {
      return confirmed ? t`已确认` : t`待确认`;
    }
    if (!deal[`${role}_applies`] || deal.status === "confirmed_free") return t`订阅覆盖，¥0`;
    if (payment === "unpaid" && due && due > 0 && dueAt) {
      const amount = (due / 100).toFixed(2);
      const deadline = formatTime(dueAt);
      return `${due < deal.commission_cents ? t`待补 ¥${amount}` : t`应付 ¥${amount}`}（${t`截止 ${deadline}`}）`;
    }
    const status = payments[payment] || t`待核对`;
    const fee = (deal.commission_cents / 100).toFixed(2);
    return `${t`服务费 ¥${fee}`} · ${status}`;
  }

  return (
    <Card
      title={
        <div className="dc-row-between">
          <Title heading={5} style={{ margin: 0 }}>
            {deal.listing_title}
          </Title>
          <Tag color={disputed ? "red" : settled ? "green" : "blue"} type="light" size="small">
            {disputed ? labels.disputed : labels[deal.status]}
          </Tag>
        </div>
      }
      bodyStyle={{ padding: "16px 20px" }}
    >
      <div className="dc-stack" style={{ gap: 12 }}>
        <div className="dc-row" style={{ gap: 8 }}>
          <Tag color="pink" type="light">
            {t`申报总价 ${deal.deal_price_wan} 万元`}
          </Tag>
          <Tag color="grey" type="light" size="small">
            {deal.target_kind === "direct_connect" ? t`买卖直连` : t`经纪人撮合`}
          </Tag>
          {deal.version && <Text type="tertiary" size="small">{t`第 ${deal.version} 版`}</Text>}
        </div>

        <Descriptions
          size="small"
          data={[
            { key: t`买家`, value: side("buyer") },
            { key: t`卖家`, value: side("seller") },
          ]}
        />

        {(disputed || deal.status === "proposed") && (
          <div className="dc-stack" style={{ gap: 8 }}>
            <TextArea
              rows={2}
              maxCount={300}
              disabled={pending}
              value={note}
              placeholder={t`请说明需要双方核对的内容`}
              onChange={(v) => setNote(v)}
            />
            <div>
              <Button
                theme="solid"
                type="primary"
                size="small"
                loading={pending}
                disabled={!note.trim()}
                onClick={() => onRequest(note.trim(), () => setNote(""))}
              >
                {t`请双方重新确认`}
              </Button>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}
