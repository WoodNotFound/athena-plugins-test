import type { AthenaPlugin } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { bundledManifest } from "../../../shared/manifest";
import manifest from "../athena-plugin.json";
import { convert } from "./convert";

export const unitConverterPlugin: AthenaPlugin = {
  manifest: bundledManifest(manifest),
  activate(api) {
    api.tools.register("convert", async (input) => {
      // Athena has checked the input against the manifest's inputSchema.
      const { value, from, to } = input as {
        value: number;
        from: string;
        to: string;
      };
      return { text: convert(value, from, to) };
    });
  },
};
