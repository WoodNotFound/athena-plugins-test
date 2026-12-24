import type { ImageApi } from "@phi-ai/athena-plugin-sdk/image-generation";
import {
  crossCheck,
  matchModelsDev,
  matchOpenRouter,
  type CapabilityKey,
  type CatalogCapabilities,
} from "@phi-ai/athena-plugin-sdk/model-capabilities";
import {
  PartialModelCatalogError,
  type ModelCapabilities,
  type ProviderModel,
  type RequestKind,
} from "@phi-ai/athena-plugin-sdk/model-provider";
import type { ModelsDevModel, OpenRouterModel, PublicCatalogs } from "./public-catalogs";

const CHAT: readonly RequestKind[] = ["responses", "chat"];
/** All ways to ask for a picture: a provider supports the ones it uses. */
const PICTURE: readonly RequestKind[] = ["image", "images", "images.edit"];

/**
 * Words that settle what a model is for: a models.dev `type`, or the one thing
 * a catalog lists as its output. Nothing listed here holds a conversation.
 */
const PURPOSES: ReadonlyMap<string, readonly RequestKind[]> = new Map([
  ["embedding", ["embeddings"]],
  ["embeddings", ["embeddings"]],
  ["transcription", ["transcribe"]],
  ["speech", ["speech"]],
  ["audio", ["speech"]],
  // Nothing in Athena asks a vendor's model for these.
  ["decisions", []],
  ["realtime", []],
  ["rerank", []],
  ["reranking", []],
  ["video", []],
]);

/**
 * Fills what the vendor's list leaves out. The vendor's own facts win.
 *
 * Without a catalog that was asked for it throws `PartialModelCatalogError` with
 * every model, described as far as it is known. The host then uses these models,
 * keeps the descriptions it already had, and soon reads again; returned, the
 * poorer descriptions would replace them for hours.
 */
export async function describeModels(
  models: Array<{
    id: string;
    facts?: Partial<ModelCapabilities>;
    /** From the vendor's list or the plugin's `data/`; these always win. */
    kinds?: RequestKind[];
  }>,
  options: {
    catalogs: PublicCatalogs;
    /** The vendor's key in each catalog. Without one, that catalog is not used. */
    vendor: { modelsDev?: string; openRouter?: string };
    supports: readonly RequestKind[];
    /** How the provider asks for pictures, for the models that draw. */
    imageApis?: readonly ImageApi[];
  },
): Promise<ProviderModel[]> {
  if (models.length === 0) return [];
  const { catalogs, vendor, supports } = options;
  const [router, dev] = await Promise.all([
    vendor.openRouter ? catalogs.soon.openRouter() : undefined,
    vendor.modelsDev ? catalogs.soon.modelsDev() : undefined,
  ]);
  const ownEntries = vendor.modelsDev && dev ? entriesOf(vendor.modelsDev, dev) : undefined;

  const list = models.map(({ id, facts: listedFacts = {}, kinds: given }) => {
    const facts = stated(listedFacts);
    const routed = !vendor.openRouter
      ? null
      : router && (openRouterEntry(id, vendor.openRouter, router) ?? null);
    const listed = !vendor.modelsDev
      ? null
      : ownEntries && (modelsDevEntry(id, vendor.modelsDev, ownEntries) ?? null);
    const catalog = withOwnFacts(
      crossCheck(routed && routed.caps, listed && listed.caps),
      facts,
      given,
    );
    const kinds = given ?? requestKinds(catalog, facts, listed, routed);
    const draws =
      kinds.some((kind) => PICTURE.includes(kind)) || (given !== undefined && mayDraw(catalog));
    const { catalog: _, contextWindow: __, ...rest } = facts;
    return {
      id,
      kinds: supports.filter((kind) => kinds.includes(kind)),
      capabilities: {
        appendOnlyTools: false,
        webSearch: false,
        // Only a catalog's "yes" goes up here. The router stops requests on a
        // "no" at this level, and a catalog's may be wrong.
        ...(catalog.vision && { vision: true }),
        ...(catalog.tools && { tools: true }),
        ...(draws && options.imageApis?.length && { imageApis: options.imageApis }),
        ...rest,
        ...(catalog.contextWindow !== undefined && {
          contextWindow: catalog.contextWindow,
        }),
        ...(Object.keys(catalog).length > 0 && { catalog }),
      },
    };
  });
  if ((vendor.openRouter && !router) || (vendor.modelsDev && !dev))
    throw new PartialModelCatalogError(list, false, "descriptions");
  return list;
}

/**
 * The vendor's list as models.dev has it, for a vendor without a list of its
 * own. `npm` is set for a model that needs another SDK package than the
 * vendor's usual one.
 */
export async function modelsFromCatalog(options: {
  catalogs: PublicCatalogs;
  modelsDev: string;
}): Promise<Array<{ id: string; npm?: string; outputLimit?: number }>> {
  const entries = entriesOf(options.modelsDev, (await options.catalogs.modelsDev()) ?? []);
  // This is the vendor's only list, so an empty one is a failure too: the host
  // then keeps the models it has.
  if (entries.length === 0) throw new PartialModelCatalogError([]);
  return entries.map(({ id, npm, outputLimit }) => ({
    id,
    ...(npm !== undefined && { npm }),
    ...(outputLimit !== undefined && { outputLimit }),
  }));
}

/**
 * models.dev `limit.output` for one model, for a vendor whose SDK would cut
 * answers short. A conversation waits for this, so it gives up on a slow catalog.
 */
export async function outputLimit(options: {
  catalogs: PublicCatalogs;
  modelsDev: string;
  model: string;
}): Promise<number | undefined> {
  const { catalogs, modelsDev, model } = options;
  const entries = entriesOf(modelsDev, (await catalogs.soon.modelsDev()) ?? []);
  return modelsDevEntry(model, modelsDev, entries)?.outputLimit;
}

function entriesOf(vendor: string, entries: readonly ModelsDevModel[]): ModelsDevModel[] {
  return entries.filter((entry) => entry.provider === vendor);
}

/** `entries` are the vendor's own, so an id may carry its maker's name. */
function modelsDevEntry(
  id: string,
  vendor: string,
  entries: readonly ModelsDevModel[],
): ModelsDevModel | undefined {
  const same = entries.filter((entry) => entry.id.toLowerCase() === id.toLowerCase());
  if (same.length > 0) return same.length === 1 ? same[0] : same.find((entry) => entry.id === id);
  // With the vendor known, a match is one of `entries`.
  return matchModelsDev(id, entries, vendor) as ModelsDevModel | undefined;
}

function openRouterEntry(
  id: string,
  vendor: string,
  entries: readonly OpenRouterModel[],
): OpenRouterModel | undefined {
  return matchOpenRouter(id.includes("/") ? id : `${vendor}/${id}`, entries);
}

/** Without the facts a plugin passes on as `undefined`: those are not stated. */
function stated<T extends object>(facts: T): T {
  return Object.fromEntries(Object.entries(facts).filter(([, value]) => value !== undefined)) as T;
}

/** The catalogs' findings with what the vendor says written over them. */
function withOwnFacts(
  { conflicts, ...found }: CatalogCapabilities,
  facts: Partial<ModelCapabilities>,
  kinds: readonly RequestKind[] | undefined,
): CatalogCapabilities {
  const own: CatalogCapabilities = {
    ...(kinds?.some((kind) => PICTURE.includes(kind)) && { imageOutput: true }),
    ...stated(facts.catalog ?? {}),
    ...(facts.vision !== undefined && { vision: facts.vision }),
    ...(facts.tools !== undefined && { tools: facts.tools }),
    // Some lists write 0 for "not stated".
    ...(facts.contextWindow! > 0 && { contextWindow: facts.contextWindow }),
  };
  const open = conflicts?.filter((key) => own[key] === undefined);
  return { ...found, ...(open?.length && { conflicts: open }), ...own };
}

/** What the catalogs say; `undefined` when they do not, or disagree. */
function known(
  catalog: CatalogCapabilities,
  key: Exclude<CapabilityKey, "contextWindow">,
): boolean | undefined {
  return catalog.conflicts?.includes(key) ? undefined : catalog[key];
}

/** Catalogs that disagree leave it to a try, as `model-needs.ts` does. */
function mayDraw(catalog: CatalogCapabilities): boolean {
  return catalog.imageOutput === true || catalog.conflicts?.includes("imageOutput") === true;
}

/**
 * The kinds the catalogs can vouch for. What stays open keeps every kind it may
 * be, for a try to settle: models.dev lists most vector models as text models.
 */
function requestKinds(
  catalog: CatalogCapabilities,
  facts: Partial<ModelCapabilities>,
  ...entries: (ModelsDevModel | OpenRouterModel | null | undefined)[]
): readonly RequestKind[] {
  // Only a vector model has a size to state.
  if (facts.embeddingDimensions !== undefined) return ["embeddings"];
  const found = entries.filter((entry) => !!entry);
  const inputs = found.flatMap(({ input }) => (input ? [input] : []));
  const readsText = inputs.length === 0 || inputs.some((input) => input.includes("text"));
  const writesTextAlone = found.every(
    ({ output }) => !output || output.every((item) => item === "text"),
  );

  const purposes = found
    .flatMap((entry) => [
      "type" in entry ? entry.type : undefined,
      entry.output?.length === 1 ? entry.output[0] : undefined,
    ])
    .flatMap((word) => {
      const purpose = word && PURPOSES.get(word);
      return purpose ? [purpose] : [];
    });
  const conversing = facts.tools === true || facts.catalog?.text === true;
  const kinds: RequestKind[] = [];
  if (purposes.length > 0 && !conversing) kinds.push(...purposes.flat());
  else {
    if (mayDraw(catalog)) kinds.push(...PICTURE);
    // Listed as drawing, with no word of text: it only draws.
    const onlyDraws = catalog.text === undefined && catalog.imageOutput;
    if (known(catalog, "text") !== false && !onlyDraws) {
      kinds.push(...CHAT);
      // Vectors and transcripts are both listed as text, and nothing but text.
      if (known(catalog, "tools") !== true && writesTextAlone) {
        kinds.push("embeddings");
        if (catalog.audio && !catalog.vision && !catalog.video) kinds.push("transcribe");
      }
    }
  }
  // Without text to read, all that is left to do is to write down a recording.
  return readsText ? kinds : kinds.filter((kind) => kind === "transcribe");
}
