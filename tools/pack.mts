/**
 * Packs a plugin's folder into `<id>-<version>.athenapkg`, not yet signed:
 *
 *   pnpm package plugins/example      one plugin
 *   pnpm package --all                every plugin
 *
 * The same sources give the same bytes, whoever packs them and whenever.
 */
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { zipSync, type Zippable } from "fflate";
import { MAX_PACKAGE_BYTES, MAX_PACKAGE_FILES } from "@phi-ai/athena-plugin-sdk/package-format";
import { bundlePlugin } from "./bundle.mts";
import { sha256 } from "./index.mts";
import { licensesOf } from "./licenses.mts";
import { pluginFolders, readManifest, readmeProblems } from "./plugins.mts";

/** Git keeps every version of a file for ever, so a large one is downloaded. */
const MAX_SOURCE_FILE_BYTES = 5 * 1024 * 1024;
const ASSETS = "assets.json";

export interface PackedPlugin {
  file: string;
  id: string;
  version: string;
  size: number;
  sha256: string;
}

interface Asset {
  path: string;
  url: string;
  size: number;
  sha256: string;
  executable: boolean;
}

export async function packPlugin(
  source: string,
  out: string,
  options: {
    /** Where downloaded files are kept, by their SHA-256. */
    cache: string;
    fetch?: typeof fetch;
    /** Whether to run the code once, to see that it loads. */
    load?: boolean;
  },
): Promise<PackedPlugin> {
  const manifest = readManifest(await readFile(path.join(source, "athena-plugin.json"), "utf8"));
  const problems = await readmeProblems(source);
  if (problems.length) throw new Error(problems.join("; "));
  await refuseLargeFiles(source);
  const stage = await mkdtemp(path.join(tmpdir(), "athena-pack-"));
  try {
    const folder = path.join(stage, "plugin");
    const { inputs } = await bundlePlugin(source, folder, options);
    await writeFile(path.join(folder, "LICENSES.txt"), await licensesOf(inputs));
    await addAssets(source, folder, options);
    const zip = await zipFolder(folder);
    await mkdir(out, { recursive: true });
    const file = path.join(out, `${manifest.id}-${manifest.version}.athenapkg`);
    await writeFile(file, zip);
    return {
      file,
      id: manifest.id,
      version: manifest.version,
      size: zip.length,
      sha256: sha256(zip),
    };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

async function refuseLargeFiles(source: string): Promise<void> {
  for (const file of await filesIn(source, ["node_modules", "dist"]))
    if ((await stat(path.join(source, file))).size > MAX_SOURCE_FILE_BYTES)
      throw new Error(`${file} is over 5 MB: put it on a server and list it in ${ASSETS}`);
}

/** Downloads what assets.json lists into the package, and assets.json itself. */
async function addAssets(
  source: string,
  folder: string,
  { cache, fetch: ask = fetch }: { cache: string; fetch?: typeof fetch },
): Promise<void> {
  const text = await readFile(path.join(source, ASSETS), "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    },
  );
  if (text === undefined) return;
  await writeFile(path.join(folder, ASSETS), text);
  const taken = new Set((await filesIn(folder)).map((file) => file.toLowerCase()));
  for (const asset of parseAssets(text)) {
    if (taken.has(asset.path.toLowerCase()))
      throw new Error(`${ASSETS}: ${asset.path} is there already`);
    taken.add(asset.path.toLowerCase());
    const target = path.join(folder, asset.path);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, await assetBytes(asset, cache, ask));
    await chmod(target, asset.executable ? 0o755 : 0o644);
  }
}

function parseAssets(text: string): Asset[] {
  const refuse = (problem: string) => new Error(`${ASSETS}: ${problem}`);
  const files = (JSON.parse(text) as { files?: unknown } | null)?.files;
  if (!Array.isArray(files)) throw refuse("files must be a list");
  return files.map((value) => {
    const { path: name, url, size, sha256, executable = false } = value ?? {};
    if (
      typeof name !== "string" ||
      !/^[^\\:\0]+$/.test(name) ||
      name.split("/").some((part) => !part || part === "." || part === "..")
    )
      throw refuse(`${String(name)} is not a path in the package`);
    if (typeof url !== "string" || !isHttps(url)) throw refuse(`the url of ${name} must be https`);
    if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_PACKAGE_BYTES)
      throw refuse(`the size of ${name} must be its bytes, at most 64 MB`);
    if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256))
      throw refuse(`the sha256 of ${name} must be 64 hex digits`);
    if (typeof executable !== "boolean")
      throw refuse(`executable of ${name} must be true or false`);
    return { path: name, url, size, sha256, executable };
  });
}

const isHttps = (url: string) => URL.canParse(url) && new URL(url).protocol === "https:";

async function assetBytes(asset: Asset, cache: string, ask: typeof fetch): Promise<Uint8Array> {
  const kept = path.join(cache, asset.sha256);
  const before = await readFile(kept).catch(() => undefined);
  if (before && isAsset(before, asset)) return before;
  const response = await ask(asset.url);
  // The bytes are checked below, so a redirect may lead anywhere on https.
  if (response.url && !isHttps(response.url))
    throw new Error(`${asset.path}: redirected to an address without https`);
  if (!response.ok || !response.body)
    throw new Error(`${asset.path}: ${asset.url} answered ${response.status}`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > asset.size) break;
    chunks.push(chunk);
  }
  if (size !== asset.size) throw new Error(`${asset.path}: its size is not ${asset.size}`);
  const bytes = Buffer.concat(chunks);
  if (!isAsset(bytes, asset)) throw new Error(`${asset.path}: its SHA-256 is not ${asset.sha256}`);
  await mkdir(cache, { recursive: true });
  // Whole or not at all, also when two plugins are packed at once.
  const part = `${kept}.${process.pid}.part`;
  await writeFile(part, bytes);
  await rename(part, kept);
  return bytes;
}

const isAsset = (bytes: Uint8Array, asset: Asset) =>
  bytes.length === asset.size && sha256(bytes) === asset.sha256;

/** The files by name, with one time and only the modes 0644 and 0755. */
async function zipFolder(folder: string): Promise<Uint8Array> {
  const files = await filesIn(folder);
  if (files.length > MAX_PACKAGE_FILES)
    throw new Error(`the package has over ${MAX_PACKAGE_FILES} files`);
  const entries: Zippable = {};
  let size = 0;
  for (const file of files) {
    const full = path.join(folder, file);
    const executable = ((await stat(full)).mode & 0o100) !== 0;
    const bytes = await readFile(full);
    size += bytes.length;
    entries[file] = [
      bytes,
      {
        level: 9,
        os: 3,
        attrs: (executable ? 0o100755 : 0o100644) * 0x10000,
        // A ZIP has no time zone: this is written as midnight everywhere.
        mtime: new Date(1980, 0, 1),
      },
    ];
  }
  // The host counts what a package unpacks to.
  if (size > MAX_PACKAGE_BYTES) throw new Error("the package's files are over 64 MB");
  return zipSync(entries);
}

/** The files below a folder, sorted, with `/` between the names. */
async function filesIn(folder: string, except: readonly string[] = []): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (except.includes(entry.name) || entry.name === ".DS_Store") continue;
    if (entry.isSymbolicLink())
      throw new Error(`${entry.name} is a link; a package holds only files`);
    if (entry.isDirectory())
      found.push(
        ...(await filesIn(path.join(folder, entry.name))).map((file) => `${entry.name}/${file}`),
      );
    else found.push(entry.name);
  }
  return found.sort();
}

export async function main(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      all: { type: "boolean" },
      out: { type: "string" },
      root: { type: "string", default: "." },
    },
  });
  const root = path.resolve(values.root);
  const sources = values.all ? pluginFolders(root) : positionals;
  if (!sources.length) {
    console.error("Usage: package <plugin folder>... | --all [--out <folder>]");
    process.exit(2);
  }
  const out = path.resolve(values.out ?? path.join(root, "dist"));
  for (const source of sources) {
    const packed = await packPlugin(source, out, {
      cache: path.join(root, ".cache", "assets"),
    });
    console.log(
      `${path.relative(process.cwd(), packed.file)}  ${packed.size} bytes  ${packed.sha256}`,
    );
  }
}
