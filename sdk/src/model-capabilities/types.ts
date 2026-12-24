export type CapabilityKey =
  | "text"
  | "vision"
  | "audio"
  | "video"
  | "imageOutput"
  | "tools"
  | "contextWindow";

export interface CatalogCapabilities {
  text?: boolean;
  vision?: boolean;
  audio?: boolean;
  video?: boolean;
  imageOutput?: boolean;
  tools?: boolean;
  contextWindow?: number;
  source?: "provider" | "both" | "openrouter" | "models.dev";
  conflicts?: CapabilityKey[];
  checkedAt?: number;
  missing?: ("openrouter" | "models.dev")[];
}

export const BOOLEAN_KEYS = ["text", "vision", "audio", "video", "imageOutput", "tools"] as const;

// Retain the output modality for cross-checking. A symbol keeps this detail
// out of the serialized catalog capability contract.
export const EMBEDDING_OUTPUT = Symbol("embedding output");

export interface CatalogEntryCapabilities extends CatalogCapabilities {
  [EMBEDDING_OUTPUT]?: true;
}

export interface OpenRouterEntry {
  id: string;
  caps: CatalogEntryCapabilities;
}

export interface ModelsDevEntry {
  id: string;
  provider: string;
  caps: CatalogEntryCapabilities;
}

export interface ModelsDevMatch {
  id: string;
  provider?: string;
  caps: CatalogEntryCapabilities;
}
