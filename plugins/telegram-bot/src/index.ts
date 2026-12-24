import type { AthenaPlugin } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { bundledManifest } from "../../../shared/manifest";
import manifest from "../athena-plugin.json";
import { telegramDriver } from "./telegram-bot";

export const telegramBotPlugin: AthenaPlugin = {
  manifest: bundledManifest(manifest),
  activate(api) {
    api.imChannels.register("telegram", telegramDriver({ log: api.log }));
  },
};
