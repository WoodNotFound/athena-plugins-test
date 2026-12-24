import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { AthenaPluginApi } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import {
  PartialModelCatalogError,
  type RequestKind,
} from "@phi-ai/athena-plugin-sdk/model-provider";
import {
  createAiSdkProvider,
  PLACEHOLDER_KEY,
  type SdkContext,
} from "../../../shared/ai-sdk/provider";
import { bearer } from "../../../shared/bearer";
import { checkKey } from "../../../shared/check-key";
import { publicCatalogs } from "../../../shared/public-catalogs";
import { siteOf } from "../../../shared/site-field";
import { modelIds } from "../../../shared/site-provider";
import { describeModels } from "../../../shared/vendor-models";
import { siliconFlowImage, imageSettings } from "./image";

const sites = {
  cn: "https://api.siliconflow.cn/v1",
  intl: "https://api.siliconflow.com/v1",
};
const catalogsBySite = { cn: "siliconflow-cn", intl: "siliconflow" };
const supports = ["responses", "chat", "embeddings", "image"] as const;
const kinds: Record<string, RequestKind[]> = {
  chat: ["responses", "chat"],
  embedding: ["embeddings"],
  "text-to-image": ["image"],
};

function sdk(context: SdkContext) {
  return createOpenAICompatible({
    name: "siliconflow",
    apiKey: PLACEHOLDER_KEY,
    baseURL: context.baseUrl,
    fetch: context.fetch(bearer),
    includeUsage: true,
  });
}

export function createSiliconFlowProvider(api: AthenaPluginApi) {
  const catalogs = publicCatalogs(api);
  return createAiSdkProvider(api, {
    id: "siliconflow",
    address: (settings) => sites[siteOf(settings)],
    language: (id, context) => sdk(context)(id),
    embedding: {
      model: (id, context) => sdk(context).embeddingModel(id),
      size: {},
    },
    image: { model: siliconFlowImage, settings: imageSettings },
    rules: {
      toolChoice: "any",
      structuredOutput: "json-object",
      sampling: true,
      images: false,
      files: false,
      strictTools: false,
    },
    async listModels(context, { asked }) {
      catalogs.warm(asked);
      const lists = await Promise.allSettled(
        Object.entries(kinds).map(async ([subtype, kinds]) => {
          const ids = await modelIds(context, `${context.baseUrl}/models?sub_type=${subtype}`);
          return ids.map((id) => ({ id, kinds }));
        }),
      );
      const models = new Map<string, RequestKind[]>();
      const failed = lists.find((list) => list.status === "rejected");
      if (failed && lists.every((list) => list.status === "rejected")) throw failed.reason;
      for (const list of lists) {
        if (list.status !== "fulfilled") continue;
        for (const { id, kinds } of list.value)
          models.set(id, [...new Set([...(models.get(id) ?? []), ...kinds])]);
      }
      let described;
      try {
        described = await describeModels(
          [...models].map(([id, kinds]) => ({
            id,
            kinds,
            facts: { vision: false },
          })),
          {
            catalogs,
            vendor: { modelsDev: catalogsBySite[siteOf(context.settings)] },
            supports,
            imageApis: ["native"],
          },
        );
      } catch (error) {
        if (failed && error instanceof PartialModelCatalogError)
          throw new PartialModelCatalogError(error.models);
        throw error;
      }
      if (failed) throw new PartialModelCatalogError(described);
      return described;
    },
    check: (context) => checkKey(() => context.fetch(bearer)(`${context.baseUrl}/models`)),
  });
}
