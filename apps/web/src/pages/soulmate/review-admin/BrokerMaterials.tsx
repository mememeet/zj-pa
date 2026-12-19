import { useLingui } from "@lingui/react/macro";
import type { BrokerMaterialSlot, OpsBrokerDetail } from "@rakazo/contracts/soulmate-client";
import { Button } from "@rakazo/ui-web";
import { RotateCw, ZoomIn, ZoomOut } from "lucide-react";
import { useState } from "react";
import { opsBrokerMaterialLink } from "../client";

const MATERIAL_LABELS: Record<BrokerMaterialSlot, string> = {
  id_card_front: "身份证人像面",
  id_card_back: "身份证国徽面",
  face_snapshot: "实人核身照",
  qualification_cert: "行业资格证",
  business_license: "机构营业执照",
  agency_filing: "机构备案证明",
  employment_proof: "机构接单授权书",
};

export function BrokerMaterials({
  broker,
  onError,
}: {
  broker: OpsBrokerDetail["broker"];
  onError: (message: string) => void;
}) {
  const { t } = useLingui();
  const [materialUrls, setMaterialUrls] = useState<Record<string, { url: string; mime?: string }>>(
    {},
  );
  const [loadingSlot, setLoadingSlot] = useState<string>("");
  const [lightbox, setLightbox] = useState<{
    title: string;
    url: string;
    zoom: number;
    rotate: number;
  } | null>(null);
  const materialEntries = Object.entries(broker.materials || {}).filter(
    ([, ref]) => !!ref?.file_id,
  ) as [BrokerMaterialSlot, NonNullable<(typeof broker)["materials"]>[BrokerMaterialSlot]][];
  const loadMaterial = async (brokerId: string, slot: BrokerMaterialSlot) => {
    setLoadingSlot(slot);
    try {
      const signed = await opsBrokerMaterialLink(brokerId, slot);
      setMaterialUrls((prev) => ({ ...prev, [slot]: signed }));
    } catch (e) {
      onError(e instanceof Error ? e.message : "证照加载失败。");
    } finally {
      setLoadingSlot("");
    }
  };

  return (
    <>
      <div className="ops-section">
        <div className="ops-section-head">
          <h3>
            {t`证照原件核验`} ({materialEntries.length})
          </h3>
          {materialEntries.length > 0 && (
            <Button
              variant="outline"
              size="sm"
              disabled={!!loadingSlot}
              onClick={async () => {
                if (!broker.account_id) return;
                for (const [slot] of materialEntries) {
                  if (!materialUrls[slot]) {
                    await loadMaterial(broker.account_id, slot);
                  }
                }
              }}
            >
              {t`全部加载原件预览`}
            </Button>
          )}
        </div>

        {!materialEntries.length ? (
          <p className="sm-muted">{t`该申请未附带私有证照文件。`}</p>
        ) : (
          <div className="ops-materials-grid">
            {materialEntries.map(([slot, ref]) => {
              const loaded = materialUrls[slot];
              return (
                <div key={slot} className="ops-material-card">
                  <span className="ops-material-title">{MATERIAL_LABELS[slot] || slot}</span>
                  {loaded ? (
                    loaded.mime === "application/pdf" ? (
                      <a
                        className="ops-material-placeholder"
                        href={loaded.url}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {t`打开 PDF 原件`}
                      </a>
                    ) : (
                      <button
                        type="button"
                        className="ops-material-preview-btn"
                        onClick={() =>
                          setLightbox({
                            title: MATERIAL_LABELS[slot] || slot,
                            url: loaded.url,
                            zoom: 1,
                            rotate: 0,
                          })
                        }
                      >
                        <img
                          className="ops-material-preview"
                          src={loaded.url}
                          alt={MATERIAL_LABELS[slot] || slot}
                        />
                      </button>
                    )
                  ) : (
                    <button
                      type="button"
                      className="ops-material-placeholder"
                      disabled={loadingSlot === slot}
                      onClick={() =>
                        broker.account_id && void loadMaterial(broker.account_id, slot)
                      }
                    >
                      {loadingSlot === slot ? t`获取签名中…` : t`点击查看原件`}
                    </button>
                  )}
                  <span className="sm-muted">{ref?.name || slot}</span>
                </div>
              );
            })}
          </div>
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
