import {
  Banner,
  Button,
  Card,
  Checkbox,
  Descriptions,
  Empty,
  Spin,
  Tag,
  TextArea,
  Typography,
} from "@douyinfe/semi-ui-19";
import type { OpsBrokerDetail } from "@rakazo/contracts/soulmate-client";
import { useEffect, useState } from "react";
import { useSave } from "../../lib/query/query";
import type { call } from "./client";

const { Text, Title } = Typography;

type Review = {
  reviewId: string;
  seat: "buyer" | "seller" | "broker" | "ops" | null;
  requestedAt: string;
  authorizedAt: string | null;
  receiptId: string | null;
  outcome: "matched" | "mismatch" | null;
  checkedAt: string | null;
  validUntil: string | null;
};
type Queue = { isolated: boolean; items: Review[] };

const time = (value: string) =>
  new Date(value).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

const sources = { mandate: "委托", journey: "交易事项", handoff: "需求跟进", match: "撮合会话" };

export function AffectedClients({ clients }: { clients: OpsBrokerDetail["affectedClients"] }) {
  if (!clients?.length) return null;
  const people = new Map<string, typeof clients>();
  for (const item of clients) {
    const events = people.get(item.clientId) ?? [];
    events.push(item);
    people.set(item.clientId, events);
  }
  return (
    <Card
      bodyStyle={{ padding: "14px 16px" }}
      style={{ background: "rgba(255, 242, 240, 0.55)", borderColor: "rgba(244, 37, 81, 0.2)" }}
    >
      <div className="dc-stack" style={{ gap: 8 }}>
        <div className="dc-row-between">
          <Title heading={6} style={{ margin: 0 }}>
            受影响客户
          </Title>
          <Tag color="red" type="light" size="small">
            {people.size} 人
          </Tag>
        </div>
        <Text type="tertiary" size="small">
          原授权已停止。客户可核对已有预约，或更换经纪人并重新授权。
        </Text>
        <div className="dc-stack" style={{ gap: 6 }}>
          {Array.from(people, ([id, events], i) => (
            <div key={id} className="dc-row-between">
              <Text strong size="small">
                {events[0]?.clientNo
                  ? `客户 ${String(events[0].clientNo).padStart(2, "0")}`
                  : `关联方 ${String(i + 1).padStart(2, "0")}`}
              </Text>
              <div className="dc-row" style={{ gap: 6 }}>
                {events.map((item) => (
                  <Tag
                    key={[item.sourceId, item.interruptedAt, item.source].join("-")}
                    color="grey"
                    type="light"
                    size="small"
                  >
                    {sources[item.source] ?? "经纪服务"}{" "}
                    <span className="text-muted-foreground">{time(item.interruptedAt)} 中断</span>
                  </Tag>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </Card>
  );
}

function ReviewItem({
  item,
  isolated,
  submit,
  busy,
}: {
  item: Review;
  isolated: boolean;
  submit: (reason: string) => void;
  busy: boolean;
}) {
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const eligible =
    isolated &&
    item.authorizedAt &&
    item.receiptId &&
    item.checkedAt &&
    item.validUntil &&
    item.outcome;
  const matched = item.outcome === "matched";

  const seatLabel = item.seat
    ? { buyer: "买方", seller: "卖方", broker: "经纪人", ops: "运营" }[item.seat]
    : "";

  const facts = [
    {
      key: "本人授权",
      value: item.authorizedAt ? `${time(item.authorizedAt)} 已授权` : "待本人授权",
    },
    {
      key: "核验回执",
      value: eligible ? (
        <Tag color={matched ? "green" : "red"} type="light" size="small">
          {matched ? "样例身份一致" : "样例身份不一致"}
        </Tag>
      ) : (
        "暂无有效回执"
      ),
    },
    ...(eligible && item.checkedAt && item.validUntil
      ? [
          { key: "核验时间", value: time(item.checkedAt) },
          { key: "回执有效至", value: time(item.validUntil) },
        ]
      : []),
  ];

  return (
    <Card
      title={
        <div className="dc-row-between">
          <Title heading={5} style={{ margin: 0 }}>
            {seatLabel}实名申请
          </Title>
          <Text type="tertiary" size="small">
            {time(item.requestedAt)} 提交
          </Text>
        </div>
      }
      bodyStyle={{ padding: "16px 20px" }}
    >
      <div className="dc-stack" style={{ gap: 14 }}>
        <Descriptions data={facts} row size="small" />
        {eligible ? (
          <form
            className="dc-stack"
            style={{ gap: 12 }}
            onSubmit={(event) => {
              event.preventDefault();
              if (!busy && confirmed && reason.trim().length >= 6) submit(reason.trim());
            }}
          >
            <div>
              <Text strong size="small" style={{ display: "block", marginBottom: 6 }}>
                复核依据
              </Text>
              <TextArea
                value={reason}
                maxCount={240}
                rows={2}
                disabled={busy}
                placeholder="说明核对结果，至少 6 字，请勿填写证件信息"
                onChange={(v) => setReason(v)}
              />
            </div>
            <Checkbox
              checked={confirmed}
              disabled={busy}
              onChange={(e) => setConfirmed(!!e.target.checked)}
            >
              已核对本人授权、回执主体与有效期
            </Checkbox>
            <div>
              <Button
                htmlType="submit"
                theme="solid"
                type={matched ? "primary" : "danger"}
                loading={busy}
                disabled={!confirmed || reason.trim().length < 6}
              >
                {matched ? "确认样例通过" : "确认样例未通过"}
              </Button>
            </div>
          </form>
        ) : (
          <Banner
            type="info"
            closeIcon={null}
            description={
              !isolated
                ? "正式核验通道暂不可用，保留待核对。"
                : item.authorizedAt
                  ? "待核对，收到有效样例回执后可复核。"
                  : "请等待申请人授权本次核验。"
            }
          />
        )}
      </div>
    </Card>
  );
}

export function IdentityReviews({ refresh, request }: { refresh: number; request: typeof call }) {
  const [queue, setQueue] = useState<Queue | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let active = true;
    setQueue(null);
    setError("");
    setNotice("");
    void request<Queue>("opsIdentityReviews").then(
      (data) => {
        if (active) setQueue(data);
      },
      (e) => {
        if (active) setError(e.message);
      },
    );
    return () => {
      active = false;
    };
  }, [refresh, request]);

  const review = useSave({
    client: request,
    scopeKey: `soulmate:identity-review:${refresh}`,
    save: ({ item, reason }: { item: Review; reason: string }, send) =>
      send<Queue>("opsReviewIdentity", {
        reviewId: item.reviewId,
        receiptId: item.receiptId,
        decision: item.outcome === "matched" ? "verified" : "failed",
        confirmed: true,
        reason,
      }),
    onSaved: (result, { item }) => {
      setQueue(result);
      setNotice(
        item.outcome === "matched"
          ? "样例复核通过，申请人可回到原操作确认。"
          : "样例未通过，申请人可重新申请核验。",
      );
    },
    onFailed: (failure) => setError(failure.message),
  });

  return (
    <div className="dc-stack">
      <div className="dc-panel">
        <div className="dc-row-between" style={{ marginBottom: 16 }}>
          <div className="dc-row">
            <Title heading={5} style={{ margin: 0 }}>
              实名复核队列
            </Title>
            {queue && (
              <>
                <Tag color={queue.isolated ? "blue" : "green"} type="light">
                  {queue.isolated ? "隔离样例" : "正式申请"}
                </Tag>
                <Tag color={queue.items.length ? "pink" : "grey"} type="light">
                  待核对 {queue.items.length}
                </Tag>
              </>
            )}
          </div>
        </div>

        {error && (
          <div style={{ marginBottom: 14 }}>
            <Banner type="danger" description={error} onClose={() => setError("")} />
          </div>
        )}
        {notice && (
          <div style={{ marginBottom: 14 }}>
            <Banner type="success" description={notice} onClose={() => setNotice("")} />
          </div>
        )}

        {!queue && !error && (
          <div style={{ padding: "40px 0", textAlign: "center" }}>
            <Spin tip="正在读取实名复核申请…" />
          </div>
        )}

        {queue?.items.length === 0 && (
          <Empty
            title="暂无待核对实名申请"
            description="用户发起人工实名复核并完成授权后，待核对记录将出现在此处。"
          />
        )}

        {!!queue?.items.length && (
          <div className="dc-card-grid">
            {queue.items.map((item) => (
              <ReviewItem
                key={item.reviewId}
                item={item}
                isolated={queue.isolated}
                busy={review.pending}
                submit={(reason) => {
                  setError("");
                  setNotice("");
                  review.run({ item, reason });
                }}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
