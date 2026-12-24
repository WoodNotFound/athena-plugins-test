import type { AthenaPlugin } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { bundledManifest } from "../../../shared/manifest";
import manifest from "../athena-plugin.json";
import { createOllamaProvider } from "./provider";

export const ollamaPlugin: AthenaPlugin = {
  manifest: bundledManifest(manifest),
  activate(api) {
    api.providers.register(createOllamaProvider(api));
  },
};
