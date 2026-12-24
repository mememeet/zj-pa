// The model needs stable item keys and comparable facts, not media links or raw imports.
function referenceSummary({ list = [], pending = [], similar = [], total, unknown_excluded }) {
  const compact = (items) =>
    items.slice(0, 12).map((item) => ({
      key: item.key,
      fit: item.fit,
      title: item.title?.slice(0, 80),
      kind: item.kind,
      district: item.district,
      bedrooms: item.bedrooms,
      units: item.units || undefined,
      availability: item.availability || undefined,
      price_min_wan: item.availability ? undefined : item.price_min_wan,
      area_min_sqm: item.area_min_sqm,
      area_max_sqm: item.area_max_sqm,
      block: item.attributes?.subdistrict?.slice?.(0, 36),
      station: item.attributes?.station?.slice?.(0, 48),
    }));
  return {
    total,
    list: compact(list),
    pending: compact(pending),
    similar: compact(similar),
    unknown_excluded,
  };
}

module.exports = { referenceSummary };
