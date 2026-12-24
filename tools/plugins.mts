import { globSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import {
  ManifestError,
  parseManifest,
  type PluginManifest,
} from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { PLUGIN_LANGUAGES } from "@phi-ai/athena-plugin-sdk/store-index";

/** Every plugin of the repository: ours, then the community's. */
export function pluginFolders(root: string): string[] {
  return ["plugins/*", "community/*/*"].flatMap((folders) =>
    globSync(`${folders}/athena-plugin.json`, { cwd: root })
      .map((file) => path.join(root, path.dirname(file)))
      .sort(),
  );
}

/** Athena shows no more of one, and downloads none that is longer. */
const MAX_README_BYTES = 256 * 1024;

/** README.md in English, and any of the other languages Athena has. */
export async function readmeProblems(folder: string): Promise<string[]> {
  const names = (await readdir(folder)).filter((name) => /^readme/i.test(name));
  const known = PLUGIN_LANGUAGES.filter((language) => language !== "en");
  const problems = names
    .filter(
      (name) => name !== "README.md" && !known.some((language) => name === `README.${language}.md`),
    )
    .map(
      (name) =>
        `${name} is not read: a translation is README.<language>.md, with one of ${known.join(", ")}`,
    );
  for (const name of names)
    if ((await stat(path.join(folder, name))).size > MAX_README_BYTES)
      problems.push(`${name} is over 256 KB, which is all that is shown`);
  if (!names.includes("README.md")) problems.unshift("README.md is missing");
  return problems;
}

/** The one file a package's code is in. */
export const ENTRY = "index.mjs";

/** What a package has as its athena-plugin.json, from the source's. */
export function packedManifest(text: string): string {
  const manifest = JSON.parse(text);
  return `${JSON.stringify(
    manifest.main === undefined ? manifest : { ...manifest, main: ENTRY },
    null,
    2,
  )}\n`;
}

/** Held to all that an installing Athena would ask of it. */
export function readManifest(text: string): PluginManifest {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("athena-plugin.json is not JSON");
  }
  const parsed = parseManifest(json, { mode: "install", trusted: true });
  if (parsed instanceof ManifestError) throw new Error(`athena-plugin.json: ${parsed.message}`);
  if (parsed.warnings.length) throw new Error(`athena-plugin.json: ${parsed.warnings.join("; ")}`);
  return parsed.manifest;
}
