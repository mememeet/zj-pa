import { describe, expect, it } from "vitest";
import type { CatalogItem, SellerHome } from "./client.js";
import type { CanonicalPropertyRecord } from "./property-schema.js";
import {
  buildVerifiedAnswerSyncPatch,
  buyerDemandFromFields,
  canonicalFromCatalogItem,
  canonicalFromSellerHome,
  computePropertyCompleteness,
  detectPropertyGaps,
  extractSellerStructuredPatch,
  formatPropertySections,
  isValidPropertyPath,
  projectPropertyByVisibility,
  renderPublicFactsSummary,
  setAtPath,
} from "./property-schema.js";

describe("soulmate canonical property schema & gap engine", () => {
  it("computes progressive R0/R1/R2 completeness and prioritizes unclassified price clarification", () => {
    const draft: SellerHome = {
      id: "draft-1",
      revision: 1,
      body: {
        intake: true,
        city: "示例市",
        area: "示例区",
        community: "滨江雅苑",
        size: "103平",
        rooms: "三室两厅两卫",
        unclassifiedWan: 520,
      },
    };
    const canonical = canonicalFromSellerHome(draft);
    const comp = computePropertyCompleteness(canonical);

    expect(comp.r0Ready).toBe(true);
    expect(comp.r1PublishReady).toBe(false);
    expect(comp.missingR1Fields).toContain("transaction.pricing.askingPriceWan");
    expect(comp.missingR1Fields).toContain("floorplan.overallTraits.primaryOrientation");
    expect(comp.nextRecommendedSellerQuestions[0]?.question).toContain("520万");
    expect(comp.nextRecommendedSellerQuestions.length).toBeLessThanOrEqual(3);
  });

  it("strictly strips private and consult-authorized fields by visibility level", () => {
    const full: CanonicalPropertyRecord = {
      schemaVersion: "1.0.0",
      community: {
        basic: { city: "示例市", district: "示例区", name: "示范花苑" },
      },
      building: {
        buildingNo: "8号楼",
        hasElevator: true,
        elevatorToHouseholdRatio: "两梯两户",
      },
      floorplan: {
        roomsLabel: "3室2厅2卫",
        overallTraits: { primaryOrientation: "south_north", southNorthThrough: true },
        rooms: {
          kitchen: { layoutType: "u_shaped", hasWindow: true, gasConnected: true },
        },
      },
      unit: {
        title: "示范花苑三房",
        exactDoorNumber: "802室",
        floor: { exactFloor: 8, floorZone: "middle", totalFloors: 16 },
        measuredArea: { grossAreaSqm: 126 },
        livingConditionAndRisks: {
          leakageOrMoldHistory: "none_known",
          repairAndMaintenanceNote: "去年重做卫生间美缝",
        },
      },
      transaction: {
        pricing: {
          askingPriceWan: 680,
          sellerNetTargetWan: 645,
          negotiabilityNote: "全款可谈10万",
        },
        ownershipAndLegal: {
          propertyRightType: "commodity_housing",
          deedHoldingPeriod: "over_5_years",
          isSoleFamilyHousing: true,
          mortgageStatus: "has_mortgage_seller_clears",
          evidenceRef: "CERT-SECRET-001",
        },
        transactionTermsAndShowing: {
          sellingReason: "置换急售",
          showingAvailability: "周末全天可约",
          autoReplyEnabled: true,
        },
        verifiedQaHistory: [
          {
            question: "厨房是否明厨？",
            answer: "是U型明厨，通天然气",
            answeredBy: "seller_human",
            visibility: "public",
          },
          {
            question: "抵押金额大概多少？",
            answer: "剩余约80万，可自行结清",
            answeredBy: "seller_human",
            visibility: "consult_authorized",
          },
        ],
      },
      fieldMeta: {
        "unit.exactDoorNumber": { status: "known", visibility: "private" },
        "transaction.ownershipAndLegal.mortgageStatus": {
          status: "known",
          visibility: "consult_authorized",
        },
        "floorplan.rooms.kitchen.layoutType": { status: "known", visibility: "public" },
      },
    };

    const pub = projectPropertyByVisibility(full, "public");
    expect(pub.unit.exactDoorNumber).toBeUndefined();
    expect(pub.unit.floor?.exactFloor).toBeUndefined();
    expect(pub.unit.floor?.floorZone).toBe("middle");
    expect(pub.building?.buildingNo).toBeUndefined();
    expect(pub.building?.hasElevator).toBe(true);
    expect(pub.transaction?.pricing?.askingPriceWan).toBe(680);
    expect(pub.transaction?.pricing?.sellerNetTargetWan).toBeUndefined();
    expect(pub.transaction?.pricing?.negotiabilityNote).toBeUndefined();
    expect(pub.transaction?.ownershipAndLegal?.evidenceRef).toBeUndefined();
    expect(pub.transaction?.ownershipAndLegal?.mortgageStatus).toBeUndefined();
    expect(pub.transaction?.transactionTermsAndShowing?.sellingReason).toBeUndefined();
    expect(pub.transaction?.transactionTermsAndShowing?.showingAvailability).toBeUndefined();
    expect(pub.transaction?.verifiedQaHistory).toHaveLength(1);
    expect(pub.fieldMeta?.["unit.exactDoorNumber"]).toBeUndefined();
    expect(pub.fieldMeta?.["transaction.ownershipAndLegal.mortgageStatus"]).toBeUndefined();
    expect(pub.fieldMeta?.["floorplan.rooms.kitchen.layoutType"]?.status).toBe("known");

    const consult = projectPropertyByVisibility(full, "consult_authorized");
    expect(consult.unit.exactDoorNumber).toBeUndefined();
    expect(consult.transaction?.pricing?.sellerNetTargetWan).toBeUndefined();
    expect(consult.transaction?.ownershipAndLegal?.evidenceRef).toBeUndefined();
    expect(consult.building?.buildingNo).toBe("8号楼");
    expect(consult.transaction?.ownershipAndLegal?.mortgageStatus).toBe(
      "has_mortgage_seller_clears",
    );
    expect(consult.transaction?.verifiedQaHistory).toHaveLength(2);

    const summary = renderPublicFactsSummary(full);
    expect(summary).toContain("126㎡");
    expect(summary).toContain("U型厨房(明厨)");
    expect(summary).toContain("满五唯一");
    expect(summary).not.toContain("645");
    expect(summary).not.toContain("802");
  });

  it("detects buyer-vs-property verification gaps across hard constraints and deal breakers", () => {
    const demand = buyerDemandFromFields({
      city: "示例市",
      area: "示例区",
      rooms: "三室",
      budget: "600万以内",
      preferences: "必须有电梯、明厨明卫、南北通透，避开高架噪声和漏水",
    });
    const catalogItem: CatalogItem = {
      key: "proj-1",
      title: "示例名邸",
      city: "示例市",
      district: "示例区",
      kind: "new_home_product",
      bedrooms: 3,
      area_min_sqm: 99,
      price_min_wan: 580,
      guide: {
        name: "示例名邸",
        citation: "示例资料",
        units: [],
        facts: {
          电梯: "一梯两户",
          物业费: "4.5元/㎡/月",
          容积率: "2.2",
        },
      },
    };
    const canonical = canonicalFromCatalogItem(catalogItem);
    expect(canonical.building?.hasElevator).toBe(true);
    expect(canonical.community?.propertyManagementAndSecurity?.propertyFeeYuanPerSqmMonth).toBe(
      4.5,
    );
    expect(canonical.fieldMeta?.["building.hasElevator"]?.verification).toBe("catalog_imported");

    const gaps = detectPropertyGaps(demand, canonical);
    const paths = gaps.map((g) => g.fieldPath);
    // Elevator is already known from catalog guide, so not a gap
    expect(paths).not.toContain("building.hasElevator");
    // Missing hard constraints & deal breakers should appear
    expect(paths).toContain("floorplan.overallTraits.southNorthThrough");
    expect(paths).toContain("floorplan.rooms.kitchen.hasWindow");
    expect(paths).toContain("unit.livingConditionAndRisks.noiseAssessment");
    expect(paths).toContain("unit.livingConditionAndRisks.leakageOrMoldHistory");
  });

  it("defaults verified seller answers to syncing into profile while supporting opt-out and blocking private/polluted paths", () => {
    const synced = buildVerifiedAnswerSyncPatch({
      question: "厨房是什么布局？",
      answer: "厨房是U型明厨",
      fieldPath: "floorplan.rooms.kitchen.layoutType",
      structuredValue: "u_shaped",
      answeredAt: "2026-12-16T10:00:00Z",
    });
    expect(synced.syncToProfile).toBe(true);
    expect(synced.qaEntry.visibility).toBe("public");
    expect(synced.profilePatch).toEqual({
      floorplan: { rooms: { kitchen: { layoutType: "u_shaped" } } },
    });
    expect(synced.fieldMetaPatch["floorplan.rooms.kitchen.layoutType"]).toEqual({
      status: "known",
      verification: "seller_confirmed_in_consult",
      visibility: "public",
      asOf: "2026-12-16",
      updatedBy: "seller",
    });

    const optOut = buildVerifiedAnswerSyncPatch({
      question: "可看房时间？",
      answer: "仅本周六下午方便",
      fieldPath: "transaction.transactionTermsAndShowing.showingAvailability",
      syncToProfile: false,
    });
    expect(optOut.syncToProfile).toBe(false);
    expect(optOut.qaEntry.visibility).toBe("consult_authorized");
    expect(optOut.profilePatch).toEqual({});

    const privateAttempt = buildVerifiedAnswerSyncPatch({
      question: "底价多少？",
      answer: "600万",
      fieldPath: "transaction.pricing.sellerNetTargetWan",
      structuredValue: 600,
    });
    expect(privateAttempt.profilePatch).toEqual({});
    expect(privateAttempt.qaEntry.fieldPath).toBeUndefined();

    expect(isValidPropertyPath("unit.__proto__.polluted")).toBe(false);
    expect(isValidPropertyPath("constructor.prototype.x")).toBe(false);
    const target: Record<string, unknown> = {};
    setAtPath(target, "unit.__proto__.polluted", true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("extracts multi-turn seller detail quotes via deep merge and formats calm public sections", () => {
    const turn1 = extractSellerStructuredPatch(
      {
        orientation: "南北通透，三开间朝南",
        floor: "中楼层，共16层",
        elevator: "两梯两户",
        kitchen: "U型明厨，通天然气",
        ownership: "商品房，满五唯一",
      },
      undefined,
      undefined,
      "2026-12-16",
    );
    expect(turn1.changedPaths).toContain("floorplan.rooms.kitchen.layoutType");
    const turn2 = extractSellerStructuredPatch(
      {
        bathroom: "明卫，干湿分离",
        balcony: "双阳台，已封窗，有上下水",
        communityEnv: "人车分流，中心花园",
        parking: "地下车位预留充电桩条件",
        propertyFee: "4.3元/平",
        leakage: "无渗漏记录",
        showingTime: "周末下午方便看房",
      },
      turn1.profile,
      turn1.fieldMeta,
      "2026-12-16",
    );

    const record: CanonicalPropertyRecord = {
      schemaVersion: "1.0.0",
      ...(turn2.profile as Partial<CanonicalPropertyRecord>),
      unit: {
        ...((turn2.profile.unit as CanonicalPropertyRecord["unit"]) || {}),
        exactDoorNumber: "1201室",
      },
      fieldMeta: turn2.fieldMeta,
    };

    // Kitchen from turn1 survived deep merge with turn2
    expect(record.floorplan?.rooms?.kitchen?.layoutType).toBe("u_shaped");
    expect(record.floorplan?.rooms?.kitchen?.hasWindow).toBe(true);
    expect(record.floorplan?.rooms?.balcony?.count).toBe(2);
    expect(record.community?.propertyManagementAndSecurity?.propertyFeeYuanPerSqmMonth).toBe(4.3);

    const sections = formatPropertySections(record, "public");
    const allText = sections.flatMap((s) => s.rows.map((r) => `${r.label}:${r.value}`)).join("|");
    expect(allText).toContain("厨房:U型厨房，明厨有窗，通天然气");
    expect(allText).toContain("阳台:双阳台，已封窗，有上下水");
    expect(allText).toContain("产证年限:满五唯一");
    expect(allText).toContain("人车分流:人车分流");
    expect(allText).not.toContain("1201");
    // showingAvailability is consult_authorized, so omitted in public view
    expect(allText).not.toContain("周末下午方便看房");
  });

  it("reads structured buyer dealBreakers and preference fields into symmetric demand gaps", () => {
    const demand = buyerDemandFromFields({
      city: "示例市",
      kitchenPref: "必须明厨，U型厨房",
      dealBreakers: "不要一楼，避开高架噪声",
      communityPref: "人车分流、车位可装充电桩",
    });
    expect(demand.hardConstraints.mustBrightKitchenAndBath).toBe(true);
    expect(demand.hardConstraints.mustNeedParkingOrEv).toBe(true);
    expect(demand.dealBreakers).toContain("ground_floor");
    expect(demand.dealBreakers).toContain("elevated_road_or_highway_noise");
  });
});
