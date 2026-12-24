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
import { OWN_MODELS } from "./data/own-models";

const supports = ["embeddings"] as const;
const base = "https://api.jina.ai/v1";

export function createJinaProvider(api: AthenaPluginApi) {
  const catalogs = publicCatalogs(api);
  const embedding = {
    model: (id: string, context: SdkContext) =>
      createOpenAICompatible({
        name: "jina",
        apiKey: PLACEHOLDER_KEY,
        baseURL: context.baseUrl,
        fetch: context.fetch(bearer),
      }).embeddingModel(id),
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
        const outputs = Array.isArray(item.output_modalities) ? item.output_modalities : [];
        return typeof item.id === "string" &&
          item.id.startsWith(OWN_MODELS) &&
          outputs.some((output) => output === "embeddings" || output === "embedding")
          ? [{ id: item.id, kinds: [...supports], facts: { vision: false } }]
          : [];
      }),
      { catalogs, vendor: {}, supports },
    );
  }

  return createAiSdkProvider(api, {
    id: "jina",
    address: () => base,
    embedding,
    rules: {
      toolChoice: "any",
      structuredOutput: "none",
      sampling: true,
      images: false,
      files: false,
      strictTools: false,
    },
    listModels,
    check: (context) =>
      checkKey(
        () =>
          context.fetch(bearer)(`${base}/embeddings`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "{}",
          }),
        { accepts: (status) => status === 400 || status === 422 },
      ),
  });
}
