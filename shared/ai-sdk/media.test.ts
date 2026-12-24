import assert from "node:assert/strict";
import { test } from "node:test";

import { createGroq } from "@ai-sdk/groq";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";

import type {
  EmbeddingModelV4,
  ImageModelV4,
  SpeechModelV4,
  TranscriptionModelV4,
} from "@ai-sdk/provider";

import { harness, KEY } from "../../test-support/harness";
import type { ImageOptions } from "./images";
import { createAiSdkProvider, PLACEHOLDER_KEY, type SdkContext } from "./provider";

type Answer = NonNullable<Parameters<typeof harness>[0]>["answer"];

function setup(
  models: {
    embedding?: EmbeddingModelV4;
    image?: ImageModelV4;
    speech?: SpeechModelV4;
    transcription?: TranscriptionModelV4;
  },
  answer?: Answer,
  settings?: ImageOptions["settings"],
) {
  const h = harness({ secrets: { apiKey: KEY }, answer });
  const provider = createAiSdkProvider(h.api, {
    id: "media-vendor",
    address: () => "https://api.vendor.test/v1",
    ...(models.embedding && {
      embedding: {
        model: () => models.embedding!,
        size: { vendor: { dimensions: 1024 } },
      },
    }),
    ...(models.image && {
      image: { model: () => models.image!, settings },
    }),
    ...(models.speech && {
      speech: {
        model: () => models.speech!,
        voices: ["known"],
        defaultVoice: "known",
      },
    }),
    ...(models.transcription && { transcription: () => models.transcription! }),
    rules: {
      toolChoice: "any",
      structuredOutput: "schema",
      sampling: true,
      images: true,
      files: true,
      strictTools: true,
    },
    listModels: async () => [],
    check: async () => {},
  });
  return { ...h, provider };
}

function call(
  provider: ReturnType<typeof setup>["provider"],
  account: ReturnType<typeof setup>["account"],
  kind: any,
  model: string,
  body: unknown,
  signal = new AbortController().signal,
  headers = new Headers(),
) {
  return provider.call({
    kind,
    model,
    body,
    headers,
    signal,
    account,
  });
}

test("embeddings request 1024 dimensions and keep batched input order", async () => {
  const batches: Array<{ values: string[]; dimensions?: number }> = [];
  const model = {
    specificationVersion: "v4",
    provider: "vendor",
    modelId: "embedding",
    maxEmbeddingsPerCall: 2,
    supportsParallelCalls: false,
    doEmbed: async (options: any) => {
      batches.push({
        values: options.values,
        dimensions: options.providerOptions.vendor.dimensions,
      });
      return {
        embeddings: options.values.map((value: string) => [value.length]),
        warnings: [],
      };
    },
  } as EmbeddingModelV4;
  const f = setup({ embedding: model });
  const response = await call(f.provider, f.account, "embeddings", "embedding", {
    input: ["a", "bb", "ccc"],
  });
  assert.equal(response.status, 200);
  assert.deepEqual(batches, [
    { values: ["a", "bb"], dimensions: 1024 },
    { values: ["ccc"], dimensions: 1024 },
  ]);
  assert.deepEqual(
    (await response.json()).data.map((item: any) => item.embedding),
    [[1], [2], [3]],
  );
});
test("a failed embedding batch fails the whole answer", async () => {
  let batches = 0;
  const model = {
    specificationVersion: "v4",
    provider: "vendor",
    modelId: "embedding",
    maxEmbeddingsPerCall: 1,
    supportsParallelCalls: false,
    doEmbed: async () => {
      batches++;
      if (batches === 2) throw new Error("vendor_batch_failed");
      return { embeddings: [[1]], warnings: [] };
    },
  } as EmbeddingModelV4;
  const f = setup({ embedding: model });
  await assert.rejects(
    call(f.provider, f.account, "embeddings", "embedding", {
      input: ["first", "second"],
    }),
    { message: "vendor_batch_failed" },
  );
  assert.equal(batches, 2);
});

test("images preserve references, split n, and validate PNG JPEG and WEBP headers", async () => {
  const calls: any[] = [];
  const images = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
    new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]),
  ];
  const model = {
    specificationVersion: "v4",
    provider: "vendor",
    modelId: "image",
    maxImagesPerCall: 1,
    doGenerate: async (options: any) => {
      calls.push(options);
      return {
        images: [images[calls.length - 1]],
        warnings: [],
        response: { timestamp: new Date(), modelId: "image", headers: {} },
      };
    },
  } as ImageModelV4;
  const f = setup({ image: model }, undefined, (request) => ({
    options: { vendor: { image_size: request.imageSize } },
    downgraded: [],
  }));
  const response = await call(f.provider, f.account, "image", "image", {
    prompt: "three",
    n: 3,
    imageSize: "2K",
    references: [{ mimeType: "image/png", base64: "AQI=" }],
  });
  assert.equal(response.status, 200);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].n, 1);
  assert.equal(calls[0].files[0].mediaType, "image/png");
  assert.equal(calls[0].files[0].data, "AQI=");
  assert.deepEqual(calls[0].providerOptions, { vendor: { image_size: "2K" } });
  assert.deepEqual(
    (await response.json()).images.map((image: any) => image.mimeType),
    ["image/png", "image/jpeg", "image/webp"],
  );
});

test("an image URL is downloaded without the vendor key", async () => {
  const model = {
    specificationVersion: "v4",
    provider: "vendor",
    modelId: "image",
    maxImagesPerCall: 1,
    doGenerate: async () => ({
      images: ["https://cdn.vendor.test/image"],
      warnings: [],
      response: { timestamp: new Date(), modelId: "image", headers: {} },
    }),
  } as ImageModelV4;
  const f = setup({ image: model }, (request) => {
    if (request.url === "https://cdn.vendor.test/image")
      return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), {
        headers: { "content-type": "image/png" },
      });
    return Response.json({});
  });
  const request = await call(f.provider, f.account, "image", "image", {
    prompt: "linked",
  });
  assert.equal(request.status, 200);
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0]!.url, "https://cdn.vendor.test/image");
  assert.equal(f.requests[0]!.headers.has("authorization"), false);
});

/** Real SDKs in front of a stand-in. */
function vendor(answer: Answer) {
  const h = harness({ secrets: { apiKey: KEY }, answer });
  const link = (context: SdkContext) => ({
    apiKey: PLACEHOLDER_KEY,
    baseURL: context.baseUrl,
    fetch: context.fetch({
      key: "apiKey",
      name: "authorization",
      prefix: "Bearer ",
    }),
  });
  const provider = createAiSdkProvider(h.api, {
    id: "media-vendor",
    address: () => "https://api.vendor.test/v1",
    speech: {
      model: () => assert.fail("nothing to say"),
      voices: ["known"],
      defaultVoice: "known",
    },
    transcription: (id, context) => createGroq(link(context)).transcription(id),
    embedding: {
      model: (id, context) =>
        createOpenAICompatible({
          name: "vendor",
          ...link(context),
        }).embeddingModel(id),
      size: { vendor: { dimensions: 1024 } },
    },
    rules: {
      toolChoice: "any",
      structuredOutput: "schema",
      sampling: true,
      images: true,
      files: true,
      strictTools: true,
    },
    listModels: async () => [],
    check: async () => {},
  });
  return { ...h, provider };
}
/** As Athena's callers send them: written for a JSON body. */
const callers = () =>
  new Headers({
    authorization: "Bearer internal",
    "content-type": "application/json",
  });

test("a recording goes out as a form with the vendor's key, not the caller's headers", async () => {
  const f = vendor(() => Response.json({ text: "heard", x_groq: { id: "1" } }));
  const response = await call(
    f.provider,
    f.account,
    "transcribe",
    "some-model",
    {
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Write it down" },
            {
              type: "input_audio",
              input_audio: { data: "AQI=", format: "M4A" },
            },
          ],
        },
      ],
    },
    undefined,
    callers(),
  );
  const answer = (await response.json()) as any;
  assert.equal(answer.choices[0].message.content, "heard");
  const [sent] = f.requests;
  assert.match(sent!.headers.get("content-type")!, /^multipart\/form-data; ?boundary=/);
  assert.equal(sent!.headers.get("authorization"), `Bearer ${KEY}`);
});

test("vectors ask the vendor for 1024 numbers and a refusal keeps its words", async () => {
  const f = vendor(() => Response.json({ error: { message: "no such size" } }, { status: 400 }));
  const response = await call(
    f.provider,
    f.account,
    "embeddings",
    "some-model",
    { input: ["a"] },
    undefined,
    callers(),
  );
  assert.equal(response.status, 400);
  assert.match(await response.text(), /no such size/);
  assert.equal(f.requests[0]!.json().dimensions, 1024);
});

test("a sound is named by what it is when the SDK gives another one", async () => {
  const wav = Buffer.from("RIFF\0\0\0\0WAVEfmt ", "latin1");
  for (const [audio, format, stated, type] of [
    [wav, "mp3", "application/json", "audio/wav"],
    [Buffer.from([1, 2]), "mp3", "application/json", "audio/mpeg"],
    [Buffer.from([1, 2]), "pcm", "application/json", "audio/pcm;rate=24000;channels=1"],
  ] as const) {
    const model = {
      doGenerate: async () => ({
        audio: new Uint8Array(audio),
        warnings: [],
        response: { headers: { "content-type": stated } },
      }),
    } as unknown as SpeechModelV4;
    const f = setup({ speech: model });
    const response = await call(f.provider, f.account, "speech", "speech", {
      input: "hello",
      response_format: format,
    });
    assert.equal(response.headers.get("content-type"), type);
  }
});

test("a batch with a vector missing fails instead of shifting the rest", async () => {
  const model = {
    maxEmbeddingsPerCall: 2,
    doEmbed: async () => ({ embeddings: [[1]], warnings: [] }),
  } as unknown as EmbeddingModelV4;
  const f = setup({ embedding: model });
  await assert.rejects(
    call(f.provider, f.account, "embeddings", "embedding", {
      input: ["a", "b"],
    }),
    { message: "embedding_count_mismatch" },
  );
});

test("a media request without its content is refused with 422", async () => {
  const f = vendor(() => Response.json({}));
  for (const [kind, body] of [
    ["embeddings", { input: [] }],
    ["speech", {}],
    ["transcribe", { messages: [{ role: "user", content: "hi" }] }],
  ] as const) {
    const response = await call(f.provider, f.account, kind, "some-model", body);
    assert.equal(response.status, 422, kind);
  }
  assert.equal(f.requests.length, 0);
});

test("cancelling a media call reaches the SDK model", async () => {
  let aborted = false;
  let started!: () => void;
  const began = new Promise<void>((resolve) => {
    started = resolve;
  });
  const model = {
    specificationVersion: "v4",
    provider: "vendor",
    modelId: "speech",
    doGenerate: ({ abortSignal }: any) =>
      new Promise((_, reject) => {
        started();
        abortSignal.addEventListener("abort", () => {
          aborted = true;
          reject(abortSignal.reason);
        });
      }),
  } as SpeechModelV4;
  const f = setup({ speech: model });
  const controller = new AbortController();
  const pending = call(
    f.provider,
    f.account,
    "speech",
    "speech",
    { input: "wait" },
    controller.signal,
  );
  await began;
  controller.abort(new Error("caller stopped"));
  await assert.rejects(pending, { message: "caller stopped" });
  assert.equal(aborted, true);
});

test("speech falls back to the default voice and preserves the response content type", async () => {
  let options: any;
  const model = {
    specificationVersion: "v4",
    provider: "vendor",
    modelId: "speech",
    doGenerate: async (given: any) => {
      options = given;
      return {
        audio: "AQI=",
        warnings: [],
        response: {
          timestamp: new Date(),
          modelId: "speech",
          headers: { "content-type": "audio/pcm;rate=22050;channels=1" },
        },
      };
    },
  } as SpeechModelV4;
  const f = setup({ speech: model });
  const response = await call(f.provider, f.account, "speech", "speech", {
    input: "hello",
    voice: "unknown",
    response_format: "pcm",
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "audio/pcm;rate=22050;channels=1");
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [1, 2]);
  assert.equal(options.voice, "known");
  assert.equal(options.outputFormat, "pcm");
});

test("transcription accepts ogg and m4a input_audio and returns chat completions", async () => {
  const formats: string[] = [];
  const model = {
    specificationVersion: "v4",
    provider: "vendor",
    modelId: "transcription",
    doGenerate: async (options: any) => {
      formats.push(options.mediaType);
      return {
        text: "heard",
        segments: [],
        language: undefined,
        durationInSeconds: undefined,
        warnings: [],
        response: {
          timestamp: new Date(),
          modelId: "transcription",
          headers: {},
        },
      };
    },
  } as TranscriptionModelV4;
  const f = setup({ transcription: model });
  for (const [format, mime] of [
    ["ogg", "audio/ogg"],
    ["m4a", "audio/mp4"],
  ]) {
    const response = await call(f.provider, f.account, "transcribe", "transcription", {
      messages: [
        {
          role: "user",
          content: [
            {
              type: "input_audio",
              input_audio: { data: "AQI=", format },
            },
          ],
        },
      ],
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).choices[0].message.content, "heard");
    assert.equal(formats.at(-1), mime);
  }
});

test("the vendor's embedding indexes restore input order", async () => {
  const f = vendor(() =>
    Response.json({
      data: [
        { index: 2, embedding: [3] },
        { index: 0, embedding: [1] },
        { index: 1, embedding: [2] },
      ],
    }),
  );
  const response = await call(f.provider, f.account, "embeddings", "some-model", {
    input: ["a", "bb", "ccc"],
  });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data, [
    { object: "embedding", index: 0, embedding: [1] },
    { object: "embedding", index: 1, embedding: [2] },
    { object: "embedding", index: 2, embedding: [3] },
  ]);
});

test("vectors whose places are doubled or half told are refused", async () => {
  for (const data of [
    [
      { index: 0, embedding: [1] },
      { index: 0, embedding: [2] },
    ],
    [{ index: 1, embedding: [2] }, { embedding: [1] }],
  ]) {
    const f = vendor(() => Response.json({ data }));
    await assert.rejects(
      call(f.provider, f.account, "embeddings", "some-model", {
        input: ["a", "b"],
      }),
      { message: "embedding_index_mismatch" },
    );
  }
});

test("an image size without a vendor mapping is logged", async () => {
  const model = {
    maxImagesPerCall: 1,
    doGenerate: async () => ({
      images: [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
      warnings: [],
      response: { timestamp: new Date(), modelId: "image" },
    }),
  } as unknown as ImageModelV4;
  const f = setup({ image: model });
  const response = await call(f.provider, f.account, "image", "image", {
    prompt: "draw",
    imageSize: "4K",
  });
  assert.equal(response.status, 200);
  assert.deepEqual(f.logs[0]?.details.downgraded, ["imageSize"]);
});
