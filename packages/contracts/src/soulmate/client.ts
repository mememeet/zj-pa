import type {
  CaseParticipantCredit,
  CreditSummary,
  OpsCreditAccount,
  OpsCreditAppeal,
  SystemMessageSummary,
} from "./credit.js";
import type { CanonicalPropertyRecord, ProvenanceMeta } from "./property-schema.js";

export * from "./credit.js";
export * from "./mandates.js";

export type Role = "buyer" | "seller" | "broker";
export interface Assistant {
  id: string;
  role: Role;
  name: string;
  facts: Record<string, string>;
  buyer_private?: { id: string; fields: Record<string, string> };
  buyer_changes?: { id?: string; fields?: Record<string, string> };
  draft: string;
  updated_at: string;
}
export interface Memory {
  id: string;
  assistant_id: string | null;
  body: string;
}
export interface Connection {
  id: string;
  label: string;
  settings: {
    baseUrl: string;
    model: string;
    execution?: "local" | "cloud";
    localRuntime?: "codex" | "openai-compatible";
    contextWindow?: number;
    thinkingMode?: "enabled" | "disabled";
    reasoningEffort?: "low" | "high" | "max";
    maxTokens?: number;
    webSearch?: boolean;
  };
  assistant_ids: string[];
}
export type BrokerRoleType = "agency" | "individual";
export type BrokerCertType = "national_broker" | "national_associate" | "local_card";
export type BrokerMaterialSlot =
  | "id_card_front"
  | "id_card_back"
  | "face_snapshot"
  | "qualification_cert"
  | "business_license"
  | "agency_filing"
  | "employment_proof";
export type BrokerReturnField = BrokerMaterialSlot | "basic_info";
export interface BrokerMaterialRef {
  id: string;
  slot: BrokerMaterialSlot;
  file_id: string;
  name: string;
  mime: string;
  size_bytes: number;
  uploaded_at?: string;
}
export interface BrokerCheckItem {
  code: string;
  label: string;
  status: "passed" | "warning" | "failed";
  detail: string;
}
export interface BrokerAuthorityLink {
  id: string;
  label: string;
  url: string;
  scope: "national" | "agency";
}
export interface BrokerVerificationReport {
  provider?: string;
  checked_at?: string;
  broker_type?: BrokerRoleType;
  overall_status?: "passed" | "warning" | "failed";
  risk_level?: "low" | "medium" | "high";
  identity?: {
    status: "passed" | "warning" | "failed";
    ocr_name?: string;
    id_masked?: string;
    valid_until?: string;
    gender?: string;
    liveness_score?: number | null;
    face_match_score?: number | null;
    checks?: BrokerCheckItem[];
    warnings?: string[];
    blockers?: string[];
  };
  qualification?: {
    status: "passed" | "warning" | "failed";
    cert_type?: BrokerCertType | "";
    cert_type_label?: string;
    cert_no?: string;
    holder_name?: string;
    name_matched?: boolean;
    valid_until?: string;
    authority_status?: string;
    authority_links?: BrokerAuthorityLink[];
    checks?: BrokerCheckItem[];
    warnings?: string[];
    blockers?: string[];
  };
  agency?: {
    status: "passed" | "warning" | "failed" | "skipped";
    company_name?: string;
    store_name?: string;
    credit_code?: string;
    filing_no?: string;
    enterprise_status?: string;
    business_scope_matched?: boolean;
    authority_links?: BrokerAuthorityLink[];
    checks?: BrokerCheckItem[];
    warnings?: string[];
    blockers?: string[];
  };
  warnings?: string[];
  blockers?: string[];
  authority_links?: BrokerAuthorityLink[];
}
export interface BrokerProfile {
  account_id?: string;
  name: string;
  city: string;
  status: "pending" | "approved" | "returned" | "rejected" | "suspended" | string;
  broker_type?: BrokerRoleType;
  phone?: string;
  service_area?: string;
  years_experience?: number | null;
  organization?: string;
  store_name?: string;
  license_credit_code?: string;
  filing_no?: string;
  id_card_masked?: string;
  id_card_valid_until?: string;
  cert_type?: BrokerCertType | "";
  cert_no?: string;
  cert_valid_until?: string;
  materials?: Partial<Record<BrokerMaterialSlot, BrokerMaterialRef>>;
  verification?: BrokerVerificationReport;
  return_fields?: BrokerReturnField[];
  submission_count?: number;
  submitted_at?: string;
  reviewed_at?: string;
  applied_at?: string;
  covenant_version?: string;
  review_note?: string;
  verification_ref?: string;
}
export interface OpsBrokerSummary {
  account_id: string;
  name: string;
  city: string;
  service_area?: string;
  broker_type: BrokerRoleType;
  phone?: string;
  years_experience?: number | null;
  organization?: string;
  store_name?: string;
  license_credit_code?: string;
  filing_no?: string;
  id_card_masked?: string;
  cert_type?: BrokerCertType | "";
  cert_no?: string;
  cert_valid_until?: string;
  status: "pending" | "approved" | "returned" | "rejected" | "suspended";
  review_note?: string;
  return_fields?: BrokerReturnField[];
  verification_status?: "passed" | "warning" | "failed" | "";
  verification_risk?: "low" | "medium" | "high" | "";
  verification_provider?: string;
  submission_count?: number;
  submitted_at?: string;
  reviewed_at?: string;
  applied_at?: string;
  updated_at?: string;
  material_slots?: BrokerMaterialSlot[];
}
export interface OpsReviewEvent {
  id: number;
  decision: string;
  reason: string;
  meta?: {
    return_fields?: BrokerReturnField[];
    broker_type?: BrokerRoleType;
    submission_no?: number;
    risk_level?: string;
  };
  created_at: string;
}
export interface OpsSubmissionHistory {
  id: string;
  broker_id: string;
  submission_no: number;
  broker_type: BrokerRoleType;
  payload: Record<string, unknown>;
  verification: BrokerVerificationReport;
  created_at: string;
}
export interface OpsBrokerDetail {
  affectedClients?: {
    clientId: string;
    clientNo?: number;
    source: "mandate" | "journey" | "handoff" | "match";
    sourceId: string;
    interruptedAt: string;
  }[];
  mode: "production" | "isolated";
  broker: BrokerProfile;
  history: OpsSubmissionHistory[];
  events: OpsReviewEvent[];
}
export interface OpsDealSummary {
  id: string;
  target_kind: "broker_match" | "direct_connect";
  target_id: string;
  listing_title: string;
  deal_price_wan: number;
  commission_cents: number;
  proposed_by: "buyer" | "seller" | "broker";
  buyer_confirmed: boolean;
  seller_confirmed: boolean;
  buyer_applies: boolean;
  seller_applies: boolean;
  buyer_payment_status: string;
  seller_payment_status: string;
  version?: number;
  disputed?: boolean;
  buyer_due_at?: string | null;
  seller_due_at?: string | null;
  buyer_due_cents?: number;
  seller_due_cents?: number;
  buyer_refund_cents?: number;
  seller_refund_cents?: number;
  status: "proposed" | "disputed" | "confirmed_unpaid" | "confirmed_free" | "paid" | "no_deal";
  created_at: string;
  updated_at: string;
}
export interface OpsHome {
  mode: "production" | "isolated";
  stats: {
    pending: number;
    approved: number;
    returned: number;
    rejected: number;
    suspended: number;
    total: number;
    pendingListings: number;
    activeCases: number;
    restrictedAccounts?: number;
    expelledAccounts?: number;
    pendingAppeals?: number;
    pendingDeals?: number;
  };
  brokers: OpsBrokerSummary[];
  listings: Listing[];
  cases: Journey[];
  credits?: OpsCreditAccount[];
  appeals?: OpsCreditAppeal[];
  deals?: OpsDealSummary[];
}
export interface Bootstrap {
  brokerReviewer?: boolean;
  overview?: { name: string };
  review?: { seat: Role | "ops"; isolated: boolean };
  ops?: { allowed: boolean; mode: "production" | "isolated" };
  credit?: CreditSummary;
  system_messages?: SystemMessageSummary;
  localRunner?: boolean;
  localCodex?: { ready: boolean; model: string };
  bridgeTicket?: string;
  signalKey?: string;
  assistants: Assistant[];
  preferences: {
    lastAssistant?: string;
    appearance?: string;
    notifications?: boolean;
  };
  memories: Memory[];
  connections: Connection[];
}
export interface Asset {
  id: string;
  name: string;
  mime: string;
  size_bytes: number;
  file_id: string;
  cloud_path: string;
}
export interface CatalogUnit {
  code: string;
  rooms: number;
  halls: number;
  baths: number;
  min: number;
  max: number;
}
export interface CatalogPhoto {
  original?: string;
  url?: string;
  caption?: string;
  kind?: string;
  note?: string;
}
export interface PropertyFit {
  basis?: string[];
  tier: "match" | "pending" | "similar";
  reason?: string;
  missing?: string[];
  checks?: string[];
  rooms?: number;
  area?: number;
  largest?: number;
}
export interface CatalogItem {
  fit?: PropertyFit;
  availability?: string;
  units?: CatalogUnit[] | null;
  guide?: {
    name: string;
    facts: Record<string, string>;
    units: CatalogUnit[];
    link?: string;
    citation: string;
  } | null;
  focus_id?: string;
  focus_kind?: string;
  photoCount?: number;
  focusMedia?: CatalogPhoto[];
  kind?: string;
  area_max_sqm?: number;
  pending?: boolean;
  ord?: number;
  block?: string;
  station?: string;
  cover_kind?: string;
  attributes?: {
    subdistrict?: string;
    station?: string;
    gcj02?: { latitude: number; longitude: number; verified?: boolean };
    [key: string]: unknown;
  };
  key: string;
  title?: string;
  name?: string;
  city?: string;
  district?: string;
  bedrooms?: number;
  price_min_wan?: number;
  area_min_sqm?: number;
  cover_url?: string;
  source_as_of?: string;
  source?: { url?: string };
  media?: CatalogPhoto[];
}
export interface BrokerBoardItem {
  id: string;
  offered?: boolean;
  assigned?: boolean;
  demand_id: string;
  revision: number;
  summary: Record<string, string>;
}
export interface Demand {
  id: string;
  revision: number;
  fields: Record<string, string>;
  handoff?: { id: string; city: string; broker_name?: string };
  offers: { id: string; name: string }[];
}
export type ListingEvidence =
  | {
      kind: "asset";
      assetId: string;
      name: string;
      mime: string;
      uploaded: boolean;
    }
  | {
      kind: "text";
      reference: string;
    };
export interface Listing {
  photoCount?: number;
  fit?: PropertyFit;
  brokerPosted?: boolean;
  deedVerified?: boolean;
  id: string;
  title: string;
  city: string;
  area: string;
  rooms: string;
  price_wan: number;
  facts: string;
  profile?: Partial<CanonicalPropertyRecord>;
  field_meta?: Record<string, ProvenanceMeta>;
  evidence?: ListingEvidence | null;
  revision: number;
  status?: string;
}
export interface Journey {
  id: string;
  title: string;
  revision: number;
  side: Role;
  status: string;
  price_wan: number;
  data: Record<string, unknown>;
  messages: { id: string; body: string; kind: string }[];
  evidence: { kind: string; reference: string }[];
  participant_credits?: CaseParticipantCredit[];
  payment_due_at?: string | null;
}
export interface Proposal {
  action?: string;
  id: string;
  label: string;
  status: "pending" | "confirmed" | "rejected" | "expired";
  summary: { label: string; value: string }[];
}
export interface AgentJob {
  id: string;
  kind: string;
  status: string;
  error?: string;
  lease_until?: string;
}
export interface SellerHome {
  id: string;
  revision: number;
  listing_id?: string | null;
  body: {
    intake?: boolean;
    title?: string;
    city?: string;
    area?: string;
    block?: string;
    community?: string;
    rooms?: string;
    size?: string;
    netWan?: number;
    askingWan?: number;
    unclassifiedWan?: number;
    price?: number;
    facts?: string;
    features?: string;
    plan?: string;
    photoAssetIds?: string[];
    videoAssetIds?: string[];
    documentAssetIds?: string[];
    orientation?: string;
    floor?: string;
    decoration?: string;
    transport?: string;
    surroundings?: string;
    viewingTime?: string;
    evidence_ref?: string;
    profile?: Partial<CanonicalPropertyRecord>;
    fieldMeta?: Record<string, ProvenanceMeta>;
  };
}

export function privateHomes(drafts: SellerHome[] = []) {
  return drafts.filter((d) => !d.listing_id);
}

// Match administrative prefixes only. A district can also be part of a community name.
function homeLocation({ city, area, block, community }: SellerHome["body"]) {
  const address = community?.replace(/[\s·，,]+/g, "").replace(/^.{2,8}?(?:省|自治区)/, "") || "";
  const cityName = city?.trim().replace(/市$/, "") || "";
  const district = area?.trim().replace(/[区县市旗]$/, "") || "";
  const suffix = /^(新区|区|市|县|旗)/;
  const startsWithDistrict = (text: string) =>
    !!district && text.startsWith(district) && suffix.test(text.slice(district.length));
  const hasCity =
    !!cityName &&
    address.startsWith(cityName) &&
    (address.startsWith(`${cityName}市`) || startsWithDistrict(address.slice(cityName.length)));
  const street = hasCity ? address.slice(cityName.length).replace(/^市/, "") : address;
  const hasArea = startsWithDistrict(street);
  const rest = hasArea ? street.slice(district.length).replace(suffix, "") : street;
  return [!hasCity && city, !hasArea && area, block && !rest.startsWith(block) && block, community]
    .filter(Boolean)
    .join(" · ");
}

export function homeSummary({ body: b }: SellerHome) {
  const area = [b.area, b.block, b.community].filter(Boolean).join(" · ");
  const location = [b.city, area].filter(Boolean).join(" · ");
  return {
    visible:
      !b.intake ||
      !!b.community ||
      !!b.viewingTime ||
      !!(area && (b.rooms || b.size || b.netWan || b.askingWan || b.unclassifiedWan || b.price)) ||
      !!(b.photoAssetIds?.length || b.videoAssetIds?.length || b.documentAssetIds?.length),
    title: b.intake || !b.title || b.title === location ? homeLocation(b) : b.title,
    layout: [b.size, b.rooms].filter(Boolean).join(" · "),
    publicFields: {
      title: b.title || location,
      city: b.city,
      area: b.area || b.block || b.community,
      rooms: b.rooms,
      price: b.askingWan ?? (b.intake ? undefined : b.price),
      facts: [b.size, b.features, b.facts].filter(Boolean).join(" · "),
    },
  };
}
export function submitHome(home: SellerHome, values: Record<string, string>) {
  return {
    draft: home.id,
    revision: home.revision,
    review: {
      ...values,
      price: Number(values.price),
      ...(home.body.profile ? { profile: home.body.profile } : {}),
      ...(home.body.fieldMeta ? { fieldMeta: home.body.fieldMeta } : {}),
    },
    data: {
      identity_confirmed: true,
      rights_confirmed: true,
      share_confirmed: true,
    },
  };
}
export interface Thread {
  credit?: CreditSummary;
  system_messages?: SystemMessageSummary;
  propertyHistory?: CatalogItem[];
  lastSearch?: {
    messageId: string;
    hasPublished?: boolean;
    fields?: { city?: string; area?: string; size?: string; rooms?: string; budget?: string };
    districts?: string[];
    kind?: string;
  };
  propertyCards?: {
    metroTarget?: string;
    metroMessageId?: string;
    messageId: string;
    items: CatalogItem[];
    applied?: { city?: string; district?: string; bedrooms?: number };
    query?: string;
  };
  proposals?: Proposal[];
  jobs?: AgentJob[];
  steps?: {
    job_id: string;
    execution_id: string;
    tool_name: string;
    status: string;
  }[];
  assistant: Assistant;
  messages: {
    id: string;
    kind: "user" | "assistant" | "event";
    body: string;
    parts: unknown[];
  }[];
  runs: { id: string; status: string; error?: string; lease_until?: string }[];
  assets: Asset[];
  business: {
    demand?: Demand;
    list?: Listing[];
    questions?: {
      id: string;
      title: string;
      question: string;
      answer?: string;
    }[];
    brokerDraft?: Record<string, string>;
    broker?: BrokerProfile;
  };
  journeys: {
    drafts?: SellerHome[];
    cases: Journey[];
    brokers: { id: string; name: string; city: string }[];
  };
}

export interface OverviewSource {
  id: string;
  domain: "anjia";
  role: Role;
  name: string;
  city: string;
  facts: Record<string, string>;
  updatedAt: string;
  messageCount: number;
  topic?: string;
  lastMessageAt: string | null;
  pending: number;
  failed: number;
}
export interface OverviewResult {
  kind: "route" | "summary" | "permission" | "choice" | "notice" | "chat" | "space";
  turnId: string;
  reply?: string;
  domain?: string;
  label?: string;
  assistantId?: string;
  created?: boolean;
  text?: string;
  forwardId?: string;
  historyOnly?: boolean;
  purpose?: "route" | "permission";
  sourceName?: string;
  scopes?: ("messages" | "memory")[];
  choices?: OverviewSource[];
  sources?: OverviewSource[];
}
export interface OverviewState {
  draftScope?: string;
  name: string;
  sources: OverviewSource[];
  messages: {
    id: string;
    kind: "user" | "assistant";
    body: string;
    payload: OverviewResult;
  }[];
  grants: {
    id: string;
    assistantId: string;
    scopes: string[];
    duration: string;
    expiresAt: string;
    active: boolean;
    revoked: boolean;
  }[];
  domains?: {
    id: string;
    label: string;
    short: string;
    icon: string;
    available: boolean;
  }[];
}
export interface OverviewPrivate {
  source: OverviewSource;
  scopes: string[];
  messages?: { id: string; kind: string; body: string }[];
  memories?: { id: string; body: string }[];
}

export function intakeSummary({ assistant, business }: Pick<Thread, "assistant" | "business">) {
  const d = business.demand;
  const change =
    d?.id && assistant.buyer_changes?.id === d.id ? assistant.buyer_changes.fields : undefined;
  const fields: Record<string, string> = {
    ...assistant.facts,
    ...d?.fields,
    ...change,
  };
  const { city, area, rooms, size, budget } = fields;
  const location = [city, area].filter(Boolean).join("");
  const criteria = [rooms, size, budget].filter(Boolean).join(" · ");
  const broker = business.broker;
  const draft = business.brokerDraft;
  const service = {
    city: broker?.city,
    name: broker?.name,
    organization: broker?.organization,
    ...draft,
  };
  const serviceLocation = [service.city, draft?.area].filter(Boolean).join("");
  const editable = !broker || broker.status === "returned" || broker.status === "rejected";
  return {
    location,
    criteria,
    fields,
    change,
    serviceLocation,
    service,
    editable,
    started: !!(broker || serviceLocation || service.name || service.organization),
  };
}
