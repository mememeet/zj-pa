export type RequiredTier =
  | "R0_intake_min"
  | "R1_publish_gate"
  | "R2_high_impact"
  | "R3_deep_enrichment";

export type VisibilityLevel = "private" | "consult_authorized" | "public";

export type FieldStatus =
  | "known"
  | "unknown"
  | "pending_verification"
  | "not_applicable"
  | "conflicting";

export type VerificationSource =
  | "seller_self_reported"
  | "buyer_reported"
  | "broker_reported"
  | "catalog_imported"
  | "developer_document"
  | "document_parsed"
  | "seller_confirmed_in_consult"
  | "ops_verified"
  | "field_measured";

export type CollectorRole =
  | "seller"
  | "seller_agent"
  | "buyer"
  | "buyer_agent"
  | "broker"
  | "catalog_import"
  | "document_parser"
  | "ops";

export type OwnerLayer = "community" | "building" | "floorplan" | "unit" | "transaction";

export type Orientation =
  | "south"
  | "north"
  | "east"
  | "west"
  | "south_north"
  | "east_west"
  | "southeast"
  | "southwest"
  | "northeast"
  | "northwest"
  | "multi_facing";

export interface ProvenanceMeta {
  status: FieldStatus;
  verification?: VerificationSource;
  visibility?: VisibilityLevel;
  requiredTier?: RequiredTier;
  sourceRef?: string;
  asOf?: string;
  updatedBy?: CollectorRole;
  conflictNote?: string;
  note?: string;
}

export interface RangeNumber {
  min?: number;
  max?: number;
  unit?: string;
}

export interface BrandSpec {
  item: string;
  brand?: string;
  seriesOrModel?: string;
  materialOrSpec?: string;
  includedInDelivery?: boolean;
  condition?: "brand_new" | "good" | "normal" | "needs_repair" | "unknown";
  note?: string;
}

export interface NamedNearbyItem {
  name: string;
  category?: string;
  status?: "existing" | "under_construction" | "planned" | "unknown";
  distanceMeters?: number;
  walkMinutes?: number;
  driveMinutes?: number;
  note?: string;
}

export interface AdverseFactor {
  category:
    | "traffic_noise"
    | "elevated_road_or_highway"
    | "construction_dust_noise"
    | "industrial_soil_history"
    | "substation_or_transformer"
    | "garbage_station"
    | "gas_regulator_station"
    | "pump_or_equipment_room"
    | "garage_ramp_proximity"
    | "sunlight_obstruction"
    | "adjacent_empty_lot_future_build"
    | "funeral_or_cemetery"
    | "humidity_mold_or_leakage"
    | "mixed_rough_and_fitted_renovation"
    | "subsidized_housing_adjacent"
    | "high_energy_or_property_fee"
    | "other";
  locationOrTarget?: string;
  distanceMeters?: number;
  severity?: "low" | "medium" | "high" | "unknown";
  mitigation?: string;
  verified?: boolean;
  description: string;
}

export interface MediaAsset {
  assetId?: string;
  fileId?: string;
  category:
    | "floorplan"
    | "site_plan"
    | "location_map"
    | "living_room"
    | "dining_room"
    | "kitchen"
    | "master_bedroom"
    | "secondary_bedroom"
    | "study"
    | "bathroom"
    | "balcony"
    | "window_view"
    | "entryway"
    | "lobby_and_elevator"
    | "community_garden"
    | "exterior_facade"
    | "garage_and_parking"
    | "showroom"
    | "rendering"
    | "defect_or_repair"
    | "document_redacted"
    | "other";
  captureType: "actual_photo" | "showroom_photo" | "rendering" | "diagram_or_plan" | "video";
  caption?: string;
  reviewNote?: string;
  privacyRedacted?: boolean;
  takenAt?: string;
}

export interface KitchenSpec {
  layoutType?:
    | "u_shaped"
    | "l_shaped"
    | "single_wall"
    | "galley_double_wall"
    | "island"
    | "open_kitchen"
    | "irregular"
    | "unknown";
  hasWindow?: boolean;
  orientation?: Orientation;
  windowOpeningStyle?: string;
  isOpenToLiving?: boolean;
  areaSqm?: number;
  workflowZoneNote?: string;
  fridgePlacementAndDoorConflict?: string;
  gasConnected?: boolean;
  hasGasAlarm?: boolean;
  flueAndExhaust?: string;
  appliancesAndFixtures?: BrandSpec[];
}

export interface BathroomSpec {
  role: "master_ensuite" | "guest_or_public" | "powder_room" | "unknown";
  hasWindow?: boolean;
  dryWetSeparation?: "three_way" | "two_way_glass_or_wall" | "none" | "unknown";
  hasBathtub?: boolean;
  sameFloorDrainage?: boolean;
  waterproofHeight?: string;
  ceilingMaterial?: string;
  doorAlignmentIssue?: string;
  fixtures?: BrandSpec[];
}

export interface BedroomSpec {
  role: "master" | "secondary_south" | "secondary_north" | "study_or_flex" | "other";
  orientation?: Orientation;
  areaSqm?: number;
  widthMeters?: number;
  isSuite?: boolean;
  hasWalkInCloset?: boolean;
  hasBayWindow?: boolean;
  furnitureFitNote?: string;
  doorToLivingTvWallConflict?: boolean;
  facesCorridorOrShaft?: boolean;
}

export interface BalconySpec {
  count?: number;
  orientation?: Orientation;
  depthMeters?: number;
  structureType?: "cantilevered_open" | "recessed_semi_enclosed" | "enclosed" | "mixed" | "unknown";
  enclosureAllowed?: boolean;
  hasWaterAndDrain?: boolean;
  areaCalculationRule?: string;
  hasTerrace?: boolean;
  bonusBasementAreaSqm?: number;
}

export interface CommunityProfile {
  communityKey?: string;
  basic?: {
    name?: string;
    aliases?: string[];
    city?: string;
    district?: string;
    subdistrict?: string;
    address?: string;
    fourBoundaries?: {
      east?: string;
      south?: string;
      west?: string;
      north?: string;
      redlineSetbackNote?: string;
    };
    coordinates?: {
      latitude: number;
      longitude: number;
      crs?: "GCJ-02" | "WGS-84";
      verified?: boolean;
    };
    landUseType?: string;
    landTermYears?: number;
    landStartDate?: string;
    builtYear?: number;
    deliveryDateExpected?: string;
    unifiedDelivery?: boolean;
    developmentPhases?: number;
    siteAreaSqm?: number;
    grossFloorAreaSqm?: number;
    residentialAreaSqm?: number;
    plotRatio?: number;
    buildingDensityPct?: number;
    greeningRatePct?: number;
    totalBuildings?: number;
    totalHouseholds?: number;
    commodityHouseholds?: number;
    hasSubsidizedHousing?: boolean;
    subsidizedHousingCount?: number;
    subsidizedHousingIsolationNote?: string;
    decorationConsistency?: "all_fitted" | "all_rough" | "mixed_fitted_and_rough" | "unknown";
    parties?: {
      developer?: string;
      developerBackground?: string;
      architect?: string;
      landscapeDesigner?: string;
      interiorDesigner?: string;
      contractor?: string;
    };
  };
  environmentAndSite?: {
    layoutStyle?: string;
    groundElevationMeters?: number;
    pedestrianVehicleSeparation?: "full" | "partial_ground_emergency_only" | "none" | "unknown";
    entrances?: {
      pedestrianEntranceCount?: number;
      pedestrianEntranceLocations?: string;
      vehicleEntranceCount?: number;
      vehicleEntranceLocations?: string;
      guardHouse24h?: boolean;
      taxiDropOffSpot?: boolean;
      gateSpec?: string;
    };
    roadsAndDrainage?: {
      trafficDirection?: "one_way" | "two_way" | "mixed" | "unknown";
      pavingMaterial?: string;
      drainageSystem?: string;
      fireLaneSpec?: string;
      fenceStyleAndHeight?: string;
      nightLighting?: string;
    };
    landscapeAndAmenities?: {
      landscapeStyle?: string;
      treeSpecies?: string[];
      hasClubhouse?: boolean;
      clubhouseDetails?: string;
      onSiteCommercialAreaSqm?: number;
      communityFacilities?: string[];
      accessibilityCompliant?: boolean;
    };
    sanitationAndUtilitiesPlacement?: {
      garbageStationLocation?: string;
      garbageCoolingOrOdorControl?: string;
      substationLocationsAndCapacity?: string;
      gasRegulatorLocation?: string;
      waterPumpRoomLocation?: string;
      hasSepticTank?: boolean;
      exhaustVentPlacement?: string;
    };
  };
  parkingAndGarage?: {
    totalSpaces?: number;
    parkingRatio?: string;
    undergroundSpaces?: number;
    groundSpaces?: number;
    saleableSpaces?: number;
    visitorSpaces?: number;
    accessibleSpaces?: number;
    standardSpaceDimensions?: string;
    evChargingInstalledCount?: number;
    evChargingPrewiredRatio?: string;
    basementLevels?: string;
    garageEntryClearance?: string;
    garageLaneWidthMeters?: number;
    garagePropertyTermYears?: number;
    garageManagementFeeYuanPerMonth?: number;
    garageRentYuanPerMonth?: number;
    tempParkingFeeRule?: string;
    garageSafetyAndDrainage?: string;
    nonMotorSpacesCount?: number;
    nonMotorParkingLocationAndCharging?: string;
  };
  propertyManagementAndSecurity?: {
    managementCompany?: string;
    propertyFeeYuanPerSqmMonth?: number;
    energyOrTechSystemFeeYuanPerSqmMonth?: number;
    publicUtilityIncludedInFee?: boolean;
    vacantFeePolicy?: string;
    managementOfficeLocation?: string;
    freeServices?: string[];
    paidServices?: string[];
    repairResponseSla?: string;
    elevatorFaultResponseMinutes?: number;
    emergencyPlans?: string;
    smartSecurityFeatures?: string[];
    communityRules?: {
      externalDryingRackAllowed?: boolean;
      groundFloorGardenAllowed?: boolean;
      verticalUnitMergeAllowed?: boolean;
      renovationRestrictionNote?: string;
    };
  };
  engineeringCommon?: {
    architecturalStyle?: string;
    structuralType?: string;
    constructionMethod?: string;
    seismicFortificationIntensity?: string;
    facadeMaterialAndSides?: string;
    insulationTypeAndMaterial?: string;
    windowSpec?: {
      frameMaterialAndBrand?: string;
      glassSpec?: string;
      windPressureGrade?: string;
      openingStyleByRoom?: string;
      externalShading?: string;
      soundInsulationNote?: string;
    };
    utilities?: {
      waterSupplyMode?: string;
      supplyPipeMaterial?: string;
      drainageSystem?: string;
      gasType?: "natural_gas" | "coal_gas" | "none" | "unknown";
      meterLocationsAndRemoteReading?: string;
      broadbandType?: string;
      cableAndSatelliteTv?: string;
      lightningProtection?: string;
      fireSystemSpec?: string;
    };
  };
  surroundingsAndLocation?: {
    transitMetro?: NamedNearbyItem[];
    transitBusAndShuttle?: string;
    roadsAndHighways?: NamedNearbyItem[];
    commercial?: NamedNearbyItem[];
    hospitals?: NamedNearbyItem[];
    schoolsNearby?: NamedNearbyItem[];
    schoolDistrictDisclaimer?: string;
    parksAndSports?: NamedNearbyItem[];
    civicAndGovernment?: NamedNearbyItem[];
    districtPlanningAndStatus?: string;
    surroundingMarketBenchmark?: {
      nearbyResaleAvgYuanPerSqm?: number;
      nearbyRentReference?: string;
      asOf?: string;
    };
  };
  communityAdverseFactors?: AdverseFactor[];
}

export interface BuildingProfile {
  buildingNo?: string;
  phase?: string;
  buildingType?:
    | "villa"
    | "townhouse"
    | "low_rise"
    | "mid_rise"
    | "high_rise"
    | "super_high_rise"
    | "unknown";
  totalFloors?: number;
  unitCount?: number;
  householdsInBuilding?: number;
  isSubsidizedOrMixed?: boolean;
  orientation?: Orientation;
  orientationDeviationDegrees?: string;
  entryDirection?:
    | "north_entry"
    | "south_entry"
    | "east_entry"
    | "west_entry"
    | "mixed"
    | "unknown";
  hasElevator?: boolean;
  elevatorToHouseholdRatio?: string;
  elevatorSpec?: {
    brand?: string;
    loadKg?: number;
    speedMps?: number;
    machineRoomLess?: boolean;
    directToGarage?: boolean;
    hasAccessControl?: boolean;
    powerOutageBackup?: boolean;
    shaftNoiseIsolation?: string;
  };
  lobby?: {
    hasGroundLobby?: boolean;
    groundLobbyAreaSqm?: number;
    groundLobbyHeightMeters?: number;
    groundLobbyFinish?: string;
    hasBasementLobby?: boolean;
    basementLobbyLevels?: string;
    basementLobbyFinish?: string;
    cctvFullCoverage?: boolean;
    mailboxPlacement?: string;
    accessibleRampOrSlope?: string;
  };
  spacingMeters?: {
    southMinMeters?: number;
    northMinMeters?: number;
    distanceToGarageRampMeters?: number;
    distanceToMainRoadMeters?: number;
    spacingNote?: string;
  };
  structuralAndAcoustic?: {
    standardFloorHeightMeters?: number;
    groundFloorHeightMeters?: number;
    groundFloorIndoorOutdoorElevationMm?: number;
    groundFloorIndependentDrain?: boolean;
    slabThicknessMm?: string;
    exteriorWallThicknessMm?: number;
    interiorPartitionWallSpec?: string;
    wallSoundInsulationDb?: number;
    staircaseSpec?: string;
    fireDoorSpec?: string;
  };
  specialFloors?: {
    nonStandardFloors?: string[];
    corridorFloors?: number[];
    equipmentOrRefugeFloors?: number[];
    roofAccessible?: boolean;
    roofInstallations?: string[];
  };
  buildingAdverseFactors?: AdverseFactor[];
}

export interface FloorplanProfile {
  planCode?: string;
  bedrooms?: number;
  livingRooms?: number;
  kitchens?: number;
  bathrooms?: number;
  roomsLabel?: string;
  areaRangeSqm?: RangeNumber;
  efficiencyRatePct?: number;
  sharedAreaNote?: string;
  bonusAreaNote?: string;
  isNonStandardOrAccessible?: boolean;
  positionType?: "end_unit_east" | "end_unit_west" | "middle_unit" | "whole_floor" | "unknown";
  overallTraits?: {
    primaryOrientation?: Orientation;
    southNorthThrough?: boolean;
    southFacingBays?: number;
    livingRoomStyle?: "vertical_hall" | "horizontal_hall" | "square_hall" | "irregular" | "unknown";
    livingRoomWidthMeters?: number;
    squareness?: "regular_square" | "slight_irregular" | "polygon_or_awkward" | "unknown";
    dynamicStaticSeparation?: boolean;
    bedroomPrivacyLayout?: string;
    entrywaySpec?: string;
    loadBearingWallNote?: string;
    layoutFlaws?: string[];
  };
  rooms?: {
    kitchen?: KitchenSpec;
    bathrooms?: BathroomSpec[];
    bedrooms?: BedroomSpec[];
    balcony?: BalconySpec;
  };
}

export interface UnitInstance {
  unitId?: string;
  listingKind?: "resale_seller_unit" | "new_home_unit" | "new_home_project_ref";
  title?: string;
  exactDoorNumber?: string;
  floor?: {
    exactFloor?: number;
    floorZone?: "ground" | "low" | "middle" | "high" | "top" | "duplex_or_basement" | "unknown";
    totalFloors?: number;
    ceilingHeightMeters?: number;
  };
  measuredArea?: {
    grossAreaSqm?: number;
    usableAreaSqm?: number;
    areaBasisNote?: string;
  };
  decorationAndSystems?: {
    decorationLevel?:
      | "rough"
      | "simple"
      | "refined"
      | "luxury"
      | "needs_full_renovation"
      | "unknown";
    renovationYear?: number;
    renovationStyleAndCondition?: string;
    centralAc?: BrandSpec;
    floorHeatingOrRadiator?: BrandSpec;
    freshAirSystem?: BrandSpec;
    waterTreatment?: BrandSpec;
    entryDoorAndLock?: BrandSpec;
    interiorFinishSpecs?: BrandSpec[];
    electricalCapacityKw?: number;
    inUnitSecurityAndSmart?: string;
    includedFurnitureAndAppliances?: string;
  };
  livingConditionAndRisks?: {
    sunlightAndObstruction?: string;
    windowViewDescription?: string;
    noiseAssessment?: string;
    leakageOrMoldHistory?:
      | "none_known"
      | "repaired_previously"
      | "existing_issue"
      | "pending_inspection";
    repairAndMaintenanceNote?: string;
    waterPressureAndDrainage?: string;
    indoorHumidityAndVentilation?: string;
    monthlyHoldingCostEstimateYuan?: number;
    unitHighlights?: string[];
    unitAdverseFactors?: AdverseFactor[];
  };
  media?: MediaAsset[];
}

export interface VerifiedQaEntry {
  qaId?: string;
  fieldPath?: string;
  question: string;
  answer: string;
  answeredBy: "seller_human" | "seller_agent" | "ops";
  visibility?: VisibilityLevel;
  answeredAt?: string;
}

export interface TransactionAndOwnership {
  pricing?: {
    askingPriceWan?: number;
    unitPriceYuanPerSqm?: number;
    sellerNetTargetWan?: number;
    unclassifiedPriceWan?: number;
    includesParkingSpace?: boolean;
    parkingSpacePriceNote?: string;
    includesFurnitureAppliances?: boolean;
    negotiabilityNote?: string;
  };
  ownershipAndLegal?: {
    propertyRightType?:
      | "commodity_housing"
      | "resettlement_housing"
      | "public_housing_bought"
      | "economical_housing"
      | "commercial_residential"
      | "unknown";
    deedHoldingPeriod?: "under_2_years" | "over_2_years" | "over_5_years" | "unknown";
    isSoleFamilyHousing?: boolean;
    coOwnersCount?: number;
    mortgageStatus?:
      | "none"
      | "has_mortgage_seller_clears"
      | "has_mortgage_needs_buyer_downpayment"
      | "unknown";
    seizureOrDisputeRisk?: boolean;
    hukouStatus?:
      | "none"
      | "occupied_will_move_out_before_handover"
      | "occupied_negotiable"
      | "unknown";
    schoolQuotaStatus?: "unused" | "used_available_after_date" | "not_applicable" | "unknown";
    leaseStatus?:
      | "vacant"
      | "owner_occupied"
      | "leased_waiver_obtained"
      | "leased_active_contract"
      | "unknown";
    evidenceRef?: string;
  };
  transactionTermsAndShowing?: {
    sellingPlanTimeline?: string;
    sellingReason?: string;
    handoverTimeline?: string;
    taxAllocationPreference?: "each_pays_own" | "buyer_pays_all" | "negotiable" | "unknown";
    paymentPreference?: string;
    deliveryFeesAndWarranty?: string;
    showingAvailability?: string;
    autoReplyEnabled?: boolean;
  };
  verifiedQaHistory?: VerifiedQaEntry[];
}

export interface CanonicalPropertyRecord {
  schemaVersion: "1.0.0";
  community?: CommunityProfile;
  building?: BuildingProfile;
  floorplan?: FloorplanProfile;
  unit: UnitInstance;
  transaction?: TransactionAndOwnership;
  fieldMeta?: Record<string, ProvenanceMeta>;
}

export interface BuyerDemandProfile {
  hardConstraints: {
    city: string;
    districtsOrBlocks?: string[];
    budgetWan?: RangeNumber;
    areaSqm?: RangeNumber;
    bedroomOptions?: number[];
    minBathrooms?: number;
    mustHaveElevator?: boolean;
    mustSouthNorthThrough?: boolean;
    mustBrightKitchenAndBath?: boolean;
    maxCommuteMinutes?: number;
    commuteDestination?: string;
    mustNeedParkingOrEv?: boolean;
    mustUnusedSchoolQuota?: boolean;
    maxBuildingAgeYears?: number;
    purchaseQualificationNote?: string;
  };
  softPreferences?: {
    preferredOrientations?: Orientation[];
    preferredFloorZones?: Array<"low" | "middle" | "high">;
    kitchenPreferences?: string[];
    layoutPreferences?: string[];
    communityPreferences?: string[];
    decorationPreference?:
      | "move_in_ready"
      | "acceptable_light_fix"
      | "prefer_rough_self_renovate"
      | "no_preference";
    moveInTimeline?: string;
  };
  dealBreakers?: string[];
  priorityVerificationFields?: string[];
}

export interface FieldRegistryEntry {
  path: string;
  label: string;
  layer: OwnerLayer;
  requiredTier: RequiredTier;
  visibility: VisibilityLevel;
  primaryCollectors: CollectorRole[];
  canInheritFromCatalog: boolean;
  sellerPromptHint?: string;
  buyerVerifyPromptHint?: string;
  matchedDemandKey?: string;
}

export interface PropertyCompleteness {
  r0Ready: boolean;
  r1PublishReady: boolean;
  r2CoveragePct: number;
  r3CoveragePct: number;
  missingR0Fields: string[];
  missingR1Fields: string[];
  missingR2Fields: string[];
  nextRecommendedSellerQuestions: Array<{ path: string; label: string; question: string }>;
}

export interface PropertyVerificationGap {
  fieldPath: string;
  label: string;
  reason:
    | "buyer_hard_constraint"
    | "buyer_deal_breaker"
    | "buyer_priority"
    | "buyer_soft_preference"
    | "publish_gate_missing";
  currentStatus: FieldStatus;
  suggestedQuestion: string;
  targetSide: "seller_agent_or_human" | "catalog_or_broker" | "field_visit";
}
