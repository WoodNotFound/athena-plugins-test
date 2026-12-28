import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { unzipSync } from "fflate";
import {
  PLUGIN_API_VERSION,
  pluginActions,
  pluginBinding,
  pluginKind,
  providersOf,
  secretsGivenToPlugin,
  type PluginManifest,
} from "@phi-ai/athena-plugin-sdk/athena-plugin";
import {
  parseStoreIndex,
  type BlockedVersion,
  type StoreIndex,
  type StorePlugin,
  type StoreVersion,
} from "@phi-ai/athena-plugin-sdk/store-index";
import { compareVersions, compatibleApi, isVersion } from "@phi-ai/athena-plugin-sdk/version";
import { readManifest } from "./plugins.mts";

/** Every minor version of the interface there has been, one of each. */
export const API_VERSIONS = [PLUGIN_API_VERSION] as const;
/** So many of the newest versions stay in the list whatever they need. */
const NEWEST = 3;

export interface PublishedPackage {
  /** Where it can be downloaded. */
  url: string;
  /** With its signature. */
  bytes: Uint8Array;
  /** It was published, but Athena would refuse it: it is not listed. */
  unusable?: boolean;
}

/**
 * The list, and the files that are shown before installing by their path beside
 * it. Made from the packages alone, so it never depends on the list before.
 */
export function buildIndex(input: {
  packages: readonly PublishedPackage[];
  blocked: readonly BlockedEntry[];
  /** Ids in the order they are shown; the others follow by id. */
  order: readonly string[];
  serial: number;
  publishedAt: string;
}): { index: StoreIndex; files: Map<string, Uint8Array> } {
  const files = new Map<string, Uint8Array>();
  const plugins = new Map<string, (ReadPackage & { unusable?: boolean })[]>();
  for (const item of input.packages) {
    const read = { ...readPackage(item), unusable: item.unusable };
    const versions = plugins.get(read.id) ?? [];
    if (versions.some(({ entry }) => entry.version === read.entry.version))
      throw new Error(`${read.id} ${read.entry.version} is there twice`);
    plugins.set(read.id, [...versions, read]);
  }
  for (const { id, versions, unpublished } of input.blocked)
    for (const version of versions)
      if (!unpublished && !plugins.get(id)?.some(({ entry }) => entry.version === version))
        throw new Error(
          `blocked.json: ${id} ${version} was never published; is it a typing error?`,
        );
  for (const id of input.order)
    if (!plugins.has(id)) throw new Error(`order.json: there is no ${id}`);

  const place = (id: string) =>
    input.order.includes(id) ? input.order.indexOf(id) : input.order.length;
  const listed = [...plugins]
    .sort(([a], [b]) => place(a) - place(b) || (a < b ? -1 : 1))
    .map(([id, all]): StorePlugin => {
      const usable = all
        .filter(({ entry, unusable }) => !unusable && !isBlocked(input.blocked, id, entry.version))
        .sort((a, b) => compareVersions(b.entry.version, a.entry.version));
      const kept = keptVersions(usable.map(({ entry }) => entry));
      for (const { entry, shown } of usable)
        if (kept.includes(entry))
          for (const [name, bytes] of shown)
            files.set(`plugins/${id}/${entry.version}/${name}`, bytes);
      const { stands } = all[0]!;
      if (all.some((one) => !isDeepStrictEqual(one.stands, stands)))
        throw new Error(`${id} is not for the same thing in every version`);
      return { id, ...publisherOf(id), ...stands, versions: kept };
    });
  const index: StoreIndex = {
    schemaVersion: 1,
    serial: input.serial,
    publishedAt: input.publishedAt,
    plugins: listed,
    blocked: input.blocked.map(({ id, versions, reason }) => ({
      id,
      versions: [...versions],
      reason,
    })),
  };
  // Athena leaves out what it does not understand. Nothing here may be that.
  if (JSON.stringify(parseStoreIndex(index)) !== JSON.stringify(index))
    throw new Error("Athena would not read the whole list");
  return { index, files };
}

/** The newest ones, and the newest for every version of the interface. */
function keptVersions(newestFirst: readonly StoreVersion[]): StoreVersion[] {
  const kept = new Set(newestFirst.slice(0, NEWEST));
  for (const api of API_VERSIONS) {
    const best = newestFirst.find(({ athenaPluginApi }) => compatibleApi(athenaPluginApi, api));
    if (best) kept.add(best);
  }
  return newestFirst.filter((version) => kept.has(version));
}

const isBlocked = (blocked: readonly BlockedVersion[], id: string, version: string) =>
  blocked.some((item) => item.id === id && item.versions.includes(version));

function publisherOf(id: string): Pick<StorePlugin, "publisher" | "author"> {
  if (id.startsWith("ai.phi.")) return { publisher: "phi" };
  const [place, author, ...rest] = id.split(".");
  if (place !== "community" || !author || rest.length !== 1)
    throw new Error(`${id} belongs to nobody who may publish here`);
  return {
    publisher: "community",
    author: { name: author, url: `https://github.com/${author}` },
  };
}

interface ReadPackage {
  id: string;
  manifest: PluginManifest;
  manifestText: string;
  entry: StoreVersion;
  /** What no version of the plugin may change. */
  stands: Pick<StorePlugin, "kind" | "service" | "channel">;
  shown: Map<string, Uint8Array>;
}

const SHOWN = /^(?:README(?:\.[A-Za-z_]+)?\.md|icon\.(?:svg|png))$/;

export function readPackage({ url, bytes }: PublishedPackage): ReadPackage {
  const files = new Map(Object.entries(unzipSync(bytes)));
  const file = files.get("athena-plugin.json");
  if (!file) throw new Error(`${url} has no athena-plugin.json at its root`);
  const manifestText = new TextDecoder().decode(file);
  const manifest = readManifest(manifestText);
  const { id, version, engines, meta, contributes } = manifest;
  const shown = new Map(
    [...files].filter(([name]) => SHOWN.test(name)).sort(([a], [b]) => (a < b ? -1 : 1)),
  );
  const icon = meta.icon && files.get(meta.icon);
  if (icon) {
    shown.delete("icon.svg");
    shown.delete("icon.png");
    shown.set(meta.icon!.endsWith(".svg") ? "icon.svg" : "icon.png", icon);
  }
  const offers = [...new Set(providersOf(manifest).flatMap((item) => item.offers ?? []))];
  const [source] = contributes.sources ?? [];
  const channel = contributes.imChannels && pluginBinding(manifest)!.slice("im:".length);
  const actions = pluginActions(manifest);
  const givenToPlugin = secretsGivenToPlugin(manifest).map(({ name }) => name);
  return {
    id,
    manifest,
    manifestText,
    shown,
    stands: {
      kind: pluginKind(manifest),
      ...(source && { service: source.service }),
      ...(channel && { channel }),
    },
    entry: {
      version,
      athenaPluginApi: engines.athenaPluginApi,
      meta: {
        name: meta.name,
        ...(meta.summary && { summary: meta.summary }),
        ...(meta.category && { category: meta.category }),
      },
      ...(source?.watches && { watches: true as const }),
      ...(actions.length && { actions }),
      ...(offers.length && { offers }),
      ...(givenToPlugin.length && { givenToPlugin }),
      package: { url, size: bytes.length, sha256: sha256(bytes) },
      files: Object.fromEntries([...shown].map(([name, content]) => [name, sha256(content)])),
    },
  };
}

export interface BlockedEntry extends BlockedVersion {
  /**
   * There is no release of these: they were signed with a stolen key. Without
   * it a version that is not there is taken for a typing error.
   */
  unpublished?: true;
}

/** `blocked.json`, held to more than Athena asks of the list. */
export function parseBlocked(value: unknown): BlockedEntry[] {
  if (!Array.isArray(value)) throw new Error("blocked.json must be a list");
  return value.map((item: Partial<BlockedEntry> | null) => {
    const { id, versions, reason, unpublished } = item ?? {};
    if (typeof id !== "string") throw new Error("blocked.json: an id is missing");
    if (!Array.isArray(versions) || !versions.length || !versions.every(isVersion))
      throw new Error(`blocked.json: ${id} needs a list of versions`);
    if (!reason?.en?.trim() || !Object.values(reason).every((text) => typeof text === "string"))
      throw new Error(`blocked.json: ${id} needs a reason in English`);
    return {
      id,
      versions,
      reason,
      ...(unpublished === true && { unpublished }),
    };
  });
}

/** The packages in one of the folders the steps of a release hand on. */
export async function packagesIn(
  work: string,
  folder: "published" | "unsigned" | "signed",
): Promise<{ file: string; bytes: Uint8Array }[]> {
  const names = (await readdir(path.join(work, folder))).sort();
  return Promise.all(
    names.map(async (file) => ({
      file,
      bytes: await readFile(path.join(work, folder, file)),
    })),
  );
}

export const sha256 = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");
