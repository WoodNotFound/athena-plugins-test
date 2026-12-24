import { createGroq, groqModelCapabilities } from "@ai-sdk/groq";
import type { AthenaPluginApi } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import type { ProviderModel } from "@phi-ai/athena-plugin-sdk/model-provider";

import { modelList } from "../../../shared/site-provider";
import { bearer } from "../../../shared/bearer";
import { checkKey } from "../../../shared/check-key";
import { publicCatalogs } from "../../../shared/public-catalogs";
import {
  createAiSdkProvider,
  PLACEHOLDER_KEY,
  type SdkContext,
} from "../../../shared/ai-sdk/provider";
import { describeModels } from "../../../shared/vendor-models";
import { transcriptionModels } from "./data/models";

const supports = ["responses", "chat", "transcribe"] as const;

export function createGroqProvider(api: AthenaPluginApi) {
  const catalogs = publicCatalogs(api);
  const sdk = (context: SdkContext) =>
    createGroq({
      apiKey: PLACEHOLDER_KEY,
      baseURL: context.baseUrl,
      fetch: context.fetch(bearer),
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
        return [
          {
            id: item.id,
            facts: { vision: false },
            ...(transcriptionModels.has(item.id) && {
              kinds: ["transcribe" as const],
            }),
          },
        ];
      }),
      { catalogs, vendor: { modelsDev: "groq" }, supports },
    );
  }

  return createAiSdkProvider(api, {
    id: "groq",
    address: () => "https://api.groq.com/openai/v1",
    language: (id, context) => sdk(context)(id),
    transcription: (id, context) => sdk(context).transcription(id),
    rules: (model) => ({
      toolChoice: "any",
      structuredOutput:
        groqModelCapabilities(model)?.endpoints.chat?.capabilities.structuredOutput.jsonSchema ===
        true
          ? "schema"
          : "json-object",
      sampling: true,
      images: false,
      files: false,
      strictTools: false,
    }),
    listModels,
    check: (context) => checkKey(() => context.fetch(bearer)(`${context.baseUrl}/models`)),
  });
}
