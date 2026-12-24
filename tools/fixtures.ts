/** A small copy of the repository, and packages, for the tests of the tools. */
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { zipSync } from "fflate";
import {
  publicKeyText,
  type KeyName,
  type PublicKeys,
} from "@phi-ai/athena-plugin-sdk/package-format";

export const ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M0 0h24v24H0z"/></svg>';
const text = (value: string) => ({ en: value });

export const manifestOf = (id: string, version = "1.0.0", more = {}) => ({
  manifestVersion: 1,
  id,
  version,
  engines: { athenaPluginApi: "^1.0.0" },
  meta: { name: text(id), summary: text("A fixture.") },
  main: "provider.js",
  contributes: { providers: [] },
  ...more,
});

export type Files = Record<string, string | undefined>;

export async function workspace(t: TestContext): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "plugin-tools-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** Writes a plugin's folder; a file with the value undefined is left out. */
export async function writePlugin(
  root: string,
  folder: string,
  manifest: object,
  files: Files = {},
): Promise<void> {
  for (const [name, content] of Object.entries({
    "athena-plugin.json": JSON.stringify(manifest),
    "src/index.ts": "export const plugin = { manifest: {}, activate() {} };",
    "README.md": "# Fixture\n",
    "icon.svg": ICON,
    ...files,
  })) {
    if (content === undefined) continue;
    const file = path.join(root, folder, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
  }
}

/** A package as `packPlugin` would name it, made without building anything. */
export const packageOf = (
  id: string,
  version = "1.0.0",
  files: Record<string, string> = {},
  more = {},
): Uint8Array =>
  zipSync(
    Object.fromEntries(
      Object.entries({
        "athena-plugin.json": JSON.stringify(manifestOf(id, version, more)),
        "provider.js": "export function activate() {}",
        "README.md": `# ${id}\n`,
        ...files,
      }).map(([name, content]) => [name, Buffer.from(content)]),
    ),
    { mtime: new Date(2000, 0, 1) },
  );

/** Keys that exist for one test. */
export function testKeys(): {
  privateKeys: Record<KeyName, KeyObject>;
  publicKeys: PublicKeys;
} {
  const primary = generateKeyPairSync("ed25519");
  const backup = generateKeyPairSync("ed25519");
  return {
    privateKeys: { primary: primary.privateKey, backup: backup.privateKey },
    publicKeys: {
      primary: publicKeyText(primary.publicKey),
      backup: publicKeyText(backup.publicKey),
    },
  };
}
