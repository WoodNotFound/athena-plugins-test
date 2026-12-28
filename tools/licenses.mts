import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

/** Licenses of packages that say which one they have but do not bring it. */
const SUPPLIED = path.join(import.meta.dirname, "licenses");

const supplied = (name: string) => readFile(path.join(SUPPLIED, `${name}.txt`), "utf8");

/**
 * The licenses of every npm package that is in the code, from the files the
 * bundler really took. A package without a license file stops the packing.
 */
export async function packageLicenses(
  inputs: readonly string[],
): Promise<{ title: string; text: string }[]> {
  const packages = new Map<string, string>();
  for (const file of inputs) {
    const root = packageRoot(file);
    if (!root) continue;
    const { name, version, license } = JSON.parse(
      await readFile(path.join(root, "package.json"), "utf8"),
    ) as { name: string; version: string; license?: string };
    const title = `${name} ${version}`;
    if (packages.has(title)) continue;
    const texts = await licenseTexts(root, name);
    if (!texts.length)
      throw new Error(
        `${title} has no license file. Put its license in tools/licenses/${name}.txt`,
      );
    packages.set(title, [`License: ${license ?? "see below"}`, ...texts].join("\n\n"));
  }
  return [...packages]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([title, text]) => ({ title, text }));
}

/** The text of a package's LICENSES.txt. */
export async function licensesOf(inputs: readonly string[]): Promise<string> {
  const packages = await packageLicenses(inputs);
  const line = "-".repeat(72);
  const part = (title: string, text: string) => ["", line, title, line, "", text.trim()];
  return [
    "This plugin's own code is licensed under the Apache License 2.0, whose text",
    "is at the end of this file.",
    "",
    "That does not cover the names, logos and icons of others, which belong to",
    "their owners. The file NOTICE beside the source of Athena's plugins says where",
    "each icon comes from. Most are from Lobe Icons, whose license",
    `follows.${packages.length ? " The code contains the packages named after it." : ""}`,
    ...part("Lobe Icons", await supplied("lobe-icons")),
    ...packages.flatMap(({ title, text }) => part(title, text)),
    ...part("Apache License 2.0", await supplied("Apache-2.0")),
    "",
  ].join("\n");
}

/** The folder of the package a file is from; none for the plugin's own code. */
function packageRoot(file: string): string | undefined {
  const parts = file.split(path.sep);
  const at = parts.lastIndexOf("node_modules");
  if (at < 0) return undefined;
  const depth = parts[at + 1]!.startsWith("@") ? 3 : 2;
  return parts.slice(0, at + depth).join(path.sep);
}

async function licenseTexts(root: string, name: string): Promise<string[]> {
  const files = (await readdir(root)).map((file) => path.join(root, file)).sort();
  const named = (pattern: RegExp) => files.filter((file) => pattern.test(path.basename(file)));
  const licenses = named(/^(licen[cs]e|copying)([.-].*)?$/i);
  const ours = path.join(SUPPLIED, `${name}.txt`);
  if (!licenses.length && existsSync(ours)) licenses.push(ours);
  if (!licenses.length) return [];
  const texts = await Promise.all(
    [...licenses, ...named(/^(notice|third_party_notices)([.-].*)?$/i)].map((file) =>
      readFile(file, "utf8"),
    ),
  );
  return texts.map((text) => text.replaceAll("\r\n", "\n").trim());
}
