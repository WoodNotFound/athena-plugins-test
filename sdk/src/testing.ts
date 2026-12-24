import { isIP } from "node:net";
import { addressClass } from "./address-class";
import type { ImChannelDriver } from "./im-channel";
import { httpAddress, socketRequest } from "./socket-request";
import { speechMatches } from "./speech";
import {
  PLUGIN_API_VERSION,
  pluginKind,
  providersOf,
  sendToOrigin,
  type AthenaPluginApi,
  type PluginAccount,
  type PluginFetchInit,
  type PluginInstance,
  type PluginManifest,
  type PluginProvider,
  type PluginWebSocketConstructor,
} from "./athena-plugin";

export type LogLevel = keyof AthenaPluginApi["log"];

/** A connection as a test writes it; what it leaves out is as after a save. */
export type TestInstance = Partial<PluginInstance> &
  Pick<PluginInstance, "id" | "contributionId"> & {
    secrets?: Record<string, string>;
  };

export interface TestApiOptions {
  manifest: PluginManifest;
  /** The plugin's own settings, and the keys saved with them. */
  settings?: Record<string, unknown>;
  secrets?: Record<string, string>;
  /** Kept as given: a test sees what the plugin wrote to `data`. */
  instances?: TestInstance[];
  /** The vendor. A key the plugin asked for is on the request it gets. */
  fetch: typeof fetch;
  /** What the public catalogs say. Without it `fetch` is asked for them. */
  catalogs?: { modelsDev?: unknown; openRouter?: unknown };
  /** Another provider's model, for a plugin that uses one. */
  dispatch?: AthenaPluginApi["providers"]["dispatch"];
  /** Opens the vendor's sockets. The key is in what it is given. */
  webSocket?: PluginWebSocketConstructor;
}

type Action = Parameters<AthenaPluginApi["settings"]["onAction"]>[1];
type Tool = Parameters<AthenaPluginApi["tools"]["register"]>[1];

/**
 * What a plugin gets from Athena, for its tests. It keeps Athena's rules on
 * requests: a key goes only where the manifest sends it, a fixed address must
 * be a public https one, an address on this computer or the local network must
 * come from the settings, no redirect is followed, and no whole key comes back
 * in an error. Athena also takes out a key the vendor repeats in part, and in a
 * good answer. Two things only Athena checks: the input of a tool against its
 * inputSchema, and that everything the manifest declares is registered.
 */
export function createTestApi(options: TestApiOptions): {
  api: AthenaPluginApi;
  /** What the plugin registered, by id. */
  providers: Map<string, PluginProvider>;
  tools: Map<string, Tool>;
  channels: Map<string, ImChannelDriver>;
  /** What answers the buttons and states of the settings, by action. */
  actions: Map<string, Action>;
  account: PluginAccount;
  logs: { level: LogLevel; message: string; details: unknown }[];
} {
  const { manifest, settings = {}, secrets = {}, instances = [] } = options;
  const providers = new Map<string, PluginProvider>();
  const tools = new Map<string, Tool>();
  const channels = new Map<string, ImChannelDriver>();
  const actions = new Map<string, Action>();
  const keep = <T>(what: string, map: Map<string, T>, name: string, value: T) => {
    if (map.has(name)) throw new Error(`${what}_already_registered`);
    map.set(name, value);
    return () => {
      map.delete(name);
    };
  };
  const logs: { level: LogLevel; message: string; details: unknown }[] = [];

  const find = (instanceId: string) => {
    const instance = instances.find(({ id }) => id === instanceId);
    if (!instance) throw new Error("instance_not_found");
    return instance;
  };
  /** The declared fields and saved values a key or an address belongs to. */
  const scopeOf = (instanceId: string | undefined) => {
    if (instanceId === undefined) return { fields: manifest.settings ?? {}, settings, secrets };
    const instance = find(instanceId);
    const fields = providersOf(manifest).find(({ id }) => id === instance.contributionId)?.instances
      ?.fields;
    if (!fields) throw new Error("instance_not_found");
    return {
      fields,
      settings: instance.settings ?? {},
      secrets: instance.secrets ?? {},
    };
  };
  const complete = ({ secrets: _secrets, ...given }: TestInstance): PluginInstance => ({
    type: "providers",
    label: given.id,
    enabled: true,
    status: "ok",
    settings: {},
    data: {},
    revision: 1,
    createdAt: 0,
    updatedAt: 0,
    ...given,
  });

  const account: PluginAccount = {
    settings: {
      get: async () => settings,
      set: async (patch) => {
        for (const name of Object.keys(patch))
          if (!Object.hasOwn(manifest.settings ?? {}, name)) throw new Error("undeclared_setting");
        Object.assign(settings, patch);
      },
    },
    secrets: {
      get: async (key, id) => {
        const { fields, settings: now, secrets: saved } = scopeOf(id);
        const field = Object.hasOwn(fields, key) ? fields[key] : undefined;
        if (field?.type !== "secret") throw new Error("undeclared_secret");
        if (!field.givenToPlugin) throw new Error("secret_not_given");
        // A key is kept for the address it was typed for.
        return sendToOrigin(fields, now, key) && saved[key];
      },
    },
    instances: {
      list: async (_type, contributionId) =>
        instances.filter((instance) => instance.contributionId === contributionId).map(complete),
      get: async (_type, contributionId, id) => {
        const instance = instances.find(
          (item) => item.id === id && item.contributionId === contributionId,
        );
        return instance ? complete(instance) : null;
      },
      setData: async (_type, _contributionId, id, data, revision) => {
        const instance = find(id);
        if (complete(instance).revision !== revision) throw new Error("stale_instance_revision");
        instance.data = data;
        instance.revision = revision + 1;
      },
    },
  };

  /** Where a request goes, and the key it may carry there. */
  const allow = (
    target: Parameters<AthenaPluginApi["fetch"]>[0],
    init: Pick<PluginFetchInit, "account" | "secret">,
  ): { url: URL; key?: string } => {
    const { secret } = init;
    if (
      secret?.prefix !== undefined &&
      (secret.in !== "header" || !/^[\x21-\x7e ]{0,32}$/.test(secret.prefix))
    )
      throw new Error("invalid_secret_placement");
    const instanceId =
      secret?.instanceId ?? (typeof target === "string" ? undefined : target.instanceId);
    let url: URL;
    /** A person typed the address. */
    let typed = typeof target !== "string";
    if (typeof target === "string") url = new URL(target);
    else {
      const scope = scopeOf(target.instanceId);
      const field = Object.hasOwn(scope.fields, target.field)
        ? scope.fields[target.field]
        : undefined;
      const ofKey = field?.type === "secret";
      const address = ofKey
        ? sendToOrigin(scope.fields, scope.settings, target.field)
        : scope.settings[target.field];
      if ((!ofKey && field?.type !== "url") || typeof address !== "string")
        throw new Error("instance_url_unavailable");
      if (ofKey) {
        const [path = ""] = (target.path ?? "").split(/[?#]/);
        if (path.split(/[\\/]/).some((part) => /^(?:\.|%2e){2}$/i.test(part)))
          throw new Error("invalid_path");
        const { sendTo } = field;
        typed =
          sendTo !== undefined &&
          Object.hasOwn(scope.fields, sendTo) &&
          scope.fields[sendTo]!.type === "url";
      }
      url = new URL(target.path ?? "", address);
      if (url.origin !== new URL(address).origin) throw new Error("instance_origin_mismatch");
    }
    checkAddress(url, typed);
    let key: string | undefined;
    if (secret) {
      if (!init.account && typeof target === "string") throw new Error("secret_requires_account");
      const scope = scopeOf(instanceId);
      const field = scope.fields[secret.key];
      if (field?.type !== "secret") throw new Error("undeclared_secret");
      key = scope.secrets[secret.key];
      const origin = sendToOrigin(scope.fields, scope.settings, secret.key);
      const optional = secret.in === "header" && secret.optional && field.required !== true;
      if (origin ? origin !== url.origin : key !== undefined || !optional)
        throw new Error("secret_origin_mismatch");
      if (key === undefined && !optional) throw new Error("secret_unavailable");
    }
    return { url, key };
  };
  const send: AthenaPluginApi["fetch"] = async (target, init = {}) => {
    const { secret, account: _account, ...request } = init;
    const { url, key } = allow(target, init);
    const headers = new Headers(request.headers);
    // The address itself says which host it is.
    headers.delete("host");
    if (secret && key !== undefined) place(secret, key, url, headers);
    let { body } = request;
    if (body instanceof FormData) {
      const encoded = new Response(body);
      headers.set("content-type", encoded.headers.get("content-type")!);
      body = new Uint8Array(await encoded.arrayBuffer());
    }
    const response = await options.fetch(url.href, {
      ...request,
      body,
      headers,
      redirect: "manual",
    });
    if (response.status >= 300 && response.status < 400) {
      const to = response.headers.get("location") ?? "";
      throw new Error(`redirect_forbidden:${key === undefined ? to : to.replaceAll(key, "***")}`);
    }
    if (response.ok || key === undefined || !response.body) return response;
    const clean = new Headers(response.headers);
    clean.delete("content-length");
    return new Response((await response.text()).replaceAll(key, "***"), {
      status: response.status,
      statusText: response.statusText,
      headers: clean,
    });
  };

  const { catalogs } = options;
  const log =
    (level: LogLevel) =>
    (message: string, details?: unknown): void => {
      logs.push({ level, message, details });
    };
  const api: AthenaPluginApi = {
    host: {
      apiVersion: PLUGIN_API_VERSION,
      // The first plugins ask for "providers".
      supports: (kind) => kind === pluginKind(manifest) || kind === "providers",
    },
    plugin: { id: manifest.id, version: manifest.version },
    fetch: send,
    async webSocket(target, init = {}) {
      const { url, key } = allow(
        typeof target === "string" ? httpAddress(target).href : target,
        init,
      );
      const { webSocket: Socket } = options;
      if (!Socket) throw new Error("no webSocket was given to createTestApi");
      return function (
        address: string | URL,
        protocols?: string | string[],
        given?: { headers?: Record<string, string | undefined> },
      ) {
        const made = socketRequest(
          { url: address, protocols, headers: given?.headers },
          { origin: url.origin, secret: init.secret, key },
        );
        return new Socket(made.url, made.protocols, { headers: made.headers });
      } as unknown as PluginWebSocketConstructor;
    },
    log: {
      debug: log("debug"),
      info: log("info"),
      warn: log("warn"),
      error: log("error"),
    },
    settings: {
      onAction(name, handler) {
        const declared = Object.values(manifest.settings ?? {}).some(
          (field) => (field.type === "button" || field.type === "status") && field.action === name,
        );
        if (!declared) throw new Error("action_not_declared");
        return keep("action", actions, name, handler);
      },
    },
    tools: {
      register(name, run) {
        if (!manifest.contributes.tools?.some((tool) => tool.name === name))
          throw new Error("tool_not_declared");
        return keep("tool", tools, name, run);
      },
    },
    imChannels: {
      register(id, driver) {
        const channel = manifest.contributes.imChannels?.[0];
        if (!channel || (channel.id ?? manifest.id) !== id) throw new Error("channel_not_declared");
        return keep("channel", channels, id, driver);
      },
    },
    instances: { onChange: () => () => undefined },
    providers: {
      register(provider) {
        const declared = providersOf(manifest).find(({ id }) => id === provider.id);
        if (!declared) throw new Error("provider_not_declared");
        if (declared.supports.join() !== provider.supports.join())
          throw new Error("provider_supports_mismatch");
        if (!speechMatches(provider)) throw new Error("provider_speech_mismatch");
        return keep("provider", providers, provider.id, provider);
      },
      dispatch:
        options.dispatch ??
        (async () => {
          throw new Error("unknown_provider");
        }),
    },
    catalogs: catalogs
      ? {
          openRouter: async () => catalogs.openRouter,
          modelsDev: async () => catalogs.modelsDev,
        }
      : testCatalogs((url, init) => send(url, init)),
  };
  return { api, providers, tools, channels, actions, account, logs };
}

/** Names are not looked up: only an address or `localhost` can be private. */
function checkAddress(url: URL, fromSettings: boolean): void {
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new Error("unsupported_url_scheme");
  if (url.username || url.password) throw new Error("url_credentials_forbidden");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const isPrivate = isIP(host)
    ? addressClass(host) === "private"
    : host === "localhost" || host.endsWith(".localhost");
  if (isPrivate && !fromSettings) throw new Error("private_address_forbidden");
  if (!isPrivate && url.protocol === "http:") throw new Error("http_requires_private_address");
}

type Secret = NonNullable<NonNullable<Parameters<AthenaPluginApi["fetch"]>[1]>["secret"]>;

function place(secret: Secret, key: string, url: URL, headers: Headers): void {
  if (secret.in === "header") {
    if (secret.name.toLowerCase() === "host") throw new Error("invalid_secret_placement");
    try {
      headers.set(secret.name, (secret.prefix ?? "") + key);
    } catch {
      // The original message repeats the key.
      throw new Error("invalid_secret");
    }
  } else if (secret.in === "query") url.searchParams.set(secret.name, key);
  else {
    const placeholder = encodeURIComponent(`{${secret.name}}`);
    if (!url.pathname.includes(placeholder)) throw new Error("secret_path_placeholder_missing");
    url.pathname = url.pathname.replace(placeholder, encodeURIComponent(key));
  }
}

function testCatalogs(
  fetch: (url: string, init: RequestInit) => Promise<Response>,
): AthenaPluginApi["catalogs"] {
  const kept = (url: string) => {
    let read: Promise<unknown> | undefined;
    let failed = false;
    return (options?: { retryFailed?: boolean }): Promise<unknown> => {
      if (failed && options?.retryFailed) read = undefined;
      return (read ??= (async () => {
        failed = false;
        try {
          const response = await fetch(url, {
            headers: { accept: "application/json" },
          });
          if (response.status !== 200) throw new Error("unavailable");
          return (await response.json()) as unknown;
        } catch {
          failed = true;
          return undefined;
        }
      })());
    };
  };
  return {
    openRouter: kept("https://openrouter.ai/api/v1/models?output_modalities=all"),
    modelsDev: kept("https://models.dev/api.json"),
  };
}
