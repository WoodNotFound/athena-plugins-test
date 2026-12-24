import assert from "node:assert/strict";
import { test } from "node:test";
import type { AthenaPluginApi } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { publicCatalogs } from "./public-catalogs";

/** The catalogs as a plugin reads them, of what Athena downloaded. */
const catalogsOf = (openRouter: unknown, modelsDev: unknown) =>
  publicCatalogs({
    catalogs: {
      openRouter: async () => openRouter,
      modelsDev: async () => modelsDev,
    },
  } as unknown as AthenaPluginApi);

test("a file that Athena keeps is read once, and one it could not read is absent", async () => {
  const file = { data: [{ id: "vendor/model-a" }] };
  const catalogs = catalogsOf(file, undefined);
  const entries = await catalogs.openRouter();
  assert.deepEqual(entries, [{ id: "vendor/model-a", caps: {} }]);
  assert.equal(await catalogs.openRouter(), entries);
  assert.equal(await catalogs.soon.openRouter(), entries);
  assert.equal(await catalogs.modelsDev(), undefined);
  assert.equal(await catalogs.soon.modelsDev(), undefined);
});

test("only a reader with little time asks for an early answer, and a refresh for a new try", async () => {
  const asked: unknown[] = [];
  const read = async (options?: unknown) => {
    asked.push(options);
  };
  const catalogs = publicCatalogs({
    catalogs: { openRouter: read, modelsDev: read },
  } as unknown as AthenaPluginApi);
  await catalogs.modelsDev();
  await catalogs.soon.modelsDev();
  catalogs.warm();
  catalogs.warm(true);
  assert.deepEqual(asked, [
    undefined,
    { soon: true },
    { retryFailed: false },
    { retryFailed: false },
    { retryFailed: true },
    { retryFailed: true },
  ]);
});

test("an entry keeps what is said of its use, its package and its longest answer", async () => {
  const catalogs = catalogsOf(
    {
      data: [
        {
          id: "vendor/model-a",
          architecture: {
            input_modalities: ["audio"],
            output_modalities: ["transcription"],
          },
        },
      ],
    },
    {
      vendor: {
        npm: "vendor-package",
        models: {
          a: {
            id: "model-a",
            type: "transcription",
            modalities: { input: ["audio"], output: ["text"] },
            provider: { npm: "other-package" },
            limit: { context: 0, output: 4096 },
          },
          b: { id: "model-b", type: 1, limit: { output: 0 } },
        },
      },
    },
  );
  const [routed] = (await catalogs.openRouter())!;
  assert.deepEqual(routed?.input, ["audio"]);
  assert.deepEqual(routed?.output, ["transcription"]);
  const [a, b] = (await catalogs.modelsDev())!;
  assert.deepEqual(a?.input, ["audio"]);
  assert.deepEqual(a?.output, ["text"]);
  assert.equal(a?.type, "transcription");
  assert.equal(a?.npm, "other-package");
  assert.equal(a?.outputLimit, 4096);
  assert.deepEqual(b, { id: "model-b", provider: "vendor", caps: {} });
});
