import type { AthenaPlugin } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { bundledManifest } from "../../../shared/manifest";
import manifest from "../athena-plugin.json";
import { createAzureOpenAIProvider } from "./provider";

export const azureOpenAIPlugin: AthenaPlugin = {
  manifest: bundledManifest(manifest),
  activate(api) {
    api.providers.register(createAzureOpenAIProvider(api));
  },
};
