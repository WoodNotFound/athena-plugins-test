import { createAnthropic } from "@ai-sdk/anthropic";
import { APICallError } from "@ai-sdk/provider";
import type { AthenaPluginApi } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import type { ProviderModel } from "@phi-ai/athena-plugin-sdk/model-provider";

import { modelList } from "../../../shared/site-provider";
import { withCacheMarks } from "../../../shared/anthropic-cache";
import { checkKey } from "../../../shared/check-key";
import { publicCatalogs } from "../../../shared/public-catalogs";
import { record } from "../../../shared/record";
import { describeModels } from "../../../shared/vendor-models";
import {
  createAiSdkProvider,
  PLACEHOLDER_KEY,
  type SdkContext,
} from "../../../shared/ai-sdk/provider";

const secret = { key: "apiKey", in: "header", name: "x-api-key" } as const;
const supports = ["responses", "chat"] as const;

function numberField(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

async function refusedLookup(response: Response, url: string): Promise<never> {
  const responseBody = await response.text();
  const responseHeaders: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    responseHeaders[key] = value;
  });
  throw new APICallError({
    message: `Anthropic model lookup failed with status ${response.status}`,
    url,
    requestBodyValues: undefined,
    statusCode: response.status,
    responseHeaders,
    responseBody,
    isRetryable: response.status === 429 || response.status >= 500,
  });
}

const effortNames = ["low", "medium", "high", "xhigh", "max"] as const;

function reasoningEfforts(value: unknown): readonly string[] | undefined {
  const effort = record(value);
  if (effort.supported !== true) return undefined;
  const supported = effortNames.filter((name) => record(effort[name]).supported === true);
  return supported.length > 0 ? supported : undefined;
}

function modelFacts(item: Record<string, unknown>) {
  const capabilities = record(item.capabilities);
  const imageInput = record(capabilities.image_input);
  const efforts = reasoningEfforts(capabilities.effort);
  return {
    ...(numberField(item.max_input_tokens) !== undefined && {
      contextWindow: numberField(item.max_input_tokens),
    }),
    ...(typeof imageInput.supported === "boolean" && {
      vision: imageInput.supported,
    }),
    ...(efforts && { reasoningEfforts: efforts }),
  };
}

export function createAnthropicProvider(api: AthenaPluginApi) {
  const catalogs = publicCatalogs(api);
  const limits = new Map<string, number>();
  const language = (id: string, context: SdkContext) =>
    createAnthropic({
      apiKey: PLACEHOLDER_KEY,
      baseURL: context.baseUrl,
      fetch: context.fetch(secret),
    })(id);

  async function listModels(
    context: SdkContext,
    { asked }: { asked: boolean },
  ): Promise<ProviderModel[]> {
    catalogs.warm(asked);
    const models: Array<{
      id: string;
      facts: ReturnType<typeof modelFacts>;
      kinds: (typeof supports)[number][];
    }> = [];
    let after: string | undefined;
    const seen = new Set<string>();
    do {
      const suffix = after ? `?after_id=${encodeURIComponent(after)}&limit=1000` : "?limit=1000";
      const { body, entries } = await modelList(
        context.fetch(secret)(`${context.baseUrl}/models${suffix}`),
      );
      for (const item of entries) {
        if (typeof item.id !== "string") continue;
        const output = numberField(item.max_tokens);
        if (output !== undefined) limits.set(item.id, output);
        models.push({
          id: item.id,
          kinds: [...supports],
          facts: modelFacts(item),
        });
      }
      const lastId = typeof body.last_id === "string" ? body.last_id : undefined;
      if (body.has_more !== true || !lastId || seen.has(lastId)) break;
      seen.add(lastId);
      after = lastId;
    } while (after);
    return describeModels(models, {
      catalogs,
      vendor: { modelsDev: "anthropic" },
      supports,
    });
  }

  return createAiSdkProvider(api, {
    id: "anthropic",
    address: () => "https://api.anthropic.com/v1",
    language,
    rules: {
      toolChoice: "any",
      structuredOutput: "schema",
      sampling: true,
      images: true,
      files: true,
      strictTools: false,
      toolCallIds: /^[A-Za-z0-9_-]+$/,
      cache: withCacheMarks,
    },
    listModels,
    async maxOutputTokens(model, context) {
      const known = limits.get(model);
      if (known !== undefined) return known;
      const url = `${context.baseUrl}/models/${encodeURIComponent(model)}`;
      const response = await context.fetch(secret, { aside: true })(url);
      if (!response.ok) await refusedLookup(response, url);
      const limit = numberField(record(await response.json()).max_tokens);
      if (limit === undefined) throw new Error("output_limit_unknown");
      limits.set(model, limit);
      return limit;
    },
    check: (context) => checkKey(() => context.fetch(secret)(`${context.baseUrl}/models`)),
  });
}
