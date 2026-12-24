import { createZai } from "@ai-sdk/zai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { AthenaPluginApi } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { ConvertError } from "@phi-ai/athena-plugin-sdk/errors";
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
import { imageFetch } from "../../../shared/site-provider";
import { describeModels, modelsFromCatalog } from "../../../shared/vendor-models";
import { pictureModels, embeddingModels } from "./data/media-models";

const sites = {
  cn: "https://open.bigmodel.cn/api/paas/v4",
  intl: "https://api.z.ai/api/paas/v4",
};
const catalogsBySite = { cn: "zhipuai", intl: "zai" };
const supports = ["responses", "chat", "embeddings", "image"] as const;

function compatible(context: SdkContext, image = false) {
  return createOpenAICompatible({
    name: "zhipu",
    apiKey: PLACEHOLDER_KEY,
    baseURL: context.baseUrl,
    fetch: image ? imageFetch(context) : context.fetch(bearer),
  });
}

export function createZhipuProvider(api: AthenaPluginApi) {
  const catalogs = publicCatalogs(api);
  return createAiSdkProvider(api, {
    id: "zhipu",
    address: (settings) => sites[siteOf(settings)],
    language: (id, context) =>
      createZai({
        apiKey: PLACEHOLDER_KEY,
        baseURL: context.baseUrl,
        fetch: context.fetch(bearer),
      })(id),
    embedding: {
      model(id, context) {
        if (siteOf(context.settings) === "intl")
          throw new ConvertError(
            "unsupported_provider_capability",
            "Zhipu embeddings are available on the China site only.",
          );
        return compatible(context).embeddingModel(id);
      },
      size: { zhipu: { dimensions: 1024 } },
    },
    image: { model: (id, context) => compatible(context, true).imageModel(id) },
    rules: {
      toolChoice: "auto",
      structuredOutput: "json-object",
      sampling: true,
      images: true,
      files: false,
      strictTools: false,
    },
    async listModels(context, { asked }) {
      catalogs.warm(asked);
      const site = siteOf(context.settings);
      const vendor = { modelsDev: catalogsBySite[site] };
      const media: { id: string; kinds: RequestKind[] }[] = [
        ...pictureModels.map((id) => ({
          id,
          kinds: ["image"] as RequestKind[],
        })),
        ...(site === "cn"
          ? embeddingModels.map((id) => ({
              id,
              kinds: ["embeddings"] as RequestKind[],
            }))
          : []),
      ];
      const listed = await modelsFromCatalog({ catalogs, ...vendor }).catch((error) => {
        if (error instanceof PartialModelCatalogError) return undefined;
        throw error;
      });
      const chat = (listed ?? [])
        .filter(({ id }) => !pictureModels.includes(id) && !embeddingModels.includes(id))
        .map(({ id }) => ({
          id,
          kinds: ["responses", "chat"] as RequestKind[],
        }));
      const models = await describeModels([...chat, ...media], {
        catalogs,
        vendor,
        supports,
        imageApis: ["native"],
      });
      if (!listed) throw new PartialModelCatalogError(models);
      return models;
    },
    check: (context) =>
      checkKey(
        () =>
          context.fetch(bearer)(`${context.baseUrl}/chat/completions`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "{}",
          }),
        { accepts: (status) => status === 400 },
      ),
  });
}
