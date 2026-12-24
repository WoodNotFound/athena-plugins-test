import type { AthenaPlugin } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { bundledManifest } from "../../../shared/manifest";
import manifest from "../athena-plugin.json";
import { discordDriver } from "./discord-bot";

export const discordBotPlugin: AthenaPlugin = {
  manifest: bundledManifest(manifest),
  activate(api) {
    api.imChannels.register("discord", discordDriver({ log: api.log }));
  },
};
