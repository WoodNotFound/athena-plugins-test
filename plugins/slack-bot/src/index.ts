import type { AthenaPlugin } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { bundledManifest } from "../../../shared/manifest";
import manifest from "../athena-plugin.json";
import { slackDriver } from "./slack-bot";

export const slackBotPlugin: AthenaPlugin = {
  manifest: bundledManifest(manifest),
  activate(api) {
    api.imChannels.register("slack", slackDriver({ log: api.log }));
  },
};
