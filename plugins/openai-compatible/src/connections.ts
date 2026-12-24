import { isDeepStrictEqual } from "node:util";
import type {
  AthenaPluginApi,
  PluginAccount,
  PluginFetchInit,
  PluginInstance,
} from "@phi-ai/athena-plugin-sdk/athena-plugin";
import type { CatalogCapabilities } from "@phi-ai/athena-plugin-sdk/model-capabilities";
import type { ModelCapabilities } from "@phi-ai/athena-plugin-sdk/model-provider";
import { optionalBearer } from "../../../shared/bearer";
import { record } from "../../../shared/record";
import { readVerdicts, type Send, type Verdict } from "./format-probe";

export const PROVIDER_ID = "openai-compatible";

/** A model as a connection keeps it in its `data`. */
export interface StoredModel {
  id: string;
  capabilities: ModelCapabilities;
  manual?: boolean;
  catalog?: CatalogCapabilities;
}

export function storedModels(data: Record<string, unknown>): StoredModel[] {
  if (!Array.isArray(data.models)) return [];
  return data.models
    .filter((model) => typeof model?.id === "string")
    .map((model) => ({
      id: model.id,
      capabilities: record(model.capabilities) as ModelCapabilities,
      ...(model.manual === true && { manual: true }),
      ...(model.catalog && { catalog: model.catalog }),
    }));
}

export function endpoint(base: URL, path: string): string {
  return base.pathname.replace(/\/+$/, "") + path;
}

export function baseOf(settings: Record<string, unknown>): URL {
  if (typeof settings.baseUrl !== "string") throw new Error("instance_url_unavailable");
  return new URL(settings.baseUrl);
}

export function jsonPost(body: unknown, signal?: AbortSignal): PluginFetchInit {
  return {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: record(body).stream === true ? "text/event-stream" : "application/json",
    },
    body: JSON.stringify(body),
    signal,
  };
}

/** The connection's data for this address: another server's findings go. */
export function catalogData(base: URL, data: Record<string, unknown>, editing = false) {
  const previous =
    typeof data.baseUrl === "string" ? data.baseUrl : editing ? undefined : base.href;
  if (previous === base.href) return { ...data, baseUrl: base.href };
  return {
    ...data,
    baseUrl: base.href,
    models: storedModels(data)
      .filter((model) => model.manual)
      .map((model) => ({ id: model.id, manual: true, capabilities: {} })),
    verdicts: [],
    validated: false,
  };
}

// Apply only the changes made by this operation to the latest saved data.
function mergeChanges<T extends Record<string, unknown>>(before: T, proposed: T, current: T): T {
  const result = { ...current };
  for (const key of new Set([...Object.keys(before), ...Object.keys(proposed)])) {
    if (isDeepStrictEqual(before[key], proposed[key])) continue;
    if (Object.hasOwn(proposed, key)) Object.assign(result, { [key]: proposed[key] });
    else delete result[key];
  }
  return result;
}

function mergeData(
  before: Record<string, unknown>,
  proposed: Record<string, unknown>,
  current: Record<string, unknown>,
) {
  const result = mergeChanges(before, proposed, current);
  const oldModels = new Map(storedModels(before).map((model) => [model.id, model]));
  const newModels = new Map(storedModels(proposed).map((model) => [model.id, model]));
  const latest = new Map(storedModels(current).map((model) => [model.id, model]));
  for (const [id, old] of oldModels) {
    const next = newModels.get(id);
    if (!next) latest.delete(id);
    else if (!isDeepStrictEqual(old, next)) {
      const existing = latest.get(id) ?? next;
      latest.set(id, {
        ...mergeChanges({ ...old }, { ...next }, { ...existing }),
        capabilities: mergeChanges(
          { ...old.capabilities },
          { ...next.capabilities },
          { ...existing.capabilities },
        ),
      });
    }
  }
  for (const [id, next] of newModels) {
    if (!oldModels.has(id)) {
      const existing = latest.get(id);
      latest.set(
        id,
        existing
          ? {
              ...existing,
              ...next,
              capabilities: { ...existing.capabilities, ...next.capabilities },
            }
          : next,
      );
    }
  }
  if (Array.isArray(proposed.models)) result.models = [...latest.values()];
  return result;
}

/** The saved connections, and what was learned of each since it was saved. */
export function createConnections(api: AthenaPluginApi) {
  async function find(account: PluginAccount, instanceId?: string) {
    const instance =
      instanceId && (await account.instances.get("providers", PROVIDER_ID, instanceId));
    if (!instance || !instance.enabled || instance.status !== "ok")
      throw new Error("instance_unavailable");
    return instance;
  }

  const sendFor =
    (account: PluginAccount, instance: PluginInstance): Send =>
    (path, init) =>
      api.fetch(
        { account, instanceId: instance.id, field: "baseUrl", path },
        { ...init, secret: optionalBearer },
      );

  // Account handles are stable within the host. Runtime verdicts are scoped to
  // that account, instance and saved revision, and never change the edit revision.
  const cache = new WeakMap<
    PluginAccount,
    Map<
      string,
      {
        revision: number;
        settingsRevision?: number;
        values: Map<string, Verdict>;
      }
    >
  >();
  function verdictsFor(account: PluginAccount, instance: PluginInstance) {
    let connections = cache.get(account);
    if (!connections) {
      connections = new Map();
      cache.set(account, connections);
    }
    let entry = connections.get(instance.id);
    if (!entry || entry.settingsRevision !== instance.settingsRevision) {
      const data = catalogData(baseOf(instance.settings), instance.data);
      const next = {
        revision: instance.revision,
        settingsRevision: instance.settingsRevision,
        values: new Map(readVerdicts(data).map((item) => [item.model, item])),
      };
      // An in-flight call from an older settings revision cannot replace the
      // runtime verdicts of a newer connection.
      if (entry && entry.revision > instance.revision) return next;
      connections.set(instance.id, next);
      entry = next;
    } else if (entry.revision < instance.revision) {
      for (const item of readVerdicts(instance.data)) {
        if ((entry.values.get(item.model)?.expiresAt ?? 0) < item.expiresAt)
          entry.values.set(item.model, item);
      }
      entry.revision = instance.revision;
    }
    return entry;
  }

  function cachedVerdict(account: PluginAccount, instance: PluginInstance, model: string) {
    const value = verdictsFor(account, instance).values.get(model);
    return value && value.expiresAt > Date.now() ? value : undefined;
  }

  function remember(account: PluginAccount, instance: PluginInstance, value: Verdict) {
    verdictsFor(account, instance).values.set(value.model, value);
  }

  /** Writes the data with the verdicts. Fails if the connection was changed. */
  async function write(
    account: PluginAccount,
    instance: PluginInstance,
    data: Record<string, unknown>,
  ) {
    const entry = verdictsFor(account, instance);
    const next = {
      ...data,
      ...(entry.values.size > 0 && { verdicts: [...entry.values.values()] }),
    };
    await account.instances.setData("providers", PROVIDER_ID, instance.id, next, instance.revision);
    entry.revision = Math.max(entry.revision, instance.revision + 1);
    return next;
  }

  /**
   * Writes the data and updates `instance`. What was saved in the meantime
   * stays, unless this operation changed the same thing.
   */
  async function persist(
    account: PluginAccount,
    instance: PluginInstance,
    data: Record<string, unknown>,
  ) {
    const before = instance.data;
    let current = instance;
    for (let attempt = 0; attempt < 2; attempt++) {
      let next: Record<string, unknown>;
      try {
        next = await write(account, current, data);
      } catch (error) {
        if (attempt || !(error instanceof Error) || error.message !== "stale_instance_revision")
          throw error;
        const latest = await account.instances.get("providers", PROVIDER_ID, instance.id);
        if (!latest || latest.settingsRevision !== instance.settingsRevision) throw error;
        data = mergeData(before, data, latest.data);
        current = latest;
        continue;
      }
      instance.data = next;
      instance.revision = current.revision + 1;
      return;
    }
  }

  return { find, sendFor, cachedVerdict, remember, write, persist };
}

export type Connections = ReturnType<typeof createConnections>;
