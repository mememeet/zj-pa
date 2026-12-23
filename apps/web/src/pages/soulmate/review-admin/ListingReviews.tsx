import { IconFile, IconImage } from "@douyinfe/semi-icons";
import {
  Button,
  Card,
  Empty,
  ImagePreview,
  Modal,
  Spin,
  Tag,
  TextArea,
  Typography,
} from "@douyinfe/semi-ui-19";
import { useLingui } from "@lingui/react/macro";
import type { Listing } from "@rakazo/contracts/soulmate-client";
import { useState } from "react";
import { opsListingEvidenceLink } from "../client";
import type { ReviewPanelProps } from "./shared";

const { Text, Title } = Typography;

export function ListingReviews({
  active,
  home,
  pending,
  operate,
  onError,
}: ReviewPanelProps & { active: boolean; onError: (message: string) => void }) {
  const { t } = useLingui();
  const [rejectTarget, setRejectTarget] = useState<Listing | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [evidenceUrls, setEvidenceUrls] = useState<
    Record<string, { url: string; mime?: string; name?: string }>
  >({});
  const [loadingId, setLoadingId] = useState<string>("");
  const [previewUrl, setPreviewUrl] = useState<string>("");

  if (!active) return null;

  const loadEvidence = async (listingId: string) => {
    setLoadingId(listingId);
    try {
      const signed = await opsListingEvidenceLink(listingId);
      setEvidenceUrls((prev) => ({ ...prev, [listingId]: signed }));
    } catch (e) {
      onError(e instanceof Error ? e.message : "产权核验材料加载失败。");
    } finally {
      setLoadingId("");
    }
  };

  if (!home?.listings.length) {
    return (
      <div className="dc-panel">
        <Empty
          title={t`当前没有待审核的房源`}
          description={t`卖家提交上架申请后，房源信息与加密产权核验材料将自动进入此队列。`}
        />
      </div>
    );
  }

  return (
    <>
      <div className="dc-card-grid">
        {home.listings.map((l) => {
          const loaded = evidenceUrls[l.id];
          return (
            <Card
              key={l.id}
              title={
                <div className="dc-row-between">
                  <Title heading={5} style={{ margin: 0 }}>
                    {l.title}
                  </Title>
                  <Tag color="pink" type="light">
                    {l.price_wan} 万
                  </Tag>
                </div>
              }
              bodyStyle={{ padding: "16px 20px" }}
            >
              <div className="dc-stack" style={{ gap: 12 }}>
                <div className="dc-row" style={{ gap: 6 }}>
                  <Tag color="grey" type="light" size="small">
                    {l.city}
                  </Tag>
                  <Tag color="grey" type="light" size="small">
                    {l.area}
                  </Tag>
                  <Tag color="grey" type="light" size="small">
                    {l.rooms}
                  </Tag>
                  <Tag color="blue" type="light" size="small">
                    {t`版本`} {l.revision}
                  </Tag>
                </div>

                {l.facts && <Text size="small">{l.facts}</Text>}

                <div className="dc-material-box">
                  <Text strong size="small">{t`产权核验材料`}</Text>
                  {l.evidence?.kind === "asset" && l.evidence.uploaded ? (
                    <>
                      {loaded ? (
                        loaded.mime === "application/pdf" ? (
                          <a
                            className="dc-material-placeholder"
                            href={loaded.url}
                            target="_blank"
                            rel="noreferrer"
                          >
                            <IconFile size="large" />
                            <span>{t`打开产权证 PDF 原件`}</span>
                          </a>
                        ) : (
                          <button
                            type="button"
                            className="dc-material-thumb-btn"
                            aria-label={`${t`放大查看`} ${l.title} ${t`产权证原件`}`}
                            onClick={() => setPreviewUrl(loaded.url)}
                          >
                            <img src={loaded.url} alt={`${l.title} ${t`产权证原件`}`} />
                          </button>
                        )
                      ) : (
                        <button
                          type="button"
                          className="dc-material-placeholder"
                          disabled={loadingId === l.id}
                          onClick={() => void loadEvidence(l.id)}
                        >
                          {loadingId === l.id ? (
                            <>
                              <Spin size="small" />
                              <span>{t`获取签名中…`}</span>
                            </>
                          ) : (
                            <>
                              <IconImage size="large" />
                              <span>{t`点击查看产权证原件`}</span>
                            </>
                          )}
                        </button>
                      )}
                      {l.evidence.name && (
                        <Text type="tertiary" size="small" ellipsis={{ showTooltip: true }}>
                          {l.evidence.name}
                        </Text>
                      )}
                    </>
                  ) : l.evidence?.kind === "text" ? (
                    <Text size="small">
                      {t`不动产权证号`}：{l.evidence.reference}
                    </Text>
                  ) : (
                    <Text type="tertiary" size="small">{t`未附带产权核验材料`}</Text>
                  )}
                </div>

                <div className="dc-row">
                  <Button
                    theme="solid"
                    type="primary"
                    loading={pending}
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
                    theme="light"
                    type="danger"
                    disabled={pending}
                    onClick={() => {
                      setRejectTarget(l);
                      setRejectReason("");
                    }}
                  >
                    {t`退回房源`}
                  </Button>
                </div>
              </div>
            </Card>
          );
        })}
      </div>

      <Modal
        title={rejectTarget ? `${t`退回房源`} · ${rejectTarget.title}` : t`退回房源`}
        visible={!!rejectTarget}
        okText={t`确认退回`}
        cancelText={t`取消`}
        okButtonProps={{ type: "danger", theme: "solid", disabled: !rejectReason.trim() }}
        confirmLoading={pending}
        onCancel={() => {
          setRejectTarget(null);
          setRejectReason("");
        }}
        onOk={() => {
          if (!rejectTarget || !rejectReason.trim()) return;
          operate(
            "reviewListing",
            {
              id: rejectTarget.id,
              revision: rejectTarget.revision,
              approve: false,
              reason: rejectReason.trim(),
            },
            () => {
              setRejectTarget(null);
              setRejectReason("");
            },
          );
        }}
      >
        <TextArea
          rows={4}
          value={rejectReason}
          onChange={(v) => setRejectReason(v)}
          placeholder={t`填写房源退回原因（必填，卖家端可见）`}
        />
      </Modal>
      <ImagePreview
        src={previewUrl || undefined}
        visible={!!previewUrl}
        onVisibleChange={(visible) => {
          if (!visible) setPreviewUrl("");
        }}
      />
    </>
  );
}

export function IsolatedCases({ home, pending, operate }: ReviewPanelProps) {
  const { t } = useLingui();
  if (!home?.cases.length) {
    return (
      <div className="dc-panel">
        <Empty
          title={t`当前没有进行中的联调交易事项`}
          description={t`在隔离联调组中产生买卖直连或经纪撮合会话后，可在此登记测试收据与交易凭据。`}
        />
      </div>
    );
  }
  return (
    <div className="dc-card-grid">
      {home.cases.map((c) => (
        <Card
          key={c.id}
          title={
            <div className="dc-row-between">
              <Title heading={5} style={{ margin: 0 }}>
                {c.title}
              </Title>
              <Tag color={c.status === "completed" ? "green" : "blue"} type="light">
                {c.status}
              </Tag>
            </div>
          }
          bodyStyle={{ padding: "16px 20px" }}
        >
          <div className="dc-stack" style={{ gap: 12 }}>
            <div className="dc-row" style={{ gap: 8 }}>
              <Tag color="grey" type="light" size="small">
                {t`版本`} {c.revision}
              </Tag>
              <Tag color="grey" type="light" size="small">
                {t`已登记凭据`} {c.evidence.length}/4
              </Tag>
            </div>
            <div className="dc-row">
              {(["buyer", "seller"] as const).map((side) => (
                <Button
                  key={side}
                  theme="light"
                  size="small"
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
            <div className="dc-row">
              {(["contract", "registration", "funds", "handover"] as const).map((kind, i) => (
                <Button
                  key={kind}
                  theme="outline"
                  size="small"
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
          </div>
        </Card>
      ))}
    </div>
  );
}
