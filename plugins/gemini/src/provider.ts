import { createGoogle } from "@ai-sdk/google";
import type { EmbeddingModelV4 } from "@ai-sdk/provider";
import type { AthenaPluginApi, PluginProvider } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import {
  PartialModelCatalogError,
  type ProviderModel,
} from "@phi-ai/athena-plugin-sdk/model-provider";

import { modelList } from "../../../shared/site-provider";
import { checkKey } from "../../../shared/check-key";
import {
  createAiSdkProvider,
  PLACEHOLDER_KEY,
  type SdkContext,
} from "../../../shared/ai-sdk/provider";
import { publicCatalogs } from "../../../shared/public-catalogs";
import { describeModels, outputLimit } from "../../../shared/vendor-models";
import { SPEECH_MODELS } from "./data/speech";
import { createGeminiSpeech, hasInvalidKeyReason, secret } from "./speech";

const supports = ["responses", "chat", "embeddings", "image"] as const;

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function google(context: SdkContext) {
  return createGoogle({
    apiKey: PLACEHOLDER_KEY,
    baseURL: context.baseUrl,
    fetch: context.fetch(secret),
  });
}

function normalizedEmbedding(model: EmbeddingModelV4): EmbeddingModelV4 {
  return {
    specificationVersion: model.specificationVersion,
    provider: model.provider,
    modelId: model.modelId,
    maxEmbeddingsPerCall: model.maxEmbeddingsPerCall,
    supportsParallelCalls: model.supportsParallelCalls,
    async doEmbed(options) {
      const result = await model.doEmbed(options);
      return {
        ...result,
        embeddings: result.embeddings.map((embedding) => {
          if (embedding.length !== 1024) return embedding;
          const length = Math.hypot(...embedding);
          return length === 0 ? embedding : embedding.map((value) => value / length);
        }),
      };
    },
  };
}

export function createGeminiProvider(api: AthenaPluginApi): PluginProvider {
  const catalogs = publicCatalogs(api);

  async function listModels(
    context: SdkContext,
    { asked }: { asked: boolean },
  ): Promise<ProviderModel[]> {
    catalogs.warm(asked);
    const entries: Array<{
      id: string;
      methods: string[];
      contextWindow?: number;
    }> = [];
    let pageToken: string | undefined;
    do {
      const url = new URL(`${context.baseUrl}/models`);
      if (pageToken) url.searchParams.set("pageToken", pageToken);
      const { body, entries: models } = await modelList(context.fetch(secret)(url), "models");
      for (const item of models) {
        if (typeof item.name !== "string") continue;
        const methods = strings(item.supportedGenerationMethods);
        const id = item.name.startsWith("models/") ? item.name.slice("models/".length) : item.name;
        entries.push({
          id,
          methods,
          ...(typeof item.inputTokenLimit === "number" && {
            contextWindow: item.inputTokenLimit,
          }),
        });
      }
      pageToken =
        typeof body.nextPageToken === "string" && body.nextPageToken.length > 0
          ? body.nextPageToken
          : undefined;
    } while (pageToken);

    const speech = SPEECH_MODELS.filter(({ id }) => entries.some((entry) => entry.id === id));

    // The list does not say which models talk, draw or speak: the catalogue does.
    const vectors = new Set(
      entries.filter(({ methods }) => methods.includes("embedContent")).map(({ id }) => id),
    );
    const usable = (models: ProviderModel[]) => [
      ...models.flatMap((model) => {
        const kinds = vectors.has(model.id)
          ? model.kinds
          : model.kinds?.filter((kind) => kind !== "embeddings");
        return kinds?.length ? [{ ...model, kinds }] : [];
      }),
      ...speech,
    ];
    try {
      return usable(
        await describeModels(
          entries
            .filter(
              ({ id, methods }) =>
                !speech.some((one) => one.id === id) &&
                (vectors.has(id) || methods.includes("generateContent")),
            )
            .map(({ id, contextWindow }) => ({
              id,
              ...(vectors.has(id) && { kinds: ["embeddings"] }),
              facts: {
                contextWindow,
                ...(vectors.has(id) && { embeddingDimensions: 1024 }),
              },
            })),
          {
            catalogs,
            vendor: { modelsDev: "google" },
            supports,
            imageApis: ["native"],
          },
        ),
      );
    } catch (error) {
      if (!(error instanceof PartialModelCatalogError)) throw error;
      throw new PartialModelCatalogError(usable(error.models), error.stale, error.lacks);
    }
  }

  const provider = createAiSdkProvider(api, {
    id: "gemini",
    address: () => "https://generativelanguage.googleapis.com/v1beta",
    language: (id, context) => google(context).languageModel(id),
    embedding: {
      model: (id, context) => normalizedEmbedding(google(context).embedding(id)),
      size: { google: { outputDimensionality: 1024 } },
    },
    image: {
      model: (id, context) => google(context).imageModel(id),
      settings: (request) => ({
        options: {
          google: {
            imageConfig: {
              imageSize: request.imageSize === "0.5K" ? "512" : request.imageSize,
            },
          },
        },
        downgraded: (["quality", "background", "outputFormat"] as const).filter(
          (field) => request[field] !== undefined,
        ),
      }),
    },
    rules: {
      toolChoice: "any",
      structuredOutput: "schema",
      sampling: true,
      images: true,
      files: true,
      strictTools: false,
    },
    listModels,
    maxOutputTokens: (model) => outputLimit({ catalogs, modelsDev: "google", model }),
    check: (context) =>
      checkKey(() => context.fetch(secret)(`${context.baseUrl}/models`), {
        rejects: (status, body) => status === 400 && hasInvalidKeyReason(body),
      }),
  });
  return {
    ...provider,
    ...createGeminiSpeech(api),
    supports: [...provider.supports, "hearLive", "hearFile", "speak"],
  };
}
