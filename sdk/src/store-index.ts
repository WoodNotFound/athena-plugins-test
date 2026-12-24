/**
 * The list of plugins that can be installed: `index` of the signed envelope in
 * `package-format.ts`. The publishing tools write it and Athena reads it.
 */
import {
  PLUGIN_CATEGORIES,
  type pluginActions,
  type LocalizedText,
  type PluginKind,
} from "./athena-plugin";
import { MAX_PACKAGE_BYTES } from "./package-format";
import { compareVersions, isVersion } from "./version";

/** The languages Athena is shown in. English is the one a text must have. */
export const PLUGIN_LANGUAGES = [
  "en",
  "zh_CN",
  "zh_TW",
  "ja",
  "ko",
  "de",
  "es",
  "fr",
  "nl",
] as const;

export interface StoreIndex {
  schemaVersion: 1;
  /** One more with every list that is published. */
  serial: number;
  publishedAt: string;
  /** In the order they are shown. */
  plugins: StorePlugin[];
  blocked: BlockedVersion[];
}

export interface StorePlugin {
  id: string;
  publisher: "phi" | "community";
  /** Who wrote a community plugin. */
  author?: { name: string; url: string };
  /** This and the next two are the same in every version. */
  kind: PluginKind;
  /** Of a source: whose accounts it stands for. */
  service?: string;
  /** Of an IM bot. */
  channel?: string;
  /** Newest first. Empty when every version is blocked. */
  versions: StoreVersion[];
}

export interface StoreVersion {
  version: string;
  /** The interface versions it runs with, as `engines` in its manifest. */
  athenaPluginApi: string;
  meta: { name: LocalizedText; summary?: LocalizedText; category?: string };
  /** Of a source: new content of its accounts can be watched. */
  watches?: true;
  /** What its tools can do. */
  actions?: ReturnType<typeof pluginActions>;
  offers?: string[];
  /**
   * The keys the plugin is given itself, by the names `secretsGivenToPlugin`
   * has for them. A person is told before it is installed, and an update that
   * is given one more waits for them.
   */
  givenToPlugin?: string[];
  package: { url: string; size: number; sha256: string };
  /**
   * SHA-256 of what can be shown before installing: README.md, its
   * translations, and icon.svg or icon.png. They are beside the list, in
   * `plugins/<id>/<version>/`.
   */
  files: Record<string, string>;
}

export interface BlockedVersion {
  id: string;
  versions: string[];
  reason: LocalizedText;
}

const PUBLISHER_IDS = { phi: "ai.phi.", community: "community." } as const;
/** Who may publish under an id. Only a signature tells that they did. */
export const publisherOf = (id: string): StorePlugin["publisher"] | undefined =>
  (["phi", "community"] as const).find((publisher) => id.startsWith(PUBLISHER_IDS[publisher]));
const ID = /^[a-z0-9]+(?:\.[a-z0-9-]+)+$/;
const SHA256 = /^[0-9a-f]{64}$/;
const SHOWN_FILE = /^(?:README(?:\.[A-Za-z]{2,3}(?:_[A-Za-z0-9]{2,8})?)?\.md|icon\.(?:svg|png))$/;

/**
 * Reads a list whose signature was checked. A part it does not understand, as a
 * later Athena may have it, is left out. Throws only when nothing can be used.
 */
export function parseStoreIndex(value: unknown): StoreIndex {
  const index = record(value);
  if (index.schemaVersion !== 1) throw new Error("unknown schemaVersion");
  const { serial, publishedAt } = index;
  if (!isCount(serial)) throw new Error("serial is not a number above zero");
  if (typeof publishedAt !== "string") throw new Error("no publishedAt");
  // A list that lost its blocked versions must not pass for one without any.
  if (!Array.isArray(index.plugins) || !Array.isArray(index.blocked))
    throw new Error("plugins and blocked must be lists");
  const seen = new Set<string>();
  const plugins = index.plugins.flatMap((item) => {
    const plugin = parsePlugin(record(item));
    if (!plugin || seen.has(plugin.id)) return [];
    seen.add(plugin.id);
    return [plugin];
  });
  return {
    schemaVersion: 1,
    serial,
    publishedAt,
    plugins,
    blocked: index.blocked.flatMap((item) => parseBlocked(record(item))),
  };
}

function parsePlugin(item: Json): StorePlugin | undefined {
  const { id, publisher, kind, service, channel } = item;
  if (publisher !== "phi" && publisher !== "community") return undefined;
  if (!isId(id) || publisherOf(id) !== publisher || !isKind(kind) || !Array.isArray(item.versions))
    return undefined;
  const author = record(item.author);
  if (publisher === "community" && !(typeof author.name === "string" && isHttps(author.url)))
    return undefined;
  const versions = new Map<string, StoreVersion>();
  for (const value of item.versions) {
    const version = parseVersion(record(value));
    if (version && !versions.has(version.version)) versions.set(version.version, version);
  }
  return {
    id,
    publisher,
    ...(publisher === "community" && {
      author: { name: author.name as string, url: author.url as string },
    }),
    kind,
    ...(typeof service === "string" && { service }),
    ...(typeof channel === "string" && { channel }),
    versions: [...versions.values()].sort((a, b) => compareVersions(b.version, a.version)),
  };
}

function parseVersion(item: Json): StoreVersion | undefined {
  const { version, athenaPluginApi, givenToPlugin } = item;
  const meta = record(item.meta);
  const { url, size, sha256 } = record(item.package);
  const name = localized(meta.name);
  const summary = localized(meta.summary);
  if (
    !isVersion(version) ||
    typeof athenaPluginApi !== "string" ||
    !name ||
    // Without this it would pass for one that is given no key.
    !(givenToPlugin === undefined || isTexts(givenToPlugin)) ||
    !(isHttps(url) || isLocal(url)) ||
    !isCount(size) ||
    size > MAX_PACKAGE_BYTES ||
    !isSha256(sha256)
  )
    return undefined;
  return {
    version,
    athenaPluginApi,
    meta: {
      name,
      ...(summary && { summary }),
      ...(typeof meta.category === "string" && { category: meta.category }),
    },
    ...(item.watches === true && { watches: true as const }),
    ...(Array.isArray(item.actions) && {
      actions: item.actions.flatMap((action) => parseAction(record(action))),
    }),
    ...(Array.isArray(item.offers) && {
      offers: item.offers.filter((offer) => typeof offer === "string"),
    }),
    ...(givenToPlugin?.length && { givenToPlugin }),
    package: { url, size, sha256 },
    files: Object.fromEntries(
      Object.entries(record(item.files)).filter(
        (entry): entry is [string, string] => SHOWN_FILE.test(entry[0]) && isSha256(entry[1]),
      ),
    ),
  };
}

function parseAction(item: Json): ReturnType<typeof pluginActions> {
  const { name, effect } = item;
  const title = localized(item.title);
  if (
    typeof name !== "string" ||
    !title ||
    (effect !== "local" && effect !== "read" && effect !== "write")
  )
    return [];
  return [
    {
      name,
      title,
      effect,
      ...(item.investigation === true && { investigation: true as const }),
    },
  ];
}

function parseBlocked(item: Json): BlockedVersion[] {
  if (!isId(item.id) || !Array.isArray(item.versions)) return [];
  return [
    {
      id: item.id,
      versions: item.versions.filter(isVersion),
      // Blocked with or without a reason that can be shown.
      reason: localized(item.reason) ?? {},
    },
  ];
}

type Json = Record<string, unknown>;

const record = (value: unknown): Json =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
const isKind = (value: unknown): value is PluginKind =>
  typeof value === "string" && Object.hasOwn(PLUGIN_CATEGORIES, value);
const isTexts = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");
const isId = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 128 && ID.test(value);
const isSha256 = (value: unknown): value is string =>
  typeof value === "string" && SHA256.test(value);
const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0;
const isHttps = (value: unknown): value is string =>
  typeof value === "string" && URL.canParse(value) && new URL(value).protocol === "https:";

/** A copy of the list on a developer's own computer has its packages there. */
const isLocal = (value: unknown): value is string =>
  typeof value === "string" &&
  URL.canParse(value) &&
  ["http://127.0.0.1", "http://localhost"].includes(new URL(value).origin.replace(/:\d+$/, ""));

/** The texts by language, or nothing when there is none. */
function localized(value: unknown): LocalizedText | undefined {
  const texts = Object.entries(record(value)).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string",
  );
  return texts.length ? Object.fromEntries(texts) : undefined;
}
