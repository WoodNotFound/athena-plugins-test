import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PluginSettingsError } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { PartialModelCatalogError } from "@phi-ai/athena-plugin-sdk/model-provider";
import { accountWith, apiWith, nativeTests } from "../../../test-support/openai-native";
import { openAIPlugin } from "./index";
import { createOpenAIProvider } from "./provider";

const account = accountWith();
nativeTests(
  openAIPlugin.manifest,
  createOpenAIProvider,
  "https://api.openai.com/v1",
  "authorization",
  account,
);
const modelIds = [
  "gpt-4o",
  "gpt-image-2",
  "dall-e-3",
  "tts-1",
  "gpt-4o-mini-tts-2025-12-15",
  "text-embedding-3-small",
];

test("OpenAI probes GET models with the draft fetch and recorded bad key", async () => {
  const body = readFileSync(new URL("./__fixtures__/bad-key.body", import.meta.url), "utf8");
  const status = Number.parseInt(
    readFileSync(new URL("./__fixtures__/bad-key.status", import.meta.url), "utf8"),
  );
  const subject = createOpenAIProvider(apiWith(async () => assert.fail("must use draft fetch")));
  await assert.rejects(
    subject.validateSettings!(
      {
        settings: {},
        fetch: async (url, init) => {
          assert.equal(url, "https://api.openai.com/v1/models");
          assert.equal(init?.method ?? "GET", "GET");
          assert.deepEqual(init?.secret, {
            key: "apiKey",
            in: "header",
            name: "authorization",
            prefix: "Bearer ",
          });
          return new Response(body, { status });
        },
      },
      account,
    ),
    (error: unknown) =>
      error instanceof PluginSettingsError &&
      error.code === "key_rejected" &&
      error.detail === JSON.parse(body).error.message,
  );
});

test("OpenAI lists model ids and knows image and speech kinds while public catalog is down", async () => {
  const subject = createOpenAIProvider(
    apiWith(async (url) => {
      if (url === "https://api.openai.com/v1/models")
        return Response.json({
          data: modelIds.map((id) => ({ id, object: "model" })),
        });
      return new Response(null, { status: 503 });
    }),
  );
  await assert.rejects(subject.listModels!(account), (error: unknown) => {
    assert.ok(error instanceof PartialModelCatalogError);
    const byId = new Map(error.models.map((m) => [m.id, m]));
    assert.equal(byId.size, modelIds.length);
    assert.deepEqual(byId.get("gpt-image-2")?.kinds, ["images", "images.edit"]);
    assert.deepEqual(byId.get("gpt-image-2")?.capabilities.imageApis, ["images"]);
    assert.deepEqual(byId.get("gpt-image-2")?.capabilities.formats, []);
    assert.equal(byId.get("gpt-image-2")?.capabilities.imageReferences, "edits");
    assert.equal(byId.get("dall-e-3")?.capabilities.imageReferences, "none");
    assert.deepEqual(byId.get("tts-1")?.kinds, ["speech"]);
    assert.deepEqual(byId.get("gpt-4o-mini-tts-2025-12-15")?.kinds, ["speech"]);
    assert.deepEqual(byId.get("text-embedding-3-small")?.kinds, ["embeddings"]);
    return true;
  });
});

test("OpenAI speech maps unsupported voice to alloy and returns PCM bytes", async () => {
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const subject = createOpenAIProvider(
    apiWith(async (url, init) => {
      assert.equal(url, "https://api.openai.com/v1/audio/speech");
      assert.deepEqual(JSON.parse(String(init?.body)), {
        model: "tts-1",
        input: "hi",
        voice: "alloy",
        response_format: "pcm",
      });
      return new Response(bytes, {
        headers: { "content-type": "application/octet-stream" },
      });
    }),
  );
  const response = await subject.call({
    kind: "speech",
    model: "tts-1",
    body: { input: "hi", voice: "Puck", response_format: "pcm" },
    account,
    headers: new Headers(),
    signal: new AbortController().signal,
  });
  assert.equal(response.headers.get("content-type"), "audio/pcm;rate=24000;channels=1");
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
});

test("OpenAI models endpoint accepts only 200", async () => {
  const subject = createOpenAIProvider(apiWith(async () => assert.fail("use the draft fetch")));
  for (const status of [200, 201, 400, 403, 429, 500]) {
    const promise = subject.validateSettings!(
      {
        settings: {},
        fetch: async () =>
          new Response('{"error":{"message":"fixture vendor detail"}}', {
            status,
          }),
      },
      account,
    );
    if (status === 200) await promise;
    else
      await assert.rejects(
        promise,
        (error: unknown) =>
          error instanceof PluginSettingsError && error.detail === "fixture vendor detail",
      );
  }
});

test("OpenAI enriches its model list while keeping ids and rejecting malformed entries", async () => {
  let requestedList = false;
  const subject = createOpenAIProvider(
    apiWith(async (url, init) => {
      if (url === "https://api.openai.com/v1/models") {
        requestedList = true;
        assert.equal(init?.secret?.name, "authorization");
        return Response.json({
          data: [
            { id: "gpt-4o" },
            { id: "gpt-4o" },
            null,
            { id: 17 },
            { id: "" },
            { id: "dall-e-3" },
            { id: "text-embedding-ada-002" },
          ],
        });
      }
      assert.equal(requestedList, false, "warm catalogs before asking vendor");
      assert.equal(init?.secret, undefined);
      if (url === "https://models.dev/api.json")
        return Response.json({
          openai: {
            models: {
              "gpt-4o": {
                id: "gpt-4o",
                tool_call: true,
                modalities: { input: ["text", "image"], output: ["text"] },
              },
            },
          },
        });
      return Response.json({ data: [] });
    }),
  );
  const models = await subject.listModels!(account);
  assert.deepEqual(
    models.map((model) => model.id),
    ["gpt-4o", "dall-e-3", "text-embedding-ada-002"],
  );
  assert.equal(models[0]?.capabilities.vision, true);
  assert.deepEqual(models[0]?.kinds, ["responses", "chat"]);
  assert.deepEqual(models[1]?.kinds, ["images"]);
  assert.equal(models[2]?.capabilities.embeddingDimensions, 1536);
});

test("speech preserves a known MP3 voice and never relabels a JSON response as audio", async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  const body = { input: "Hi", voice: "nova", response_format: "mp3" };
  const call = {
    kind: "speech",
    model: "tts-1",
    body,
    account,
    headers: new Headers(),
    signal: new AbortController().signal,
  } as const;
  const subject = createOpenAIProvider(
    apiWith(async (url, init) => {
      assert.equal(url, "https://api.openai.com/v1/audio/speech");
      assert.equal(init?.secret?.name, "authorization");
      assert.deepEqual(JSON.parse(String(init?.body)), {
        ...body,
        model: "tts-1",
      });
      return new Response(bytes, { headers: { "content-type": "audio/mpeg" } });
    }),
  );
  const reply = await subject.call(call);
  assert.equal(reply.headers.get("content-type"), "audio/mpeg");
  assert.deepEqual(new Uint8Array(await reply.arrayBuffer()), bytes);
  const json = await createOpenAIProvider(
    apiWith(async () => Response.json({ error: { message: "test" } })),
  ).call(call);
  assert.equal(json.headers.get("content-type"), "application/json");
});
