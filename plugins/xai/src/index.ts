import type { AthenaPlugin } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { bundledManifest } from "../../../shared/manifest";
import manifest from "../athena-plugin.json";
import { createXaiProvider } from "./provider";

export const xaiPlugin: AthenaPlugin = {
  manifest: bundledManifest(manifest),
  activate(api) {
    api.providers.register(createXaiProvider(api));
  },
};
