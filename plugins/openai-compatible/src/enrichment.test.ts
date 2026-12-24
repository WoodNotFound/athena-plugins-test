import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import type { CatalogCapabilities } from "@phi-ai/athena-plugin-sdk/model-capabilities";
import { createTestApi, type TestInstance } from "@phi-ai/athena-plugin-sdk/testing";
import { openAICompatiblePlugin } from "./index";
import { createOpenAICompatibleProvider } from "./provider";

const baseUrl = "https://connection.example/v1";
const routerCatalog = {
  data: [
    {
      id: "vendor/model-a",
      architecture: {
        input_modalities: ["text", "image"],
        output_modalities: ["text"],
      },
      supported_parameters: ["tools"],
      context_length: 8192,
    },
  ],
};
const devCatalog = {
  vendor: {
    models: {
      "model-a": {
        id: "model-a",
        modalities: { input: ["text"], output: ["text"] },
        tool_call: false,
        limit: { context: 4096 },
      },
    },
  },
};

async function settle() {
  for (let i = 0; i < 10; i++) await tick();
}

/** A saved connection whose model has these facts from the public catalogs. */
function fixture(
  catalogs: { openRouter?: unknown; modelsDev?: unknown } | "download",
  catalog?: CatalogCapabilities,
  download = (_url: string): unknown => undefined,
) {
  const instance: TestInstance = {
    id: "old",
    contributionId: "openai-compatible",
    settings: { baseUrl, format: "responses" },
    data: {
      baseUrl,
      validated: true,
      models: [{ id: "model-a", capabilities: {}, ...(catalog && { catalog }) }],
    },
    revision: 0,
  };
  const { api, account } = createTestApi({
    manifest: openAICompatiblePlugin.manifest,
    instances: [instance],
    ...(catalogs !== "download" && { catalogs }),
    fetch: async (url) => {
      if (url === `${baseUrl}/models`) return Response.json({ data: [{ id: "model-a" }] });
      const file = download(String(url));
      return file ? Response.json(file) : new Response("", { status: 503 });
    },
  });
  const provider = createOpenAICompatibleProvider(api);
  return {
    instance,
    list: (options?: { asked: boolean }) => provider.listModels!(account, options),
    catalog: () => (instance.data!.models as { catalog?: CatalogCapabilities }[])[0]?.catalog,
  };
}

test("a connection without facts from the catalogs gets them after the next listModels", async () => {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const f = fixture({
    openRouter: released.then(() => routerCatalog),
    modelsDev: released.then(() => devCatalog),
  });
  await f.list();
  assert.equal(f.catalog(), undefined);
  release();
  await settle();
  assert.equal(f.catalog()?.source, "both");
});

test("an unchanged result writes nothing", async () => {
  const f = fixture({}, { checkedAt: Date.now(), missing: ["openrouter", "models.dev"] });
  await f.list();
  await settle();
  assert.equal(f.instance.revision, 0);
});

test("a failed refresh keeps the previous result", async () => {
  const f = fixture({}, { checkedAt: 0, source: "both", vision: true, contextWindow: 4096 });
  await f.list();
  await settle();
  assert.equal(f.catalog()?.vision, true);
  assert.equal(f.catalog()?.contextWindow, 4096);
  assert.deepEqual(f.catalog()?.missing, ["openrouter", "models.dev"]);
});

test("refresh stores new facts when the missing side did not contribute previously", async () => {
  const f = fixture(
    { openRouter: routerCatalog },
    {
      checkedAt: 0,
      source: "openrouter",
      vision: false,
      contextWindow: 2048,
      missing: ["models.dev"],
    },
  );
  await f.list();
  await settle();
  assert.equal(f.catalog()?.vision, true);
  assert.equal(f.catalog()?.contextWindow, 8192);
  assert.deepEqual(f.catalog()?.missing, ["models.dev"]);
});

test("an asked list retries a failed public catalog immediately", async () => {
  let up = false;
  const f = fixture("download", undefined, (url) =>
    !up ? undefined : url === "https://models.dev/api.json" ? devCatalog : routerCatalog,
  );
  await f.list();
  await settle();
  assert.deepEqual(f.catalog()?.missing, ["openrouter", "models.dev"]);
  up = true;
  await f.list();
  await settle();
  assert.deepEqual(f.catalog()?.missing, ["openrouter", "models.dev"]);
  await f.list({ asked: true });
  await settle();
  assert.equal(f.catalog()?.source, "both");
  assert.equal(f.catalog()?.missing, undefined);
});
