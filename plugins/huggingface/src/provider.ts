import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { AthenaPluginApi } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import type { ProviderModel } from "@phi-ai/athena-plugin-sdk/model-provider";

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

const supports = ["responses", "chat"] as const;

export function createHuggingFaceProvider(api: AthenaPluginApi) {
  const catalogs = publicCatalogs(api);
  const sdk = (context: SdkContext) =>
    createOpenAICompatible({
      apiKey: PLACEHOLDER_KEY,
      baseURL: context.baseUrl,
      fetch: context.fetch(bearer),
      name: "huggingface",
      includeUsage: true,
      supportsStructuredOutputs: true,
    });

  async function listModels(
    context: SdkContext,
    { asked }: { asked: boolean },
  ): Promise<ProviderModel[]> {
    catalogs.warm(asked);
    const { entries } = await modelList(context.fetch(bearer)(`${context.baseUrl}/models`));
    return describeModels(
      entries.flatMap((item) => {
        if (typeof item.id !== "string") return [];
        const { input_modalities, output_modalities } = record(item.architecture);
        if (Array.isArray(output_modalities) && !output_modalities.includes("text")) return [];
        return [
          {
            id: item.id,
            facts: {
              ...(Array.isArray(input_modalities) && {
                vision: input_modalities.includes("image"),
              }),
            },
          },
        ];
      }),
      { catalogs, vendor: { modelsDev: "huggingface" }, supports },
    );
  }

  return createAiSdkProvider(api, {
    id: "huggingface",
    address: () => "https://router.huggingface.co/v1",
    language: (id, context) => sdk(context)(id),
    rules: {
      toolChoice: "any",
      structuredOutput: "schema",
      sampling: true,
      images: true,
      files: false,
      strictTools: false,
    },
    listModels,
    // Anyone may read the list. An empty request costs nothing, and the token
    // is looked at before the request is.
    check: (context) =>
      checkKey(
        () =>
          context.fetch(bearer)(`${context.baseUrl}/chat/completions`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "{}",
          }),
        { accepts: (status) => status === 400 || status === 422 },
      ),
  });
}
