import {
  deepMergeRecord,
  PRIVATE_FIELD_PATHS,
  projectPropertyByVisibility,
  setAtPath,
} from "./property-registry.js";
import type {
  CanonicalPropertyRecord,
  Orientation,
  ProvenanceMeta,
  VisibilityLevel,
} from "./property-types.js";

export const SELLER_DETAIL_KEYS = [
  "orientation",
  "floor",
  "elevator",
  "kitchen",
  "bathroom",
  "balcony",
  "decoration",
  "sunlight",
  "noise",
  "leakage",
  "communityEnv",
  "parking",
  "propertyFee",
  "ownership",
  "hukouSchool",
  "mortgageLease",
  "includedItems",
  "showingTime",
] as const;

export type SellerDetailKey = (typeof SELLER_DETAIL_KEYS)[number];

export const BUYER_DETAIL_KEYS = [
  "dealBreakers",
  "kitchenPref",
  "orientationPref",
  "communityPref",
] as const;

export type BuyerDetailKey = (typeof BUYER_DETAIL_KEYS)[number];

function parseNumber(text: string): number | undefined {
  const m = text.match(/([0-9]+(?:\.[0-9]+)?)/);
  return m ? Number(m[1]) : undefined;
}

function parseOrientation(text: string): Orientation | undefined {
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

export interface SellerStructuredPatchResult {
  profile: Record<string, unknown>;
  fieldMeta: Record<string, ProvenanceMeta>;
  changedPaths: string[];
}

/**
 * 将已通过原文校验（或表单填写）的卖家细项映射为五层结构化 profile + fieldMeta，
 * 并与已有草稿 profile 深度合并，避免浅合并覆盖同级节点。
 */
export function extractSellerStructuredPatch(
  quotes: Partial<Record<SellerDetailKey, string>>,
  existingProfile?: Record<string, unknown>,
  existingMeta?: Record<string, ProvenanceMeta>,
  asOf = new Date().toISOString().slice(0, 10),
): SellerStructuredPatchResult {
  const patch: Record<string, unknown> = {};
  const metaPatch: Record<string, ProvenanceMeta> = {};
  const changedPaths: string[] = [];

  const recordField = (
    path: string,
    value: unknown,
    visibility: VisibilityLevel = "public",
    note?: string,
  ) => {
    if (value === undefined || value === "") return;
    if (PRIVATE_FIELD_PATHS.has(path)) return;
    setAtPath(patch, path, value);
    metaPatch[path] = {
      status: "known",
      verification: "seller_self_reported",
      visibility,
      asOf,
      updatedBy: "seller",
      ...(note ? { note } : {}),
    };
    changedPaths.push(path);
  };

  const ori = quotes.orientation?.trim();
  if (ori) {
    const parsed = parseOrientation(ori);
    if (parsed) recordField("floorplan.overallTraits.primaryOrientation", parsed, "public", ori);
    if (/南北通透/.test(ori))
      recordField("floorplan.overallTraits.southNorthThrough", true, "public");
    else if (/不通透/.test(ori))
      recordField("floorplan.overallTraits.southNorthThrough", false, "public");
    const bays = ori.match(/([一二两三四五1-5])开间朝南/);
    if (bays?.[1]) {
      const n = Number(bays[1]) || "一二三四五".indexOf(bays[1].replace("两", "二")) + 1;
      if (n > 0) recordField("floorplan.overallTraits.southFacingBays", n, "public");
    }
  }

  const floor = quotes.floor?.trim();
  if (floor) {
    const totalMatch = floor.match(/(?:总高|共|总楼层)\s*([0-9]{1,2})\s*(?:层|楼)/);
    if (totalMatch?.[1]) {
      const total = Number(totalMatch[1]);
      recordField("unit.floor.totalFloors", total, "public");
      recordField("building.totalFloors", total, "public");
    }
    const exactMatch = floor.match(/(?:在|位于|^)\s*([0-9]{1,2})\s*(?:层|楼)/);
    if (exactMatch?.[1]) {
      recordField("unit.floor.exactFloor", Number(exactMatch[1]), "consult_authorized");
    }
    const zone = /一楼|1楼|1层|首层|底层/.test(floor)
      ? "ground"
      : /顶楼|顶层/.test(floor)
        ? "top"
        : /高区|高层|高楼层/.test(floor)
          ? "high"
          : /中区|中层|中楼层/.test(floor)
            ? "middle"
            : /低区|低层|低楼层/.test(floor)
              ? "low"
              : /复式|地下室/.test(floor)
                ? "duplex_or_basement"
                : undefined;
    if (zone) recordField("unit.floor.floorZone", zone, "public", floor);
  }

  const elevator = quotes.elevator?.trim();
  if (elevator) {
    if (/无电梯|没电梯|没有电梯|步梯/.test(elevator)) {
      recordField("building.hasElevator", false, "public", elevator);
    } else if (/电梯|梯/.test(elevator)) {
      recordField("building.hasElevator", true, "public", elevator);
    }
    const ratio = elevator.match(/([一二两三四1-4]梯[一二两三四五六七八1-8]户)/);
    if (ratio?.[1]) recordField("building.elevatorToHouseholdRatio", ratio[1], "public");
  }

  const kitchen = quotes.kitchen?.trim();
  if (kitchen) {
    const layout = /U型|u型/i.test(kitchen)
      ? "u_shaped"
      : /L型|l型/i.test(kitchen)
        ? "l_shaped"
        : /双一字/.test(kitchen)
          ? "galley_double_wall"
          : /一字/.test(kitchen)
            ? "single_wall"
            : /中岛/.test(kitchen)
              ? "island"
              : /开放式/.test(kitchen)
                ? "open_kitchen"
                : undefined;
    if (layout) recordField("floorplan.rooms.kitchen.layoutType", layout, "public", kitchen);
    if (/暗厨|无窗|没窗/.test(kitchen))
      recordField("floorplan.rooms.kitchen.hasWindow", false, "public");
    else if (/明厨|有窗|带窗/.test(kitchen))
      recordField("floorplan.rooms.kitchen.hasWindow", true, "public");
    if (/不通燃气|无燃气|没通燃气/.test(kitchen))
      recordField("floorplan.rooms.kitchen.gasConnected", false, "public");
    else if (/天然气|通燃气|有燃气|煤气/.test(kitchen))
      recordField("floorplan.rooms.kitchen.gasConnected", true, "public");
    recordField("floorplan.rooms.kitchen.workflowZoneNote", kitchen, "public");
  }

  const bathroom = quotes.bathroom?.trim();
  if (bathroom) {
    const hasWindow = /暗卫|无窗|没窗/.test(bathroom)
      ? false
      : /明卫|有窗|全明/.test(bathroom)
        ? true
        : undefined;
    const dryWet = /三分离/.test(bathroom)
      ? "three_way"
      : /干湿分离/.test(bathroom)
        ? "two_way_glass_or_wall"
        : /未干湿分离|无干湿分离|没有干湿分离/.test(bathroom)
          ? "none"
          : undefined;
    recordField(
      "floorplan.rooms.bathrooms",
      [
        {
          role: "guest_or_public",
          ...(hasWindow !== undefined ? { hasWindow } : {}),
          ...(dryWet ? { dryWetSeparation: dryWet } : {}),
          doorAlignmentIssue: bathroom,
        },
      ],
      "public",
      bathroom,
    );
  }

  const balcony = quotes.balcony?.trim();
  if (balcony) {
    const count = /双阳台|两个阳台|2个阳台/.test(balcony)
      ? 2
      : /单阳台|一个阳台|1个阳台|有阳台|带阳台/.test(balcony)
        ? 1
        : undefined;
    if (count) recordField("floorplan.rooms.balcony.count", count, "public", balcony);
    if (/已封|封好|封闭阳台/.test(balcony))
      recordField("floorplan.rooms.balcony.structureType", "enclosed", "public");
    else if (/未封|开放阳台|外挑/.test(balcony))
      recordField("floorplan.rooms.balcony.structureType", "cantilevered_open", "public");
    if (/有上下水|带上下水|可放洗衣机/.test(balcony))
      recordField("floorplan.rooms.balcony.hasWaterAndDrain", true, "public");
  }

  const decoration = quotes.decoration?.trim();
  if (decoration) {
    const level = /毛坯/.test(decoration)
      ? "rough"
      : /豪装/.test(decoration)
        ? "luxury"
        : /精装/.test(decoration)
          ? "refined"
          : /简装/.test(decoration)
            ? "simple"
            : /翻新|重装/.test(decoration)
              ? "needs_full_renovation"
              : undefined;
    if (level)
      recordField("unit.decorationAndSystems.decorationLevel", level, "public", decoration);
    const yearMatch = decoration.match(/(20\d{2}|19\d{2})\s*年/);
    if (yearMatch?.[1])
      recordField("unit.decorationAndSystems.renovationYear", Number(yearMatch[1]), "public");
    recordField("unit.decorationAndSystems.renovationStyleAndCondition", decoration, "public");
  }

  if (quotes.sunlight?.trim()) {
    recordField("unit.livingConditionAndRisks.sunlightAndObstruction", quotes.sunlight.trim());
  }
  if (quotes.noise?.trim()) {
    recordField("unit.livingConditionAndRisks.noiseAssessment", quotes.noise.trim());
  }

  const leakage = quotes.leakage?.trim();
  if (leakage) {
    const history = /无渗漏|没漏过|没有漏水|未漏水|无漏水|不漏水/.test(leakage)
      ? "none_known"
      : /修过|已修复|维修过/.test(leakage)
        ? "repaired_previously"
        : /有渗漏|有漏水|发霉|返潮/.test(leakage)
          ? "existing_issue"
          : "pending_inspection";
    recordField("unit.livingConditionAndRisks.leakageOrMoldHistory", history, "public", leakage);
    recordField(
      "unit.livingConditionAndRisks.repairAndMaintenanceNote",
      leakage,
      "consult_authorized",
    );
  }

  const communityEnv = quotes.communityEnv?.trim();
  if (communityEnv) {
    if (/人车分流/.test(communityEnv)) {
      const mode = /非人车分流|不人车分流|无人车分流|没有人车分流/.test(communityEnv)
        ? "none"
        : "full";
      recordField(
        "community.environmentAndSite.pedestrianVehicleSeparation",
        mode,
        "public",
        communityEnv,
      );
    }
    recordField("community.environmentAndSite.landscapeAndAmenities.landscapeStyle", communityEnv);
  }

  const parking = quotes.parking?.trim();
  if (parking) {
    recordField("community.parkingAndGarage.evChargingPrewiredRatio", parking, "public");
  }

  const propertyFee = quotes.propertyFee?.trim();
  if (propertyFee) {
    const feeNum = parseNumber(propertyFee);
    if (feeNum !== undefined && feeNum < 100) {
      recordField(
        "community.propertyManagementAndSecurity.propertyFeeYuanPerSqmMonth",
        feeNum,
        "public",
        propertyFee,
      );
    }
    if (/物业/.test(propertyFee) && !/^[0-9.]+/.test(propertyFee)) {
      recordField("community.propertyManagementAndSecurity.managementCompany", propertyFee);
    }
  }

  const ownership = quotes.ownership?.trim();
  if (ownership) {
    if (/满五|满5/.test(ownership))
      recordField("transaction.ownershipAndLegal.deedHoldingPeriod", "over_5_years", "public");
    else if (/满二|满2/.test(ownership))
      recordField("transaction.ownershipAndLegal.deedHoldingPeriod", "over_2_years", "public");
    else if (/不满二|不满2/.test(ownership))
      recordField("transaction.ownershipAndLegal.deedHoldingPeriod", "under_2_years", "public");
    if (/唯一/.test(ownership)) {
      recordField(
        "transaction.ownershipAndLegal.isSoleFamilyHousing",
        !/不唯一|非唯一/.test(ownership),
        "public",
      );
    }
    const right = /动迁|安置/.test(ownership)
      ? "resettlement_housing"
      : /售后公房|公房/.test(ownership)
        ? "public_housing_bought"
        : /经适|经济适用/.test(ownership)
          ? "economical_housing"
          : /商品房/.test(ownership)
            ? "commodity_housing"
            : undefined;
    if (right) recordField("transaction.ownershipAndLegal.propertyRightType", right, "public");
  }

  const hukouSchool = quotes.hukouSchool?.trim();
  if (hukouSchool) {
    if (/无户口|没户口|没有户口/.test(hukouSchool)) {
      recordField("transaction.ownershipAndLegal.hukouStatus", "none", "public", hukouSchool);
    } else if (/户口/.test(hukouSchool)) {
      recordField(
        "transaction.ownershipAndLegal.hukouStatus",
        /迁出|可迁/.test(hukouSchool)
          ? "occupied_will_move_out_before_handover"
          : "occupied_negotiable",
        "public",
        hukouSchool,
      );
    }
    if (/学区|学位|名额/.test(hukouSchool)) {
      recordField(
        "transaction.ownershipAndLegal.schoolQuotaStatus",
        /未占|没占|没有占|可用/.test(hukouSchool)
          ? "unused"
          : /已占|占用/.test(hukouSchool)
            ? "used_available_after_date"
            : "unknown",
        "public",
        hukouSchool,
      );
    }
  }

  const mortgageLease = quotes.mortgageLease?.trim();
  if (mortgageLease) {
    if (/无抵押|没抵押|没有抵押|无贷款/.test(mortgageLease)) {
      recordField("transaction.ownershipAndLegal.mortgageStatus", "none", "consult_authorized");
    } else if (/抵押|按揭|贷款/.test(mortgageLease)) {
      recordField(
        "transaction.ownershipAndLegal.mortgageStatus",
        /自筹|自行解押|自己还/.test(mortgageLease)
          ? "has_mortgage_seller_clears"
          : "has_mortgage_needs_buyer_downpayment",
        "consult_authorized",
        mortgageLease,
      );
    }
    if (/空置/.test(mortgageLease)) {
      recordField("transaction.ownershipAndLegal.leaseStatus", "vacant", "public");
    } else if (/自住/.test(mortgageLease)) {
      recordField("transaction.ownershipAndLegal.leaseStatus", "owner_occupied", "public");
    } else if (/出租|租客|租约/.test(mortgageLease)) {
      recordField(
        "transaction.ownershipAndLegal.leaseStatus",
        /放弃/.test(mortgageLease) ? "leased_waiver_obtained" : "leased_active_contract",
        "public",
        mortgageLease,
      );
    }
  }

  const included = quotes.includedItems?.trim();
  if (included) {
    if (/不含车位|无车位|没车位/.test(included))
      recordField("transaction.pricing.includesParkingSpace", false, "public");
    else if (/含车位|带车位|送车位/.test(included))
      recordField("transaction.pricing.includesParkingSpace", true, "public");
    if (/家具|家电/.test(included)) {
      recordField("transaction.pricing.includesFurnitureAppliances", !/不含/.test(included));
      recordField("unit.decorationAndSystems.includedFurnitureAndAppliances", included);
    }
  }

  if (quotes.showingTime?.trim()) {
    recordField(
      "transaction.transactionTermsAndShowing.showingAvailability",
      quotes.showingTime.trim(),
      "consult_authorized",
    );
  }

  const profile = deepMergeRecord(existingProfile || {}, patch);
  const fieldMeta: Record<string, ProvenanceMeta> = {
    ...(existingMeta || {}),
    ...metaPatch,
  };
  return { profile, fieldMeta, changedPaths };
}

export interface PropertyDisplayRow {
  label: string;
  value: string;
  source?: string;
}

export interface PropertyDisplaySection {
  key: string;
  title: string;
  rows: PropertyDisplayRow[];
}

const VERIFICATION_TAG: Record<string, string> = {
  seller_self_reported: "卖家提供",
  seller_confirmed_in_consult: "卖家核实",
  catalog_imported: "楼盘参考",
  developer_document: "开发商口径",
  ops_verified: "运营核验",
};

const ORIENTATION_TEXT: Record<string, string> = {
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

const FLOOR_ZONE_TEXT: Record<string, string> = {
  ground: "底层",
  low: "低区",
  middle: "中区",
  high: "高区",
  top: "顶层",
  duplex_or_basement: "复式/带地下室",
};

const KITCHEN_TEXT: Record<string, string> = {
  u_shaped: "U型厨房",
  l_shaped: "L型厨房",
  single_wall: "一字型厨房",
  galley_double_wall: "双一字厨房",
  island: "中岛厨房",
  open_kitchen: "开放式厨房",
};

const DECORATION_TEXT: Record<string, string> = {
  rough: "毛坯",
  simple: "简装",
  refined: "精装",
  luxury: "豪装",
  needs_full_renovation: "待翻新",
};

const DEED_TEXT: Record<string, string> = {
  under_2_years: "不满二",
  over_2_years: "满二",
  over_5_years: "满五",
};

const LEAKAGE_TEXT: Record<string, string> = {
  none_known: "暂无渗漏记录",
  repaired_previously: "曾有渗漏已维修",
  existing_issue: "存在渗漏/返潮待处理",
  pending_inspection: "待现场核实",
};

/**
 * 将五层标准档案按模块格式化为前端可直接渲染的中文展示分组，
 * 自动按 visibility 裁剪，避免任何私密字段或内部枚举名暴露到界面。
 */
export function formatPropertySections(
  record: CanonicalPropertyRecord,
  visibility: VisibilityLevel = "public",
): PropertyDisplaySection[] {
  const safe = projectPropertyByVisibility(record, visibility);
  const meta = safe.fieldMeta || {};
  const tag = (path: string) => {
    const v = meta[path]?.verification;
    return v ? VERIFICATION_TAG[v] : undefined;
  };

  const sections: PropertyDisplaySection[] = [];
  const pushSection = (key: string, title: string, rows: PropertyDisplayRow[]) => {
    const valid = rows.filter((r) => r.value.trim().length > 0);
    if (valid.length) sections.push({ key, title, rows: valid });
  };

  // 1. 户型与分空间（厨房/卫浴/阳台/朝向）
  const spaceRows: PropertyDisplayRow[] = [];
  const ori = safe.floorplan?.overallTraits?.primaryOrientation;
  if (ori && ORIENTATION_TEXT[ori]) {
    spaceRows.push({
      label: "朝向与通透",
      value:
        safe.floorplan?.overallTraits?.southNorthThrough && ori !== "south_north"
          ? `${ORIENTATION_TEXT[ori]}（南北通透）`
          : ORIENTATION_TEXT[ori],
      source: tag("floorplan.overallTraits.primaryOrientation"),
    });
  }
  const floor = safe.unit.floor;
  if (floor?.exactFloor || floor?.floorZone || floor?.totalFloors) {
    const parts = [
      floor.exactFloor ? `${floor.exactFloor}层` : undefined,
      floor.floorZone ? FLOOR_ZONE_TEXT[floor.floorZone] : undefined,
      floor.totalFloors ? `共${floor.totalFloors}层` : undefined,
    ].filter(Boolean);
    if (parts.length)
      spaceRows.push({
        label: "楼层",
        value: parts.join(" / "),
        source: tag("unit.floor.floorZone"),
      });
  }
  if (safe.building?.hasElevator !== undefined) {
    spaceRows.push({
      label: "电梯与梯户",
      value: safe.building.hasElevator
        ? safe.building.elevatorToHouseholdRatio
          ? `有电梯（${safe.building.elevatorToHouseholdRatio}）`
          : "有电梯"
        : "无电梯",
      source: tag("building.hasElevator"),
    });
  }
  const kitchen = safe.floorplan?.rooms?.kitchen;
  if (kitchen) {
    const kParts = [
      kitchen.layoutType ? KITCHEN_TEXT[kitchen.layoutType] : undefined,
      kitchen.hasWindow === true ? "明厨有窗" : kitchen.hasWindow === false ? "暗厨" : undefined,
      kitchen.gasConnected === true
        ? "通天然气"
        : kitchen.gasConnected === false
          ? "未通燃气"
          : undefined,
    ].filter(Boolean);
    const val = kParts.length ? kParts.join("，") : kitchen.workflowZoneNote || "";
    if (val)
      spaceRows.push({
        label: "厨房",
        value: val,
        source:
          tag("floorplan.rooms.kitchen.layoutType") || tag("floorplan.rooms.kitchen.hasWindow"),
      });
  }
  const baths = safe.floorplan?.rooms?.bathrooms;
  if (baths?.length) {
    const b = baths[0]!;
    const bParts = [
      b.hasWindow === true ? "明卫" : b.hasWindow === false ? "暗卫" : undefined,
      b.dryWetSeparation === "three_way"
        ? "三分离"
        : b.dryWetSeparation === "two_way_glass_or_wall"
          ? "干湿分离"
          : b.dryWetSeparation === "none"
            ? "未干湿分离"
            : undefined,
    ].filter(Boolean);
    const val = bParts.length ? bParts.join("，") : b.doorAlignmentIssue || "";
    if (val)
      spaceRows.push({ label: "卫生间", value: val, source: tag("floorplan.rooms.bathrooms") });
  }
  const balcony = safe.floorplan?.rooms?.balcony;
  if (balcony?.count || balcony?.structureType || balcony?.hasWaterAndDrain !== undefined) {
    const bParts = [
      balcony.count ? `${balcony.count === 2 ? "双阳台" : `${balcony.count}个阳台`}` : undefined,
      balcony.structureType === "enclosed"
        ? "已封窗"
        : balcony.structureType === "cantilevered_open"
          ? "未封闭"
          : undefined,
      balcony.hasWaterAndDrain ? "有上下水" : undefined,
    ].filter(Boolean);
    if (bParts.length)
      spaceRows.push({
        label: "阳台",
        value: bParts.join("，"),
        source: tag("floorplan.rooms.balcony.count"),
      });
  }
  pushSection("spaces", "户型与分空间", spaceRows);

  // 2. 装修、采光与房况核实
  const conditionRows: PropertyDisplayRow[] = [];
  const dec = safe.unit.decorationAndSystems;
  if (dec?.decorationLevel && DECORATION_TEXT[dec.decorationLevel]) {
    conditionRows.push({
      label: "装修现状",
      value: [
        DECORATION_TEXT[dec.decorationLevel],
        dec.renovationYear ? `${dec.renovationYear}年装修` : undefined,
      ]
        .filter(Boolean)
        .join("，"),
      source: tag("unit.decorationAndSystems.decorationLevel"),
    });
  }
  if (dec?.includedFurnitureAndAppliances) {
    conditionRows.push({ label: "留存家具家电", value: dec.includedFurnitureAndAppliances });
  }
  const risk = safe.unit.livingConditionAndRisks;
  if (risk?.sunlightAndObstruction) {
    conditionRows.push({
      label: "采光与遮挡",
      value: risk.sunlightAndObstruction,
      source: tag("unit.livingConditionAndRisks.sunlightAndObstruction"),
    });
  }
  if (risk?.noiseAssessment) {
    conditionRows.push({
      label: "早晚噪声",
      value: risk.noiseAssessment,
      source: tag("unit.livingConditionAndRisks.noiseAssessment"),
    });
  }
  const leakageLabel = risk?.leakageOrMoldHistory
    ? LEAKAGE_TEXT[risk.leakageOrMoldHistory]
    : undefined;
  if (leakageLabel) {
    conditionRows.push({
      label: "渗漏与维修",
      value: leakageLabel,
      source: tag("unit.livingConditionAndRisks.leakageOrMoldHistory"),
    });
  }
  pushSection("condition", "装修与房况核实", conditionRows);

  // 3. 小区环境、车位与物业
  const commRows: PropertyDisplayRow[] = [];
  const env = safe.community?.environmentAndSite;
  if (env?.pedestrianVehicleSeparation && env.pedestrianVehicleSeparation !== "unknown") {
    commRows.push({
      label: "人车分流",
      value:
        env.pedestrianVehicleSeparation === "full"
          ? "人车分流"
          : env.pedestrianVehicleSeparation === "partial_ground_emergency_only"
            ? "基本人车分流（地面少量应急车位）"
            : "非人车分流",
      source: tag("community.environmentAndSite.pedestrianVehicleSeparation"),
    });
  }
  if (env?.landscapeAndAmenities?.landscapeStyle) {
    commRows.push({ label: "小区环境", value: env.landscapeAndAmenities.landscapeStyle });
  }
  if (safe.community?.parkingAndGarage?.evChargingPrewiredRatio) {
    commRows.push({
      label: "车位与充电",
      value: safe.community.parkingAndGarage.evChargingPrewiredRatio,
      source: tag("community.parkingAndGarage.evChargingPrewiredRatio"),
    });
  }
  const pm = safe.community?.propertyManagementAndSecurity;
  if (pm?.propertyFeeYuanPerSqmMonth !== undefined || pm?.managementCompany) {
    const pParts = [
      pm.managementCompany,
      pm.propertyFeeYuanPerSqmMonth !== undefined
        ? `${pm.propertyFeeYuanPerSqmMonth}元/㎡/月`
        : undefined,
      pm.energyOrTechSystemFeeYuanPerSqmMonth !== undefined
        ? `能源费${pm.energyOrTechSystemFeeYuanPerSqmMonth}元/㎡/月`
        : undefined,
    ].filter(Boolean);
    commRows.push({
      label: "物业与费用",
      value: pParts.join("，"),
      source: tag("community.propertyManagementAndSecurity.propertyFeeYuanPerSqmMonth"),
    });
  }
  pushSection("community", "小区环境与物业", commRows);

  // 4. 权属与交易条件
  const txRows: PropertyDisplayRow[] = [];
  const own = safe.transaction?.ownershipAndLegal;
  const deedLabel = own?.deedHoldingPeriod ? DEED_TEXT[own.deedHoldingPeriod] : undefined;
  if (deedLabel) {
    txRows.push({
      label: "产证年限",
      value: own?.isSoleFamilyHousing ? `${deedLabel}唯一` : deedLabel,
      source: tag("transaction.ownershipAndLegal.deedHoldingPeriod"),
    });
  }
  if (own?.hukouStatus && own.hukouStatus !== "unknown") {
    txRows.push({
      label: "户口情况",
      value:
        own.hukouStatus === "none"
          ? "无户口"
          : own.hukouStatus === "occupied_will_move_out_before_handover"
            ? "有户口，交房前迁出"
            : "有户口，具体协商",
    });
  }
  if (own?.schoolQuotaStatus && own.schoolQuotaStatus !== "unknown") {
    txRows.push({
      label: "学区名额",
      value:
        own.schoolQuotaStatus === "unused"
          ? "名额未占用"
          : own.schoolQuotaStatus === "used_available_after_date"
            ? "名额已占用"
            : "不适用",
    });
  }
  if (own?.leaseStatus && own.leaseStatus !== "unknown") {
    txRows.push({
      label: "居住与租赁",
      value:
        own.leaseStatus === "vacant"
          ? "空置"
          : own.leaseStatus === "owner_occupied"
            ? "自住"
            : own.leaseStatus === "leased_waiver_obtained"
              ? "出租中（已弃优先权）"
              : "带租约",
    });
  }
  if (safe.transaction?.pricing?.includesParkingSpace !== undefined) {
    txRows.push({
      label: "是否含车位",
      value: safe.transaction.pricing.includesParkingSpace ? "包含车位" : "不含车位",
    });
  }
  if (safe.transaction?.transactionTermsAndShowing?.showingAvailability) {
    txRows.push({
      label: "可看房时段",
      value: safe.transaction.transactionTermsAndShowing.showingAvailability,
    });
  }
  pushSection("transaction", "权属与交易条件", txRows);

  // 5. 卖家咨询核实问答沉淀
  const qaList = safe.transaction?.verifiedQaHistory || [];
  if (qaList.length) {
    pushSection(
      "verifiedQa",
      "已核实问答",
      qaList.slice(-5).map((qa) => ({
        label: qa.question || "核实说明",
        value: qa.answer,
        source: qa.answeredBy === "ops" ? "运营核验" : "卖家核实",
      })),
    );
  }

  return sections;
}
