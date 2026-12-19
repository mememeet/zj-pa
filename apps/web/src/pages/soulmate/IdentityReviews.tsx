import type { OpsBrokerDetail } from "@rakazo/contracts/soulmate-client";
import { useEffect, useState } from "react";
import { useSave } from "../../lib/query/query";
import type { call } from "./client";
import "./identity.css";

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
    <section className="ops-section id-affected">
      <div className="id-heading">
        <h3>受影响客户</h3>
        <span>{people.size} 人</span>
      </div>
      <p>原授权已停止。客户可核对已有预约，或更换经纪人并重新授权。</p>
      <ul>
        {Array.from(people, ([id, events], i) => (
          <li key={id}>
            <strong>
              {events[0]?.clientNo
                ? `客户 ${String(events[0].clientNo).padStart(2, "0")}`
                : `关联方 ${String(i + 1).padStart(2, "0")}`}
            </strong>
            <div>
              {events.map((item) => (
                <div
                  className="id-event"
                  key={[item.sourceId, item.interruptedAt, item.source].join("-")}
                >
                  <span>{sources[item.source] ?? "经纪服务"}</span>
                  <time dateTime={item.interruptedAt}>{time(item.interruptedAt)} 中断</time>
                </div>
              ))}
            </div>
          </li>
        ))}
      </ul>
    </section>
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
  return (
    <article className="id-review">
      <div className="id-heading">
        <h3>
          {item.seat
            ? { buyer: "买方", seller: "卖方", broker: "经纪人", ops: "运营" }[item.seat]
            : ""}
          实名申请
        </h3>
        <time dateTime={item.requestedAt}>{time(item.requestedAt)} 提交</time>
      </div>
      <dl>
        <div>
          <dt>本人授权</dt>
          <dd>{item.authorizedAt ? `${time(item.authorizedAt)} 已授权` : "待本人授权"}</dd>
        </div>
        <div>
          <dt>核验回执</dt>
          <dd>{eligible ? (matched ? "样例身份一致" : "样例身份不一致") : "暂无有效回执"}</dd>
        </div>
        {eligible && item.checkedAt && item.validUntil && (
          <>
            <div>
              <dt>核验时间</dt>
              <dd>{time(item.checkedAt)}</dd>
            </div>
            <div>
              <dt>回执有效至</dt>
              <dd>{time(item.validUntil)}</dd>
            </div>
          </>
        )}
      </dl>
      {eligible ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy && confirmed && reason.trim().length >= 6) submit(reason.trim());
          }}
        >
          <label className="id-reason">
            复核依据
            <textarea
              value={reason}
              minLength={6}
              maxLength={240}
              required
              disabled={busy}
              rows={2}
              placeholder="说明核对结果，至少 6 字，请勿填写证件信息"
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <label className="id-confirm">
            <input
              type="checkbox"
              checked={confirmed}
              disabled={busy}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            已核对本人授权、回执主体与有效期
          </label>
          <div className="id-actions">
            <button
              className="id-primary"
              type="submit"
              disabled={busy || !confirmed || reason.trim().length < 6}
            >
              {matched ? "确认样例通过" : "确认样例未通过"}
            </button>
          </div>
        </form>
      ) : (
        <p className="id-note">
          {!isolated
            ? "正式核验通道暂不可用，保留待核对。"
            : item.authorizedAt
              ? "待核对，收到有效样例回执后可复核。"
              : "请等待申请人授权本次核验。"}
        </p>
      )}
    </article>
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
    <section className="id-queue">
      <div className="id-heading">
        <h2>实名复核</h2>
        {queue && (
          <span className="id-queue-summary">
            <span>{queue.isolated ? "隔离样例" : "正式申请"}</span>
            <span>待核对 {queue.items.length}</span>
          </span>
        )}
      </div>
      {error && (
        <p role="alert" className="ops-banner-error">
          {error}
        </p>
      )}
      {notice && (
        <p className="id-note" role="status">
          {notice}
        </p>
      )}
      {!queue && !error && <p role="status">正在读取申请…</p>}
      {queue?.items.length === 0 && !notice && <p>暂无待核对申请。</p>}
      {queue?.items.map((item) => (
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
    </section>
  );
}
