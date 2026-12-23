import { useLingui } from "@lingui/react/macro";
import { Button } from "@rakazo/ui-web";
import { RotateCw, ZoomIn, ZoomOut } from "lucide-react";
import { useState } from "react";
import { opsListingEvidenceLink } from "../client";
import type { ReviewPanelProps } from "./shared";

export function ListingReviews({
  active,
  home,
  pending,
  operate,
  onError,
}: ReviewPanelProps & { active: boolean; onError: (message: string) => void }) {
  const { t } = useLingui();
  const [listingRejectId, setListingRejectId] = useState<string>("");
  const [listingRejectReason, setListingRejectReason] = useState<string>("");
  const [evidenceUrls, setEvidenceUrls] = useState<
    Record<string, { url: string; mime?: string; name?: string }>
  >({});
  const [loadingId, setLoadingId] = useState<string>("");
  const [lightbox, setLightbox] = useState<{
    title: string;
    url: string;
    zoom: number;
    rotate: number;
  } | null>(null);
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

  return (
    <>
      <div className="ops-listing-grid">
        {!home?.listings.length ? (
          <p className="sm-muted">{t`当前没有待审核的房源。`}</p>
        ) : (
          home.listings.map((l) => {
            const loaded = evidenceUrls[l.id];
            return (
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

                <div className="ops-material-card">
                  <span className="ops-material-title">{t`产权核验材料`}</span>
                  {l.evidence?.kind === "asset" && l.evidence.uploaded ? (
                    <>
                      {loaded ? (
                        loaded.mime === "application/pdf" ? (
                          <a
                            className="ops-material-placeholder"
                            href={loaded.url}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {t`打开产权证 PDF 原件`}
                          </a>
                        ) : (
                          <button
                            type="button"
                            className="ops-material-preview-btn"
                            onClick={() =>
                              setLightbox({
                                title: `${l.title} · ${t`产权核验材料`}`,
                                url: loaded.url,
                                zoom: 1,
                                rotate: 0,
                              })
                            }
                          >
                            <img
                              className="ops-material-preview"
                              src={loaded.url}
                              alt={`${l.title} ${t`产权证原件`}`}
                            />
                          </button>
                        )
                      ) : (
                        <button
                          type="button"
                          className="ops-material-placeholder"
                          disabled={loadingId === l.id}
                          onClick={() => void loadEvidence(l.id)}
                        >
                          {loadingId === l.id ? t`获取签名中…` : t`点击查看产权证原件`}
                        </button>
                      )}
                      {l.evidence.name && <span className="sm-muted">{l.evidence.name}</span>}
                    </>
                  ) : l.evidence?.kind === "text" ? (
                    <span style={{ fontSize: 13 }}>
                      {t`不动产权证号`}：{l.evidence.reference}
                    </span>
                  ) : (
                    <span className="sm-muted">{t`未附带产权核验材料`}</span>
                  )}
                </div>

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
            );
          })
        )}
      </div>
      {lightbox && (
        <div
          className="ops-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={lightbox.title}
          onKeyDown={(e) => {
            if (e.key === "Escape") setLightbox(null);
          }}
        >
          <div className="ops-lightbox-bar">
            <span>{lightbox.title}</span>
            <button
              type="button"
              onClick={() =>
                setLightbox((prev) =>
                  prev ? { ...prev, zoom: Math.min(3, prev.zoom + 0.25) } : null,
                )
              }
            >
              <ZoomIn size={13} /> {t`放大`}
            </button>
            <button
              type="button"
              onClick={() =>
                setLightbox((prev) =>
                  prev ? { ...prev, zoom: Math.max(0.5, prev.zoom - 0.25) } : null,
                )
              }
            >
              <ZoomOut size={13} /> {t`缩小`}
            </button>
            <button
              type="button"
              onClick={() =>
                setLightbox((prev) => (prev ? { ...prev, rotate: (prev.rotate + 90) % 360 } : null))
              }
            >
              <RotateCw size={13} /> {t`旋转`}
            </button>
            <button type="button" onClick={() => setLightbox(null)}>
              {t`关闭`}
            </button>
          </div>
          <div className="ops-lightbox-stage">
            <img
              src={lightbox.url}
              alt={lightbox.title}
              style={{ transform: `scale(${lightbox.zoom}) rotate(${lightbox.rotate}deg)` }}
            />
          </div>
        </div>
      )}
    </>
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
