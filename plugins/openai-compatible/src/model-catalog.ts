import { isDeepStrictEqual } from "node:util";
import type { PluginAccount, PluginInstance } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import type { ImageApi } from "@phi-ai/athena-plugin-sdk/image-generation";
import {
  crossCheck,
  matchModelsDev,
  matchOpenRouter,
  type CatalogCapabilities,
} from "@phi-ai/athena-plugin-sdk/model-capabilities";
import {
  PartialModelCatalogError,
  type ProviderModel,
} from "@phi-ai/athena-plugin-sdk/model-provider";
import type { PublicCatalogs } from "../../../shared/public-catalogs";
import {
  baseOf,
  catalogData,
  endpoint,
  PROVIDER_ID,
  storedModels,
  type Connections,
  type StoredModel,
} from "./connections";
import { configuredFormat, type Send, type Verdict } from "./format-probe";

/** How long what the public catalogs say of a model is good for. */
const maxAge = 7 * 24 * 60 * 60_000;

function due(catalog: CatalogCapabilities | undefined, now: number) {
  return catalog?.checkedAt === undefined || now - catalog.checkedAt >= maxAge;
}

/** The server's own list, with the models a person added by hand. */
export async function discover(
  send: Send,
  base: URL,
  data: Record<string, unknown>,
  saving = false,
) {
  const stored = storedModels(data);
  const unavailable = { models: stored, validated: false };
  let response: Response;
  try {
    response = await send(endpoint(base, "/models"), {
      signal: AbortSignal.timeout(3_000),
    });
  } catch (error) {
    if (
      error instanceof TypeError ||
      (error instanceof Error &&
        (error.name === "TimeoutError" || error.message === "address_unavailable"))
    )
      return unavailable;
    throw error;
  }
  if (!response.ok) {
    await response.body?.cancel();
    if (saving && (response.status === 401 || response.status === 403))
      throw Object.assign(new Error("invalid_credentials"), {
        code: "invalid_credentials",
      });
    return unavailable;
  }
  const payload = await response.json().catch(() => null);
  if (!Array.isArray(payload?.data)) return unavailable;
  const current = new Set<string>(
    payload.data
      .filter((model: { id?: unknown }) => typeof model?.id === "string")
      .map((model: { id: string }) => model.id),
  );
  const models = new Map(
    stored
      .filter((model) => model.manual || current.has(model.id))
      .map((model) => [model.id, model]),
  );
  for (const model of current)
    if (!models.has(model)) models.set(model, { id: model, capabilities: {} });
  return { models: [...models.values()], validated: true };
}

async function discoverWithDeadline(send: Send, base: URL, data: Record<string, unknown>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      discover(send, base, data),
      new Promise<Awaited<ReturnType<typeof discover>>>((resolve) => {
        timer = setTimeout(() => resolve({ models: storedModels(data), validated: false }), 3000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function listedModel(
  model: StoredModel,
  instance: PluginInstance,
  cached?: Verdict,
): ProviderModel {
  const { embeddingDimensions, contextWindow, ...capabilities } = model.capabilities;
  const catalog = model.catalog;
  const window = positiveWindow(contextWindow) ?? positiveWindow(catalog?.contextWindow);
  const format = configuredFormat(instance.settings) ?? cached?.format;
  const imageApis: ImageApi[] = ["images", "chat", "responses-tool"];
  if (instance.data.imagesEndpoint === false) imageApis.shift();
  return {
    id: model.id,
    instanceId: instance.id,
    ...(model.manual === true && { manual: true as const }),
    capabilities: {
      ...capabilities,
      ...(catalog && { catalog }),
      ...(capabilities.vision === undefined && catalog?.vision === true && { vision: true }),
      ...(capabilities.tools === undefined && catalog?.tools === true && { tools: true }),
      ...(window !== undefined && { contextWindow: window }),
      ...(embeddingDimensions === 1024 && { embeddingDimensions }),
      formats: format === "responses" || format === "chat" ? [format] : [],
      imageApis,
      imageReferences: "edits",
      // Chat conversion cannot replay incremental tool lists or hosted search.
      ...(format !== "responses" && {
        appendOnlyTools: false,
        webSearch: false,
      }),
    },
  };
}

function positiveWindow(value: number | undefined) {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

/** The models of all connections, and what the public catalogs say of them. */
export function createModelCatalog(connections: Connections, catalogs: PublicCatalogs) {
  const active = new WeakMap<PluginAccount, Map<string, { pending?: PluginInstance }>>();

  /** Looks the models up in the public catalogs, in the background. */
  function enrich(account: PluginAccount, instance: PluginInstance, changed = false) {
    if (!instance.enabled || instance.status !== "ok" || instance.contributionId !== PROVIDER_ID)
      return;
    const models = storedModels(instance.data);
    const now = Date.now();
    if (!models.some((model) => due(model.catalog, now) || model.catalog?.missing?.length)) return;
    let running = active.get(account);
    if (!running) {
      running = new Map();
      active.set(account, running);
    }
    const existing = running.get(instance.id);
    if (existing) {
      if (changed && (!existing.pending || existing.pending.revision <= instance.revision))
        existing.pending = instance;
      return;
    }
    const job: { pending?: PluginInstance } = {};
    running.set(instance.id, job);
    const revision = instance.revision;
    const run = async () => {
      const [router, dev] = await Promise.all([catalogs.openRouter(), catalogs.modelsDev()]);
      const current = await account.instances.get("providers", PROVIDER_ID, instance.id);
      if (!current || current.revision !== revision || !current.enabled || current.status !== "ok")
        return;
      const checkedAt = Date.now();
      const next = storedModels(current.data).map((model) => {
        const previous = model.catalog;
        if (
          !due(previous, checkedAt) &&
          !previous?.missing?.some((side) =>
            side === "openrouter" ? router !== undefined : dev !== undefined,
          )
        )
          return model;
        const a = router && matchOpenRouter(model.id, router);
        const vendor = a?.id.includes("/") ? a.id.split("/")[0] : undefined;
        const b = dev && matchModelsDev(model.id, dev, vendor);
        const facts = crossCheck(
          router === undefined ? undefined : (a?.caps ?? null),
          dev === undefined ? undefined : (b?.caps ?? null),
        );
        const catalog = facts.missing?.some(
          (side) => previous?.source === "both" || previous?.source === side,
        )
          ? { ...previous, missing: facts.missing, checkedAt }
          : { ...facts, checkedAt };
        return { ...model, catalog };
      });
      if (isDeepStrictEqual(next, storedModels(current.data))) return;
      await connections.write(account, current, {
        ...current.data,
        models: next,
      });
    };
    void run()
      .catch(() => {
        // The next list or change can retry a stale or unavailable instance.
      })
      .finally(() => {
        running.delete(instance.id);
        if (job.pending) enrich(account, job.pending, true);
      });
  }

  async function list(
    account: PluginAccount,
    options?: { asked?: boolean; stored?: boolean },
  ): Promise<ProviderModel[]> {
    catalogs.warm(options?.asked);
    const instances = (await account.instances.list("providers", PROVIDER_ID)).filter(
      (instance) => instance.enabled && instance.status === "ok",
    );
    const groups = await Promise.all(
      instances.map(async (instance) => {
        let data = instance.data;
        let models = storedModels(data);
        let usableBase = false;
        try {
          const base = baseOf(instance.settings);
          usableBase = true;
          data = catalogData(base, data);
          models = storedModels(data);
          if (options?.stored && models.length > 0) {
            enrich(account, instance);
            return {
              failed: data.validated === false,
              models: models.map((model) =>
                listedModel(
                  model,
                  { ...instance, data },
                  connections.cachedVerdict(account, instance, model.id),
                ),
              ),
            };
          }
          const discovered = await discoverWithDeadline(
            connections.sendFor(account, instance),
            base,
            data,
          );
          models = discovered.models;
          data = { ...data, ...discovered };
        } catch {
          // Preserve cached models when the connection cannot be reached.
          data = { ...data, validated: false };
        }
        if (usableBase && !isDeepStrictEqual(data, instance.data)) {
          try {
            await connections.persist(account, instance, data);
            data = instance.data;
            models = storedModels(data);
          } catch {
            // Another edit or unavailable storage must not hide other instances.
            // Surface discovery results without scheduling a write from a
            // snapshot that failed its revision check.
            return {
              failed: data.validated === false,
              models: models.map((model) =>
                listedModel(
                  model,
                  { ...instance, data },
                  connections.cachedVerdict(account, instance, model.id),
                ),
              ),
            };
          }
        }
        if (usableBase) enrich(account, instance);
        return {
          failed: data.validated === false,
          models: models.map((model) =>
            listedModel(
              model,
              instance,
              usableBase ? connections.cachedVerdict(account, instance, model.id) : undefined,
            ),
          ),
        };
      }),
    );
    const models = groups.flatMap((group) => group.models);
    const failed = groups.filter((group) => group.failed);
    if (failed.length > 0)
      throw new PartialModelCatalogError(
        models,
        failed.every((group) => group.models.length > 0),
      );
    return models;
  }

  return { enrich, list };
}
