import type { AthenaPluginApi, PluginProvider } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { PartialModelCatalogError } from "@phi-ai/athena-plugin-sdk/model-provider";
import { bearer } from "../../../shared/bearer";
import { checkModelsKey, nativeCall, nativeKinds } from "../../../shared/openai-native";
import { publicCatalogs } from "../../../shared/public-catalogs";
import { record } from "../../../shared/record";
import { openAIModelFacts } from "../../../shared/src/data/openai-models";
import { describeModels } from "../../../shared/vendor-models";
import { speechVoice } from "./data/voices";

const base = "https://api.openai.com/v1";
const supports = [...nativeKinds, "speech"] as const;

export function createOpenAIProvider(api: AthenaPluginApi): PluginProvider {
  const catalogs = publicCatalogs(api);
  return {
    id: "openai",
    supports,
    validateSettings: ({ fetch }, account) =>
      checkModelsKey(() => fetch(base + "/models", { account, secret: bearer })),
    async listModels(account, options) {
      catalogs.warm(options?.asked);
      const response = await api.fetch(base + "/models", {
        account,
        secret: bearer,
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new PartialModelCatalogError([]);
      }
      const data = record(await response.json()).data;
      if (!Array.isArray(data)) throw new PartialModelCatalogError([]);
      const ids = [
        ...new Set(
          data.flatMap((entry) => {
            const id = record(entry).id;
            return typeof id === "string" && id.trim() ? [id] : [];
          }),
        ),
      ];
      return describeModels(ids.map(openAIModelFacts), {
        catalogs,
        vendor: { modelsDev: "openai", openRouter: "openai" },
        supports,
        imageApis: ["images"],
      });
    },
    call: nativeCall(api, (_account, path) => base + path, bearer, supports, speechVoice),
  };
}
