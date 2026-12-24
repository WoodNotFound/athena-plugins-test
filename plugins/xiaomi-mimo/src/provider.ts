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

const supports = ["responses", "chat"] as const;

function client(context: SdkContext) {
  return createOpenAICompatible({
    name: "xiaomi-mimo",
    apiKey: PLACEHOLDER_KEY,
    baseURL: context.baseUrl,
    fetch: context.fetch(bearer),
    includeUsage: true,
    supportsStructuredOutputs: true,
  });
}

export function createXiaomiMimoProvider(api: AthenaPluginApi) {
  const catalogs = publicCatalogs(api);
  const language = (id: string, context: SdkContext) => client(context)(id);

  async function listModels(
    context: SdkContext,
    { asked }: { asked: boolean },
  ): Promise<ProviderModel[]> {
    catalogs.warm(asked);
    const { entries } = await modelList(context.fetch(bearer)(`${context.baseUrl}/models`));
    return describeModels(
      entries.flatMap((item) => {
        return typeof item.id === "string" && item.id.trim()
          ? [{ id: item.id, kinds: [...supports] }]
          : [];
      }),
      { catalogs, vendor: { modelsDev: "xiaomi" }, supports },
    );
  }

  return createAiSdkProvider(api, {
    id: "xiaomi-mimo",
    address: { field: "baseUrl" },
    language,
    rules: {
      toolChoice: "auto",
      structuredOutput: "schema",
      sampling: true,
      images: true,
      files: false,
      strictTools: false,
    },
    listModels,
    check: (context) => checkKey(() => context.fetch(bearer)(`${context.baseUrl}/models`)),
  });
}
