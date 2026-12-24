import { createDeepSeek } from "@ai-sdk/deepseek";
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

export function createDeepSeekProvider(api: AthenaPluginApi) {
  const catalogs = publicCatalogs(api);
  const language = (id: string, context: SdkContext) =>
    createDeepSeek({
      apiKey: PLACEHOLDER_KEY,
      baseURL: context.baseUrl,
      fetch: context.fetch(bearer),
    })(id);

  async function listModels(
    context: SdkContext,
    { asked }: { asked: boolean },
  ): Promise<ProviderModel[]> {
    catalogs.warm(asked);
    const { entries } = await modelList(context.fetch(bearer)(`${context.baseUrl}/models`));
    return describeModels(
      entries.flatMap((item) => {
        if (typeof item.id !== "string") return [];
        return [{ id: item.id, kinds: [...supports] }];
      }),
      { catalogs, vendor: { modelsDev: "deepseek" }, supports },
    );
  }

  return createAiSdkProvider(api, {
    id: "deepseek",
    address: () => "https://api.deepseek.com",
    language,
    rules: {
      toolChoice: "any",
      structuredOutput: "json-object",
      sampling: true,
      images: true,
      files: false,
      strictTools: false,
      separateTexts: true,
      missingReasoning: " ",
      toolNames: /^[A-Za-z0-9_-]{1,128}$/,
      imageTypes: ["image/png", "image/jpeg", "image/gif", "image/webp"],
    },
    listModels,
    check: (context) => checkKey(() => context.fetch(bearer)(`${context.baseUrl}/models`)),
  });
}
