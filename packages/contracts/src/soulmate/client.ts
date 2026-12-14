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
  };
  assistant_ids: string[];
}
export interface Bootstrap {
  brokerReviewer?: boolean;
  overview?: { name: string };
  review?: { seat: Role | "ops"; isolated: boolean };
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
export interface Listing {
  fit?: PropertyFit;
  id: string;
  title: string;
  city: string;
  area: string;
  rooms: string;
  price_wan: number;
  facts: string;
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
  };
}

export function privateHomes(drafts: SellerHome[] = []) {
  return drafts.filter((d) => !d.listing_id);
}
export function homeSummary({ body: b }: SellerHome) {
  const area = [b.area, b.block, b.community].filter(Boolean).join(" · ");
  const location = [b.city, area].filter(Boolean).join(" · ");
  return {
    visible:
      !b.intake ||
      !!b.community ||
      !!(area && (b.rooms || b.size || b.netWan || b.askingWan || b.unclassifiedWan || b.price)) ||
      !!(b.photoAssetIds?.length || b.videoAssetIds?.length || b.documentAssetIds?.length),
    title: b.intake ? location : b.title || location,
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
    review: { ...values, price: Number(values.price) },
    data: {
      identity_confirmed: true,
      rights_confirmed: true,
      share_confirmed: true,
    },
  };
}
export interface Thread {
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
    broker?: {
      name: string;
      city: string;
      status: string;
      organization?: string;
      review_note?: string;
      verification_ref?: string;
    };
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
  kind: "route" | "summary" | "permission" | "choice" | "notice" | "chat";
  turnId: string;
  reply?: string;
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
  const editable = !broker || broker.status === "returned";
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
