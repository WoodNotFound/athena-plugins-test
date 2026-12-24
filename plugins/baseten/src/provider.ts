import { createBaseten } from "@ai-sdk/baseten";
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

export function createBasetenProvider(api: AthenaPluginApi) {
  const catalogs = publicCatalogs(api);
  const sdk = (context: SdkContext) =>
    createBaseten({
      apiKey: PLACEHOLDER_KEY,
      baseURL: context.baseUrl,
      fetch: context.fetch(bearer),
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
        return [{ id: item.id }];
      }),
      { catalogs, vendor: { modelsDev: "baseten" }, supports },
    );
  }

  return createAiSdkProvider(api, {
    id: "baseten",
    address: () => "https://inference.baseten.co/v1",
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
    check: (context) => checkKey(() => context.fetch(bearer)(`${context.baseUrl}/models`)),
  });
}
