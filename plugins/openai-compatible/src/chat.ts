import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type {
  AthenaPluginApi,
  PluginAccount,
  PluginInstance,
} from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { answerCall } from "../../../shared/ai-sdk/call";
import { linkTo, PLACEHOLDER_KEY, type SdkContext } from "../../../shared/ai-sdk/fetch";
import { answerResponses } from "../../../shared/ai-sdk/responses";
import type { VendorRules } from "../../../shared/ai-sdk/rules";
import { optionalBearer } from "../../../shared/bearer";
import { record } from "../../../shared/record";
import { PROVIDER_ID } from "./connections";

/** Nothing is known of the server, so it is asked for what the request says. */
const rules: VendorRules = {
  toolChoice: "any",
  structuredOutput: "schema",
  sampling: true,
  images: true,
  files: false,
  strictTools: true,
  separateTexts: true,
  parallelToolCalls: true,
};

/** The server's Chat Completions, for one Responses request. */
function chatModel(
  model: string,
  context: SdkContext,
  request: Record<string, unknown>,
  ollama: boolean,
) {
  const { strict } = record(record(request.text).format);
  return createOpenAICompatible({
    name: PROVIDER_ID,
    apiKey: PLACEHOLDER_KEY,
    baseURL: context.baseUrl,
    fetch: context.fetch(optionalBearer),
    includeUsage: true,
    supportsStructuredOutputs: true,
    supportedUrls: () => ({ "image/*": [/^https:/] }),
    transformRequestBody({ max_tokens, messages, response_format, ...body }) {
      const schema = response_format?.json_schema;
      return {
        ...body,
        messages: messages.map(withPlainText),
        response_format: schema
          ? { ...response_format, json_schema: { ...schema, strict } }
          : response_format,
        // OpenAI's newer models refuse the old name; old Ollama knows no other.
        [ollama ? "max_tokens" : "max_completion_tokens"]: max_tokens,
        // The SDK has no setting for these.
        parallel_tool_calls: request.parallel_tool_calls,
        service_tier: request.service_tier,
      };
    },
  })(model);
}

/** Many servers take a list of parts only where there is an image. */
function withPlainText(message: Record<string, unknown>) {
  const parts = message.content;
  return Array.isArray(parts) && parts.every(({ type }) => type === "text")
    ? { ...message, content: parts.map(({ text }) => text).join("") }
    : message;
}

/** Answers a Responses request over the server's Chat Completions. */
export const chatAsResponses = (
  api: AthenaPluginApi,
  account: PluginAccount,
  instance: PluginInstance,
  call: {
    model: string;
    body: Record<string, unknown>;
    headers?: Headers;
    signal: AbortSignal;
  },
  ollama = false,
) =>
  answerCall(
    api.log,
    PROVIDER_ID,
    { kind: "responses", headers: new Headers(), ...call },
    (signal) =>
      linkTo({
        account,
        instanceId: instance.id,
        settings: instance.settings,
        address: { field: "baseUrl" },
        send: api.fetch,
        signal,
      }),
    (vendorCall) =>
      answerResponses(vendorCall, {
        language: (model, context) => chatModel(model, context, call.body, ollama),
        rules,
      }),
  );
