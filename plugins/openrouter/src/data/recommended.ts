import type { ModelCategory } from "@phi-ai/athena-plugin-sdk/model-category";

// The recommended reasoning model.
export const thinkingModel = "openai/gpt-oss-120b";
// The recommended fast model.
export const instantModel = "openai/gpt-4o-mini";
export const visionModel = instantModel;
// The recommended embedding model: it makes 1024-dimensional vectors.
export const embeddingModel = "baai/bge-m3";
// The recommended Jev decision model.
export const decisionModel = "typesafe/jev-1.14";
// A Jev decision model a person can select, not the recommended one.
export const previewDecisionModel = "typesafe/jev-1.16";
// The recommended image-generation model.
export const imageModel = "openai/gpt-image-2";

// Catalogues checked publicly on 2026-12-22. The output_modalities=all catalog
// includes Jev rows, which the provider filters before adding its allowlist.
export const openrouterRecommended: Partial<Record<ModelCategory, string>> = {
  thinking: thinkingModel,
  memory: thinkingModel,
  instant: instantModel,
  vision: visionModel,
  embedding: embeddingModel,
  decision: decisionModel,
  image: imageModel,
};

export const openrouterDecisionModels = [decisionModel, previewDecisionModel] as const;

// The fallback catalog describes the same request endpoints and capabilities
// as the live catalog. One row per model, even when categories share it.
export const openrouterRecommendedModels = [
  {
    id: thinkingModel,
    supported_parameters: ["tools"],
    endpoints: ["/responses", "/chat/completions"],
  },
  {
    id: instantModel,
    supported_parameters: ["tools"],
    architecture: { input_modalities: ["image"] },
    endpoints: ["/responses", "/chat/completions"],
  },
  { id: embeddingModel, endpoints: ["/embeddings"] },
  {
    id: decisionModel,
    architecture: { input_modalities: ["image"] },
    endpoints: ["/decisions"],
  },
  { id: imageModel, endpoints: ["/images"] },
];
