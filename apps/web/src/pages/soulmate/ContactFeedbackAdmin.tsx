import { Banner, Button, Card, Empty, Spin, Tag, Typography } from "@douyinfe/semi-ui-19";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import { call } from "./client";
import { useCloudAction } from "./use-cloud-action";

const { Text, Title } = Typography;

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
    <div className="dc-panel">
      {error && (
        <div style={{ marginBottom: 14 }}>
          <Banner type="danger" description={error} onClose={() => setError("")} />
        </div>
      )}

      {!items && !error && (
        <div style={{ padding: "40px 0", textAlign: "center" }}>
          <Spin tip={t`正在读取误判反馈…`} />
        </div>
      )}

      {items?.length === 0 && (
        <Empty
          title={t`暂无待核对的误判反馈`}
          description={t`用户对站外联系拦截发起误判反馈后，脱敏片段将出现在此处。`}
        />
      )}

      {items && items.length > 0 && (
        <div className="dc-stack">
          <Banner
            type="info"
            closeIcon={null}
            description={t`仅显示用户主动反馈的脱敏片段。核对结果会通知本人，原消息不会发送。`}
          />
          <div className="dc-card-grid">
            {items.map(({ blockId, channel, submittedAt, excerpt }) => (
              <Card
                key={blockId}
                title={
                  <div className="dc-row-between">
                    <Title heading={5} style={{ margin: 0 }}>
                      {labels[channel]}
                    </Title>
                    <Tag color="grey" type="light" size="small">
                      {new Date(submittedAt).toLocaleString("zh-CN", {
                        timeZone: "Asia/Shanghai",
                      })}
                    </Tag>
                  </div>
                }
                bodyStyle={{ padding: "14px 18px" }}
              >
                <div className="dc-stack" style={{ gap: 12 }}>
                  <Text>{excerpt}</Text>
                  <div className="dc-row">
                    <Button
                      theme="solid"
                      type="primary"
                      size="small"
                      loading={action.pending}
                      onClick={() => review(blockId, "false_positive")}
                    >
                      {t`记录为误判`}
                    </Button>
                    <Button
                      theme="outline"
                      size="small"
                      disabled={action.pending}
                      onClick={() => review(blockId, "keep_blocked")}
                    >
                      {t`维持拦截`}
                    </Button>
                  </div>
                </div>
              </Card>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
