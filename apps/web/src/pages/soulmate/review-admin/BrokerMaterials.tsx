import { IconEyeOpened, IconFile, IconImage } from "@douyinfe/semi-icons";
import { Button, Empty, ImagePreview, Spin, Typography } from "@douyinfe/semi-ui-19";
import { useLingui } from "@lingui/react/macro";
import type { BrokerMaterialSlot, OpsBrokerDetail } from "@rakazo/contracts/soulmate-client";
import { useEffect, useState } from "react";
import { opsBrokerMaterialLink } from "../client";

const { Text, Title } = Typography;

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
  const [previewVisible, setPreviewVisible] = useState(false);
  const [previewIndex, setPreviewIndex] = useState(0);

  useEffect(() => {
    setMaterialUrls({});
    setPreviewVisible(false);
    setPreviewIndex(0);
  }, [broker.account_id]);

  const materialEntries = Object.entries(broker.materials || {}).filter(
    ([, ref]) => !!ref?.file_id,
  ) as [BrokerMaterialSlot, NonNullable<(typeof broker)["materials"]>[BrokerMaterialSlot]][];

  const loadedImages = materialEntries
    .map(([slot]) => {
      const loaded = materialUrls[slot];
      if (!loaded || loaded.mime === "application/pdf") return null;
      return { slot, url: loaded.url };
    })
    .filter((item): item is { slot: BrokerMaterialSlot; url: string } => item !== null);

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
    <div className="dc-stack" style={{ gap: 12 }}>
      <div className="dc-row-between">
        <Title heading={6} style={{ margin: 0 }}>
          {t`证照原件核验`}（{materialEntries.length}）
        </Title>
        {materialEntries.length > 0 && (
          <Button
            size="small"
            theme="light"
            icon={<IconEyeOpened />}
            loading={!!loadingSlot}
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
        <Empty description={t`该申请未附带私有证照文件。`} style={{ padding: "16px 0" }} />
      ) : (
        <>
          <div className="dc-materials-grid">
            {materialEntries.map(([slot, ref]) => {
              const loaded = materialUrls[slot];
              const title = MATERIAL_LABELS[slot] || slot;
              return (
                <div key={slot} className="dc-material-box">
                  <Text strong size="small">
                    {title}
                  </Text>
                  {loaded ? (
                    loaded.mime === "application/pdf" ? (
                      <a
                        className="dc-material-placeholder"
                        href={loaded.url}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <IconFile size="large" />
                        <span>{t`打开 PDF 原件`}</span>
                      </a>
                    ) : (
                      <button
                        type="button"
                        className="dc-material-thumb-btn"
                        aria-label={`${t`放大查看`} ${title}`}
                        onClick={() => {
                          const idx = loadedImages.findIndex((img) => img.slot === slot);
                          setPreviewIndex(Math.max(idx, 0));
                          setPreviewVisible(true);
                        }}
                      >
                        <img src={loaded.url} alt={title} />
                      </button>
                    )
                  ) : (
                    <button
                      type="button"
                      className="dc-material-placeholder"
                      disabled={loadingSlot === slot}
                      onClick={() =>
                        broker.account_id && void loadMaterial(broker.account_id, slot)
                      }
                    >
                      {loadingSlot === slot ? (
                        <>
                          <Spin size="small" />
                          <span>{t`获取签名中…`}</span>
                        </>
                      ) : (
                        <>
                          <IconImage size="large" />
                          <span>{t`点击查看原件`}</span>
                        </>
                      )}
                    </button>
                  )}
                  <Text type="tertiary" size="small" ellipsis={{ showTooltip: true }}>
                    {ref?.name || slot}
                  </Text>
                </div>
              );
            })}
          </div>
          {loadedImages.length > 0 && (
            <ImagePreview
              src={loadedImages.map((img) => img.url)}
              visible={previewVisible}
              currentIndex={previewIndex}
              onVisibleChange={setPreviewVisible}
              onChange={setPreviewIndex}
            />
          )}
        </>
      )}
    </div>
  );
}
