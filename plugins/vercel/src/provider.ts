import { createGateway } from "@ai-sdk/gateway";
import type { AthenaPluginApi } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import type { ProviderModel, RequestKind } from "@phi-ai/athena-plugin-sdk/model-provider";

import { modelList } from "../../../shared/site-provider";
import { bearer } from "../../../shared/bearer";
import { checkKey } from "../../../shared/check-key";
import { publicCatalogs } from "../../../shared/public-catalogs";
import { record } from "../../../shared/record";
import {
  createAiSdkProvider,
  PLACEHOLDER_KEY,
  type SdkContext,
} from "../../../shared/ai-sdk/provider";
import { describeModels } from "../../../shared/vendor-models";

const supports = ["responses", "chat", "embeddings", "image"] as const;

export function createVercelProvider(api: AthenaPluginApi) {
  const catalogs = publicCatalogs(api);
  const sdk = (context: SdkContext) =>
    createGateway({
      apiKey: PLACEHOLDER_KEY,
      baseURL: context.baseUrl,
      fetch: context.fetch(bearer),
    });

  async function listModels(
    context: SdkContext,
    { asked }: { asked: boolean },
  ): Promise<ProviderModel[]> {
    catalogs.warm(asked);
    const { entries } = await modelList(
      context.fetch(bearer)(new URL("/v1/models", context.baseUrl)),
    );
    return describeModels(
      entries.flatMap((item) => {
        if (typeof item.id !== "string" || !item.id) return [];
        const tags = Array.isArray(item.tags) ? item.tags : [];
        const kinds: RequestKind[] = [];
        if (item.type === "language") {
          kinds.push("responses", "chat");
          if (tags.includes("image-generation")) kinds.push("image");
        } else if (item.type === "embedding") {
          kinds.push("embeddings");
        } else if (item.type === "image") {
          kinds.push("image");
        }
        if (!kinds.length) return [];
        const input = record(item.modalities).input;
        return [
          {
            id: item.id,
            kinds,
            facts: {
              ...(Array.isArray(input) && { vision: input.includes("image") }),
              ...(tags.includes("tool-use") && { tools: true }),
              ...(typeof item.context_window === "number" &&
                item.context_window > 0 && {
                  contextWindow: item.context_window,
                }),
            },
          },
        ];
      }),
      {
        catalogs,
        vendor: { modelsDev: "vercel" },
        supports,
        imageApis: ["native"],
      },
    );
  }

  return createAiSdkProvider(api, {
    id: "vercel",
    address: () => "https://ai-gateway.vercel.sh/v4/ai",
    language: (id, context) => sdk(context)(id),
    embedding: {
      model: (id, context) => sdk(context).embeddingModel(id),
      size: {},
      dimensions: 1024,
    },
    image: {
      model: (id, context) => sdk(context).imageModel(id),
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
    // The public model list does not authenticate the key.
    check: (context) =>
      checkKey(() => context.fetch(bearer)(new URL("/v1/credits", context.baseUrl))),
  });
}
