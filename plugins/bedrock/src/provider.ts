import { createAmazonBedrock } from "@ai-sdk/amazon-bedrock";
import { createAmazonBedrockAnthropic } from "@ai-sdk/amazon-bedrock/anthropic";
import { APICallError } from "@ai-sdk/provider";
import { type AthenaPluginApi, PluginSettingsError } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { withCacheMarks } from "../../../shared/anthropic-cache";
import { bearer } from "../../../shared/bearer";
import { checkKey } from "../../../shared/check-key";
import { publicCatalogs } from "../../../shared/public-catalogs";
import { record } from "../../../shared/record";
import { describeModels, modelsFromCatalog, outputLimit } from "../../../shared/vendor-models";
import {
  createAiSdkProvider,
  PLACEHOLDER_KEY,
  type SdkContext,
  type VendorRules,
} from "../../../shared/ai-sdk/provider";
import manifest from "../athena-plugin.json";
import { claudePrefix, families } from "./data/families";

const supports = ["responses", "chat"] as const;
const modelsDev = "amazon-bedrock";

function regionOf(settings: Record<string, unknown>) {
  const region = manifest.settings.region.options.find(({ value }) => value === settings.region);
  if (!region) throw new Error("region_required");
  return region;
}

function modelParts(id: string) {
  if (families.some((prefix) => id.startsWith(prefix))) return { base: id, profile: "" };
  const dot = id.indexOf(".");
  const base = id.slice(dot + 1);
  if (dot > 0 && families.some((prefix) => base.startsWith(prefix)))
    return { base, profile: id.slice(0, dot) };
  return undefined;
}

function isClaude(id: string) {
  return modelParts(id)?.base.startsWith(claudePrefix) === true;
}

function profileOrder(region: string): string[] {
  const geo = region.split("-")[0]!;
  const local =
    region === "ap-northeast-1"
      ? ["jp", "apac"]
      : region === "ap-southeast-2"
        ? ["au", "apac"]
        : geo === "ap"
          ? ["apac"]
          : [geo];
  return [...local, "global", ""];
}

const rules: VendorRules = {
  toolChoice: "any",
  structuredOutput: "schema",
  sampling: true,
  images: true,
  files: false,
  strictTools: false,
};

// The Anthropic adapter rewrites Bedrock's HTTP errors into Anthropic's format.
// Preserve the original response for the shared refusal handler, which redacts keys.
function vendorFetch(context: SdkContext): typeof fetch {
  const send = context.fetch(bearer);
  return async (input, init) => {
    const response = await send(input, init);
    if (!response.ok) {
      const responseHeaders: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        responseHeaders[key] = value;
      });
      throw new APICallError({
        message: "bedrock_http_error",
        url: String(input),
        requestBodyValues: undefined,
        statusCode: response.status,
        responseHeaders,
        responseBody: await response.text(),
        isRetryable: response.status === 429 || response.status >= 500,
      });
    }
    return response;
  };
}

function probeBody(text: string): Record<string, unknown> {
  try {
    return record(JSON.parse(text));
  } catch {
    return {};
  }
}

export function createBedrockProvider(api: AthenaPluginApi) {
  const catalogs = publicCatalogs(api);
  const address = (settings: Record<string, unknown>) => regionOf(settings).origin;
  const language = (id: string, context: SdkContext) => {
    const options = {
      apiKey: PLACEHOLDER_KEY,
      region: regionOf(context.settings).value,
      baseURL: context.baseUrl,
      fetch: vendorFetch(context),
    };
    return isClaude(id)
      ? createAmazonBedrockAnthropic(options).languageModel(id)
      : createAmazonBedrock(options).languageModel(id);
  };

  async function selectedModels(context: SdkContext, asked: boolean) {
    catalogs.warm(asked);
    const entries = await modelsFromCatalog({ catalogs, modelsDev });
    const order = profileOrder(regionOf(context.settings).value);
    const selected = new Map<string, { id: string; rank: number }>();
    for (const { id, npm } of entries) {
      if (npm?.endsWith("/mantle")) continue;
      const parts = modelParts(id);
      if (!parts) continue;
      const rank = order.indexOf(parts.profile);
      if (rank < 0) continue;
      const existing = selected.get(parts.base);
      if (!existing || rank < existing.rank) selected.set(parts.base, { id, rank });
    }
    return [...selected.values()].map(({ id }) => ({
      id,
      kinds: [...supports],
    }));
  }

  return createAiSdkProvider(api, {
    id: "bedrock",
    address,
    language,
    rules: (model) =>
      isClaude(model)
        ? {
            ...rules,
            files: true,
            toolCallIds: /^[A-Za-z0-9_-]+$/,
            cache: withCacheMarks,
          }
        : rules,
    async listModels(context, { asked }) {
      return describeModels(await selectedModels(context, asked), {
        catalogs,
        vendor: { modelsDev },
        supports,
      });
    },
    async maxOutputTokens(model) {
      const limit = await outputLimit({ catalogs, modelsDev, model });
      if (limit === undefined && isClaude(model)) throw new Error("output_limit_unknown");
      return limit;
    },
    async check(context) {
      const models = await selectedModels(context, true).catch(() => {
        throw new PluginSettingsError("vendor_unavailable");
      });
      if (!models.length) throw new PluginSettingsError("vendor_unavailable");
      let errorType: string | undefined;
      await checkKey(
        async () => {
          const send = (model: { id: string }) =>
            context.fetch(bearer)(
              `${context.baseUrl}/model/${encodeURIComponent(model.id)}/converse`,
              {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: "{}",
              },
            );
          let response = await send(models[0]!);
          for (const model of models.slice(1, 5)) {
            if (response.status !== 403) break;
            await response.body?.cancel();
            response = await send(model);
          }
          // AWS JSON protocols can report the error code in this header.
          errorType = response.headers.get("x-amzn-errortype")?.split(":")[0];
          // Bedrock's invalid-key response uses a capital M.
          if (response.status === 403) {
            const text = await response.text();
            const body = probeBody(text);
            if (typeof body.Message === "string")
              throw new PluginSettingsError("key_rejected", body.Message);
            return new Response(text, {
              status: response.status,
              headers: response.headers,
            });
          }
          return response;
        },
        {
          accepts: (status, body) =>
            status === 400 && (errorType ?? probeBody(body).type) === "ValidationException",
        },
      );
    },
  });
}
