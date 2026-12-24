import type { AthenaPlugin } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { bundledManifest } from "../../../shared/manifest";
import manifest from "../athena-plugin.json";
import { search } from "./search";

export const webSearchPlugin: AthenaPlugin = {
  manifest: bundledManifest(manifest),
  activate(api) {
    api.tools.register("search", (input, context) => search(api, input, context));
  },
};
