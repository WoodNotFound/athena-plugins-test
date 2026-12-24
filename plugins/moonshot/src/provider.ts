import { createMoonshotAI } from "@ai-sdk/moonshotai";
import type { AthenaPluginApi } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { createAiSdkProvider, PLACEHOLDER_KEY } from "../../../shared/ai-sdk/provider";
import { bearer } from "../../../shared/bearer";
import { checkKey } from "../../../shared/check-key";
import { publicCatalogs } from "../../../shared/public-catalogs";
import { siteOf } from "../../../shared/site-field";
import { modelIds } from "../../../shared/site-provider";
import { describeModels } from "../../../shared/vendor-models";

const sites = {
  cn: "https://api.moonshot.cn/v1",
  intl: "https://api.moonshot.ai/v1",
};
const catalogsBySite = { cn: "moonshotai-cn", intl: "moonshotai" };
const supports = ["responses", "chat"] as const;

export function createMoonshotProvider(api: AthenaPluginApi) {
  const catalogs = publicCatalogs(api);
  return createAiSdkProvider(api, {
    id: "moonshot",
    address: (settings) => sites[siteOf(settings)],
    language: (id, context) =>
      createMoonshotAI({
        apiKey: PLACEHOLDER_KEY,
        baseURL: context.baseUrl,
        fetch: context.fetch(bearer),
      })(id),
    rules: {
      toolChoice: "any",
      structuredOutput: "schema",
      sampling: true,
      images: true,
      files: false,
      strictTools: false,
    },
    async listModels(context, { asked }) {
      catalogs.warm(asked);
      const ids = await modelIds(context, `${context.baseUrl}/models`);
      return describeModels(
        ids.map((id) => ({ id, kinds: [...supports] })),
        {
          catalogs,
          vendor: { modelsDev: catalogsBySite[siteOf(context.settings)] },
          supports,
        },
      );
    },
    check: (context) => checkKey(() => context.fetch(bearer)(`${context.baseUrl}/models`)),
  });
}
