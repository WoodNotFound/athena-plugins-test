import type { AthenaPlugin } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { bundledManifest } from "../../../shared/manifest";
import manifest from "../athena-plugin.json";
import { createZhipuProvider } from "./provider";

export const zhipuPlugin: AthenaPlugin = {
  manifest: bundledManifest(manifest),
  activate(api) {
    api.providers.register(createZhipuProvider(api));
  },
};
