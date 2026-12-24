import type { AthenaPluginApi } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import {
  fromModelsDev,
  fromOpenRouter,
  type ModelsDevEntry,
  type OpenRouterEntry,
} from "@phi-ai/athena-plugin-sdk/model-capabilities";
import { isRecord, record } from "./record";

/** What an entry lists as going in and coming out, as the catalog words it. */
interface Modalities {
  input?: string[];
  output?: string[];
}

export type OpenRouterModel = OpenRouterEntry & Modalities;

export type ModelsDevModel = ModelsDevEntry &
  Modalities & {
    /** What the model is for. Only some entries say. */
    type?: string;
    /** The SDK package, for a model not reached through its vendor's usual one. */
    npm?: string;
    /** The longest answer, in tokens. */
    outputLimit?: number;
  };

function modalities(input: unknown, output: unknown): Modalities {
  const strings = (value: unknown): value is string[] =>
    Array.isArray(value) && value.every((item) => typeof item === "string");
  return {
    ...(strings(input) && { input }),
    ...(strings(output) && { output }),
  };
}

function openRouterEntries(raw: unknown): OpenRouterModel[] | undefined {
  const data = record(raw).data;
  if (!Array.isArray(data)) return undefined;
  const entries = data.flatMap((item) => {
    const entry = fromOpenRouter(item);
    if (!entry) return [];
    const { input_modalities, output_modalities } = record(record(item).architecture);
    return [{ ...entry, ...modalities(input_modalities, output_modalities) }];
  });
  return data.length && !entries.length ? undefined : entries;
}

function modelsDevEntries(raw: unknown): ModelsDevModel[] | undefined {
  if (!isRecord(raw)) return undefined;
  const providers = Object.entries(raw).filter(([, value]) => isRecord(record(value).models));
  if (!providers.length && Object.keys(raw).length) return undefined;
  const entries = providers.flatMap(([provider, value]) =>
    Object.values(record(record(value).models)).flatMap((item) => {
      const entry = fromModelsDev(item, provider);
      if (!entry) return [];
      const { type, modalities: listed, limit, provider: served } = record(item);
      const { npm } = record(served);
      const { output } = record(limit);
      return [
        {
          ...entry,
          ...modalities(record(listed).input, record(listed).output),
          ...(typeof type === "string" && { type }),
          ...(typeof npm === "string" && { npm }),
          ...(typeof output === "number" &&
            Number.isInteger(output) &&
            output > 0 && { outputLimit: output }),
        },
      ];
    }),
  );
  if (
    !entries.length &&
    providers.some(([, value]) => Object.keys(record(record(value).models)).length)
  )
    return undefined;
  return entries;
}

/** Reads a file once, for as long as Athena keeps answering with it. */
function once<T>(parse: (raw: unknown) => T | undefined) {
  const read = new WeakMap<object, T | undefined>();
  return (raw: unknown): T | undefined => {
    if (!raw || typeof raw !== "object") return undefined;
    if (!read.has(raw)) read.set(raw, parse(raw));
    return read.get(raw);
  };
}

const openRouterIn = once(openRouterEntries);
const modelsDevIn = once(modelsDevEntries);

/** The public catalogs, which Athena downloads, as this plugin reads them. */
export function publicCatalogs({ catalogs }: AthenaPluginApi) {
  return {
    openRouter: async () => openRouterIn(await catalogs.openRouter()),
    modelsDev: async () => modelsDevIn(await catalogs.modelsDev()),
    /**
     * The same, but `undefined` from 5 s after the download began, which goes
     * on for the next reader.
     */
    soon: {
      openRouter: async () => openRouterIn(await catalogs.openRouter({ soon: true })),
      modelsDev: async () => modelsDevIn(await catalogs.modelsDev({ soon: true })),
    },
    /**
     * Starts the downloads. Call it before asking a vendor for its list.
     * `retryFailed`: also those that failed in the last 10 minutes.
     */
    warm(retryFailed = false) {
      void catalogs.openRouter({ retryFailed });
      void catalogs.modelsDev({ retryFailed });
    },
  };
}

export type PublicCatalogs = ReturnType<typeof publicCatalogs>;
