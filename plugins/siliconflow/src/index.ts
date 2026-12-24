import type { AthenaPlugin } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { bundledManifest } from "../../../shared/manifest";
import manifest from "../athena-plugin.json";
import { createSiliconFlowProvider } from "./provider";

export const siliconflowPlugin: AthenaPlugin = {
  manifest: bundledManifest(manifest),
  activate(api) {
    api.providers.register(createSiliconFlowProvider(api));
  },
};
