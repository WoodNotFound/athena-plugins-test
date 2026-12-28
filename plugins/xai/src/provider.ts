import { createXai } from "@ai-sdk/xai";
import type { AthenaPluginApi, PluginProvider } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import {
  PartialModelCatalogError,
  type ProviderModel,
} from "@phi-ai/athena-plugin-sdk/model-provider";

import { modelList, imageFetch } from "../../../shared/site-provider";
import { bearer } from "../../../shared/bearer";
import { checkKey } from "../../../shared/check-key";
import { publicCatalogs } from "../../../shared/public-catalogs";
import {
  createAiSdkProvider,
  PLACEHOLDER_KEY,
  type SdkContext,
} from "../../../shared/ai-sdk/provider";
import { describeModels } from "../../../shared/vendor-models";
import { imageModels, unsupportedModels } from "./data/models";
import { SPEECH_MODELS } from "./data/speech";
import { createXaiSpeech, isWrongKey } from "./speech";

const supports = ["responses", "chat", "image"] as const;

export function createXaiProvider(api: AthenaPluginApi): PluginProvider {
  const catalogs = publicCatalogs(api);
  const sdk = (context: SdkContext, image = false) =>
    createXai({
      apiKey: PLACEHOLDER_KEY,
      baseURL: context.baseUrl,
      fetch: image ? imageFetch(context) : context.fetch(bearer),
    });

  async function vendorModels(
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

  async function listModels(...asked: Parameters<typeof vendorModels>): Promise<ProviderModel[]> {
    try {
      return [...(await vendorModels(...asked)), ...SPEECH_MODELS];
    } catch (error) {
      if (error instanceof PartialModelCatalogError)
        throw new PartialModelCatalogError(
          [...error.models, ...SPEECH_MODELS],
          error.stale,
          error.lacks,
        );
      throw new PartialModelCatalogError([...SPEECH_MODELS]);
    }
  }

  const provider = createAiSdkProvider(api, {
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
        rejects: isWrongKey,
      }),
  });
  return {
    ...provider,
    ...createXaiSpeech(api),
    supports: [...provider.supports, "hearLive", "hearFile", "speak"],
  };
}
