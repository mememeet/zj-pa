import { useLingui } from "@lingui/react/macro";
import type {
  CanonicalPropertyRecord,
  PropertyVerificationGap,
  SellerDetailKey,
  VisibilityLevel,
} from "@rakazo/contracts/soulmate-property";
import { formatPropertySections } from "@rakazo/contracts/soulmate-property";

export const WEB_SELLER_DETAIL_FIELDS: Array<{ key: SellerDetailKey; label: string }> = [
  { key: "orientation", label: "朝向与通透（如南北通透、三开间朝南）" },
  { key: "floor", label: "楼层与总高（如中楼层、共16层）" },
  { key: "elevator", label: "电梯与梯户比（如两梯两户）" },
  { key: "kitchen", label: "厨房（如U型明厨、通天然气）" },
  { key: "bathroom", label: "卫生间（如明卫、干湿分离）" },
  { key: "balcony", label: "阳台（如双阳台、已封窗、有上下水）" },
  { key: "decoration", label: "装修状况（如2022年精装）" },
  { key: "sunlight", label: "采光与窗外遮挡" },
  { key: "noise", label: "早晚噪声情况" },
  { key: "leakage", label: "渗漏与维修史（如无漏水记录）" },
  { key: "communityEnv", label: "小区环境与人车分流" },
  { key: "parking", label: "车位与充电桩（已装/预留）" },
  { key: "propertyFee", label: "物业公司与物业费" },
  { key: "ownership", label: "产权性质与满二/满五唯一" },
  { key: "hukouSchool", label: "户口与学区名额情况" },
  { key: "showingTime", label: "可预约看房时段" },
];

interface Props {
  record: CanonicalPropertyRecord;
  visibility: VisibilityLevel;
  gaps?: PropertyVerificationGap[];
}

export function PropertyProfileSections({ record, visibility, gaps }: Props) {
  const { t } = useLingui();
  const sections = formatPropertySections(record, visibility);
  if (!sections.length && !gaps?.length) return null;

  return (
    <>
      {sections.map((section) => (
        <section className="sm-detail-section" key={section.key}>
          <h2>{section.title}</h2>
          <div className="sm-saved-facts">
            {section.rows.map((item) => (
              <p key={`${section.key}-${item.label}`}>
                <small>{item.label}</small>
                <strong>{item.value}</strong>
                {item.source && <small className="sm-muted">{item.source}</small>}
              </p>
            ))}
          </div>
        </section>
      ))}
      {gaps && gaps.length > 0 && (
        <section className="sm-detail-section">
          <h2>{t`待向卖家核实`}</h2>
          <div className="sm-saved-facts">
            {gaps.slice(0, 4).map((gap) => (
              <p key={gap.fieldPath}>
                <small>{gap.label}</small>
                <span>{gap.suggestedQuestion}</span>
              </p>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
