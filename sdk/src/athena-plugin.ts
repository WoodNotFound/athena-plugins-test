import type {
  Choice,
  PluginModelRequest,
  ProviderAbility,
  ProviderModel,
  RequestKind,
  TestReport,
} from "./model-provider";
import { SPEECH_JOBS, type SpeechMethods } from "./speech";
import type { ModelCategory } from "./model-category";
import type { ImChannelDriver } from "./im-channel";
import {
  parseChannels,
  parseSources,
  parseTools,
  type ImChannelDeclaration,
  type PluginToolDeclaration,
  type SourceDeclaration,
} from "./manifest-contributions";
import {
  localeMap,
  ManifestError,
  object,
  parseFields,
  strings,
  type LocalizedText,
  type PluginField,
} from "./manifest-fields";

export { PLACEHOLDER_KEY } from "./socket-request";
export {
  fieldOrigin,
  localizedText,
  ManifestError,
  savesValue,
  selectOptions,
  sendToOrigin,
  type LocalizedText,
  type PluginField,
  type SelectOption,
} from "./manifest-fields";
export type {
  ImChannelDeclaration,
  PluginToolDeclaration,
  SourceDeclaration,
  ToolEffect,
} from "./manifest-contributions";

export const PLUGIN_API_VERSION = "1.1.0" as const;

/** What a plugin brings, and it brings one kind only. */
export type PluginKind = "model" | "source" | "tool" | "im";

/** The small headings a kind is listed under. IM bots have none. */
export const PLUGIN_CATEGORIES = {
  model: ["vendor", "cloud", "local", "decision"],
  source: ["mail", "files", "communication", "development", "other"],
  tool: ["search", "content", "life", "development", "other"],
  im: [],
} as const satisfies Record<PluginKind, readonly string[]>;
export type PluginCategory = (typeof PLUGIN_CATEGORIES)[PluginKind][number];

const PROVIDER_OFFERS = [
  "chat",
  "vision",
  "embedding",
  "image",
  "speech",
  "listen",
  "decision",
] as const;
export type ProviderOffer = (typeof PROVIDER_OFFERS)[number];

export interface PluginContributionManifest {
  id: string;
  name: Record<string, string>;
  supports: readonly ProviderAbility[];
  /** What a person can use it for, as shown on the plugin page. */
  offers?: ProviderOffer[];
  instances?: {
    label?: Record<string, string>;
    fields: Record<string, PluginField>;
  };
  unavailable?: { reason: string };
}

export interface PluginManifest {
  manifestVersion: 1;
  id: string;
  version: string;
  engines: { athenaPluginApi: string };
  meta: {
    name: LocalizedText;
    /** A .svg or .png file in the package. */
    icon?: string;
    summary?: LocalizedText;
    category?: PluginCategory;
  };
  /** Its code. A source of a service Athena connects to has none. */
  main?: string;
  ui?: { entry: string };
  settings?: Record<string, PluginField>;
  contributes: PluginContributions;
}

type OneOf<All, Key extends keyof All = keyof All> = Key extends unknown
  ? Pick<All, Key> & Partial<Record<Exclude<keyof All, Key>, undefined>>
  : never;
export type PluginContributions =
  | (OneOf<
      {
        providers: PluginContributionManifest[];
        sources: [SourceDeclaration];
        imChannels: [ImChannelDeclaration];
        tools: PluginToolDeclaration[];
      },
      "providers" | "sources" | "imChannels"
    > & { toolSummary?: undefined })
  | {
      tools: PluginToolDeclaration[];
      /** For the model, one line in English: when to load the tools. */
      toolSummary: string;
      providers?: undefined;
      sources?: undefined;
      imChannels?: undefined;
    };

export function pluginKind({ contributes }: Pick<PluginManifest, "contributes">): PluginKind {
  if (contributes.sources) return "source";
  if (contributes.tools) return "tool";
  if (contributes.imChannels) return "im";
  return "model";
}

/** The declared providers; none for the other kinds. */
export function providersOf({
  contributes,
}: Pick<PluginManifest, "contributes">): readonly PluginContributionManifest[] {
  return contributes.providers ?? [];
}

/** What its tools can do, as shown before it is installed. */
export function pluginActions({
  contributes,
}: Pick<PluginManifest, "contributes">): Array<
  Pick<PluginToolDeclaration, "name" | "title" | "effect" | "investigation">
> {
  return (contributes.tools ?? []).map(({ name, title, effect, investigation }) => ({
    name,
    title,
    effect,
    ...(investigation && { investigation }),
  }));
}

/**
 * The accounts or the bots it stands for: one plugin has them, and no later
 * version of it has others.
 */
export function pluginBinding({
  id,
  contributes: { sources, imChannels },
}: Pick<PluginManifest, "id" | "contributes">): string | undefined {
  if (sources) return `source:${sources[0].service}`;
  if (imChannels) return `im:${imChannels[0].id ?? id}`;
  return undefined;
}

/**
 * The keys a plugin is given itself, instead of having Athena put them on its
 * requests. A person is told before it is installed. `name` says where the
 * field is, and is no other's in the same manifest.
 */
export function secretsGivenToPlugin({
  id,
  settings = {},
  contributes,
}: Pick<PluginManifest, "id" | "settings" | "contributes">): Array<{
  name: string;
  label?: LocalizedText;
}> {
  const given = (place: string, fields: Record<string, PluginField>, all = false) =>
    Object.entries(fields).flatMap(([name, field]) =>
      field.type === "secret" && (all || field.givenToPlugin)
        ? [
            {
              name: `${place}.${name}`,
              ...(field.label && { label: field.label }),
            },
          ]
        : [],
    );
  return [
    ...given("settings", settings),
    ...providersOf({ contributes }).flatMap((provider) =>
      given(`providers.${provider.id}`, provider.instances?.fields ?? {}),
    ),
    // A bot connects by itself.
    ...(contributes.imChannels ?? []).flatMap((channel) =>
      given(`imChannels.${channel.id ?? id}`, channel.fields, true),
    ),
  ];
}

const ID = /^[a-z0-9]+(?:\.[a-z0-9-]+)+$/;
const CONTRIBUTION_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const PROVIDER_ABILITIES = new Set<ProviderAbility>([
  "responses",
  "chat",
  "embeddings",
  "decisions",
  "images",
  "images.edit",
  "image",
  "speech",
  "transcribe",
  ...SPEECH_JOBS,
  "videos.submit",
  "videos.status",
  "videos.content",
]);
/** A relative .svg or .png path that cannot leave the package or be a URL. */
function iconPath(value: string): boolean {
  return (
    /\.(svg|png)$/.test(value) &&
    !/[\\:\0]/.test(value) &&
    value.split("/").every((segment) => segment && segment !== "." && segment !== "..")
  );
}

function parseOffers(
  value: unknown,
  provider: string,
  warnings: string[],
): ProviderOffer[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    warnings.push(`invalid offers on provider ${provider}`);
    return undefined;
  }
  return value.filter((offer): offer is ProviderOffer => {
    if (PROVIDER_OFFERS.includes(offer)) return true;
    warnings.push(`unknown offer ${String(offer)} on provider ${provider}`);
    return false;
  });
}

const CONTRIBUTIONS: Record<string, PluginKind> = {
  providers: "model",
  sources: "source",
  tools: "tool",
  imChannels: "im",
};

export interface UnavailablePluginContribution {
  type: string;
  id: string;
  reason: "unsupported_contribution";
}

export function parseManifest(
  json: unknown,
  options: {
    mode?: "install" | "load";
    /** Known to be published by Phi, or by the store: it may have an `ai.phi.` id. */
    trusted?: boolean;
  } = {},
):
  | {
      manifest: PluginManifest;
      warnings: string[];
      unavailableContributions: UnavailablePluginContribution[];
    }
  | ManifestError {
  try {
    const root = object(json);
    if (!root || root.manifestVersion !== 1)
      throw new ManifestError("manifest_version", "manifestVersion must be 1");
    if (typeof root.id !== "string" || root.id.length > 128)
      throw new ManifestError("invalid_id", "plugin id must be a reverse-domain id");
    if (!ID.test(root.id))
      throw new ManifestError("invalid_id", "plugin id must be a reverse-domain id");
    if (!options.trusted && root.id.startsWith("ai.phi."))
      throw new ManifestError("reserved_id", "ai.phi. ids are for the plugins Phi publishes");
    if (typeof root.version !== "string" || !SEMVER.test(root.version))
      throw new ManifestError("invalid_version", "plugin version must be strict semver");
    const engines = object(root.engines);
    if (!engines || typeof engines.athenaPluginApi !== "string")
      throw new ManifestError("invalid_engine", "engines.athenaPluginApi is required");
    if (engines.athenaPluginApi.length > 64)
      throw new ManifestError("invalid_engine", "engines.athenaPluginApi is too long");
    const meta = object(root.meta);
    if (!meta || !localeMap(meta.name))
      throw new ManifestError("invalid_meta", "meta.name is required");
    const contributes = object(root.contributes);
    if (!contributes) throw new ManifestError("invalid_contributes", "providers are required");
    const unavailableContributions: UnavailablePluginContribution[] = [];
    const warnings: string[] = [];
    // An installed plugin that loaded before must keep loading; a new install
    // must be right.
    const dropsBadMeta = options.mode === "load";
    const badMeta = (message: string) => {
      if (!dropsBadMeta) throw new ManifestError("invalid_meta", message);
      warnings.push(message);
    };
    let summary: LocalizedText | undefined;
    if (localeMap(meta.summary, 80)) summary = meta.summary;
    else if (meta.summary !== undefined)
      badMeta("meta.summary must be at most 80 characters in each language");
    let icon: string | undefined;
    if (typeof meta.icon === "string") {
      if (iconPath(meta.icon)) icon = meta.icon;
      else badMeta("meta.icon must be an .svg or .png file in the package");
    }
    const kinds = Object.keys(CONTRIBUTIONS).filter((key) => Object.hasOwn(contributes, key));
    // What was installed before there were other kinds stays a model plugin.
    const type =
      kinds.length === 1 || (options.mode === "load" && kinds.includes("providers"))
        ? (kinds.find((key) => key === "providers") ?? kinds[0])
        : undefined;
    if (kinds.length > 1 && !type)
      throw new ManifestError("invalid_contributes", "a plugin brings one kind of contribution");
    for (const [key, entries] of Object.entries(contributes)) {
      if (key === type || (key === "toolSummary" && type === "tools")) continue;
      if (options.mode !== "load")
        throw new ManifestError("unsupported_contribution", `${key} is not supported yet`);
      warnings.push(`unsupported contribution type ${key}`);
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        const id = object(entry)?.id;
        if (typeof id === "string")
          unavailableContributions.push({
            type: key,
            id,
            reason: "unsupported_contribution",
          });
      }
    }
    if (!type && options.mode !== "load")
      throw new ManifestError("invalid_contributes", "providers are required");
    const kind = type ? CONTRIBUTIONS[type]! : "model";
    const rawProviders =
      kind !== "model" || (!type && options.mode === "load") ? [] : contributes.providers;
    if (!Array.isArray(rawProviders))
      throw new ManifestError("invalid_contributes", "providers must be an array");
    const providers = rawProviders.map((raw) => {
      try {
        const provider = object(raw);
        if (!provider || typeof provider.id !== "string" || !CONTRIBUTION_ID.test(provider.id))
          throw new ManifestError("invalid_contribution_id");
        if (
          !localeMap(provider.name) ||
          !strings(provider.supports) ||
          provider.supports.some((ability) => !PROVIDER_ABILITIES.has(ability as ProviderAbility))
        )
          throw new ManifestError("invalid_supports");
        const instances = provider.instances === undefined ? undefined : object(provider.instances);
        if (instances && (instances.fields === undefined || !object(instances.fields)))
          throw new ManifestError("invalid_instances");
        const offers = parseOffers(provider.offers, provider.id, warnings);
        return {
          id: provider.id,
          name: provider.name,
          supports: provider.supports as ProviderAbility[],
          ...(offers ? { offers } : {}),
          ...(instances
            ? {
                instances: {
                  ...(localeMap(instances.label, 200) ? { label: instances.label } : {}),
                  fields: parseFields(instances.fields, warnings, {
                    mode: options.mode,
                    in: "form",
                  }),
                },
              }
            : {}),
        } satisfies PluginContributionManifest;
      } catch (error) {
        if (options.mode !== "load") throw error;
        const provider = object(raw);
        const id =
          typeof provider?.id === "string" && CONTRIBUTION_ID.test(provider.id)
            ? provider.id
            : "unavailable";
        const name = localeMap(provider?.name) ? provider.name : { en: id };
        warnings.push(`unavailable provider ${id}`);
        return {
          id,
          name,
          supports: [],
          unavailable: {
            reason: error instanceof ManifestError ? error.code : "invalid",
          },
        } satisfies PluginContributionManifest;
      }
    });
    const contributionIds = new Set<string>();
    for (const provider of providers) {
      if (provider.unavailable?.reason === "invalid_contribution_id") continue;
      if (contributionIds.has(provider.id)) throw new ManifestError("duplicate_contribution_id");
      contributionIds.add(provider.id);
    }
    const byPhi = root.id.startsWith("ai.phi.");
    const contributions: PluginContributions =
      kind === "tool"
        ? parseTools(contributes)
        : kind === "source"
          ? { sources: parseSources(contributes.sources, byPhi) }
          : kind === "im"
            ? {
                imChannels: parseChannels(contributes.imChannels, byPhi, warnings, options.mode),
              }
            : { providers };
    // Only a source has no code: Athena has it.
    if (kind === "source" ? root.main !== undefined : !root.main)
      throw new ManifestError(
        "invalid_main",
        kind === "source"
          ? "a source of a service Athena connects to has no main"
          : "main is required",
      );
    if (root.main !== undefined && typeof root.main !== "string")
      throw new ManifestError("invalid_main", "main is a file name");
    const settings =
      root.settings === undefined
        ? undefined
        : parseFields(root.settings, warnings, {
            mode: options.mode,
            in: "settings",
            english: kind !== "model",
            ...(kind === "source" && { list: "accounts" }),
            ...(kind === "im" && { list: "bots" }),
          });
    const headings: readonly PluginCategory[] = PLUGIN_CATEGORIES[kind];
    let category = headings.find((item) => item === meta.category);
    if (meta.category !== undefined && !category) {
      warnings.push(`unknown category ${String(meta.category)}`);
      category = headings.find((item) => item === "other");
    }
    const manifest: PluginManifest = {
      manifestVersion: 1,
      id: root.id,
      version: root.version,
      engines: { athenaPluginApi: engines.athenaPluginApi },
      meta: {
        name: meta.name,
        ...(icon === undefined ? {} : { icon }),
        ...(summary ? { summary } : {}),
        ...(category ? { category } : {}),
      },
      ...(root.main !== undefined && { main: root.main }),
      ...(object(root.ui)?.entry && typeof object(root.ui)?.entry === "string"
        ? { ui: { entry: object(root.ui)!.entry as string } }
        : {}),
      ...(settings ? { settings } : {}),
      contributes: contributions,
    };
    return { manifest, warnings, unavailableContributions };
  } catch (error) {
    return error instanceof ManifestError
      ? error
      : new ManifestError("invalid_manifest", String(error));
  }
}

export interface PluginInstance {
  id: string;
  type: "providers";
  contributionId: string;
  label: string;
  enabled: boolean;
  status: "ok" | "needs-setup" | "unavailable";
  statusReason?: "address_changed";
  settings: Record<string, unknown>;
  data: Record<string, unknown>;
  revision: number;
  settingsRevision?: number;
  createdAt: number;
  updatedAt: number;
}
export interface PluginAccount {
  readonly settings: {
    get(): Promise<Record<string, unknown>>;
    set(patch: Record<string, unknown>): Promise<void>;
  };
  /**
   * For a package that connects by itself, or a vendor whose requests are
   * signed. Only a key whose field says `givenToPlugin`; for any other, and
   * wherever it is possible, `api.fetch` and `api.webSocket` put the key on the
   * request.
   */
  readonly secrets: {
    get(key: string, instanceId?: string): Promise<string | undefined>;
  };
  readonly instances: {
    list(type: "providers", contributionId: string): Promise<readonly PluginInstance[]>;
    get(
      type: "providers",
      contributionId: string,
      instanceId: string,
    ): Promise<PluginInstance | null>;
    setData(
      type: "providers",
      contributionId: string,
      instanceId: string,
      data: Record<string, unknown>,
      revision: number,
    ): Promise<void>;
  };
}
export interface PluginProviderCall {
  kind: RequestKind;
  model: string;
  instanceId?: string;
  body: unknown;
  headers: Headers;
  signal: AbortSignal;
  account: PluginAccount;
}
/**
 * Models declare imageApis in preference order for Athena's image test.
 * A model declaring "native" must declare it alone and the provider must
 * support "image". Its call receives kind: "image" with an ImageRequest body
 * and returns a Response containing an ImageResult as JSON.
 */
export interface PluginProvider extends SpeechMethods<{
  account: PluginAccount;
}> {
  id: string;
  supports: readonly ProviderAbility[];
  /** The list never changes at run time: no refresh is offered for it. */
  staticModels?: boolean;
  /**
   * `stored`: prefer what the connections keep over reading the source.
   * `asked`: a person asks for this read, so try again what failed just before.
   */
  listModels?(
    account: PluginAccount,
    options?: { stored?: boolean; asked?: boolean },
  ): Promise<ProviderModel[]>;
  recommend?(account: PluginAccount): Promise<Partial<Record<ModelCategory, string>>>;
  call(call: PluginProviderCall): Promise<Response>;
  test?(
    account: PluginAccount,
    category: ModelCategory,
    model: string,
    instanceId?: string,
  ): Promise<TestReport>;
  validateInstance?(
    input: {
      fields: Record<string, unknown>;
      previousData?: Record<string, unknown>;
      fetch(field: string, path: string, init?: PluginFetchInit): Promise<Response>;
      secret: DraftSecret;
    },
    account: PluginAccount,
  ): Promise<{ label?: string; data?: Record<string, unknown> }>;
  /**
   * Asks the vendor about a plugin's own settings before they are saved: when
   * the key, the address it goes to or a required field changed. Throw a
   * `PluginSettingsError` to refuse them. It has ten seconds.
   */
  validateSettings?(
    input: {
      /** All settings as they would be saved; secrets are left out. */
      settings: Record<string, unknown>;
      /**
       * Resolves secrets and url fields from what is about to be saved. It stops
       * working when the check ends.
       */
      fetch: AthenaPluginApi["fetch"];
      secret: DraftSecret;
    },
    account: PluginAccount,
  ): Promise<void>;
}

/** Like `account.secrets.get`, for a key that is about to be saved. */
export type DraftSecret = (key: string) => Promise<string | undefined>;

export const PLUGIN_SETTINGS_ERRORS = [
  "key_rejected",
  "address_unreachable",
  "vendor_unavailable",
  "vendor_refused",
] as const;

/** Why settings were not saved. The host knows it by its `code`. */
export class PluginSettingsError extends Error {
  readonly code: (typeof PLUGIN_SETTINGS_ERRORS)[number];
  /** The vendor's own words. The host shortens them and takes any key out. */
  readonly detail?: string;
  constructor(code: PluginSettingsError["code"], detail?: string) {
    super(code);
    this.name = "PluginSettingsError";
    this.code = code;
    if (detail) this.detail = detail;
  }
}

/**
 * A public https address, or one from the settings with a path of it: `field`
 * is a `url`, or a `secret`, which stands for where its `sendTo` leads.
 */
export type PluginFetchTarget =
  | string
  | {
      account: PluginAccount;
      /** Without it, `field` is one of the plugin's own settings. */
      instanceId?: string;
      field: string;
      path?: string;
    };

/** The constructor an AI SDK package takes as its `webSocket`. */
export type PluginWebSocketConstructor = new (
  url: string | URL,
  protocols?: string | string[],
  options?: { headers?: Record<string, string | undefined> },
) => WebSocket;

export type PluginFetchInit = RequestInit & {
  account?: PluginAccount;
  secret?: {
    key: string;
    instanceId?: string;
    name: string;
  } & (
    | {
        in: "header";
        /** Up to 32 printable ASCII characters, prepended by the host. */
        prefix?: string;
        /** Permit an absent credential only for an optional declared field. */
        optional?: boolean;
      }
    | { in: "query" | "path"; prefix?: never; optional?: never }
  );
};

/** How long to wait for a public catalog. */
export interface CatalogRead {
  /** `undefined` from 5 s after the download began, which goes on for the next reader. */
  soon?: boolean;
  /** Download again after a failure, which is otherwise remembered for 10 minutes. */
  retryFailed?: boolean;
}

export interface PluginActionInput {
  account: PluginAccount;
  /** What the form shows, saved or not. It never holds a secret. */
  values: Record<string, unknown>;
  signal: AbortSignal;
}
export interface PluginActionResult {
  state: "ok" | "todo" | "error";
  text: LocalizedText | string;
}

export interface PluginToolContext {
  account: PluginAccount;
  /** Aborted when the person stops, and after 60 seconds. */
  signal: AbortSignal;
  /** The language Athena is shown in. */
  language: string;
}
export type PluginToolResult =
  | { text: string }
  | {
      content: Array<
        | { type: "text"; text: string }
        /** PNG, JPEG or WebP, at most 5 MB, and at most four of them. */
        | { type: "image"; mimeType: string; data: Uint8Array }
      >;
    };

export interface AthenaPluginApi {
  host: {
    apiVersion: string;
    /** Whether this Athena runs plugins of a `PluginKind`. */
    supports(kind: string): boolean;
  };
  plugin: { id: string; version: string };
  fetch(target: PluginFetchTarget, init?: PluginFetchInit): Promise<Response>;
  /**
   * Opens sockets to `target`'s origin, by the rules of `fetch`. The key is
   * put where `secret` says and in the place of `PLACEHOLDER_KEY`, also in a
   * subprotocol. The sockets close when the plugin stops, and when the person
   * changes or removes the key or the address, also a key the plugin read with
   * `secrets.get`; from then on the constructor throws `connection_changed`.
   * Say whose socket it is with `account`: without it, a changed key of any
   * account closes it.
   */
  webSocket(
    target: PluginFetchTarget,
    init?: Pick<PluginFetchInit, "account" | "secret">,
  ): Promise<PluginWebSocketConstructor>;
  log: {
    debug(message: string, details?: unknown): void;
    info(message: string, details?: unknown): void;
    warn(message: string, details?: unknown): void;
    error(message: string, details?: unknown): void;
  };
  settings: {
    /**
     * Answers a `button` or a `status` of the plugin's settings. It has ten
     * seconds.
     */
    onAction(
      name: string,
      handler: (input: PluginActionInput) => Promise<PluginActionResult>,
    ): () => void;
  };
  tools: {
    /** Each tool the manifest declares, before `activate` ends. */
    register(
      name: string,
      run: (
        input: Record<string, unknown>,
        context: PluginToolContext,
      ) => Promise<PluginToolResult>,
    ): () => void;
  };
  imChannels: {
    /** `id` is the declared one, or the plugin's own without one. */
    register(id: string, driver: ImChannelDriver): () => void;
  };
  instances: {
    onChange(
      listener: (event: {
        kind: "added" | "updated" | "removed" | "secretChanged";
        account: PluginAccount;
        instance: PluginInstance;
      }) => void | Promise<void>,
    ): () => void;
  };
  providers: {
    register(provider: PluginProvider): () => void;
    dispatch(
      choice: Choice,
      request: PluginModelRequest,
      account: PluginAccount,
    ): Promise<Response>;
  };
  /**
   * What the public model catalogs answer, downloaded and kept by Athena for
   * every plugin, and `undefined` while one cannot be read. It is the same
   * object for as long as it is kept, and not to be changed.
   */
  catalogs: {
    /** `https://models.dev/api.json` */
    modelsDev(options?: CatalogRead): Promise<unknown>;
    /** `https://openrouter.ai/api/v1/models`, for models of every kind */
    openRouter(options?: CatalogRead): Promise<unknown>;
  };
}
export interface AthenaPlugin {
  manifest: PluginManifest;
  activate(api: AthenaPluginApi): void | Promise<void>;
}
