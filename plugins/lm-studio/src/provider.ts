import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModelV4, LanguageModelV4StreamPart } from "@ai-sdk/provider";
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
const chat: readonly RequestKind[] = ["responses", "chat"];

function sdk(context: SdkContext) {
  return createOpenAICompatible({
    name: "lm-studio",
    apiKey: PLACEHOLDER_KEY,
    baseURL: context.baseUrl,
    fetch: context.fetch(optionalBearer),
    supportsStructuredOutputs: true,
    includeUsage: true,
    transformRequestBody: ({ reasoning_effort, ...body }, warnings) => {
      // Its documented parameters have no setting for how hard to think.
      if (reasoning_effort !== undefined)
        warnings?.push({ type: "unsupported", feature: "reasoning_effort" });
      return accepted(body);
    },
  });
}

/** The request in the forms LM Studio's chat endpoint takes. */
function accepted(body: Record<string, unknown>) {
  // It takes a schema or nothing: any JSON object is a schema too.
  if (record(body.response_format).type === "json_object")
    body.response_format = {
      type: "json_schema",
      json_schema: { name: "answer", schema: { type: "object" } },
    };
  // It cannot name the tool to use, only require one: offer that one alone.
  const { name } = record(record(body.tool_choice).function);
  if (typeof name === "string" && Array.isArray(body.tools)) {
    body.tool_choice = "required";
    body.tools = body.tools.filter((tool) => record(record(tool).function).name === name);
  }
  return body;
}

/**
 * A model that thinks opens its answer with a mark LM Studio reads as the
 * start of the thinking. Held to a schema it writes the answer straight after
 * that mark, so LM Studio gives all of it as thinking and no text.
 */
function answersInText(model: LanguageModelV4): LanguageModelV4 {
  return {
    specificationVersion: model.specificationVersion,
    provider: model.provider,
    modelId: model.modelId,
    supportedUrls: model.supportedUrls,
    doGenerate: (options) => model.doGenerate(options),
    async doStream(options) {
      const result = await model.doStream(options);
      return options.responseFormat?.type === "json"
        ? { ...result, stream: result.stream.pipeThrough(thoughtAsText()) }
        : result;
    },
  };
}

/** Holds the thinking until the answer shows whether it was the answer. */
function thoughtAsText() {
  let held: LanguageModelV4StreamPart[] | undefined = [];
  let thought = "";
  return new TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart>({
    transform(part, controller) {
      if (!held) return controller.enqueue(part);
      if (part.type === "reasoning-delta") thought += part.delta;
      const undecided =
        part.type === "text-delta" ? !part.delta.trim() : /^(reasoning|text)-/.test(part.type);
      if (undecided) return void held.push(part);
      if (/^(stream-start|response-metadata|ping|raw)$/.test(part.type))
        return controller.enqueue(part);
      if (part.type === "finish" && part.finishReason.unified === "stop" && isJson(thought))
        held = [
          { type: "text-start", id: "answer" },
          { type: "text-delta", id: "answer", delta: thought },
          { type: "text-end", id: "answer" },
        ];
      for (const earlier of held) controller.enqueue(earlier);
      held = undefined;
      controller.enqueue(part);
    },
    flush(controller) {
      for (const earlier of held ?? []) controller.enqueue(earlier);
    },
  });
}

function isJson(text: string) {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * The list under `field`; nothing from a server that does not have this
 * endpoint. LM Studio may answer 200 for a path it does not know.
 */
async function entries(context: SdkContext, path: string, field: string) {
  // The native endpoints sit alongside the OpenAI-compatible /v1.
  const response = await context.fetch(optionalBearer, { aside: true })(
    context.baseUrl.slice(0, -3) + path,
  );
  if (response.status === 404) {
    void response.body?.cancel().catch(() => {});
    return undefined;
  }
  if (!response.ok) throw new Error(`models_http_${response.status}`);
  const list = record(await response.json())[field];
  return Array.isArray(list) ? list.map(record) : undefined;
}

const size = (value: unknown) => (typeof value === "number" && value > 0 ? value : undefined);

type Listed = {
  id: string;
  kinds: RequestKind[];
  facts: Partial<ModelCapabilities>;
};

function described(model: Record<string, unknown>): Listed[] {
  if (typeof model.key !== "string") return [];
  if (model.type === "embedding") return [{ id: model.key, kinds: ["embeddings"], facts: {} }];
  if (model.type !== "llm") return [];
  const { vision, trained_for_tool_use } = record(model.capabilities);
  const loaded = Array.isArray(model.loaded_instances)
    ? record(record(model.loaded_instances[0]).config).context_length
    : undefined;
  return [
    {
      id: model.key,
      kinds: [...chat],
      facts: {
        ...(typeof vision === "boolean" && { vision }),
        // Any model may use tools; one not trained for it only does so worse.
        ...(trained_for_tool_use === true && { tools: true }),
        contextWindow: size(loaded),
      },
    },
  ];
}

/** The list of LM Studio before its native v1, which says less. */
function describedBefore(model: Record<string, unknown>): Listed[] {
  const { id, type } = model;
  if (typeof id !== "string") return [];
  if (type === "embeddings") return [{ id, kinds: ["embeddings"], facts: {} }];
  if (type !== "llm" && type !== "vlm") return [];
  return [
    {
      id,
      kinds: [...chat],
      facts: {
        vision: type === "vlm",
        contextWindow: model.state === "loaded" ? size(model.loaded_context_length) : undefined,
      },
    },
  ];
}

export function createLmStudioProvider(api: AthenaPluginApi) {
  const catalogs = publicCatalogs(api);

  async function listModels(context: SdkContext): Promise<ProviderModel[]> {
    const now = await entries(context, "/api/v1/models", "models");
    let models = now?.flatMap(described);
    models ??= (await entries(context, "/api/v0/models", "data"))?.flatMap(describedBefore);
    models ??= (await entries(context, "/v1/models", "data"))?.flatMap(({ id }) =>
      typeof id === "string" ? [{ id, kinds: [...supports], facts: {} }] : [],
    );
    if (!models) throw new Error("invalid_model_list");
    return describeModels(models, { catalogs, vendor: {}, supports });
  }

  return createAiSdkProvider(api, {
    id: "lm-studio",
    address: { field: "baseUrl", path: "/v1" },
    language: (id, context) => answersInText(sdk(context)(id)),
    embedding: {
      model: (id, context) => sdk(context).embeddingModel(id),
      // A model gives the size it was made for; there is no way to ask.
      size: {},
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
    check: (context) => checkKey(() => context.fetch(optionalBearer)(`${context.baseUrl}/models`)),
  });
}
