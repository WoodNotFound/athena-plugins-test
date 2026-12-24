import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { AthenaPluginApi } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import type {
  ModelCapabilities,
  ProviderModel,
  RequestKind,
} from "@phi-ai/athena-plugin-sdk/model-provider";
import {
  createAiSdkProvider,
  PLACEHOLDER_KEY,
  type SdkContext,
} from "../../../shared/ai-sdk/provider";
import { optionalBearer } from "../../../shared/bearer";
import { checkKey } from "../../../shared/check-key";
import { publicCatalogs } from "../../../shared/public-catalogs";
import { record } from "../../../shared/record";
import { describeModels } from "../../../shared/vendor-models";

const supports = ["responses", "chat", "embeddings"] as const;

/** By address and model; asked again after a restart. */
const thinking = new Map<string, boolean>();
const thinkingKey = (context: SdkContext, id: string) => `${context.baseUrl} ${id}`;

/** Ollama refuses a request that sets how hard to think for a model that cannot. */
async function withoutIdleEffort(context: SdkContext, body: unknown) {
  if (typeof body !== "string") return body as RequestInit["body"];
  const { reasoning_effort, ...request } = record(JSON.parse(body));
  if (reasoning_effort === undefined || typeof request.model !== "string") return body;
  const key = thinkingKey(context, request.model);
  if (!thinking.has(key)) await describe(context, request.model);
  return thinking.get(key) ? body : JSON.stringify(request);
}

function sdk(context: SdkContext) {
  const send = context.fetch(optionalBearer);
  return createOpenAICompatible({
    name: "ollama",
    apiKey: PLACEHOLDER_KEY,
    baseURL: context.baseUrl,
    fetch: async (url, init) =>
      send(url, {
        ...init,
        body: await withoutIdleEffort(context, init?.body),
      }),
    supportsStructuredOutputs: true,
    includeUsage: true,
  });
}

// Ollama's native endpoints sit alongside its OpenAI-compatible /v1.
function native(context: SdkContext, path: string, init?: RequestInit) {
  return context.fetch(optionalBearer, { aside: true })(context.baseUrl.slice(0, -3) + path, init);
}

async function entries(context: SdkContext, path: string) {
  const response = await native(context, path);
  if (!response.ok) throw new Error(`models_http_${response.status}`);
  const body = record(await response.json());
  if (!Array.isArray(body.models)) throw new Error("invalid_model_list");
  return body.models.map(record);
}

async function runningContexts(context: SdkContext) {
  const models = await entries(context, "/api/ps").catch(() => []);
  const contexts = new Map<string, number>();
  for (const { name, context_length } of models) {
    if (typeof name === "string" && typeof context_length === "number" && context_length > 0)
      contexts.set(name, context_length);
  }
  return contexts;
}

async function describe(context: SdkContext, id: string) {
  const facts: Partial<ModelCapabilities> = {};
  const kinds: RequestKind[] = [...supports];
  try {
    const response = await native(context, "/api/show", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: id }),
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      return { id, facts, kinds };
    }
    const { capabilities } = record(await response.json());
    if (!Array.isArray(capabilities)) return { id, facts, kinds };
    thinking.set(thinkingKey(context, id), capabilities.includes("thinking"));
    facts.vision = capabilities.includes("vision");
    facts.tools = capabilities.includes("tools");
    kinds.length = 0;
    if (capabilities.includes("completion") || facts.vision || facts.tools)
      kinds.push("responses", "chat");
    if (capabilities.includes("embedding")) kinds.push("embeddings");
  } catch {
    // A failed show leaves this model's abilities unknown.
  }
  return { id, facts, kinds };
}

export function createOllamaProvider(api: AthenaPluginApi) {
  const catalogs = publicCatalogs(api);

  async function listModels(context: SdkContext): Promise<ProviderModel[]> {
    const tags = await entries(context, "/api/tags");
    const ids = tags.flatMap(({ name }) => (typeof name === "string" ? [name] : []));
    const contexts = runningContexts(context);
    const models = [];
    for (let start = 0; start < ids.length; start += 4) {
      models.push(
        ...(await Promise.all(ids.slice(start, start + 4).map((id) => describe(context, id)))),
      );
    }
    const running = await contexts;
    return describeModels(
      models.map((model) => ({
        ...model,
        facts: { ...model.facts, contextWindow: running.get(model.id) },
      })),
      { catalogs, vendor: {}, supports },
    );
  }

  return createAiSdkProvider(api, {
    id: "ollama",
    address: { field: "baseUrl", path: "/v1" },
    language: (id, context) => sdk(context)(id),
    embedding: {
      model: (id, context) => sdk(context).embeddingModel(id),
      size: { ollama: { dimensions: 1024 } },
    },
    rules: {
      toolChoice: "any",
      structuredOutput: "schema",
      sampling: true,
      images: true,
      files: false,
      strictTools: false,
    },
    listModels,
    check: (context) => checkKey(() => native(context, "/api/tags")),
  });
}
