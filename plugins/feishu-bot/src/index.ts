import type { AthenaPlugin } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { bundledManifest } from "../../../shared/manifest";
import manifest from "../athena-plugin.json";
import { feishuDriver } from "./feishu-bot";

export const feishuBotPlugin: AthenaPlugin = {
  manifest: bundledManifest(manifest),
  activate(api) {
    api.imChannels.register("feishu", feishuDriver({ log: api.log }));
  },
};
