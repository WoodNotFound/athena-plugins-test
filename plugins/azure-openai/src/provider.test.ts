import assert from "node:assert/strict";
import { test } from "node:test";
import { unmetForCategory } from "@phi-ai/athena-plugin-sdk/model-needs";
import { PartialModelCatalogError } from "@phi-ai/athena-plugin-sdk/model-provider";
import { PluginSettingsError } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { accountWith, apiWith, nativeTests } from "../../../test-support/openai-native";
import { azureOpenAIPlugin } from "./index";
import { createAzureOpenAIProvider } from "./provider";

const origin = "https://resource.openai.azure.com";
const endpoint = origin + "/openai/v1";
const account = accountWith({
  endpoint,
  deployments:
    "chat=gpt-4o, picture=gpt-image-2\n vector=text-embedding-3-small\nunknown\nvoice=tts-1",
});
nativeTests(azureOpenAIPlugin.manifest, createAzureOpenAIProvider, endpoint, "api-key", account);

for (const address of [origin, origin + "/", endpoint, endpoint + "/"]) {
  test(`Azure validates the normalized endpoint ${address}`, async () => {
    const subject = createAzureOpenAIProvider(
      apiWith(async () => assert.fail("must use draft fetch")),
    );
    const draft = accountWith({ endpoint: address });
    for (const status of [200, 401, 403, 400, 429, 201]) {
      const promise = subject.validateSettings!(
        {
          settings: { endpoint: address },
          fetch: async (url, init) => {
            assert.equal(typeof url, "object");
            if (typeof url === "string") assert.fail();
            assert.equal(new URL(url.path!, address).href, endpoint + "/models");
            assert.equal(url.field, "endpoint");
            assert.equal(init?.method ?? "GET", "GET");
            assert.deepEqual(init?.secret, {
              key: "apiKey",
              in: "header",
              name: "api-key",
            });
            return new Response('{"error":{"message":"Azure said no"}}', {
              status,
            });
          },
        },
        draft,
      );
      if (status === 200) await promise;
      else
        await assert.rejects(
          promise,
          (error: unknown) =>
            error instanceof PluginSettingsError &&
            error.detail === "Azure said no" &&
            error.code === ([401, 403].includes(status) ? "key_rejected" : "vendor_refused"),
        );
    }
  });
}

test("Azure rejects http before touching the network", async () => {
  const subject = createAzureOpenAIProvider(apiWith(async () => assert.fail("must not fetch")));
  const settings = { endpoint: "http://127.0.0.1" };
  await assert.rejects(
    subject.validateSettings!(
      { settings, fetch: async () => assert.fail("must not fetch") },
      accountWith(settings),
    ),
    /vendor_refused/,
  );
});

test("Azure deployment ids stay distinct from catalog model names", async () => {
  const subject = createAzureOpenAIProvider(
    apiWith(async (url) => {
      if (url === "https://models.dev/api.json")
        return Response.json({
          openai: {
            models: {
              "gpt-4o": {
                id: "gpt-4o",
                tool_call: true,
                modalities: { input: ["text", "image"], output: ["text"] },
                limit: { context: 128000, output: 16000 },
              },
            },
          },
        });
      return Response.json({ data: [] });
    }),
  );
  const models = await subject.listModels!(account);
  const byId = new Map(models.map((m) => [m.id, m]));
  assert.equal(byId.get("chat")?.capabilities.vision, true);
  assert.equal(byId.get("chat")?.capabilities.contextWindow, 128000);
  assert.deepEqual(byId.get("picture")?.kinds, ["images", "images.edit"]);
  assert.deepEqual(byId.get("vector")?.kinds, ["embeddings"]);
  assert.deepEqual(byId.get("unknown")?.kinds, ["responses", "chat"]);
  assert.equal(unmetForCategory(subject, byId.get("unknown")!, "vision"), "model_lacks_vision");
  assert.equal(unmetForCategory(subject, byId.get("unknown")!, "instant"), undefined);
  assert.deepEqual(byId.get("voice")?.kinds, []);
});

test("Azure keeps deployment names during a partial catalog failure", async () => {
  const subject = createAzureOpenAIProvider(
    apiWith(async () => new Response(null, { status: 503 })),
  );
  await assert.rejects(subject.listModels!(account), (error: unknown) => {
    assert.ok(error instanceof PartialModelCatalogError);
    assert.equal(error.lacks, "descriptions");
    assert.deepEqual(
      error.models.map((model) => model.id),
      ["chat", "picture", "vector", "unknown", "voice"],
    );
    assert.deepEqual(error.models.find((model) => model.id === "picture")?.kinds, [
      "images",
      "images.edit",
    ]);
    return true;
  });
});
