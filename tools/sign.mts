/**
 * The one step that has the private key:
 *
 *   PLUGIN_SIGNING_KEY=… node tools/dist/sign.mjs <work folder>
 *
 * It signs the packages in `unsigned/`, makes the list and signs that. It
 * installs nothing and runs no plugin. `tools/dist/sign.mjs` is this file with
 * what it imports, so that nothing has to be downloaded where the key is.
 */
import { createPrivateKey, type KeyObject } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  checkPackage,
  sealIndex,
  signPackage,
  type KeyName,
} from "@phi-ai/athena-plugin-sdk/package-format";
import type { StoreIndex } from "@phi-ai/athena-plugin-sdk/store-index";
import {
  buildIndex,
  packagesIn,
  parseBlocked,
  readPackage,
  sha256,
  type PublishedPackage,
} from "./index.mts";
import { downloadUrl, fileOf, readRepository, type Repository } from "./names.mts";
import { mayReplace, onlineList, readKeys, whoSigned, type OurKeys } from "./online.mts";
import { packedManifest, pluginFolders } from "./plugins.mts";

export async function signRelease(options: {
  /** Has `published/` and `unsigned/`; gets `signed/` and `site/`. */
  work: string;
  /** The checkout, which says what may be signed. */
  root: string;
  repository: Repository;
  key: KeyName;
  privateKey: KeyObject;
  keys: OurKeys;
  /** The list people get now, or undefined when there is none. */
  online: string | undefined;
  now?: Date;
}): Promise<StoreIndex> {
  const { work, root, repository, key, privateKey, keys, now = new Date() } = options;
  const sources = await sourcesOf(root);
  const packages: PublishedPackage[] = [];
  for (const { file, bytes } of await packagesIn(work, "published")) {
    // What is online already came back through a step without the key.
    const signer = whoSigned(bytes, keys);
    if (!signer) throw new Error(`${file} is published but not signed by us`);
    const { id, version } = named(file, bytes);
    const source = sources.get(id);
    if (source?.version === version) {
      if (signer === "retired")
        throw new Error(`${id} ${version} is signed with a retired key: raise its version`);
      sources.delete(id);
    }
    packages.push({
      url: downloadUrl(repository, id, version),
      bytes,
      ...(signer === "retired" && { unusable: true }),
    });
  }
  const signed = path.join(work, "signed");
  await rm(signed, { recursive: true, force: true });
  await mkdir(signed, { recursive: true });
  for (const { file, bytes } of await packagesIn(work, "unsigned")) {
    const { id, version } = named(file, bytes);
    const source = sources.get(id);
    if (!source) throw new Error(`${file} is not of a plugin that is new here`);
    await refuseOthers(file, bytes, source);
    sources.delete(id);
    const result = signPackage(bytes, key, privateKey);
    const check = checkPackage(result, keys.current);
    if (check.state !== "signed" || check.key !== key)
      throw new Error(`the private key is not the one of ${key} in keys.json`);
    packages.push({ url: downloadUrl(repository, id, version), bytes: result });
    await writeFile(path.join(signed, file), result);
  }
  if (sources.size) throw new Error(`no package came of ${[...sources.keys()].join(", ")}`);
  const json = async (name: string) => JSON.parse(await readFile(path.join(root, name), "utf8"));
  const { index, files } = buildIndex({
    packages,
    blocked: parseBlocked(await json("blocked.json")),
    order: await json("order.json"),
    // Always above the one before, whatever that was.
    serial: Math.floor(now.getTime() / 1000),
    publishedAt: now.toISOString(),
  });
  const envelope = sealIndex(JSON.stringify(index), key, privateKey);
  mayReplace(options.online, envelope, keys);
  const site = path.join(work, "site");
  await rm(site, { recursive: true, force: true });
  for (const [name, bytes] of [...files, ["index.json", Buffer.from(envelope)] as const]) {
    const target = path.join(site, "v1", name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
  return index;
}

interface Source {
  folder: string;
  version: string;
  manifest: string;
}

async function sourcesOf(root: string): Promise<Map<string, Source>> {
  const sources = new Map<string, Source>();
  for (const folder of pluginFolders(root)) {
    const manifest = packedManifest(
      await readFile(path.join(folder, "athena-plugin.json"), "utf8"),
    );
    const { id, version } = JSON.parse(manifest);
    sources.set(id, { folder, version, manifest });
  }
  return sources;
}

/** What the file holds, which must be what it is called. */
function named(file: string, bytes: Uint8Array) {
  const { id, manifest } = readPackage({ url: file, bytes });
  if (file !== fileOf(id, manifest.version))
    throw new Error(`${file} holds ${id} ${manifest.version}`);
  return { id, version: manifest.version };
}

/**
 * The step before runs code of our dependencies. What can be compared with the
 * reviewed source is: all but the code, which would have to be built again.
 */
async function refuseOthers(file: string, bytes: Uint8Array, source: Source): Promise<void> {
  const { manifestText, entry } = readPackage({ url: file, bytes });
  if (manifestText !== source.manifest)
    throw new Error(`the manifest in ${file} is not the one of its source`);
  for (const [name, hash] of Object.entries(entry.files)) {
    const same = await readFile(path.join(source.folder, name)).catch(() => undefined);
    if (!same || sha256(same) !== hash)
      throw new Error(`${name} in ${file} is not the one of its source`);
  }
}

export async function main(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      key: { type: "string", default: "primary" },
      root: { type: "string", default: "." },
    },
  });
  const [work] = positionals;
  const pem = process.env.PLUGIN_SIGNING_KEY;
  if (!work || !pem || (values.key !== "primary" && values.key !== "backup")) {
    console.error("Usage: PLUGIN_SIGNING_KEY=<pem> sign <work folder> [--key primary|backup]");
    process.exit(2);
  }
  const repository = await readRepository(values.root);
  // Or the list would name packages in another repository.
  const here = process.env.GITHUB_REPOSITORY;
  if (here && here.toLowerCase() !== repository.name.toLowerCase())
    throw new Error(`repository.json names ${repository.name}, not ${here}`);
  const index = await signRelease({
    work,
    repository,
    root: values.root,
    key: values.key,
    privateKey: createPrivateKey(pem),
    keys: await readKeys(values.root),
    online: await onlineList(repository),
  });
  console.log(`List ${index.serial} with ${index.plugins.length} plugins.`);
}
