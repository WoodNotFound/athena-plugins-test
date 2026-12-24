import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import type { AthenaPluginApi } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { MODEL_CATEGORIES } from "@phi-ai/athena-plugin-sdk/model-category";
import { listsModel, unmetForCategory } from "@phi-ai/athena-plugin-sdk/model-needs";
import {
  PartialModelCatalogError,
  type RequestKind,
} from "@phi-ai/athena-plugin-sdk/model-provider";
import { publicCatalogs } from "./public-catalogs";
import { describeModels, modelsFromCatalog, outputLimit } from "./vendor-models";

const vendor = { modelsDev: "vendor", openRouter: "vendor" };
const everything = [
  "responses",
  "chat",
  "embeddings",
  "image",
  "speech",
  "transcribe",
] as const satisfies readonly RequestKind[];

/** One models.dev entry, written the way the real file writes it. */
function dev(
  input: string,
  output: string,
  rest: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    tool_call: false,
    modalities: { input: input.split(","), output: output.split(",") },
    limit: { context: 8000, output: 1000 },
    ...rest,
  };
}

/** The same for OpenRouter. */
function routed(id: string, input: string, output: string, tools = false) {
  return {
    id,
    architecture: {
      input_modalities: input.split(","),
      output_modalities: output.split(","),
    },
    supported_parameters: tools ? ["tools"] : [],
    context_length: 8000,
  };
}

type DevModels = Record<string, Record<string, unknown>>;

function devFile(lists: Record<string, DevModels>) {
  return Object.fromEntries(
    Object.entries(lists).map(([provider, models]) => [
      provider,
      {
        models: Object.fromEntries(
          Object.entries(models).map(([id, entry]) => [id, { id, ...entry }]),
        ),
      },
    ]),
  );
}

/** `null` is a catalog that does not answer. */
function catalogsOf(devLists: Record<string, DevModels> | null, routerList: unknown[] | null = []) {
  const openRouter = routerList ? { data: routerList } : undefined;
  const modelsDev = devLists ? devFile(devLists) : undefined;
  return publicCatalogs({
    catalogs: {
      openRouter: async () => openRouter,
      modelsDev: async () => modelsDev,
    },
  } as unknown as AthenaPluginApi);
}

/** Downloads that never end: only a reader with little time gets an answer. */
function catalogsThatHang() {
  const read: AthenaPluginApi["catalogs"]["modelsDev"] = (options) =>
    options?.soon ? Promise.resolve(undefined) : new Promise(() => {});
  return publicCatalogs({
    catalogs: { openRouter: read, modelsDev: read },
  } as unknown as AthenaPluginApi);
}

type Options = Parameters<typeof describeModels>[1];
type Listed = Parameters<typeof describeModels>[0][number];

async function describe(
  model: Listed,
  catalogs: Options["catalogs"],
  options: Partial<Options> = {},
) {
  const [described] = await describeModels([model], {
    catalogs,
    vendor,
    supports: everything,
    imageApis: ["native"],
    ...options,
  });
  assert.ok(described);
  return described;
}

/** The categories whose pickers list the model, all kinds being supported. */
async function categoriesOf(entry: Record<string, unknown>) {
  const model = await describe({ id: "model" }, catalogsOf({ vendor: { model: entry } }));
  return MODEL_CATEGORIES.filter((category) =>
    listsModel(model, unmetForCategory({ supports: everything }, model, category)),
  );
}

test("a vector model a catalog calls text is listed for memory", async () => {
  const listed = await categoriesOf(dev("text", "text"));
  assert.ok(listed.includes("embedding"));
});

test("a transcription model is listed for listening alone", async () => {
  assert.deepEqual(await categoriesOf(dev("audio", "text")), ["listen"]);
});

test("a model that writes and draws is listed for pictures and stays in conversations", async () => {
  const listed = await categoriesOf(dev("text,image", "text,image"));
  assert.ok(listed.includes("image"));
  assert.ok(listed.includes("guard"));
});

test("a conversation model that hears is no transcription model, nor does it make vectors", async () => {
  const listed = await categoriesOf(dev("text,image,audio", "text", { tool_call: true }));
  assert.ok(listed.includes("thinking"));
  assert.ok(listed.includes("guard"));
  assert.ok(!listed.includes("listen"));
  assert.ok(!listed.includes("embedding"));
});

test("what the catalogs can tell decides the request kinds", async () => {
  const chat = ["responses", "chat"];
  const cases: [string, Record<string, unknown> | undefined, string[]][] = [
    ["draws only", dev("text,image", "image"), ["image"]],
    ["speaks only", dev("text", "audio"), ["speech"]],
    ["hears only", dev("audio", "text"), ["transcribe"]],
    ["calls tools", dev("text", "text", { tool_call: true }), chat],
    ["may make vectors", dev("text", "text"), [...chat, "embeddings"]],
    ["is in no catalog", undefined, [...chat, "embeddings"]],
    // Both kinds of model are written like this: a try tells them apart.
    ["may transcribe", dev("text,audio", "text"), [...chat, "embeddings", "transcribe"]],
    ["hears in a conversation", dev("text,audio", "text", { tool_call: true }), chat],
    ["writes and sings", dev("text", "text,audio"), chat],
    ["makes films", dev("text,image", "video"), []],
    ["reads films only", dev("video", "text"), []],
    ["changes a recording", dev("audio", "audio"), []],
    ["interprets speech", dev("audio", "audio,text"), []],
    ["is named a vector model", dev("text", "text", { type: "embedding" }), ["embeddings"]],
    [
      "is named a transcription model",
      dev("text,audio", "text", { type: "transcription" }),
      ["transcribe"],
    ],
    ["is named a ranking model", dev("text", "text", { type: "reranking" }), []],
    [
      "is reached another way",
      dev("text,audio", "text,audio", { type: "realtime", tool_call: true }),
      [],
    ],
    [
      "is named a picture model and writes",
      dev("text,image", "text,image", { type: "image" }),
      ["responses", "chat", "image"],
    ],
  ];
  for (const [name, entry, kinds] of cases) {
    const catalogs = catalogsOf({ vendor: entry ? { model: entry } : {} });
    const described = await describe({ id: "model" }, catalogs);
    assert.deepEqual([...described.kinds!].sort(), [...kinds].sort(), name);
    const draws = kinds.includes("image");
    assert.deepEqual(described.capabilities.imageApis, draws ? ["native"] : undefined, name);
  }
});

test("OpenRouter's names for what a model makes are taken too", async () => {
  const catalogs = catalogsOf({ vendor: { ear: dev("audio", "text") } }, [
    routed("vendor/ear", "audio", "transcription"),
    routed("vendor/voice", "text", "speech"),
    routed("vendor/vectors", "text", "embeddings"),
    routed("vendor/ranks", "text", "rerank"),
  ]);
  for (const [id, kinds] of [
    ["ear", ["transcribe"]],
    ["voice", ["speech"]],
    ["vectors", ["embeddings"]],
    ["ranks", []],
  ] as const)
    assert.deepEqual((await describe({ id }, catalogs)).kinds, kinds, id);
});

test("only kinds the plugin supports are kept", async () => {
  const catalogs = catalogsOf({
    vendor: { ear: dev("audio", "text"), plain: dev("text", "text") },
  });
  const supports = ["responses", "chat"] as const;
  assert.deepEqual((await describe({ id: "ear" }, catalogs, { supports })).kinds, []);
  assert.deepEqual((await describe({ id: "plain" }, catalogs, { supports })).kinds, [
    "responses",
    "chat",
  ]);
  assert.deepEqual(
    (
      await describe({ id: "plain", kinds: ["chat", "speech"] }, catalogs, {
        supports,
      })
    ).kinds,
    ["chat"],
  );
});

test("a provider that forwards picture requests gets its own picture kinds", async () => {
  const supports = ["responses", "images", "images.edit"] as const;
  const described = await describe(
    { id: "draws" },
    catalogsOf({ vendor: { draws: dev("text", "image") } }),
    { supports, imageApis: ["images"] },
  );
  assert.deepEqual(described.kinds, ["images", "images.edit"]);
  assert.equal(unmetForCategory({ supports }, described, "image"), undefined);
});

test("the vendor's own facts win over the catalogs", async () => {
  const catalogs = catalogsOf(
    { vendor: { model: dev("text,image", "text", { tool_call: true }) } },
    [routed("vendor/model", "text", "text", true)],
  );
  const { capabilities } = await describe(
    {
      id: "model",
      facts: {
        vision: true,
        tools: false,
        contextWindow: 32_000,
        embeddingDimensions: 1024,
        reasoningEfforts: ["low"],
        catalog: { audio: true },
      },
    },
    catalogs,
  );
  assert.equal(capabilities.vision, true);
  assert.equal(capabilities.tools, false);
  assert.equal(capabilities.contextWindow, 32_000);
  assert.equal(capabilities.embeddingDimensions, 1024);
  assert.deepEqual(capabilities.reasoningEfforts, ["low"]);
  assert.equal(capabilities.catalog?.vision, true);
  assert.equal(capabilities.catalog?.tools, false);
  assert.equal(capabilities.catalog?.audio, true);
  assert.equal(capabilities.catalog?.contextWindow, 32_000);
  // Settled by the vendor: what the catalogs disagree on is no question now.
  assert.equal(capabilities.catalog?.conflicts, undefined);
});

test("kinds from the vendor win, and a picture kind says that the model draws", async () => {
  const catalogs = catalogsOf({ vendor: { model: dev("text", "text") } });
  const described = await describe({ id: "model", kinds: ["image"] }, catalogs);
  assert.deepEqual(described.kinds, ["image"]);
  assert.deepEqual(described.capabilities.imageApis, ["native"]);
  assert.equal(unmetForCategory({ supports: everything }, described, "image"), undefined);
  // And the catalogs still add the picture side to a vendor's chat kinds.
  const both = await describe(
    { id: "both", kinds: ["responses", "chat"] },
    catalogsOf({ vendor: { both: dev("text", "text,image") } }),
  );
  assert.deepEqual(both.kinds, ["responses", "chat"]);
  assert.deepEqual(both.capabilities.imageApis, ["native"]);
});

test("a fact that is not stated leaves the question to the catalogs", async () => {
  const { capabilities } = await describe(
    {
      id: "model",
      facts: {
        vision: undefined,
        contextWindow: 0,
        catalog: { audio: undefined },
      },
    },
    catalogsOf({ vendor: { model: dev("text,image,audio", "text") } }),
  );
  assert.equal(capabilities.vision, true);
  assert.equal(capabilities.catalog?.audio, true);
  assert.equal(capabilities.contextWindow, 8000);
});

test("a vector size is passed on only when the vendor states it", async () => {
  const catalogs = catalogsOf({ vendor: { model: dev("text", "text") } });
  const described = await describe({ id: "model" }, catalogs);
  assert.equal("embeddingDimensions" in described.capabilities, false);
  const fixed = await describe({ id: "model", facts: { embeddingDimensions: 768 } }, catalogs);
  assert.equal(
    unmetForCategory({ supports: everything }, fixed, "embedding"),
    "embedding_dimensions",
  );
  // Only a vector model has a size, whatever the catalogs call it.
  assert.deepEqual(fixed.kinds, ["embeddings"]);
});

test("catalogs that disagree leave the question open", async () => {
  const { capabilities, kinds } = await describe(
    { id: "model" },
    catalogsOf({ vendor: { model: dev("text,image", "text", { tool_call: true }) } }, [
      {
        ...routed("vendor/model", "text", "text,image", true),
        context_length: 4000,
      },
    ]),
  );
  const { catalog } = capabilities;
  assert.equal(catalog?.source, "both");
  assert.equal(catalog?.vision, false);
  assert.equal(catalog?.imageOutput, false);
  assert.deepEqual(catalog?.conflicts, ["vision", "imageOutput", "contextWindow"]);
  assert.equal(capabilities.vision, undefined);
  assert.equal(capabilities.tools, true);
  assert.equal(capabilities.contextWindow, 4000);
  // One of them says it draws, so a person can try.
  assert.deepEqual(capabilities.imageApis, ["native"]);
  assert.deepEqual([...kinds!].sort(), ["chat", "image", "responses"]);
});

test("only the named vendor's entries are read", async () => {
  const catalogs = catalogsOf(
    {
      vendor: { "maker/Model": dev("text", "text", { tool_call: true }) },
      other: { bare: dev("text", "image"), "maker/two": dev("text", "image") },
    },
    [routed("other/bare", "text", "image")],
  );
  const known = async (id: string, options?: Partial<Options>) =>
    (await describe({ id }, catalogs, options)).capabilities;
  // A platform's ids carry the maker's name; case does not matter.
  assert.equal((await known("maker/model")).tools, true);
  assert.equal((await known("model")).tools, true);
  for (const id of ["bare", "maker/two", "maker/model:free"])
    assert.equal((await known(id)).catalog?.source, undefined, id);
  // A vendor that is in neither catalog is not looked up by name alone.
  assert.equal((await known("bare", { vendor: {} })).catalog, undefined);
});

test("every model declares what no vendor plugin can do", async () => {
  const { capabilities } = await describe({ id: "model" }, catalogsOf({}));
  assert.equal(capabilities.appendOnlyTools, false);
  assert.equal(capabilities.webSearch, false);
});

test("a list described without a catalog that was asked says that descriptions are missing", async () => {
  const listed = [{ id: "model", facts: { contextWindow: 9000 } }];
  const options = { vendor, supports: everything };
  await assert.rejects(
    describeModels(listed, { catalogs: catalogsOf(null, null), ...options }),
    (error: unknown) => {
      assert.ok(error instanceof PartialModelCatalogError);
      assert.equal(error.stale, false);
      assert.equal(error.lacks, "descriptions");
      assert.deepEqual(error.models, [
        {
          id: "model",
          kinds: ["responses", "chat", "embeddings"],
          capabilities: {
            appendOnlyTools: false,
            webSearch: false,
            contextWindow: 9000,
            catalog: {
              contextWindow: 9000,
              missing: ["openrouter", "models.dev"],
            },
          },
        },
      ]);
      return true;
    },
  );
  // One of the two is enough to miss, unless the vendor is not in it at all.
  const oneDown = catalogsOf({ vendor: {} }, null);
  await assert.rejects(
    describeModels(listed, { catalogs: oneDown, ...options }),
    PartialModelCatalogError,
  );
  const whole = await describeModels(listed, {
    catalogs: oneDown,
    ...options,
    vendor: { modelsDev: "vendor" },
  });
  assert.equal(whole.length, 1);
  // Nothing to describe: the vendor's empty list is what it is.
  assert.deepEqual(await describeModels([], { catalogs: catalogsOf(null, null), ...options }), []);
});

test("a list does not wait for catalogs that hang, and is described once they answer", async () => {
  const entries = {
    talker: dev("text,image", "text", { tool_call: true }),
    painter: dev("text", "image"),
    speaker: dev("text", "audio"),
    vectors: dev("text", "text", { type: "embedding" }),
  };
  const listed = Object.keys(entries).map((id) => ({ id }));
  const options = {
    vendor,
    supports: everything,
    imageApis: ["native"],
  } as const;
  await assert.rejects(
    describeModels(listed, { ...options, catalogs: catalogsThatHang() }),
    (error: unknown) =>
      error instanceof PartialModelCatalogError &&
      error.lacks === "descriptions" &&
      !error.stale &&
      error.models.length === 4,
  );
  const described = await describeModels(listed, {
    ...options,
    catalogs: catalogsOf({ vendor: entries }),
  });
  assert.deepEqual(
    described.map(({ id, kinds }) => [id, kinds]),
    [
      ["talker", ["responses", "chat"]],
      ["painter", ["image"]],
      ["speaker", ["speech"]],
      ["vectors", ["embeddings"]],
    ],
  );
  assert.equal(described[0]!.capabilities.contextWindow, 8000);
  assert.deepEqual(described[1]!.capabilities.imageApis, ["native"]);
});

test("modelsFromCatalog gives the vendor's own entries", async () => {
  const catalogs = catalogsOf({
    vendor: {
      one: dev("text", "text", { provider: { npm: "a-package" } }),
      two: dev("text", "text", { limit: { context: 1, output: 0 } }),
    },
    other: { three: dev("text", "text") },
  });
  assert.deepEqual(await modelsFromCatalog({ catalogs, modelsDev: "vendor" }), [
    { id: "one", npm: "a-package", outputLimit: 1000 },
    { id: "two" },
  ]);
});

test("modelsFromCatalog fails when the catalog, or the vendor in it, is missing", async () => {
  for (const catalogs of [catalogsOf(null), catalogsOf({ other: { one: dev("text", "text") } })])
    await assert.rejects(
      modelsFromCatalog({ catalogs, modelsDev: "vendor" }),
      (error: unknown) => error instanceof PartialModelCatalogError && error.models.length === 0,
    );
});

test("outputLimit gives the longest answer models.dev states for the vendor's model", async () => {
  const catalogs = catalogsOf({
    vendor: {
      "Model-A": dev("text", "text"),
      unstated: dev("text", "text", { limit: { context: 1, output: 0 } }),
    },
    other: { elsewhere: dev("text", "text") },
  });
  const limit = (model: string, from = catalogs) =>
    outputLimit({ catalogs: from, modelsDev: "vendor", model });
  assert.equal(await limit("model-a"), 1000);
  assert.equal(await limit("unstated"), undefined);
  assert.equal(await limit("elsewhere"), undefined);
  assert.equal(await limit("model-a", catalogsOf(null)), undefined);
});

test("outputLimit does not hold a conversation back for a catalog that hangs", async () => {
  let limit: number | undefined | "waiting" = "waiting";
  void outputLimit({
    catalogs: catalogsThatHang(),
    modelsDev: "vendor",
    model: "model-a",
  }).then((value) => {
    limit = value;
  });
  await tick();
  assert.equal(limit, undefined);
});
