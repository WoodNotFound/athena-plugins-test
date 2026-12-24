import { canServeImage } from "./image-generation/eligibility";
import type { ModelCategory } from "./model-category";
import {
  CATEGORY_KIND,
  type ProviderModel,
  type ProviderAbility,
  type RequestKind,
} from "./model-provider";

/**
 * What a place that takes a model can ask of it. Needs add up: a plugin's
 * `modelChoice` field declares them as `needs`, a model category has its own.
 */
export const MODEL_NEEDS = [
  "text",
  "image",
  "tools",
  "vision",
  "embedding",
  "decision",
  "listen",
  "voice",
] as const;

export type ModelNeed = (typeof MODEL_NEEDS)[number];

export const CATEGORY_NEEDS: Record<ModelCategory, readonly ModelNeed[]> = {
  thinking: ["text", "tools"],
  instant: ["text", "tools"],
  vision: ["text", "vision"],
  // Finding a memory calls tools.
  memory: ["text", "tools"],
  guard: ["text"],
  image: ["image"],
  decision: ["decision"],
  embedding: ["embedding"],
  listen: ["listen"],
  voice: ["voice"],
};

const NEED_KIND: Record<ModelNeed, RequestKind> = {
  text: "responses",
  tools: "responses",
  vision: "responses",
  image: "images",
  embedding: "embeddings",
  decision: "decisions",
  listen: "transcribe",
  voice: "speech",
};

/** Why a model does not fit. */
export type UnmetNeed =
  | "unsupported_category"
  | "model_lacks_text"
  | "model_lacks_image_output"
  | "model_lacks_tools"
  | "model_lacks_vision"
  | "embedding_dimensions"
  /** It may well fit, but nothing has shown its vectors to be the right size. */
  | "embedding_unverified";

type Provider = { supports: readonly ProviderAbility[] };

/**
 * What is known of a capability: seen in use first, then what the public
 * catalogs say. A model added by hand is not held to the catalogs. `undefined`
 * is unknown, which never rules a model out.
 */
function known(
  model: ProviderModel,
  key: "text" | "tools" | "vision" | "imageOutput",
): boolean | undefined {
  const { capabilities } = model;
  const observed = key === "tools" || key === "vision" ? capabilities[key] : undefined;
  if (observed !== undefined || model.manual) return observed;
  const { catalog } = capabilities;
  // Two catalogs that disagree leave it open, whatever value was kept.
  if (!catalog || catalog.conflicts?.includes(key)) return undefined;
  // Listed as drawing, with no word of text: it only draws.
  if (key === "text" && catalog.text === undefined && catalog.imageOutput) return false;
  return catalog[key];
}

function serves(provider: Provider, model: ProviderModel, kind: RequestKind): boolean {
  return provider.supports.includes(kind) && (!model.kinds || model.kinds.includes(kind));
}

function lacking(model: ProviderModel, need: ModelNeed): UnmetNeed | undefined {
  switch (need) {
    case "text":
      return known(model, "text") === false ? "model_lacks_text" : undefined;
    case "tools":
      return known(model, "tools") === false ? "model_lacks_tools" : undefined;
    case "vision":
      return known(model, "vision") === false ? "model_lacks_vision" : undefined;
    case "image":
      return known(model, "imageOutput") === false ? "model_lacks_image_output" : undefined;
    case "embedding": {
      const { embeddingDimensions } = model.capabilities;
      if (embeddingDimensions === 1024) return undefined;
      if (embeddingDimensions !== undefined) return "embedding_dimensions";
      // Not by "text": a catalog may call vectors that.
      return known(model, "tools") || known(model, "imageOutput")
        ? "unsupported_category"
        : "embedding_unverified";
    }
    default:
      return undefined;
  }
}

/** The first of `needs` this model does not meet. */
export function unmetNeed(
  provider: Provider,
  model: ProviderModel,
  needs: readonly ModelNeed[],
): UnmetNeed | undefined {
  for (const need of needs) {
    const served =
      need === "image" ? canServeImage(provider, model) : serves(provider, model, NEED_KIND[need]);
    if (!served) return "unsupported_category";
  }
  for (const need of needs) {
    const reason = lacking(model, need);
    if (reason) return reason;
  }
  return undefined;
}

/** Why a model does not fit a category; a category names its request kind. */
export function unmetForCategory(
  provider: Provider,
  model: ProviderModel,
  category: ModelCategory,
): UnmetNeed | undefined {
  const served =
    category === "image"
      ? canServeImage(provider, model)
      : serves(provider, model, CATEGORY_KIND[category]);
  if (!served) return "unsupported_category";
  for (const need of CATEGORY_NEEDS[category]) {
    const reason = lacking(model, need);
    if (reason) return reason;
  }
  return undefined;
}

/**
 * Whether a list shows a model: one that fits, one that may, and one the
 * person added by hand, which then says what is wrong with it.
 */
export function listsModel(
  model: Pick<ProviderModel, "manual">,
  unmet: UnmetNeed | undefined,
): boolean {
  return !unmet || unmet === "embedding_unverified" || model.manual === true;
}

/** Whether a provider can have a model for every need, whatever it lists. */
export function servesNeeds(provider: Provider, needs: readonly ModelNeed[]): boolean {
  return needs.every((need) =>
    need === "image" ? canServeImage(provider) : provider.supports.includes(NEED_KIND[need]),
  );
}
