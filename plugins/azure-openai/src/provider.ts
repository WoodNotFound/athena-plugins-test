import {
  PluginSettingsError,
  type AthenaPluginApi,
  type PluginAccount,
  type PluginProvider,
} from "@phi-ai/athena-plugin-sdk/athena-plugin";
import {
  PartialModelCatalogError,
  type ProviderModel,
} from "@phi-ai/athena-plugin-sdk/model-provider";
import { azureKey, checkModelsKey, nativeCall, nativeKinds } from "../../../shared/openai-native";
import { publicCatalogs } from "../../../shared/public-catalogs";
import { openAIModelFacts } from "../../../shared/src/data/openai-models";
import { describeModels } from "../../../shared/vendor-models";

function requireHttps(endpoint: unknown): void {
  const url = typeof endpoint === "string" ? URL.parse(endpoint) : null;
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !["", "/openai/v1"].includes(url.pathname.replace(/\/+$/, ""))
  )
    throw new PluginSettingsError(
      "vendor_refused",
      "Enter an HTTPS Azure resource endpoint, optionally ending in /openai/v1.",
    );
}

function target(account: PluginAccount, path: string) {
  // An absolute path is relative to the configured origin, so the resource
  // address works with either form of the endpoint.
  return { account, field: "endpoint", path: "/openai/v1" + path };
}

function deployments(value: unknown): Map<string, string | undefined> {
  const result = new Map<string, string | undefined>();
  if (typeof value !== "string") return result;
  for (const entry of value.split(/[,\n]/)) {
    const [name, model] = entry.split("=", 2).map((part) => part.trim());
    if (name) result.set(name, model || undefined);
  }
  return result;
}

export function createAzureOpenAIProvider(api: AthenaPluginApi): PluginProvider {
  const catalogs = publicCatalogs(api);
  const call = nativeCall(api, target, azureKey, nativeKinds);
  return {
    id: "azure-openai",
    supports: nativeKinds,
    async validateSettings({ fetch, settings }, account) {
      requireHttps(settings.endpoint);
      await checkModelsKey(() => fetch(target(account, "/models"), { secret: azureKey }));
    },
    async listModels(account, options) {
      catalogs.warm(options?.asked);
      const settings = await account.settings.get();
      const entries = deployments(settings.deployments);
      const ids = [
        ...new Set([...entries.values()].filter((name): name is string => name !== undefined)),
      ];
      function mapDeployments(models: ProviderModel[]): ProviderModel[] {
        const byId = new Map(models.map((model) => [model.id, model]));
        return [...entries].map(([id, modelName]) => {
          const model = modelName && byId.get(modelName);
          return model
            ? { ...model, id }
            : // An unmapped deployment is only offered for conversation.
              {
                id,
                kinds: ["responses", "chat"],
                capabilities: { vision: false },
              };
        });
      }
      try {
        const models = await describeModels(ids.map(openAIModelFacts), {
          catalogs,
          vendor: { modelsDev: "openai", openRouter: "openai" },
          supports: nativeKinds,
          imageApis: ["images"],
        });
        return mapDeployments(models);
      } catch (error) {
        if (error instanceof PartialModelCatalogError)
          throw new PartialModelCatalogError(
            mapDeployments(error.models),
            error.stale,
            error.lacks,
          );
        throw error;
      }
    },
    async call(request) {
      requireHttps((await request.account.settings.get()).endpoint);
      return call(request);
    },
  };
}
