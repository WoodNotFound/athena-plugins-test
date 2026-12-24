import { REASONING_EFFORTS } from "@phi-ai/athena-plugin-sdk/model-provider";
import {
  buildDecisionRequest,
  decisionErrorFromResponse,
  DecisionWireParseError,
  parseDecisionResponse,
  type DecisionRequest,
} from "@phi-ai/athena-plugin-sdk/decisions-wire";
import type {
  AthenaPluginApi,
  PluginAccount,
  PluginProvider,
} from "@phi-ai/athena-plugin-sdk/athena-plugin";
import type { ImageApi } from "@phi-ai/athena-plugin-sdk/image-generation";
import { fromOpenRouter } from "@phi-ai/athena-plugin-sdk/model-capabilities";
import { splitModelProviderPin } from "@phi-ai/athena-plugin-sdk/model-provider-pin";
import {
  PartialModelCatalogError,
  type ProviderModel,
  type RequestKind,
} from "@phi-ai/athena-plugin-sdk/model-provider";
import {
  DecisionRequestError,
  isDecisionRequest,
  mapDecisionResponse,
} from "../../../shared/decision-response";
import { bearer } from "../../../shared/bearer";
import { checkKey } from "../../../shared/check-key";
import { isRecord } from "../../../shared/record";
import { handedOn } from "../../../shared/refusal";
import {
  embeddingModel,
  openrouterDecisionModels,
  openrouterRecommended,
  openrouterRecommendedModels,
} from "./data/recommended";

const endpoints = {
  responses: "/api/v1/responses",
  chat: "/api/v1/chat/completions",
  embeddings: "/api/v1/embeddings",
  images: "/api/v1/images/generations",
  decisions: "/api/alpha/decisions",
} as const;
type ProviderRouting = { order: string[] } | { order: string[]; allow_fallbacks: false };

function preferenceOrder(value: unknown): string[] {
  if (typeof value !== "string") return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of value.split(",")) {
    const slug = raw.trim();
    if (slug.length === 0 || slug.length > 64 || seen.has(slug)) continue;
    seen.add(slug);
    result.push(slug);
    if (result.length === 8) break;
  }
  return result;
}

async function providerPreference(account: PluginAccount) {
  const settings = await account.settings.get();
  const order = preferenceOrder(settings.providerPreference);
  return order.length > 0 ? { order } : undefined;
}

function requestBody(body: unknown, model: string, provider: ProviderRouting | undefined) {
  if (!isRecord(body)) throw new Error("invalid_request");
  return {
    ...body,
    model,
    ...(provider ? { provider } : {}),
  };
}

function requestHeaders(input: Headers): Headers {
  const headers = new Headers(input);
  headers.delete("authorization");
  headers.set("content-type", "application/json");
  return headers;
}

function catalogCapabilities(raw: Record<string, unknown>) {
  const architecture = isRecord(raw.architecture) ? raw.architecture : {};
  const inputModalities = Array.isArray(architecture.input_modalities)
    ? architecture.input_modalities
        .map((value) =>
          typeof value === "string"
            ? value
            : isRecord(value) && typeof value.type === "string"
              ? value.type
              : undefined,
        )
        .filter((value): value is string => value !== undefined)
    : [];
  const parameters = Array.isArray(raw.supported_parameters)
    ? raw.supported_parameters.filter((value): value is string => typeof value === "string")
    : isRecord(raw.supported_parameters)
      ? Object.keys(raw.supported_parameters)
      : [];
  const endpoints = Array.isArray(raw.endpoints)
    ? raw.endpoints.filter((value): value is string => typeof value === "string")
    : [];
  const formats = Array.from(
    new Set(
      endpoints.flatMap((endpoint): ("responses" | "chat")[] =>
        endpoint.endsWith("/responses")
          ? ["responses"]
          : endpoint.endsWith("/chat/completions")
            ? ["chat"]
            : [],
      ),
    ),
  );
  const orderedFormats = (["responses", "chat"] as const).filter((format) =>
    formats.includes(format),
  );
  // Exact efforts when the catalog lists them; Athena maps a request to
  // the nearest one. Otherwise a reasoning model gets the advisory full list.
  const reasoning = isRecord(raw.reasoning) ? raw.reasoning : {};
  const supportedEfforts = Array.isArray(reasoning.supported_efforts)
    ? reasoning.supported_efforts.filter(
        (value): value is string => typeof value === "string" && value !== "",
      )
    : [];
  // The provider OpenRouter routes to may serve a smaller window than the model.
  const windows = [
    raw.context_length,
    isRecord(raw.top_provider) ? raw.top_provider.context_length : undefined,
  ].filter(
    (value): value is number => typeof value === "number" && Number.isInteger(value) && value > 0,
  );
  const catalog = fromOpenRouter(raw)?.caps;
  return {
    ...(catalog && { catalog: { ...catalog, source: "provider" as const } }),
    // A listed modality set without image is a text-only model, not unknown.
    ...(inputModalities.length > 0 ? { vision: inputModalities.includes("image") } : {}),
    ...(Array.isArray(raw.supported_parameters) || isRecord(raw.supported_parameters)
      ? { tools: parameters.includes("tools") }
      : {}),
    ...(supportedEfforts.length > 0
      ? { reasoningEfforts: supportedEfforts }
      : parameters.includes("reasoning") || parameters.includes("reasoning_effort")
        ? {
            reasoningEfforts: REASONING_EFFORTS,
            reasoningEffortsAdvisory: true,
          }
        : {}),
    ...(windows.length > 0 ? { contextWindow: Math.min(...windows) } : {}),
    ...(raw.id === embeddingModel ? { embeddingDimensions: 1024 } : {}),
    ...(orderedFormats.length > 0 ? { formats: orderedFormats } : {}),
  };
}

function catalogModel(raw: Record<string, unknown> & { id: string }): ProviderModel {
  const paths = Array.isArray(raw.endpoints) ? raw.endpoints : [];
  const architecture = isRecord(raw.architecture) ? raw.architecture : {};
  const outputs = Array.isArray(architecture.output_modalities)
    ? architecture.output_modalities
    : [];
  const decision = openrouterDecisionModels.some((id) => id === raw.id);
  const kinds: RequestKind[] = [];
  if (decision) kinds.push("decisions");
  else if (paths.length === 0) {
    if (outputs.includes("embeddings") || outputs.includes("embedding")) kinds.push("embeddings");
    if (outputs.length === 0 || outputs.includes("text")) kinds.push("responses", "chat");
  }
  for (const [kind, suffix] of [
    ["responses", "/responses"],
    ["chat", "/chat/completions"],
    ["embeddings", "/embeddings"],
    ["images", "/images"],
  ] as const) {
    if (
      !decision &&
      paths.some(
        (path) =>
          typeof path === "string" &&
          (path.endsWith(suffix) || (kind === "images" && path.endsWith("/images/generations"))),
      )
    )
      kinds.push(kind);
  }
  const imageApis: ImageApi[] = [];
  const imagesEndpoint = kinds.includes("images");
  if (
    !decision &&
    outputs.includes("image") &&
    // Chat only when the catalog lists no endpoints (chat is the default) or
    // lists a chat endpoint: batch-only models must not become chat models.
    (paths.length === 0 || kinds.includes("chat"))
  ) {
    imageApis.push("chat");
    if (!kinds.includes("chat")) kinds.push("chat");
  }
  if (imagesEndpoint) imageApis.push("images");
  return {
    id: raw.id,
    kinds,
    capabilities: {
      ...catalogCapabilities(raw),
      ...(imageApis.length > 0 && { imageApis }),
      ...(imagesEndpoint && { imageReferences: "input-references" }),
      ...(openrouterDecisionModels.some((id) => id === raw.id) && {
        box: true,
      }),
    },
  };
}

function fallbackModels() {
  return openrouterRecommendedModels.map(catalogModel);
}

type CatalogModels = Awaited<ReturnType<NonNullable<PluginProvider["listModels"]>>>;

async function readCatalog(api: AthenaPluginApi): Promise<CatalogModels> {
  const response = await api.fetch("https://openrouter.ai/api/v1/models?output_modalities=all", {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`catalog_http_${response.status}`);
  const raw = await response.json();
  if (!isRecord(raw) || !Array.isArray(raw.data)) throw new Error("catalog_invalid");
  const decisionPrefix = openrouterDecisionModels[0]!.slice(
    0,
    openrouterDecisionModels[0]!.lastIndexOf("-") + 1,
  );
  const models = raw.data.flatMap((entry): ProviderModel[] => {
    if (!isRecord(entry) || typeof entry.id !== "string" || !entry.id.trim()) return [];
    // Only versioned Jev decision models; other typesafe/jev-* ids (e.g. a
    // router chat model) stay selectable.
    if (entry.id.startsWith(decisionPrefix) && /^\d/.test(entry.id.slice(decisionPrefix.length)))
      return [];
    return [catalogModel({ ...entry, id: entry.id })];
  });
  if (models.length === 0) throw new Error("catalog_empty");
  const knownDecisionModels = openrouterDecisionModels.map((id) => ({
    id,
    kinds: ["decisions"] as const,
    capabilities: {
      vision: true,
      box: true,
      formats: [] as const,
    },
  }));
  return [
    ...models,
    ...knownDecisionModels.filter(({ id }) => !models.some((model) => model.id === id)),
  ];
}

export function createOpenRouterProvider(api: AthenaPluginApi): PluginProvider {
  return {
    id: "openrouter",
    supports: ["responses", "chat", "embeddings", "decisions", "images"],
    async listModels() {
      try {
        return await readCatalog(api);
      } catch {
        // Enough to work with until the catalog answers again.
        throw new PartialModelCatalogError(fallbackModels());
      }
    },
    async recommend() {
      return openrouterRecommended;
    },
    // Anyone may read the model list; this one is about the key itself.
    validateSettings: ({ fetch }, account) =>
      checkKey(() =>
        fetch("https://openrouter.ai/api/v1/key", {
          account,
          secret: bearer,
        }),
      ),
    async call(call) {
      const endpoint = endpoints[call.kind as keyof typeof endpoints];
      if (!endpoint) throw new Error(`Unsupported OpenRouter request kind: ${call.kind}`);
      call.signal.throwIfAborted();
      const { model, provider } = splitModelProviderPin(call.model);
      if (
        call.kind === "decisions" &&
        !openrouterDecisionModels.includes(model as (typeof openrouterDecisionModels)[number])
      )
        throw new Error("Unsupported OpenRouter decision model");
      const preference =
        call.kind === "decisions" ? undefined : await providerPreference(call.account);
      const body =
        call.kind === "decisions"
          ? (() => {
              if (!isDecisionRequest(call.body)) throw new DecisionRequestError();
              return buildDecisionRequest({
                ...(call.body as unknown as DecisionRequest),
                model,
              });
            })()
          : {
              ...requestBody(call.body, model, provider ?? preference),
              // bge-m3 always returns 1024 numbers; others have to be asked.
              ...(call.kind === "embeddings" && model !== embeddingModel && { dimensions: 1024 }),
            };
      const response = await api.fetch(`https://openrouter.ai${endpoint}`, {
        account: call.account,
        secret: bearer,
        method: "POST",
        headers: requestHeaders(call.headers),
        body: JSON.stringify(body),
        signal: call.signal,
      });
      if (call.kind !== "decisions") return handedOn(response);
      return mapDecisionResponse(response, (call.body as DecisionRequest).questions, {
        decisionErrorFromResponse,
        parseDecisionResponse,
        DecisionWireParseError,
      });
    },
  };
}
