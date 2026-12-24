import {
  ManifestError,
  parseManifest,
  type PluginManifest,
} from "@phi-ai/athena-plugin-sdk/athena-plugin";

/** The manifest a plugin of this folder runs with, from its athena-plugin.json. */
export function bundledManifest(json: unknown): PluginManifest {
  const parsed = parseManifest(json, { mode: "install", trusted: true });
  if (parsed instanceof ManifestError) throw parsed;
  return parsed.manifest;
}
