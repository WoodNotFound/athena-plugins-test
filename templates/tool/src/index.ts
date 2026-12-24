import type { AthenaPlugin, PluginManifest } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import manifest from "../athena-plugin.json";

export const plugin: AthenaPlugin = {
  manifest: manifest as PluginManifest,
  activate(api) {
    // One for each tool in athena-plugin.json, by its name there.
    api.tools.register("look_up_word", async (input, { account, signal }) => {
      // Athena has checked the input against the tool's inputSchema.
      const word = encodeURIComponent(String(input.word));
      const response = await api.fetch(
        // The address is where `sendTo` sends the key.
        { account, field: "apiKey", path: `/v1/words/${word}` },
        {
          // Ends the request when the person stops, and after a minute.
          signal,
          // Athena puts the key in; the plugin does not see it.
          secret: {
            key: "apiKey",
            in: "header",
            name: "authorization",
            prefix: "Bearer ",
          },
        },
      );
      // An error's message goes to the model: say what can be done about it.
      if (response.status === 401)
        throw new Error(
          "The API key was not accepted. It can be changed in the plugin's settings.",
        );
      if (!response.ok) throw new Error(`The dictionary answered with status ${response.status}.`);
      const { meaning } = (await response.json()) as { meaning: string };
      return { text: meaning };
    });
  },
};
