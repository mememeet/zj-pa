import type { CatalogItem, Listing, SellerHome } from "./client.js";
import {
  deepMergeRecord,
  getAtPath,
  hasFilledValue,
  isPlainObject,
  isValidPropertyPath,
  PRIVATE_FIELD_PATHS,
  PROPERTY_FIELD_BY_PATH,
  PROPERTY_FIELD_REGISTRY,
  projectPropertyByVisibility,
  setAtPath,
} from "./property-registry.js";
import type {
  BuyerDemandProfile,
  CanonicalPropertyRecord,
  FieldStatus,
  Orientation,
  PropertyCompleteness,
  PropertyVerificationGap,
  ProvenanceMeta,
  RequiredTier,
  VerifiedQaEntry,
} from "./property-types.js";

function parseFirstNumber(text?: string): number | undefined {
  if (!text) return undefined;
  const m = text.match(/([0-9]+(?:\.[0-9]+)?)/);
  return m ? Number(m[1]) : undefined;
}

function parseRoomsCount(rooms?: string): {
  bedrooms?: number;
  livingRooms?: number;
  bathrooms?: number;
} {
  if (!rooms) return {};
  const toNum = (ch?: string) => {
    if (!ch) return undefined;
    if (/^\d+$/.test(ch)) return Number(ch);
    const idx = "零一二三四五六七八九".indexOf(ch.replace("两", "二"));
    return idx >= 0 ? idx : undefined;
  };
  const b = rooms.match(/([一二两三四五六七八九1-9])[室房居]/);
  const l = rooms.match(/([零一二两三四0-4])厅/);
  const w = rooms.match(/([一二两三四1-4])卫/);
  return {
    bedrooms: toNum(b?.[1]),
    livingRooms: toNum(l?.[1]),
    bathrooms: toNum(w?.[1]),
  };
}

function parseOrientationText(text?: string): Orientation | undefined {
  if (!text) return undefined;
  if (/南北通透|南北/.test(text)) return "south_north";
  if (/东南/.test(text)) return "southeast";
  if (/西南/.test(text)) return "southwest";
  if (/东北/.test(text)) return "northeast";
  if (/西北/.test(text)) return "northwest";
  if (/东西/.test(text)) return "east_west";
  if (/朝南|南向|^南$/.test(text)) return "south";
  if (/朝北|北向|^北$/.test(text)) return "north";
  if (/朝东|东向|^东$/.test(text)) return "east";
  if (/朝西|西向|^西$/.test(text)) return "west";
  return undefined;
}

/**
 * 兼容桥接：将现有 SellerHome（journey_draft）转为五层标准房屋对象。
 */
export function canonicalFromSellerHome(home: SellerHome): CanonicalPropertyRecord {
  const b = home.body || {};
  const roomsParsed = parseRoomsCount(b.rooms);
  const grossAreaSqm = parseFirstNumber(b.size);
  const orientation = parseOrientationText(b.features || b.facts);
  const southNorth = /南北通透/.test(`${b.features || ""} ${b.facts || ""}`) ? true : undefined;
  const hasElevator = /有电梯/.test(`${b.features || ""} ${b.facts || ""}`) ? true : undefined;
  const asking = b.askingWan ?? (b.intake ? undefined : b.price);

  const base: CanonicalPropertyRecord = {
    schemaVersion: "1.0.0",
    community: {
      basic: {
        ...(b.city ? { city: b.city } : {}),
        ...(b.area ? { district: b.area } : {}),
        ...(b.block ? { subdistrict: b.block } : {}),
        ...(b.community ? { name: b.community } : {}),
      },
    },
    building: {
      ...(hasElevator !== undefined ? { hasElevator } : {}),
    },
    floorplan: {
      ...(roomsParsed.bedrooms !== undefined ? { bedrooms: roomsParsed.bedrooms } : {}),
      ...(roomsParsed.livingRooms !== undefined ? { livingRooms: roomsParsed.livingRooms } : {}),
      ...(roomsParsed.bathrooms !== undefined ? { bathrooms: roomsParsed.bathrooms } : {}),
      ...(b.rooms ? { roomsLabel: b.rooms } : {}),
      overallTraits: {
        ...(orientation ? { primaryOrientation: orientation } : {}),
        ...(southNorth !== undefined ? { southNorthThrough: southNorth } : {}),
      },
    },
    unit: {
      unitId: home.id,
      listingKind: "resale_seller_unit",
      ...(b.title ? { title: b.title } : {}),
      ...(grossAreaSqm ? { measuredArea: { grossAreaSqm } } : {}),
      livingConditionAndRisks: {
        ...(b.features
          ? {
              unitHighlights: b.features
                .split(/[、，,]/)
                .map((s: string) => s.trim())
                .filter(Boolean),
            }
          : {}),
      },
    },
    transaction: {
      pricing: {
        ...(asking !== undefined ? { askingPriceWan: asking } : {}),
        ...(b.netWan !== undefined ? { sellerNetTargetWan: b.netWan } : {}),
        ...(b.unclassifiedWan !== undefined && b.unclassifiedWan !== null
          ? { unclassifiedPriceWan: b.unclassifiedWan }
          : {}),
      },
      ownershipAndLegal: {
        ...(b.evidence_ref ? { evidenceRef: b.evidence_ref } : {}),
      },
      transactionTermsAndShowing: {
        ...(b.plan ? { sellingPlanTimeline: b.plan } : {}),
      },
    },
    fieldMeta: {},
  };

  const extraProfile = isPlainObject(b.profile)
    ? (b.profile as Record<string, unknown>)
    : undefined;
  const merged = extraProfile
    ? (deepMergeRecord(
        base as unknown as Record<string, unknown>,
        extraProfile,
      ) as unknown as CanonicalPropertyRecord)
    : base;
  if (isPlainObject(b.fieldMeta)) {
    merged.fieldMeta = {
      ...merged.fieldMeta,
      ...(b.fieldMeta as Record<string, ProvenanceMeta>),
    };
  }
  return merged;
}

/**
 * 兼容桥接：将现有已挂牌 anjia.listing 转为五层标准房屋对象。
 */
export function canonicalFromListing(listing: Listing): CanonicalPropertyRecord {
  const roomsParsed = parseRoomsCount(listing.rooms);
  const grossAreaSqm = parseFirstNumber(listing.facts);
  const orientation = parseOrientationText(listing.facts);
  const hasElevator = /有电梯/.test(listing.facts || "") ? true : undefined;

  const base: CanonicalPropertyRecord = {
    schemaVersion: "1.0.0",
    community: {
      basic: {
        city: listing.city,
        district: listing.area,
      },
    },
    building: {
      ...(hasElevator !== undefined ? { hasElevator } : {}),
    },
    floorplan: {
      ...(roomsParsed.bedrooms !== undefined ? { bedrooms: roomsParsed.bedrooms } : {}),
      ...(roomsParsed.livingRooms !== undefined ? { livingRooms: roomsParsed.livingRooms } : {}),
      ...(roomsParsed.bathrooms !== undefined ? { bathrooms: roomsParsed.bathrooms } : {}),
      roomsLabel: listing.rooms,
      overallTraits: {
        ...(orientation ? { primaryOrientation: orientation } : {}),
        ...(/南北通透/.test(listing.facts || "") ? { southNorthThrough: true } : {}),
      },
    },
    unit: {
      unitId: listing.id,
      listingKind: "resale_seller_unit",
      title: listing.title,
      ...(grossAreaSqm ? { measuredArea: { grossAreaSqm } } : {}),
    },
    transaction: {
      pricing: {
        askingPriceWan: Number(listing.price_wan),
      },
    },
    fieldMeta: {},
  };

  const merged = isPlainObject(listing.profile)
    ? (deepMergeRecord(
        base as unknown as Record<string, unknown>,
        listing.profile as Record<string, unknown>,
      ) as unknown as CanonicalPropertyRecord)
    : base;
  if (isPlainObject(listing.field_meta)) {
    merged.fieldMeta = {
      ...merged.fieldMeta,
      ...(listing.field_meta as Record<string, ProvenanceMeta>),
    };
  }
  return merged;
}

/**
 * 兼容桥接：将 anjia_catalog.item + project_guide 映射为标准房屋参考对象（标明 catalog_imported）。
 */
export function canonicalFromCatalogItem(item: CatalogItem): CanonicalPropertyRecord {
  const attrs = item.attributes || {};
  const gFacts = item.guide?.facts || {};
  const fieldMeta: Record<string, ProvenanceMeta> = {};
  const markImported = (path: string, note?: string) => {
    fieldMeta[path] = {
      status: "known",
      verification: "catalog_imported",
      visibility: "public",
      ...(item.guide?.citation ? { sourceRef: item.guide.citation } : {}),
      ...(item.source_as_of ? { asOf: String(item.source_as_of).slice(0, 10) } : {}),
      ...(note ? { note } : {}),
    };
  };

  const propertyFee = parseFirstNumber(gFacts["物业费"] || String(attrs["物业费"] || ""));
  const plotRatio = parseFirstNumber(gFacts["容积率"] || String(attrs["容积率"] || ""));
  const greeningRate = parseFirstNumber(gFacts["绿化"] || String(attrs["绿化率"] || ""));
  const efficiency = parseFirstNumber(gFacts["得房率"]);
  const floorHeight = parseFirstNumber(gFacts["层高"]);
  const orientation = parseOrientationText(
    typeof attrs.orientation === "string" ? attrs.orientation : undefined,
  );

  const record: CanonicalPropertyRecord = {
    schemaVersion: "1.0.0",
    community: {
      communityKey: item.key,
      basic: {
        ...(item.guide?.name || item.name || item.title
          ? { name: item.guide?.name || item.name || item.title }
          : {}),
        ...(item.city ? { city: item.city } : {}),
        ...(item.district ? { district: item.district } : {}),
        ...(item.block || attrs.subdistrict
          ? { subdistrict: item.block || attrs.subdistrict }
          : {}),
        ...(gFacts["地址"] ? { address: gFacts["地址"] } : {}),
        ...(plotRatio !== undefined ? { plotRatio } : {}),
        ...(greeningRate !== undefined ? { greeningRatePct: greeningRate } : {}),
        ...(gFacts["交付"] ? { deliveryDateExpected: gFacts["交付"] } : {}),
        ...(gFacts["开发商"] ? { parties: { developer: gFacts["开发商"] } } : {}),
      },
      environmentAndSite: {
        ...(gFacts["人车分流"]
          ? {
              pedestrianVehicleSeparation: /否|不/.test(gFacts["人车分流"])
                ? "none"
                : /部分|应急|搬家/.test(gFacts["人车分流"])
                  ? "partial_ground_emergency_only"
                  : "full",
            }
          : {}),
      },
      parkingAndGarage: {
        ...(gFacts["充电"] || gFacts["车位"]
          ? { evChargingPrewiredRatio: gFacts["充电"] || gFacts["车位"] }
          : {}),
      },
      propertyManagementAndSecurity: {
        ...(gFacts["物业公司"] || typeof attrs["物业公司"] === "string"
          ? { managementCompany: gFacts["物业公司"] || String(attrs["物业公司"]) }
          : {}),
        ...(propertyFee !== undefined ? { propertyFeeYuanPerSqmMonth: propertyFee } : {}),
      },
      surroundingsAndLocation: {
        ...(gFacts["交通"] || item.station || attrs.station
          ? {
              transitMetro: [
                {
                  name: gFacts["交通"] || item.station || String(attrs.station),
                  status: "unknown",
                },
              ],
            }
          : {}),
        ...(gFacts["学区"] ? { schoolDistrictDisclaimer: gFacts["学区"] } : {}),
      },
    },
    building: {
      ...(gFacts["电梯"] ? { elevatorToHouseholdRatio: gFacts["电梯"], hasElevator: true } : {}),
      ...(floorHeight !== undefined
        ? { structuralAndAcoustic: { standardFloorHeightMeters: floorHeight } }
        : {}),
    },
    floorplan: {
      ...(item.bedrooms !== undefined ? { bedrooms: item.bedrooms } : {}),
      ...(item.area_min_sqm || item.area_max_sqm
        ? {
            areaRangeSqm: {
              min: item.area_min_sqm,
              max: item.area_max_sqm ?? item.area_min_sqm,
              unit: "㎡",
            },
          }
        : {}),
      ...(efficiency !== undefined ? { efficiencyRatePct: efficiency } : {}),
      overallTraits: {
        ...(orientation ? { primaryOrientation: orientation } : {}),
      },
      rooms: {
        ...(gFacts["厨房"] ? { kitchen: { workflowZoneNote: gFacts["厨房"] } } : {}),
      },
    },
    unit: {
      unitId: item.key,
      listingKind: item.kind === "new_home_product" ? "new_home_project_ref" : "resale_seller_unit",
      title: item.title || item.name,
      ...(item.area_min_sqm ? { measuredArea: { grossAreaSqm: item.area_min_sqm } } : {}),
      decorationAndSystems: {
        ...(gFacts["装修"] || typeof attrs.decoration === "string"
          ? {
              decorationLevel: /毛坯/.test(gFacts["装修"] || String(attrs.decoration))
                ? "rough"
                : /精装|装修/.test(gFacts["装修"] || String(attrs.decoration))
                  ? "refined"
                  : "unknown",
            }
          : {}),
      },
    },
    transaction: {
      pricing: {
        ...(item.price_min_wan ? { askingPriceWan: item.price_min_wan } : {}),
      },
    },
    fieldMeta,
  };

  for (const entry of PROPERTY_FIELD_REGISTRY) {
    if (hasFilledValue(getAtPath(record, entry.path))) markImported(entry.path);
  }
  if (item.availability || gFacts["供应"]) {
    fieldMeta["transaction.pricing.askingPriceWan"] = {
      status: "conflicting",
      verification: "catalog_imported",
      conflictNote: item.availability || gFacts["供应"],
    };
  }
  return record;
}

/**
 * 兼容桥接：将买家现有 demand.fields 升级为对称 BuyerDemandProfile。
 */
export function buyerDemandFromFields(fields: Record<string, unknown> = {}): BuyerDemandProfile {
  const text = (k: string) => (typeof fields[k] === "string" ? fields[k].trim() : "");
  const city = text("city") || "上海";
  const area = text("area");
  const budgetText = text("budget");
  const sizeText = text("size");
  const roomsText = text("rooms");
  const commuteText = text("commute");
  const kitchenPrefText = text("kitchenPref");
  const orientationPrefText = text("orientationPref");
  const communityPrefText = text("communityPref");
  const dealBreakersText =
    typeof fields.dealBreakers === "string" ? fields.dealBreakers.trim() : "";
  const prefText = [
    text("preferences"),
    kitchenPrefText,
    orientationPrefText,
    communityPrefText,
    dealBreakersText,
  ]
    .filter(Boolean)
    .join("；");

  const budgetVal = parseFirstNumber(budgetText);
  const sizeVal = parseFirstNumber(sizeText);
  const roomsParsed = parseRoomsCount(roomsText);

  const base: BuyerDemandProfile = {
    hardConstraints: {
      city,
      ...(area && area !== "不限"
        ? { districtsOrBlocks: area.split(/[、，,/\s]+/).filter(Boolean) }
        : {}),
      ...(budgetVal !== undefined
        ? {
            budgetWan: /以上|起步|至少/.test(budgetText)
              ? { min: budgetVal, unit: "万" }
              : { max: budgetVal, unit: "万" },
          }
        : {}),
      ...(sizeVal !== undefined
        ? {
            areaSqm: /以内|以下/.test(sizeText)
              ? { max: sizeVal, unit: "㎡" }
              : { min: sizeVal, unit: "㎡" },
          }
        : {}),
      ...(roomsParsed.bedrooms !== undefined ? { bedroomOptions: [roomsParsed.bedrooms] } : {}),
      ...(roomsParsed.bathrooms !== undefined ? { minBathrooms: roomsParsed.bathrooms } : {}),
      ...(/电梯/.test(prefText) ? { mustHaveElevator: true } : {}),
      ...(/南北通透/.test(prefText) ? { mustSouthNorthThrough: true } : {}),
      ...(/明厨|明卫/.test(prefText) ? { mustBrightKitchenAndBath: true } : {}),
      ...(/学区|学位/.test(prefText) ? { mustUnusedSchoolQuota: true } : {}),
      ...(/车位|充电/.test(prefText) ? { mustNeedParkingOrEv: true } : {}),
      ...(commuteText && !/不限|不考虑/.test(commuteText)
        ? {
            commuteDestination: commuteText,
            ...(parseFirstNumber(commuteText)
              ? { maxCommuteMinutes: parseFirstNumber(commuteText) }
              : {}),
          }
        : {}),
    },
    softPreferences: {
      ...(parseOrientationText(prefText)
        ? { preferredOrientations: [parseOrientationText(prefText)!] }
        : {}),
      ...(/厨房|U型|洗碗机/.test(prefText) ? { kitchenPreferences: [prefText] } : {}),
      ...(/安静|绿化|人车分流|物业|小区/.test(prefText)
        ? { communityPreferences: [prefText] }
        : {}),
    },
    dealBreakers: [
      ...(/不要一楼|避开一楼|不看一楼/.test(prefText) ? ["ground_floor"] : []),
      ...(/不要顶楼|避开顶楼|不看顶楼/.test(prefText) ? ["top_floor"] : []),
      ...(/高架|吵|噪声|噪音/.test(prefText) ? ["elevated_road_or_highway_noise"] : []),
      ...(/漏水|渗漏|发霉/.test(prefText) ? ["leakage_or_mold_history"] : []),
      ...(/暗卫|暗厨/.test(prefText) ? ["dark_kitchen_or_bathroom"] : []),
    ],
    priorityVerificationFields: [],
  };

  // Merge optional structured sub-objects stored in demand_version.fields
  if (isPlainObject(fields.hardConstraints)) {
    base.hardConstraints = deepMergeRecord(
      base.hardConstraints as Record<string, unknown>,
      fields.hardConstraints,
    ) as BuyerDemandProfile["hardConstraints"];
  }
  if (isPlainObject(fields.softPreferences)) {
    base.softPreferences = deepMergeRecord(
      (base.softPreferences || {}) as Record<string, unknown>,
      fields.softPreferences,
    ) as BuyerDemandProfile["softPreferences"];
  }
  if (Array.isArray(fields.dealBreakers)) {
    base.dealBreakers = [
      ...new Set([
        ...(base.dealBreakers || []),
        ...fields.dealBreakers.filter((x): x is string => typeof x === "string"),
      ]),
    ];
  }
  if (Array.isArray(fields.priorityVerificationFields)) {
    base.priorityVerificationFields = fields.priorityVerificationFields.filter(
      (x): x is string => typeof x === "string" && isValidPropertyPath(x),
    );
  }
  return base;
}

/**
 * 计算单套房源的 R0/R1/R2/R3 完整度与下一步最值得卖家 Agent 追问的问题列表。
 */
export function computePropertyCompleteness(record: CanonicalPropertyRecord): PropertyCompleteness {
  const isKnown = (path: string) => {
    const meta = record.fieldMeta?.[path];
    if (meta?.status === "not_applicable") return true;
    if (meta?.status === "unknown" || meta?.status === "pending_verification") return false;
    return hasFilledValue(getAtPath(record, path));
  };

  const byTier = (tier: RequiredTier) =>
    PROPERTY_FIELD_REGISTRY.filter((entry) => entry.requiredTier === tier);

  const missingR0 = byTier("R0_intake_min").filter((e) => !isKnown(e.path));
  const missingR1 = byTier("R1_publish_gate").filter((e) => !isKnown(e.path));
  const r2All = byTier("R2_high_impact");
  const missingR2 = r2All.filter((e) => !isKnown(e.path));
  const r3All = byTier("R3_deep_enrichment");
  const knownR3 = r3All.filter((e) => isKnown(e.path)).length;

  const nextQuestions: Array<{ path: string; label: string; question: string }> = [];

  // Special priority: clarify unclassified price first if present
  const unclassified = record.transaction?.pricing?.unclassifiedPriceWan;
  if (
    typeof unclassified === "number" &&
    unclassified > 0 &&
    !record.transaction?.pricing?.askingPriceWan &&
    !record.transaction?.pricing?.sellerNetTargetWan
  ) {
    nextQuestions.push({
      path: "transaction.pricing.askingPriceWan",
      label: "价格含义",
      question: `${unclassified}万是你希望的到手价，还是对外挂牌价？`,
    });
  }

  for (const list of [missingR0, missingR1, missingR2]) {
    for (const entry of list) {
      if (nextQuestions.length >= 3) break;
      if (!entry.sellerPromptHint) continue;
      if (nextQuestions.some((q) => q.path === entry.path)) continue;
      nextQuestions.push({
        path: entry.path,
        label: entry.label,
        question: entry.sellerPromptHint,
      });
    }
    if (nextQuestions.length >= 3) break;
  }

  return {
    r0Ready: missingR0.length === 0,
    r1PublishReady: missingR0.length === 0 && missingR1.length === 0,
    r2CoveragePct: r2All.length
      ? Math.round(((r2All.length - missingR2.length) / r2All.length) * 100)
      : 100,
    r3CoveragePct: r3All.length ? Math.round((knownR3 / r3All.length) * 100) : 100,
    missingR0Fields: missingR0.map((e) => e.path),
    missingR1Fields: missingR1.map((e) => e.path),
    missingR2Fields: missingR2.map((e) => e.path),
    nextRecommendedSellerQuestions: nextQuestions,
  };
}

const DEAL_BREAKER_TO_FIELD: Record<string, { path: string; question: string }> = {
  no_elevator: {
    path: "building.hasElevator",
    question: "这栋楼是否有电梯，几梯几户？",
  },
  ground_floor: {
    path: "unit.floor.floorZone",
    question: "这套房具体在几层？是否在一楼或带防反水独立下水？",
  },
  top_floor: {
    path: "unit.floor.floorZone",
    question: "这套房是否在顶层？屋顶防水隔热与水箱/光伏情况如何？",
  },
  west_sun_exposure: {
    path: "floorplan.overallTraits.primaryOrientation",
    question: "房屋主朝向和各卧室朝向是什么，是否有西晒问题？",
  },
  dark_kitchen_or_bathroom: {
    path: "floorplan.rooms.kitchen.hasWindow",
    question: "厨房和卫生间是否都是明厨明卫（有直接对外窗户）？",
  },
  elevated_road_or_highway_noise: {
    path: "unit.livingConditionAndRisks.noiseAssessment",
    question: "房子距高架/主干道多远？早晚开窗与关窗的实测噪声如何？",
  },
  leakage_or_mold_history: {
    path: "unit.livingConditionAndRisks.leakageOrMoldHistory",
    question: "这套房是否有过外墙、屋顶或厨卫渗漏、返潮发霉或维修记录？",
  },
  near_substation_or_garbage_station: {
    path: "community.environmentAndSite.sanitationAndUtilitiesPlacement.substationLocationsAndCapacity",
    question: "本栋是否临近小区变电站、垃圾房、煤气调压站或地库坡道？",
  },
  occupied_school_quota: {
    path: "transaction.ownershipAndLegal.schoolQuotaStatus",
    question: "这套房目前的学区名额是否被占用？",
  },
  unresolvable_hukou_or_lease: {
    path: "transaction.ownershipAndLegal.hukouStatus",
    question: "房屋目前是否有户口或租约，交房前能否顺利迁出/腾退？",
  },
  high_property_or_energy_fee: {
    path: "community.propertyManagementAndSecurity.propertyFeeYuanPerSqmMonth",
    question: "小区物业费每平每月多少？是否有额外能源费或高额公摊？",
  },
  future_obstruction_empty_lot: {
    path: "unit.livingConditionAndRisks.sunlightAndObstruction",
    question: "窗外目前有没有待开发的空地，未来是否存在建高楼遮挡采光风险？",
  },
};

/**
 * 买家需求 vs 房源档案缺口检测：生成按优先级排序的定向核实问题列表。
 */
export function detectPropertyGaps(
  demand: BuyerDemandProfile,
  property: CanonicalPropertyRecord,
): PropertyVerificationGap[] {
  const gaps: PropertyVerificationGap[] = [];
  const seen = new Set<string>();

  const fieldStatus = (path: string): FieldStatus => {
    const meta = property.fieldMeta?.[path];
    if (meta?.status) return meta.status;
    return hasFilledValue(getAtPath(property, path)) ? "known" : "unknown";
  };

  const pushIfMissing = (
    path: string,
    reason: PropertyVerificationGap["reason"],
    fallbackQuestion?: string,
  ) => {
    if (seen.has(path) || !isValidPropertyPath(path)) return;
    const status = fieldStatus(path);
    if (status === "known" || status === "not_applicable") return;
    seen.add(path);
    const reg = PROPERTY_FIELD_BY_PATH.get(path);
    const targetSide: PropertyVerificationGap["targetSide"] =
      reg?.layer === "unit" || reg?.layer === "transaction"
        ? "seller_agent_or_human"
        : reg?.canInheritFromCatalog
          ? "catalog_or_broker"
          : "seller_agent_or_human";
    gaps.push({
      fieldPath: path,
      label: reg?.label || path,
      reason,
      currentStatus: status,
      suggestedQuestion:
        fallbackQuestion ||
        reg?.buyerVerifyPromptHint ||
        `请核实这套房的「${reg?.label || path}」具体情况。`,
      targetSide,
    });
  };

  const hc = demand.hardConstraints;
  if (hc.mustHaveElevator) pushIfMissing("building.hasElevator", "buyer_hard_constraint");
  if (hc.mustSouthNorthThrough)
    pushIfMissing("floorplan.overallTraits.southNorthThrough", "buyer_hard_constraint");
  if (hc.mustBrightKitchenAndBath) {
    pushIfMissing("floorplan.rooms.kitchen.hasWindow", "buyer_hard_constraint");
    pushIfMissing("floorplan.rooms.bathrooms", "buyer_hard_constraint");
  }
  if (hc.mustNeedParkingOrEv)
    pushIfMissing("community.parkingAndGarage.evChargingPrewiredRatio", "buyer_hard_constraint");
  if (hc.mustUnusedSchoolQuota)
    pushIfMissing("transaction.ownershipAndLegal.schoolQuotaStatus", "buyer_hard_constraint");
  if (hc.maxCommuteMinutes || hc.commuteDestination)
    pushIfMissing("community.surroundingsAndLocation.transitMetro", "buyer_hard_constraint");
  if (hc.maxBuildingAgeYears) pushIfMissing("community.basic.builtYear", "buyer_hard_constraint");
  if (hc.areaSqm?.min || hc.areaSqm?.max)
    pushIfMissing("unit.measuredArea.grossAreaSqm", "buyer_hard_constraint");

  for (const breaker of demand.dealBreakers || []) {
    const mapped = DEAL_BREAKER_TO_FIELD[breaker];
    if (mapped) pushIfMissing(mapped.path, "buyer_deal_breaker", mapped.question);
  }

  for (const path of demand.priorityVerificationFields || []) {
    pushIfMissing(path, "buyer_priority");
  }

  const sp = demand.softPreferences;
  if (sp?.preferredOrientations?.length)
    pushIfMissing("floorplan.overallTraits.primaryOrientation", "buyer_soft_preference");
  if (sp?.kitchenPreferences?.length)
    pushIfMissing("floorplan.rooms.kitchen.layoutType", "buyer_soft_preference");
  if (sp?.preferredFloorZones?.length)
    pushIfMissing("unit.floor.floorZone", "buyer_soft_preference");
  if (sp?.communityPreferences?.length)
    pushIfMissing(
      "community.environmentAndSite.pedestrianVehicleSeparation",
      "buyer_soft_preference",
    );

  // Always check high-impact universal risks if still unknown (leakage, noise, sunlight)
  for (const universal of [
    "unit.livingConditionAndRisks.leakageOrMoldHistory",
    "unit.livingConditionAndRisks.noiseAssessment",
    "unit.livingConditionAndRisks.sunlightAndObstruction",
  ]) {
    if (gaps.length < 5) pushIfMissing(universal, "buyer_priority");
  }

  return gaps;
}

export interface VerifiedAnswerSyncInput {
  question: string;
  answer: string;
  fieldPath?: string;
  structuredValue?: unknown;
  /** 默认为 true（默认同步回房源档案）；显式传 false 时仅保留为本次咨询可见。 */
  syncToProfile?: boolean;
  answeredBy?: "seller_human" | "seller_agent" | "ops";
  answeredAt?: string;
}

export interface VerifiedAnswerSyncResult {
  syncToProfile: boolean;
  qaEntry: VerifiedQaEntry;
  profilePatch: Record<string, unknown>;
  fieldMetaPatch: Record<string, ProvenanceMeta>;
}

/**
 * 咨询核实答复反哺构建器（决策 3：默认同步回房源档案，允许卖家显式关闭为仅本次咨询可见）。
 * 严禁将 private 字段通过咨询反哺为公开字段。
 */
export function buildVerifiedAnswerSyncPatch(
  input: VerifiedAnswerSyncInput,
): VerifiedAnswerSyncResult {
  const syncToProfile = input.syncToProfile !== false;
  const answeredBy = input.answeredBy || "seller_human";
  const answeredAt = input.answeredAt || new Date().toISOString();
  const fieldPath =
    input.fieldPath &&
    isValidPropertyPath(input.fieldPath) &&
    !PRIVATE_FIELD_PATHS.has(input.fieldPath)
      ? input.fieldPath
      : undefined;

  const qaEntry: VerifiedQaEntry = {
    ...(fieldPath ? { fieldPath } : {}),
    question: input.question.trim(),
    answer: input.answer.trim(),
    answeredBy,
    visibility: syncToProfile ? "public" : "consult_authorized",
    answeredAt,
  };

  const profilePatch: Record<string, unknown> = {};
  const fieldMetaPatch: Record<string, ProvenanceMeta> = {};

  if (syncToProfile && fieldPath) {
    const valueToWrite =
      input.structuredValue !== undefined ? input.structuredValue : input.answer.trim();
    if (hasFilledValue(valueToWrite)) {
      setAtPath(profilePatch, fieldPath, valueToWrite);
      const reg = PROPERTY_FIELD_BY_PATH.get(fieldPath);
      fieldMetaPatch[fieldPath] = {
        status: "known",
        verification: answeredBy === "ops" ? "ops_verified" : "seller_confirmed_in_consult",
        visibility: reg?.visibility === "consult_authorized" ? "consult_authorized" : "public",
        asOf: answeredAt.slice(0, 10),
        updatedBy: answeredBy === "ops" ? "ops" : "seller",
      };
    }
  }

  return { syncToProfile, qaEntry, profilePatch, fieldMetaPatch };
}

const ORIENTATION_LABEL: Record<Orientation, string> = {
  south: "朝南",
  north: "朝北",
  east: "朝东",
  west: "朝西",
  south_north: "南北通透",
  east_west: "东西向",
  southeast: "东南向",
  southwest: "西南向",
  northeast: "东北向",
  northwest: "西北向",
  multi_facing: "多面采光",
};

const DECORATION_LABEL: Record<string, string> = {
  rough: "毛坯",
  simple: "简装",
  refined: "精装",
  luxury: "豪装",
  needs_full_renovation: "待翻新",
};

const KITCHEN_LAYOUT_LABEL: Record<string, string> = {
  u_shaped: "U型厨房",
  l_shaped: "L型厨房",
  single_wall: "一字型厨房",
  galley_double_wall: "双一字厨房",
  island: "中岛厨房",
  open_kitchen: "开放式厨房",
};

const DEED_PERIOD_LABEL: Record<string, string> = {
  under_2_years: "不满二",
  over_2_years: "满二",
  over_5_years: "满五",
};

/**
 * 将公开可见的结构化房源档案汇总为可读中文摘要，用于兼容旧版 anjia.listing.facts 字段。
 */
export function renderPublicFactsSummary(
  record: CanonicalPropertyRecord,
  legacyFacts?: string,
): string {
  const pub = projectPropertyByVisibility(record, "public");
  const parts: string[] = [];
  const area = pub.unit.measuredArea?.grossAreaSqm;
  if (area) parts.push(`${area}㎡`);
  const ori = pub.floorplan?.overallTraits?.primaryOrientation;
  if (ori) parts.push(ORIENTATION_LABEL[ori]);
  if (pub.floorplan?.overallTraits?.southNorthThrough && ori !== "south_north")
    parts.push("南北通透");
  if (pub.building?.hasElevator)
    parts.push(
      pub.building.elevatorToHouseholdRatio
        ? `有电梯(${pub.building.elevatorToHouseholdRatio})`
        : "有电梯",
    );
  const dec = pub.unit.decorationAndSystems?.decorationLevel;
  if (dec && DECORATION_LABEL[dec]) parts.push(DECORATION_LABEL[dec]);
  const kitchen = pub.floorplan?.rooms?.kitchen;
  const kitchenLabel = kitchen?.layoutType ? KITCHEN_LAYOUT_LABEL[kitchen.layoutType] : undefined;
  if (kitchenLabel) {
    parts.push(kitchen?.hasWindow ? `${kitchenLabel}(明厨)` : kitchenLabel);
  } else if (kitchen?.hasWindow) {
    parts.push("明厨");
  }
  const deed = pub.transaction?.ownershipAndLegal?.deedHoldingPeriod;
  if (deed && DEED_PERIOD_LABEL[deed]) {
    parts.push(
      pub.transaction?.ownershipAndLegal?.isSoleFamilyHousing
        ? `${DEED_PERIOD_LABEL[deed]}唯一`
        : DEED_PERIOD_LABEL[deed],
    );
  }
  if (pub.unit.livingConditionAndRisks?.unitHighlights?.length) {
    parts.push(pub.unit.livingConditionAndRisks.unitHighlights.join("、"));
  }
  const extra = legacyFacts?.trim();
  if (extra && !parts.some((p) => extra.includes(p))) parts.push(extra);
  return parts.filter(Boolean).join("、");
}
