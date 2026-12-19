import type { CaseParticipantCredit, CreditSummary } from "@rakazo/contracts/soulmate-client";

export type Role = "buyer" | "seller" | "broker";
export interface Assistant {
  id: string;
  role: Role;
  name: string;
  facts: Record<string, string>;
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
  };
  assistant_ids: string[];
}
export interface Bootstrap {
  system_messages?: import("@rakazo/contracts/soulmate-client").SystemMessageSummary;
  review?: { seat: Role | "ops"; isolated: boolean };
  ops?: { allowed: boolean; mode: "production" | "isolated" };
  credit?: CreditSummary;
  localRunner?: boolean;
  localCodex?: { ready: boolean; model: string };
  bridgeTicket?: string;
  signalKey?: string;
  assistants: Assistant[];
  preferences: { lastAssistant?: string; appearance?: string; notifications?: boolean };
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
export interface Demand {
  id: string;
  revision: number;
  fields: Record<string, string>;
  handoff?: { id: string; city: string; broker_name?: string };
  offers: { id: string; name: string }[];
}
export interface Listing {
  id: string;
  title: string;
  city: string;
  area: string;
  rooms: string;
  price_wan: number;
  facts: string;
  revision: number;
  status?: string;
  brokerVisible?: boolean;
  consentVersion?: number;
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
export interface Thread {
  system_messages?: import("@rakazo/contracts/soulmate-client").SystemMessageSummary;
  credit?: CreditSummary;
  proposals?: Proposal[];
  jobs?: AgentJob[];
  steps?: { job_id: string; execution_id: string; tool_name: string; status: string }[];
  assistant: Assistant;
  messages: { id: string; kind: "user" | "assistant" | "event"; body: string; parts: unknown[] }[];
  runs: { id: string; status: string; error?: string; lease_until?: string }[];
  assets: Asset[];
  business: {
    demand?: Demand;
    list?: Listing[];
    questions?: { id: string; title: string; question: string; answer?: string }[];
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
    drafts?: import("@rakazo/contracts/soulmate-client").SellerHome[];
    cases: Journey[];
    brokers: { id: string; name: string; city: string }[];
  };
}
