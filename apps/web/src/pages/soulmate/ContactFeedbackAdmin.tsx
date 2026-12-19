import { useLingui } from "@lingui/react/macro";
import { Button } from "@rakazo/ui-web";
import { useEffect, useState } from "react";
import { call } from "./client";
import { useCloudAction } from "./use-cloud-action";

interface ContactHit {
  blockId: string;
  channel: "directConnect" | "brokerMatch" | "message" | "brokerMessage" | "humanAnswer";
  excerpt: string;
  submittedAt: string;
}

export function ContactFeedbackAdmin({ refresh }: { refresh: number }) {
  const { t } = useLingui();
  const [items, setItems] = useState<ContactHit[] | null>(null);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const action = useCloudAction("contact-feedback", setError);
  const labels = {
    directConnect: t`买卖直聊`,
    brokerMatch: t`三方群聊`,
    message: t`共同会话`,
    brokerMessage: t`经纪人私聊`,
    humanAnswer: t`房屋答复`,
  };
  useEffect(() => {
    let live = true;
    setItems(null);
    setError("");
    void call<{ items: ContactHit[] }>("contactFeedback", { action: "pending" }).then(
      (result) => {
        if (live) setItems(result.items);
      },
      (err) => {
        if (live) setError(err.message);
      },
    );
    return () => {
      live = false;
    };
  }, [refresh, revision]);
  const review = (blockId: string, decision: "false_positive" | "keep_blocked") =>
    void action.run(async (client) => {
      await client.call("contactFeedback", { action: "review", blockId, decision });
      setRevision((n) => n + 1);
    });

  return (
    <div className="ops-section">
      {error && (
        <p className="sm-inline-error" role="alert">
          {error}
        </p>
      )}
      {!items && !error && <p role="status">{t`正在读取反馈…`}</p>}
      {items?.length === 0 && (
        <div className="ops-empty-panel" role="status">{t`暂无待核对的误判反馈。`}</div>
      )}
      {items && items.length > 0 && (
        <>
          <p className="sm-muted">{t`仅显示用户主动反馈的脱敏片段。核对结果会通知本人，原消息不会发送。`}</p>
          <div className="ops-listing-grid">
            {items.map(({ blockId, channel, submittedAt, excerpt }) => (
              <article key={blockId} className="ops-card">
                <div className="ops-section-head">
                  <h3>{labels[channel]}</h3>
                  <time className="sm-muted" dateTime={submittedAt}>
                    {new Date(submittedAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}
                  </time>
                </div>
                <p>{excerpt}</p>
                <div className="ops-card-actions">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={action.pending}
                    onClick={() => review(blockId, "false_positive")}
                  >{t`记录为误判`}</Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={action.pending}
                    onClick={() => review(blockId, "keep_blocked")}
                  >{t`维持拦截`}</Button>
                </div>
              </article>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
