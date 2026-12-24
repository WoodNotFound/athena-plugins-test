import type { ModelCategory } from "./model-category";
import type { CatalogCapabilities } from "./model-capabilities/types";
import type { ImageApi, ImageReferences } from "./image-generation/types";
import type { SpeechAbilities, SpeechJob } from "./speech";

export * from "./speech";

export type RequestKind =
  | "responses"
  | "chat"
  | "embeddings"
  | "decisions"
  | "images"
  | "images.edit"
  | "image"
  | "speech"
  | "transcribe"
  | "videos.submit"
  | "videos.status"
  | "videos.content";

/** What a provider can say it does: answer a request, or do a speech job. */
export type ProviderAbility = RequestKind | SpeechJob;

export const CATEGORY_KIND: Record<ModelCategory, RequestKind> = {
  thinking: "responses",
  instant: "responses",
  vision: "responses",
  memory: "responses",
  decision: "decisions",
  guard: "chat",
  embedding: "embeddings",
  image: "images",
  listen: "transcribe",
  voice: "speech",
};

/** What a provider says when any effort may be asked of its models. */
export const REASONING_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh"] as const;

export interface ModelCapabilities {
  /** Omitted capabilities are unknown. */
  vision?: boolean;
  tools?: boolean;
  appendOnlyTools?: boolean;
  reasoningEfforts?: readonly string[];
  /** Accepted by callers, but upstream support is determined per request. */
  reasoningEffortsAdvisory?: boolean;
  contextWindow?: number;
  /**
   * Athena keeps vectors of 1024 numbers. Leave it out when unknown: a try
   * finds out. `call` gets no size, so it asks its service for 1024 itself.
   */
  embeddingDimensions?: number;
  formats?: readonly ("responses" | "chat")[];
  box?: boolean;
  webSearch?: boolean;
  imageApis?: readonly ImageApi[];
  imageReferences?: ImageReferences;
  imageSizes?: readonly string[];
  speech?: SpeechAbilities;
  catalog?: CatalogCapabilities;
}

export interface ProviderModel {
  id: string;
  instanceId?: string;
  label?: string;
  capabilities: ModelCapabilities;
  /** What this model is known to do. Omitted when the catalog cannot tell. */
  kinds?: readonly ProviderAbility[];
  /** Added by hand to a connection; always offered in model lists. */
  manual?: true;
}

/**
 * An incomplete catalog can still resolve an already known healthy instance.
 * `stale`: nothing is missing, but some of it could not be read again.
 * `lacks`: whether models may be missing from the list, or every model is there
 * and only descriptions are missing (`capabilities.catalog.missing` says whose).
 */
export class PartialModelCatalogError extends Error {
  constructor(
    readonly models: ProviderModel[],
    readonly stale = false,
    readonly lacks: "models" | "descriptions" = "models",
  ) {
    super("catalog_unavailable");
    this.name = "PartialModelCatalogError";
  }
}

export interface TestReport {
  ok: boolean;
  ms: number;
  detail: string;
  costUsd?: number;
  error?: { code: string; message: string };
}

/** A model as a person picked it, in a category or in a plugin's setting. */
export interface Choice {
  providerId: string;
  instanceId?: string;
  model: string;
  options?: Record<string, unknown>;
}

/** What a plugin asks of another provider's model, with `providers.dispatch`. */
export interface PluginModelRequest {
  kind: RequestKind;
  /** What the model is wanted for, when no category's request led here. */
  category?: ModelCategory;
  model: string;
  body: unknown;
  headers: Headers;
  signal: AbortSignal;
}
