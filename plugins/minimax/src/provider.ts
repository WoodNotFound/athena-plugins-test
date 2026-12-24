import { createMiniMax } from "@ai-sdk/minimax";
import type { AthenaPluginApi } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import type { RequestKind } from "@phi-ai/athena-plugin-sdk/model-provider";
import {
  createAiSdkProvider,
  PLACEHOLDER_KEY,
  type SdkContext,
} from "../../../shared/ai-sdk/provider";
import { bearer } from "../../../shared/bearer";
import { checkKey } from "../../../shared/check-key";
import { publicCatalogs } from "../../../shared/public-catalogs";
import { siteOf } from "../../../shared/site-field";
import { imageFetch, modelIds } from "../../../shared/site-provider";
import { describeModels, outputLimit } from "../../../shared/vendor-models";
import { imageModels } from "./data/image-models";

const sites = { cn: "https://api.minimax.cn", intl: "https://api.minimax.io" };
const catalogsBySite = { cn: "minimax-cn", intl: "minimax" };
const supports = ["responses", "chat", "image"] as const;
const chatKey = { key: "apiKey", name: "x-api-key" } as const;
const mediaBase = (context: SdkContext) => new URL(context.baseUrl).origin + "/v1";

function sdk(context: SdkContext, image = false) {
  return createMiniMax({
    apiKey: PLACEHOLDER_KEY,
    baseURL: context.baseUrl,
    imageBaseURL: mediaBase(context),
    fetch: image ? imageFetch(context) : context.fetch(chatKey),
  });
}

export function createMiniMaxProvider(api: AthenaPluginApi) {
  const catalogs = publicCatalogs(api);
  return createAiSdkProvider(api, {
    id: "minimax",
    address: (settings) => sites[siteOf(settings)] + "/anthropic/v1",
    language: (id, context) => sdk(context)(id),
    image: {
      model: (id, context) => sdk(context, true).imageModel(id),
      settings: (request) => ({
        options: {
          minimax: {
            area: request.imageSize === "0.5K" ? undefined : request.imageSize,
          },
        },
        downgraded: [
          ...(request.imageSize === "0.5K" ? ["imageSize"] : []),
          ...(["quality", "background", "outputFormat"] as const).filter(
            (field) => request[field] !== undefined,
          ),
        ],
      }),
    },
    rules: {
      toolChoice: "auto",
      structuredOutput: "none",
      sampling: true,
      images: false,
      files: false,
      strictTools: false,
    },
    async maxOutputTokens(model, context) {
      const limit = await outputLimit({
        catalogs,
        modelsDev: catalogsBySite[siteOf(context.settings)],
        model,
      });
      if (limit === undefined) throw new Error("output_limit_unknown");
      return limit;
    },
    async listModels(context, { asked }) {
      catalogs.warm(asked);
      const ids = await modelIds(context, mediaBase(context) + "/models");
      const models = [...new Set([...ids, ...imageModels])].map((id) => ({
        id,
        facts: { vision: false },
        ...(imageModels.includes(id) && { kinds: ["image"] as RequestKind[] }),
      }));
      return describeModels(models, {
        catalogs,
        vendor: { modelsDev: catalogsBySite[siteOf(context.settings)] },
        supports,
        imageApis: ["native"],
      });
    },
    check: (context) => checkKey(() => context.fetch(bearer)(mediaBase(context) + "/models")),
  });
}
