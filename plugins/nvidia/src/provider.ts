import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { AthenaPluginApi } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import type { ProviderModel } from "@phi-ai/athena-plugin-sdk/model-provider";

import { modelList } from "../../../shared/site-provider";
import { bearer } from "../../../shared/bearer";
import { checkKey } from "../../../shared/check-key";
import { publicCatalogs } from "../../../shared/public-catalogs";
import {
  createAiSdkProvider,
  PLACEHOLDER_KEY,
  type SdkContext,
} from "../../../shared/ai-sdk/provider";
import { describeModels } from "../../../shared/vendor-models";
import { checkModels } from "./data/check-model";

const supports = ["responses", "chat", "embeddings"] as const;
const base = "https://integrate.api.nvidia.com/v1";

function client(context: SdkContext) {
  return createOpenAICompatible({
    name: "nvidia",
    apiKey: PLACEHOLDER_KEY,
    baseURL: context.baseUrl,
    fetch: context.fetch(bearer),
    includeUsage: true,
  });
}

export function createNvidiaProvider(api: AthenaPluginApi) {
  const catalogs = publicCatalogs(api);
  const language = (id: string, context: SdkContext) => client(context)(id);
  const embedding = {
    model: (id: string, context: SdkContext) => client(context).embeddingModel(id),
    size: { openaiCompatible: { dimensions: 1024 } },
  } as const;

  async function listModels(
    context: SdkContext,
    { asked }: { asked: boolean },
  ): Promise<ProviderModel[]> {
    catalogs.warm(asked);
    const { entries } = await modelList(context.fetch(bearer)(`${base}/models`));
    return describeModels(
      entries.flatMap((item) => {
        return typeof item.id === "string" && item.id.trim()
          ? [{ id: item.id, facts: { vision: false } }]
          : [];
      }),
      { catalogs, vendor: { modelsDev: "nvidia" }, supports },
    );
  }

  return createAiSdkProvider(api, {
    id: "nvidia",
    address: () => base,
    language,
    embedding,
    rules: {
      toolChoice: "any",
      structuredOutput: "json-object",
      sampling: true,
      images: false,
      files: false,
      strictTools: false,
    },
    listModels,
    // Anyone may read the list, and a request without a model is refused before
    // the key is looked at.
    async check(context) {
      let model = 0;
      const ask = async (): Promise<Response> => {
        const response = await context.fetch(bearer)(`${base}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: checkModels[model] }),
        });
        const retired = response.status === 404 || response.status === 410;
        if (!retired || ++model === checkModels.length) return response;
        await response.body?.cancel();
        return ask();
      };
      await checkKey(ask, {
        accepts: (status) => status === 400 || status === 422,
      });
    },
  });
}
