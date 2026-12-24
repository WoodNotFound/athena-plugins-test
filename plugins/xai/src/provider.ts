import { createXai } from "@ai-sdk/xai";
import type { AthenaPluginApi } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import type { ProviderModel } from "@phi-ai/athena-plugin-sdk/model-provider";

import { modelList, imageFetch } from "../../../shared/site-provider";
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
import { imageModels, unsupportedModels } from "./data/models";

const supports = ["responses", "chat", "image"] as const;

export function createXaiProvider(api: AthenaPluginApi) {
  const catalogs = publicCatalogs(api);
  const sdk = (context: SdkContext, image = false) =>
    createXai({
      apiKey: PLACEHOLDER_KEY,
      baseURL: context.baseUrl,
      fetch: image ? imageFetch(context) : context.fetch(bearer),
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
        if (unsupportedModels.has(item.id)) return [];
        return [
          {
            id: item.id,
            ...(imageModels.has(item.id) && { kinds: ["image" as const] }),
          },
        ];
      }),
      {
        catalogs,
        vendor: { modelsDev: "xai" },
        supports,
        imageApis: ["native"],
      },
    );
  }

  return createAiSdkProvider(api, {
    id: "xai",
    address: () => "https://api.grok.com/v1",
    language: (id, context) => sdk(context)(id),
    image: {
      model: (id, context) => sdk(context, true).image(id),
      settings: (request) => {
        const resolution =
          request.imageSize === "1K" || request.imageSize === "2K"
            ? request.imageSize.toLowerCase()
            : undefined;
        return {
          options: { xai: { resolution } },
          downgraded: [
            ...(request.imageSize && !resolution ? ["imageSize"] : []),
            ...(["quality", "background", "outputFormat"] as const).filter(
              (field) => request[field] !== undefined,
            ),
          ],
        };
      },
    },
    rules: {
      toolChoice: "any",
      structuredOutput: "schema",
      sampling: true,
      images: true,
      files: false,
      strictTools: false,
      providerOptions: { xai: { store: false } },
    },
    listModels,
    check: (context) =>
      checkKey(() => context.fetch(bearer)(`${context.baseUrl}/models`), {
        rejects(status, body) {
          if (status !== 400) return false;
          try {
            const error = record(JSON.parse(body));
            return (
              error.code === "invalid-argument" &&
              typeof error.error === "string" &&
              error.error.startsWith("Incorrect API key")
            );
          } catch {
            return false;
          }
        },
      }),
  });
}
