import type { Thread } from "@rakazo/contracts/soulmate-client";

export interface Field {
  key: string;
  label: string;
  type?: string;
  value?: string;
  required?: boolean;
  options?: { value: string; label: string }[];
  when?: { key: string; value: string };
  sensitive?: boolean;
}
export interface Action {
  formId?: string;
  note?: string;
  submitLabel?: string;
  label: string;
  fields?: Field[];
  consent?: string;
  inline?: boolean;
  destructive?: boolean;
  publicPhotos?: string[];
  publicVideos?: string[];
  voiceGuide?: { title: string; prompt: string; fieldKey: string; collapseRest?: boolean };
  run: (values: Record<string, string>) => Promise<void>;
}
export interface Row {
  propertyKey?: string;
  key: string;
  kind:
    | "text"
    | "heading"
    | "action"
    | "brokerShare"
    | "directSetting"
    | "transit"
    | "map"
    | "checklist"
    | "image"
    | "fact"
    | "record"
    | "property"
    | "radio"
    | "connector"
    | "toggle"
    | "summary"
    | "timeline"
    | "quote"
    | "price";
  label: string;
  value?: string;
  image?: string;
  original?: string;
  group?: string;
  marker?: { latitude: number; longitude: number; id: number; title: string };
  selectable?: boolean;
  selected?: boolean;
  icon?: string;
  caption?: string;
  body?: string;
  price?: string;
  badge?: string;
  actionKey?: string;
  selectionKey?: string;
  actions?: { key: string; label: string; destructive?: boolean; primary?: boolean }[];
  steps?: { label: string; done: boolean }[];
  variant?: "primary" | "outline" | "text" | "row";
}
export interface DetailClient {
  call<T = Thread>(op: string, input?: Record<string, unknown>): Promise<T>;
}
