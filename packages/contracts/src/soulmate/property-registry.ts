import type {
  CanonicalPropertyRecord,
  FieldRegistryEntry,
  ProvenanceMeta,
  VisibilityLevel,
} from "./property-types.js";

export const PROPERTY_FIELD_REGISTRY: readonly FieldRegistryEntry[] = [
  // R0: 对话建档最小集
  {
    path: "community.basic.city",
    label: "城市",
    layer: "community",
    requiredTier: "R0_intake_min",
    visibility: "public",
    primaryCollectors: ["seller", "catalog_import"],
    canInheritFromCatalog: true,
    sellerPromptHint: "这套房在哪个城市？",
    matchedDemandKey: "hardConstraints.city",
  },
  {
    path: "community.basic.district",
    label: "行政区",
    layer: "community",
    requiredTier: "R0_intake_min",
    visibility: "public",
    primaryCollectors: ["seller", "catalog_import"],
    canInheritFromCatalog: true,
    sellerPromptHint: "房子在哪个区、哪个板块或小区？",
    matchedDemandKey: "hardConstraints.districtsOrBlocks",
  },
  {
    path: "community.basic.name",
    label: "小区名称",
    layer: "community",
    requiredTier: "R0_intake_min",
    visibility: "public",
    primaryCollectors: ["seller", "catalog_import"],
    canInheritFromCatalog: true,
    sellerPromptHint: "房子所在小区或楼盘名称是？",
  },
  {
    path: "unit.measuredArea.grossAreaSqm",
    label: "产证建筑面积",
    layer: "unit",
    requiredTier: "R0_intake_min",
    visibility: "public",
    primaryCollectors: ["seller", "document_parser"],
    canInheritFromCatalog: false,
    sellerPromptHint: "产证建筑面积大概多少平？",
    buyerVerifyPromptHint: "这套房的产证建筑面积和套内面积分别是多少？",
    matchedDemandKey: "hardConstraints.areaSqm",
  },
  {
    path: "floorplan.roomsLabel",
    label: "户型",
    layer: "floorplan",
    requiredTier: "R0_intake_min",
    visibility: "public",
    primaryCollectors: ["seller", "catalog_import"],
    canInheritFromCatalog: true,
    sellerPromptHint: "户型是几房几厅几卫？",
    matchedDemandKey: "hardConstraints.bedroomOptions",
  },

  // R1: 挂牌审核必填门禁
  {
    path: "unit.title",
    label: "房屋名称",
    layer: "unit",
    requiredTier: "R1_publish_gate",
    visibility: "public",
    primaryCollectors: ["seller"],
    canInheritFromCatalog: false,
  },
  {
    path: "community.basic.address",
    label: "详细地址",
    layer: "community",
    requiredTier: "R1_publish_gate",
    visibility: "public",
    primaryCollectors: ["seller", "catalog_import"],
    canInheritFromCatalog: true,
    sellerPromptHint: "小区详细地址或临近路口在哪里？",
  },
  {
    path: "community.basic.builtYear",
    label: "建成年份",
    layer: "community",
    requiredTier: "R1_publish_gate",
    visibility: "public",
    primaryCollectors: ["seller", "catalog_import"],
    canInheritFromCatalog: true,
    sellerPromptHint: "小区大概是哪一年建成交房的？",
    buyerVerifyPromptHint: "小区建成年份（房龄）是哪一年？",
    matchedDemandKey: "hardConstraints.maxBuildingAgeYears",
  },
  {
    path: "building.buildingNo",
    label: "楼栋号",
    layer: "building",
    requiredTier: "R1_publish_gate",
    visibility: "consult_authorized",
    primaryCollectors: ["seller"],
    canInheritFromCatalog: false,
    sellerPromptHint: "房子位于几号楼？",
  },
  {
    path: "unit.exactDoorNumber",
    label: "精确房号",
    layer: "unit",
    requiredTier: "R1_publish_gate",
    visibility: "private",
    primaryCollectors: ["seller"],
    canInheritFromCatalog: false,
  },
  {
    path: "unit.floor.floorZone",
    label: "所在楼层区段",
    layer: "unit",
    requiredTier: "R1_publish_gate",
    visibility: "public",
    primaryCollectors: ["seller"],
    canInheritFromCatalog: false,
    sellerPromptHint: "房子在几楼（或高中低区），整栋楼总高几层？",
    buyerVerifyPromptHint: "这套房具体在几层、总层高多少，是否临近设备层或连廊层？",
    matchedDemandKey: "softPreferences.preferredFloorZones",
  },
  {
    path: "unit.floor.totalFloors",
    label: "总楼层",
    layer: "unit",
    requiredTier: "R1_publish_gate",
    visibility: "public",
    primaryCollectors: ["seller", "catalog_import"],
    canInheritFromCatalog: true,
  },
  {
    path: "building.hasElevator",
    label: "是否有电梯",
    layer: "building",
    requiredTier: "R1_publish_gate",
    visibility: "public",
    primaryCollectors: ["seller", "catalog_import"],
    canInheritFromCatalog: true,
    sellerPromptHint: "这栋楼有电梯吗？几梯几户？",
    buyerVerifyPromptHint: "这栋楼是否有电梯，几梯几户，是否直达地下车库？",
    matchedDemandKey: "hardConstraints.mustHaveElevator",
  },
  {
    path: "floorplan.overallTraits.primaryOrientation",
    label: "主朝向",
    layer: "floorplan",
    requiredTier: "R1_publish_gate",
    visibility: "public",
    primaryCollectors: ["seller", "catalog_import"],
    canInheritFromCatalog: true,
    sellerPromptHint: "这套房主朝向是什么，是否南北通透？",
    buyerVerifyPromptHint: "这套房的主朝向和具体楼栋偏角是怎样的？",
    matchedDemandKey: "softPreferences.preferredOrientations",
  },
  {
    path: "unit.decorationAndSystems.decorationLevel",
    label: "装修状况",
    layer: "unit",
    requiredTier: "R1_publish_gate",
    visibility: "public",
    primaryCollectors: ["seller"],
    canInheritFromCatalog: false,
    sellerPromptHint: "房子目前是毛坯、简装还是精装？大概哪年装修的？",
    buyerVerifyPromptHint: "房子目前的装修程度、装修年份及保养情况如何？",
    matchedDemandKey: "softPreferences.decorationPreference",
  },
  {
    path: "transaction.pricing.askingPriceWan",
    label: "对外挂牌价",
    layer: "transaction",
    requiredTier: "R1_publish_gate",
    visibility: "public",
    primaryCollectors: ["seller"],
    canInheritFromCatalog: false,
    sellerPromptHint: "你计划对外挂牌多少钱？（与你私存的期望到手价分开记录）",
    matchedDemandKey: "hardConstraints.budgetWan",
  },
  {
    path: "transaction.ownershipAndLegal.propertyRightType",
    label: "产权性质",
    layer: "transaction",
    requiredTier: "R1_publish_gate",
    visibility: "public",
    primaryCollectors: ["seller", "document_parser"],
    canInheritFromCatalog: false,
    sellerPromptHint: "房屋产权性质是商品房、动迁房还是其他类型？",
    buyerVerifyPromptHint: "房屋的产权性质是什么（商品房/动迁房/售后公房等）？",
  },
  {
    path: "transaction.ownershipAndLegal.deedHoldingPeriod",
    label: "产证满二/满五",
    layer: "transaction",
    requiredTier: "R1_publish_gate",
    visibility: "public",
    primaryCollectors: ["seller", "document_parser"],
    canInheritFromCatalog: false,
    sellerPromptHint: "这套房满二还是满五？是否家庭唯一住房？",
    buyerVerifyPromptHint: "这套房的产证是否满二/满五，是否家庭唯一住房？",
  },
  {
    path: "transaction.ownershipAndLegal.coOwnersCount",
    label: "共有人数量",
    layer: "transaction",
    requiredTier: "R1_publish_gate",
    visibility: "consult_authorized",
    primaryCollectors: ["seller"],
    canInheritFromCatalog: false,
  },
  {
    path: "transaction.ownershipAndLegal.seizureOrDisputeRisk",
    label: "查封/争议排查",
    layer: "transaction",
    requiredTier: "R1_publish_gate",
    visibility: "consult_authorized",
    primaryCollectors: ["seller"],
    canInheritFromCatalog: false,
  },
  {
    path: "transaction.ownershipAndLegal.evidenceRef",
    label: "产权核验凭据",
    layer: "transaction",
    requiredTier: "R1_publish_gate",
    visibility: "private",
    primaryCollectors: ["seller"],
    canInheritFromCatalog: false,
  },

  // R2: 高频决策核心项（人 + 买卖双方 Agent 重点补齐）
  {
    path: "floorplan.overallTraits.southNorthThrough",
    label: "南北通透",
    layer: "floorplan",
    requiredTier: "R2_high_impact",
    visibility: "public",
    primaryCollectors: ["seller", "seller_agent", "catalog_import"],
    canInheritFromCatalog: true,
    sellerPromptHint: "户型是不是南北通透、几开间朝南？",
    buyerVerifyPromptHint: "这套户型是否南北通透，有几个开间朝南？",
    matchedDemandKey: "hardConstraints.mustSouthNorthThrough",
  },
  {
    path: "floorplan.rooms.kitchen.layoutType",
    label: "厨房布局",
    layer: "floorplan",
    requiredTier: "R2_high_impact",
    visibility: "public",
    primaryCollectors: ["seller", "seller_agent", "catalog_import"],
    canInheritFromCatalog: true,
    sellerPromptHint: "厨房大概是什么布局（U型/L型/一字型），有窗是明厨吗？",
    buyerVerifyPromptHint: "厨房是什么布局（U型/L型/一字型）、冰箱位和动线怎么样？",
    matchedDemandKey: "softPreferences.kitchenPreferences",
  },
  {
    path: "floorplan.rooms.kitchen.hasWindow",
    label: "是否明厨",
    layer: "floorplan",
    requiredTier: "R2_high_impact",
    visibility: "public",
    primaryCollectors: ["seller", "seller_agent", "catalog_import"],
    canInheritFromCatalog: true,
    buyerVerifyPromptHint: "厨房是否有直接对外窗户（明厨）？是否通天然气？",
    matchedDemandKey: "hardConstraints.mustBrightKitchenAndBath",
  },
  {
    path: "floorplan.rooms.bathrooms",
    label: "卫生间明卫与干湿分离",
    layer: "floorplan",
    requiredTier: "R2_high_impact",
    visibility: "public",
    primaryCollectors: ["seller", "seller_agent", "catalog_import"],
    canInheritFromCatalog: true,
    sellerPromptHint: "卫生间有几个，都是明卫且做了干湿分离吗？",
    buyerVerifyPromptHint: "卫生间是否明卫、是否做了干湿分离？",
    matchedDemandKey: "hardConstraints.mustBrightKitchenAndBath",
  },
  {
    path: "floorplan.rooms.balcony.count",
    label: "阳台配置",
    layer: "floorplan",
    requiredTier: "R2_high_impact",
    visibility: "public",
    primaryCollectors: ["seller", "seller_agent", "catalog_import"],
    canInheritFromCatalog: true,
    sellerPromptHint: "是单阳台还是双阳台，封窗和上下水情况怎样？",
    buyerVerifyPromptHint: "阳台是单阳台还是双阳台，是否已封闭或允许封窗，有无上下水？",
  },
  {
    path: "unit.livingConditionAndRisks.sunlightAndObstruction",
    label: "实际采光与遮挡",
    layer: "unit",
    requiredTier: "R2_high_impact",
    visibility: "public",
    primaryCollectors: ["seller", "seller_agent", "buyer_agent"],
    canInheritFromCatalog: false,
    sellerPromptHint: "白天实际采光怎么样？窗外有没有遮挡或待建空地？",
    buyerVerifyPromptHint: "窗外目前面对什么，冬季和全天采光有没有遮挡或未来建高楼风险？",
  },
  {
    path: "unit.livingConditionAndRisks.noiseAssessment",
    label: "早晚噪声情况",
    layer: "unit",
    requiredTier: "R2_high_impact",
    visibility: "public",
    primaryCollectors: ["seller", "seller_agent", "buyer_agent"],
    canInheritFromCatalog: false,
    sellerPromptHint: "早晚安静吗？附近有没有高架、主干道、施工或地库坡道噪声？",
    buyerVerifyPromptHint: "房子早晚实际噪声如何？距离高架、主干道或地库坡道多远？",
  },
  {
    path: "unit.livingConditionAndRisks.leakageOrMoldHistory",
    label: "渗漏与发霉史",
    layer: "unit",
    requiredTier: "R2_high_impact",
    visibility: "public",
    primaryCollectors: ["seller", "seller_agent"],
    canInheritFromCatalog: false,
    sellerPromptHint: "房子此前有没有过渗漏、墙面返潮发霉或管道维修记录？",
    buyerVerifyPromptHint: "这套房是否有过外墙、屋顶或厨卫渗漏、发霉或维修记录？",
  },
  {
    path: "building.elevatorToHouseholdRatio",
    label: "梯户比",
    layer: "building",
    requiredTier: "R2_high_impact",
    visibility: "public",
    primaryCollectors: ["seller", "catalog_import"],
    canInheritFromCatalog: true,
    buyerVerifyPromptHint: "本栋具体是几梯几户？",
  },
  {
    path: "community.environmentAndSite.pedestrianVehicleSeparation",
    label: "小区人车分流与环境",
    layer: "community",
    requiredTier: "R2_high_impact",
    visibility: "public",
    primaryCollectors: ["catalog_import", "seller"],
    canInheritFromCatalog: true,
    sellerPromptHint: "小区是否人车分流、绿化和居住环境怎么样？",
    buyerVerifyPromptHint: "小区是否人车分流、整体绿化与环境维护情况如何？",
  },
  {
    path: "community.parkingAndGarage.evChargingPrewiredRatio",
    label: "车位与充电桩条件",
    layer: "community",
    requiredTier: "R2_high_impact",
    visibility: "public",
    primaryCollectors: ["catalog_import", "seller", "broker"],
    canInheritFromCatalog: true,
    sellerPromptHint: "小区停车紧张吗？车位月租多少，新能源充电桩是已装还是预留可装？",
    buyerVerifyPromptHint: "小区车位配比及费用是多少？充电桩是已装还是仅预留安装条件？",
    matchedDemandKey: "hardConstraints.mustNeedParkingOrEv",
  },
  {
    path: "community.propertyManagementAndSecurity.propertyFeeYuanPerSqmMonth",
    label: "物业费与能源费",
    layer: "community",
    requiredTier: "R2_high_impact",
    visibility: "public",
    primaryCollectors: ["catalog_import", "seller"],
    canInheritFromCatalog: true,
    buyerVerifyPromptHint: "小区物业费每平每月多少？是否有额外能源费或公摊电费？",
  },
  {
    path: "community.surroundingsAndLocation.transitMetro",
    label: "轨交与通勤距离",
    layer: "community",
    requiredTier: "R2_high_impact",
    visibility: "public",
    primaryCollectors: ["catalog_import", "seller"],
    canInheritFromCatalog: true,
    buyerVerifyPromptHint: "从小区门口走到最近地铁站实际需要几分钟？",
    matchedDemandKey: "hardConstraints.maxCommuteMinutes",
  },
  {
    path: "transaction.ownershipAndLegal.isSoleFamilyHousing",
    label: "是否家庭唯一住房",
    layer: "transaction",
    requiredTier: "R2_high_impact",
    visibility: "public",
    primaryCollectors: ["seller"],
    canInheritFromCatalog: false,
    buyerVerifyPromptHint: "房屋是否为卖家家庭唯一住房（影响个税）？",
  },
  {
    path: "transaction.ownershipAndLegal.hukouStatus",
    label: "户口在籍情况",
    layer: "transaction",
    requiredTier: "R2_high_impact",
    visibility: "public",
    primaryCollectors: ["seller"],
    canInheritFromCatalog: false,
    sellerPromptHint: "房子目前有户口在里面吗，交房前可以迁出吗？",
    buyerVerifyPromptHint: "房子目前是否有户口在籍，成交过户前能否按约迁出？",
  },
  {
    path: "transaction.ownershipAndLegal.schoolQuotaStatus",
    label: "学区名额占用",
    layer: "transaction",
    requiredTier: "R2_high_impact",
    visibility: "public",
    primaryCollectors: ["seller"],
    canInheritFromCatalog: false,
    sellerPromptHint: "这套房对应的学区名额目前有没有被占用？",
    buyerVerifyPromptHint: "这套房的学区名额是否被占用？当年划片口径如何？",
    matchedDemandKey: "hardConstraints.mustUnusedSchoolQuota",
  },
  {
    path: "transaction.ownershipAndLegal.mortgageStatus",
    label: "抵押/按揭状态",
    layer: "transaction",
    requiredTier: "R2_high_impact",
    visibility: "consult_authorized",
    primaryCollectors: ["seller"],
    canInheritFromCatalog: false,
    buyerVerifyPromptHint: "房屋目前是否有按揭抵押，解押方式是怎样的？",
  },
  {
    path: "transaction.ownershipAndLegal.leaseStatus",
    label: "居住与租赁状态",
    layer: "transaction",
    requiredTier: "R2_high_impact",
    visibility: "public",
    primaryCollectors: ["seller"],
    canInheritFromCatalog: false,
    buyerVerifyPromptHint: "房子目前是自住、空置还是出租中？如带租约是否已放弃优先购买权？",
  },
  {
    path: "transaction.pricing.includesParkingSpace",
    label: "是否含车位/家电",
    layer: "transaction",
    requiredTier: "R2_high_impact",
    visibility: "public",
    primaryCollectors: ["seller"],
    canInheritFromCatalog: false,
    sellerPromptHint: "报价是否包含车位和留存家具家电？",
    buyerVerifyPromptHint: "当前挂牌总价是否包含产权车位及现有家具家电？",
  },
  {
    path: "transaction.transactionTermsAndShowing.showingAvailability",
    label: "可带看时段",
    layer: "transaction",
    requiredTier: "R2_high_impact",
    visibility: "consult_authorized",
    primaryCollectors: ["seller"],
    canInheritFromCatalog: false,
    sellerPromptHint: "一般周中还是周末方便安排看房，大概提前多久约？",
    buyerVerifyPromptHint: "这套房通常哪些时段方便预约实地看房？",
  },
  {
    path: "unit.media",
    label: "分空间实拍图",
    layer: "unit",
    requiredTier: "R2_high_impact",
    visibility: "public",
    primaryCollectors: ["seller", "catalog_import"],
    canInheritFromCatalog: true,
    buyerVerifyPromptHint: "能否提供客厅、厨房、卫生间、主卧及窗外视野的近期实拍？",
  },

  // R3: 深度工程与小区公共库继承项（优先公共库/资料抽取，不主动拷问普通卖家）
  {
    path: "building.orientationDeviationDegrees",
    label: "楼栋精确朝向偏角",
    layer: "building",
    requiredTier: "R3_deep_enrichment",
    visibility: "public",
    primaryCollectors: ["catalog_import", "document_parser"],
    canInheritFromCatalog: true,
  },
  {
    path: "building.spacingMeters.southMinMeters",
    label: "南向最不利楼间距",
    layer: "building",
    requiredTier: "R3_deep_enrichment",
    visibility: "public",
    primaryCollectors: ["catalog_import", "document_parser"],
    canInheritFromCatalog: true,
  },
  {
    path: "building.structuralAndAcoustic.standardFloorHeightMeters",
    label: "标准层层高",
    layer: "building",
    requiredTier: "R3_deep_enrichment",
    visibility: "public",
    primaryCollectors: ["catalog_import", "document_parser"],
    canInheritFromCatalog: true,
  },
  {
    path: "community.basic.plotRatio",
    label: "容积率",
    layer: "community",
    requiredTier: "R3_deep_enrichment",
    visibility: "public",
    primaryCollectors: ["catalog_import", "document_parser"],
    canInheritFromCatalog: true,
  },
  {
    path: "community.basic.greeningRatePct",
    label: "绿地率",
    layer: "community",
    requiredTier: "R3_deep_enrichment",
    visibility: "public",
    primaryCollectors: ["catalog_import", "document_parser"],
    canInheritFromCatalog: true,
  },
  {
    path: "community.engineeringCommon.windowSpec.glassSpec",
    label: "外窗与玻璃标准",
    layer: "community",
    requiredTier: "R3_deep_enrichment",
    visibility: "public",
    primaryCollectors: ["catalog_import", "document_parser"],
    canInheritFromCatalog: true,
  },
  {
    path: "community.environmentAndSite.sanitationAndUtilitiesPlacement.substationLocationsAndCapacity",
    label: "变电站/垃圾房等设施位置",
    layer: "community",
    requiredTier: "R3_deep_enrichment",
    visibility: "public",
    primaryCollectors: ["catalog_import", "document_parser"],
    canInheritFromCatalog: true,
  },
  {
    path: "floorplan.efficiencyRatePct",
    label: "得房率",
    layer: "floorplan",
    requiredTier: "R3_deep_enrichment",
    visibility: "public",
    primaryCollectors: ["catalog_import", "document_parser"],
    canInheritFromCatalog: true,
  },
  {
    path: "unit.decorationAndSystems.centralAc",
    label: "中央空调/地暖/新风明细",
    layer: "unit",
    requiredTier: "R3_deep_enrichment",
    visibility: "public",
    primaryCollectors: ["seller", "catalog_import", "document_parser"],
    canInheritFromCatalog: true,
  },
] as const;

export const PROPERTY_FIELD_BY_PATH = new Map<string, FieldRegistryEntry>(
  PROPERTY_FIELD_REGISTRY.map((entry) => [entry.path, entry]),
);

export const PRIVATE_FIELD_PATHS = new Set<string>([
  "unit.exactDoorNumber",
  "transaction.pricing.sellerNetTargetWan",
  "transaction.pricing.unclassifiedPriceWan",
  "transaction.pricing.negotiabilityNote",
  "transaction.ownershipAndLegal.evidenceRef",
  "transaction.transactionTermsAndShowing.sellingReason",
  "transaction.transactionTermsAndShowing.autoReplyEnabled",
]);

export const CONSULT_AUTHORIZED_FIELD_PATHS = new Set<string>([
  "building.buildingNo",
  "unit.floor.exactFloor",
  "unit.livingConditionAndRisks.repairAndMaintenanceNote",
  "unit.livingConditionAndRisks.waterPressureAndDrainage",
  "transaction.ownershipAndLegal.coOwnersCount",
  "transaction.ownershipAndLegal.mortgageStatus",
  "transaction.ownershipAndLegal.seizureOrDisputeRisk",
  "transaction.transactionTermsAndShowing.sellingPlanTimeline",
  "transaction.transactionTermsAndShowing.paymentPreference",
  "transaction.transactionTermsAndShowing.showingAvailability",
]);

const FORBIDDEN_PATH_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);
const ALLOWED_ROOT_SEGMENTS = new Set([
  "community",
  "building",
  "floorplan",
  "unit",
  "transaction",
]);

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export function isValidPropertyPath(path: string): boolean {
  if (!path || path.length > 160) return false;
  const parts = path.split(".");
  if (parts.length < 2 || !ALLOWED_ROOT_SEGMENTS.has(parts[0] ?? "")) return false;
  return parts.every(
    (part) => /^[A-Za-z][A-Za-z0-9_]*$/.test(part) && !FORBIDDEN_PATH_SEGMENTS.has(part),
  );
}

export function getAtPath(obj: unknown, path: string): unknown {
  if (!isValidPropertyPath(path)) return undefined;
  let current: unknown = obj;
  for (const segment of path.split(".")) {
    if (!isPlainObject(current)) return undefined;
    current = current[segment];
  }
  return current;
}

function cloneJson<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

export function setAtPath(obj: Record<string, unknown>, path: string, value: unknown): void {
  if (!isValidPropertyPath(path)) return;
  const parts = path.split(".");
  let current: Record<string, unknown> = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i]!;
    if (!isPlainObject(current[key])) current[key] = {};
    current = current[key] as Record<string, unknown>;
  }
  current[parts[parts.length - 1]!] = value;
}

export function deleteAtPath(obj: Record<string, unknown>, path: string): void {
  if (!isValidPropertyPath(path)) return;
  const parts = path.split(".");
  let current: Record<string, unknown> = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const next = current[parts[i]!];
    if (!isPlainObject(next)) return;
    current = next;
  }
  delete current[parts[parts.length - 1]!];
}

export function deepMergeRecord<T extends Record<string, unknown>>(
  base: T,
  patch: Record<string, unknown> | undefined,
): T {
  const result: Record<string, unknown> = cloneJson(base);
  if (!isPlainObject(patch)) return result as T;
  const mergeInto = (target: Record<string, unknown>, source: Record<string, unknown>) => {
    for (const [key, val] of Object.entries(source)) {
      if (FORBIDDEN_PATH_SEGMENTS.has(key) || val === undefined) continue;
      if (isPlainObject(val) && isPlainObject(target[key])) {
        mergeInto(target[key] as Record<string, unknown>, val);
      } else {
        target[key] = cloneJson(val);
      }
    }
  };
  mergeInto(result, patch);
  return result as T;
}

export function hasFilledValue(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "string") return value.trim().length > 0 && value !== "unknown";
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value === "boolean") return true;
  if (Array.isArray(value)) return value.length > 0;
  if (isPlainObject(value)) return Object.values(value).some((v) => hasFilledValue(v));
  return false;
}

const VISIBILITY_RANK: Record<VisibilityLevel, number> = {
  public: 0,
  consult_authorized: 1,
  private: 2,
};

export function fieldVisibilityForPath(
  path: string,
  meta?: Record<string, ProvenanceMeta>,
): VisibilityLevel {
  if (PRIVATE_FIELD_PATHS.has(path)) return "private";
  const reg = PROPERTY_FIELD_BY_PATH.get(path)?.visibility;
  const override = meta?.[path]?.visibility;
  if (reg && override) {
    // Never downgrade a stricter registry visibility (e.g. private -> public).
    return VISIBILITY_RANK[override] > VISIBILITY_RANK[reg] ? override : reg;
  }
  if (reg) return reg;
  if (CONSULT_AUTHORIZED_FIELD_PATHS.has(path)) return "consult_authorized";
  return override || "public";
}

/**
 * 隐私裁剪投影：确保私密字段永不进入公开或跨方上下文。
 */
export function projectPropertyByVisibility(
  record: CanonicalPropertyRecord,
  maxVisibility: VisibilityLevel,
): CanonicalPropertyRecord {
  const out = cloneJson(record) as CanonicalPropertyRecord & Record<string, unknown>;
  const allowedRank = VISIBILITY_RANK[maxVisibility];

  for (const path of PRIVATE_FIELD_PATHS) {
    if (VISIBILITY_RANK.private > allowedRank) deleteAtPath(out, path);
  }
  for (const path of CONSULT_AUTHORIZED_FIELD_PATHS) {
    if (VISIBILITY_RANK.consult_authorized > allowedRank) deleteAtPath(out, path);
  }
  for (const entry of PROPERTY_FIELD_REGISTRY) {
    if (VISIBILITY_RANK[entry.visibility] > allowedRank) deleteAtPath(out, entry.path);
  }
  if (out.fieldMeta) {
    for (const [path, meta] of Object.entries(out.fieldMeta)) {
      const effective = fieldVisibilityForPath(path, out.fieldMeta);
      if (VISIBILITY_RANK[effective] > allowedRank) {
        deleteAtPath(out, path);
        delete out.fieldMeta[path];
      } else if (meta.visibility && VISIBILITY_RANK[meta.visibility] > allowedRank) {
        delete out.fieldMeta[path];
      }
    }
  }
  if (out.transaction?.verifiedQaHistory) {
    out.transaction.verifiedQaHistory = out.transaction.verifiedQaHistory.filter((qa) => {
      const vis = qa.visibility || "public";
      return VISIBILITY_RANK[vis] <= allowedRank;
    });
  }
  return out;
}
