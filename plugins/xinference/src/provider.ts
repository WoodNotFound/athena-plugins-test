import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { AthenaPluginApi } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import type {
  ModelCapabilities,
  ProviderModel,
  RequestKind,
} from "@phi-ai/athena-plugin-sdk/model-provider";
import {
  createAiSdkProvider,
  PLACEHOLDER_KEY,
  type SdkContext,
} from "../../../shared/ai-sdk/provider";
import { optionalBearer } from "../../../shared/bearer";
import { checkKey } from "../../../shared/check-key";
import { publicCatalogs } from "../../../shared/public-catalogs";
import { record } from "../../../shared/record";
import { describeModels } from "../../../shared/vendor-models";

const supports = ["responses", "chat", "embeddings"] as const;

function sdk(context: SdkContext) {
  return createOpenAICompatible({
    name: "xinference",
    apiKey: PLACEHOLDER_KEY,
    baseURL: context.baseUrl,
    fetch: context.fetch(optionalBearer),
    includeUsage: true,
    supportsStructuredOutputs: true,
    // The model list does not declare supported reasoning effort values.
    transformRequestBody: ({ reasoning_effort, ...body }, warnings) => {
      if (reasoning_effort !== undefined)
        warnings?.push({ type: "unsupported", feature: "reasoning_effort" });
      return body;
    },
  });
}

export function createXinferenceProvider(api: AthenaPluginApi) {
  const catalogs = publicCatalogs(api);

  async function listModels(context: SdkContext): Promise<ProviderModel[]> {
    const response = await context.fetch(optionalBearer)(`${context.baseUrl}/models`);
    if (!response.ok) throw new Error(`models_http_${response.status}`);
    const { data } = record(await response.json());
    if (!Array.isArray(data)) throw new Error("invalid_model_list");
    const models = data.flatMap((entry) => {
      const { id, model_type, model_ability, dimensions } = record(entry);
      if (typeof id !== "string") return [];
      const facts: Partial<ModelCapabilities> = {};
      const kinds: RequestKind[] = [];
      const type = typeof model_type === "string" ? model_type.toLowerCase() : undefined;
      if (type === "embedding") {
        kinds.push("embeddings");
        if (typeof dimensions === "number" && Number.isInteger(dimensions) && dimensions > 0)
          facts.embeddingDimensions = dimensions;
      } else if (type === "llm") {
        if (Array.isArray(model_ability)) {
          facts.vision = model_ability.includes("vision");
          facts.tools = model_ability.includes("tools");
          if (model_ability.includes("chat") || facts.vision || facts.tools)
            kinds.push("responses", "chat");
        } else {
          kinds.push("responses", "chat");
        }
      } else if (type === undefined) {
        kinds.push(...supports);
      }
      return [{ id, kinds, facts }];
    });
    return describeModels(models, { catalogs, vendor: {}, supports });
  }

  return createAiSdkProvider(api, {
    id: "xinference",
    address: { field: "baseUrl", path: "/v1" },
    language: (id, context) => sdk(context)(id),
    embedding: {
      model: (id, context) => sdk(context).embeddingModel(id),
      size: { xinference: { dimensions: 1024 } },
    },
    rules: {
      toolChoice: "any",
      structuredOutput: "schema",
      sampling: true,
      images: true,
      files: false,
      strictTools: false,
    },
    listModels,
    check: (context) => checkKey(() => context.fetch(optionalBearer)(`${context.baseUrl}/models`)),
  });
}
