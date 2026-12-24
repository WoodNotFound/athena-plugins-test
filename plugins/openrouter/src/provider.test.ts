import {
  PartialModelCatalogError,
  type ProviderModel,
} from "@phi-ai/athena-plugin-sdk/model-provider";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type {
  AthenaPluginApi,
  PluginAccount,
  PluginProviderCall,
} from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { createTestApi } from "@phi-ai/athena-plugin-sdk/testing";
import { openrouterDecisionModels } from "./data/recommended";
import { openRouterPlugin } from "./index";
import { createOpenRouterProvider } from "./provider";

const catalogExcerpt = JSON.parse(
  readFileSync(new URL("./__fixtures__/models.json", import.meta.url), "utf8"),
);

const account = Object.freeze({
  settings: { get: async () => ({ providerPreference: "anthropic" }) },
  get secrets(): never {
    throw new Error("Plugin must not read credentials");
  },
}) as PluginAccount;

const request = (
  body: unknown,
  overrides: Partial<PluginProviderCall> = {},
): PluginProviderCall => ({
  kind: "decisions",
  model: openrouterDecisionModels[0],
  body,
  account,
  headers: new Headers({ authorization: "Bearer caller-fixture" }),
  signal: new AbortController().signal,
  ...overrides,
});

function provider(fetch: AthenaPluginApi["fetch"]) {
  return createOpenRouterProvider({
    fetch,
  } as AthenaPluginApi);
}

test("OpenRouter image-output models declare chat first and images with input-references", async () => {
  const architecture = { output_modalities: ["text", "image"] };
  const subject = provider(async () =>
    Response.json({
      data: [
        { id: "chat-image", architecture },
        {
          id: "both",
          architecture,
          endpoints: ["/api/v1/images/generations", "/api/v1/chat/completions"],
        },
        { id: "text-only", architecture: { output_modalities: ["text"] } },
      ],
    }),
  );
  const models = await subject.listModels!(account);
  const byId = new Map(models.map((model) => [model.id, model]));
  assert.deepEqual(byId.get("chat-image")?.capabilities.imageApis, ["chat"]);
  assert.equal(byId.get("chat-image")?.capabilities.imageReferences, undefined);
  assert.deepEqual(byId.get("both")?.capabilities.imageApis, ["chat", "images"]);
  assert.equal(byId.get("both")?.capabilities.imageReferences, "input-references");
  assert.equal(byId.get("text-only")?.capabilities.imageApis, undefined);
});

test("OpenRouter image-only models declare images with input-references", async () => {
  const subject = provider(async () =>
    Response.json({
      data: [
        {
          id: "image-only",
          architecture: { output_modalities: ["image"] },
          endpoints: ["/api/v1/images"],
        },
        {
          id: "endpoint-only",
          endpoints: ["/images/generations"],
        },
        {
          id: "batch-only",
          architecture: { output_modalities: ["image"] },
          endpoints: ["/api/v1/batches"],
        },
      ],
    }),
  );
  const models = await subject.listModels!(account);
  const batch = models.find((item) => item.id === "batch-only")!;
  assert.equal(batch.capabilities.imageApis, undefined);
  assert.ok(!batch.kinds?.includes("chat"));
  for (const modelId of ["image-only", "endpoint-only"]) {
    const model = models.find((item) => item.id === modelId)!;
    assert.deepEqual(model.capabilities.imageApis, ["images"]);
    assert.equal(model.capabilities.imageReferences, "input-references");
  }
});

test("decisions send only model, state, questions and assets", async () => {
  const body = {
    model: "ignored",
    state: "state",
    questions: { route: { type: "choice" } },
    assets: { image: { type: "image", data_base64: "fixture" } },
    ignored: "drop me",
  };
  const subject = provider(async (url, init) => {
    assert.equal(url, "https://openrouter.ai/api/alpha/decisions");
    assert.equal(init?.method, "POST");
    assert.deepEqual(JSON.parse(init?.body as string), {
      model: openrouterDecisionModels[0],
      state: body.state,
      questions: body.questions,
      assets: body.assets,
    });
    assert.deepEqual(init?.secret, {
      key: "apiKey",
      in: "header",
      name: "authorization",
      prefix: "Bearer ",
    });
    assert.equal(new Headers(init?.headers).has("authorization"), false);
    return Response.json({ answers: {} });
  });
  await subject.call(request(body));
});

test("OpenRouter never sends the TypeSafe images header", async () => {
  const headers: Headers[] = [];
  const subject = provider(async (_url, init) => {
    headers.push(new Headers(init?.headers));
    return Response.json({ answers: {} });
  });
  await subject.call(
    request({
      state: "",
      questions: { locate: { type: "box" } },
      assets: { image: { type: "image" } },
    }),
  );
  assert.equal(headers[0]?.has("TypeSafe-Danger-Zone-Images"), false);
});

test("decision models offered are Jev 1.14 or newer", async () => {
  const subject = provider(async () => Response.json(catalogExcerpt));
  const models = await subject.listModels!(account);
  const decisions = models.filter(({ capabilities }) => capabilities.box).map(({ id }) => id);
  assert.deepEqual(decisions, openrouterDecisionModels);
  assert.ok(decisions.every((id) => /^typesafe\/jev-\d+\.\d+$/.test(id)));
  assert.ok(
    decisions.every((id) => {
      const [major, minor] = id.slice("typesafe/jev-".length).split(".").map(Number);
      return major > 1 || (major === 1 && minor >= 14);
    }),
  );
  await assert.rejects(
    subject.call(request({ state: "", questions: {} }, { model: "typesafe/jev-1.13" })),
    /Unsupported/,
  );
});

test("recommend reads the OpenRouter recommendation data", async () => {
  const subject = provider(async () => assert.fail("Unexpected fetch"));
  assert.deepEqual(await subject.recommend!(account), {
    thinking: "openai/gpt-oss-120b",
    instant: "openai/gpt-4o-mini",
    vision: "openai/gpt-4o-mini",
    memory: "openai/gpt-oss-120b",
    embedding: "baai/bge-m3",
    decision: openrouterDecisionModels[0],
    image: "openai/gpt-image-2",
  });
});

test("choice, score, noul, box and image fixtures are filtered like Jev", async () => {
  const subject = provider(async () =>
    Response.json({
      answers: {
        choice: {
          type: "choice",
          choice: "yes",
          probabilities: { yes: 0.8, no: 0.2 },
        },
        score: {
          type: "score",
          score: 1,
          probabilities: { "0": 0.1, "1": 0.9 },
          legend: { "0": "low", "1": "high" },
        },
        noul: { type: "noul", noul: 0.6 },
        box: {
          type: "box",
          box: { left: 0.1, top: 0.2, right: 0.8, bottom: 0.9 },
        },
        invalid: { type: "box", box: { left: 0, top: 0, right: 0, bottom: 1 } },
      },
    }),
  );
  const response = await subject.call(
    request({
      state: "",
      questions: {
        choice: { type: "choice", criteria: { yes: null, no: null } },
        score: { type: "score", criteria: ["low", "high"] },
        noul: { type: "noul" },
        box: { type: "box" },
        invalid: { type: "box" },
      },
      assets: { image: { type: "image" } },
    }),
  );
  const result = (await response.json()) as {
    answers: Record<string, unknown>;
  };
  assert.deepEqual(Object.keys(result.answers), ["choice", "score", "noul", "box"]);
});

test("account preference allows fallbacks and an explicit pin disables them", async () => {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const subject = provider(async (url, init) => {
    calls.push({ url, body: JSON.parse(init?.body as string) });
    return Response.json({ answers: {} });
  });
  await subject.call(
    request(
      { input: [{ role: "user", content: "hello" }] },
      {
        kind: "chat",
        model: "openai/gpt-4o-mini",
      },
    ),
  );
  assert.deepEqual(calls[0]?.body.provider, {
    order: ["anthropic"],
  });
  await subject.call(
    request(
      { input: [{ role: "user", content: "hello" }] },
      { kind: "chat", model: "openai/gpt-4o-mini@cerebras, anthropic" },
    ),
  );
  assert.deepEqual(calls[1]?.body.provider, {
    order: ["cerebras", "anthropic"],
    allow_fallbacks: false,
  });
  await subject.call(request({ state: "", questions: {} }));
  assert.equal(calls[2]?.body.provider, undefined);
});

test("provider preference trims, deduplicates, and caps provider slugs", async () => {
  const longSlug = "x".repeat(65);
  const settingsAccount = Object.freeze({
    settings: {
      get: async () => ({
        providerPreference: ` a, a, ${longSlug}, b, c, d, e, f, g, h, i `,
      }),
    },
  }) as PluginAccount;
  const calls: Record<string, unknown>[] = [];
  const subject = createOpenRouterProvider({
    fetch: async (_url, init) => {
      calls.push(JSON.parse(init?.body as string));
      return new Response("ok");
    },
  } as AthenaPluginApi);
  await subject.call(
    request(
      { input: [{ role: "user", content: "hello" }] },
      { kind: "chat", model: "openai/gpt-4o-mini", account: settingsAccount },
    ),
  );
  assert.deepEqual(calls[0]?.provider, {
    order: ["a", "b", "c", "d", "e", "f", "g", "h"],
  });
});

test("each non-decision kind uses its OpenRouter endpoint and replaces the model", async () => {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const subject = provider(async (url, init) => {
    calls.push({ url, body: JSON.parse(init?.body as string) });
    return new Response("ok", { status: 200 });
  });
  for (const [kind, model] of [
    ["responses", "openai/gpt-oss-120b", "/api/v1/responses"],
    ["chat", "openai/gpt-4o-mini", "/api/v1/chat/completions"],
    ["embeddings", "baai/bge-m3", "/api/v1/embeddings"],
    ["images", "openai/gpt-image-2", "/api/v1/images/generations"],
  ] as const) {
    await subject.call(
      request({ model: "old-model", input: [{ role: "user", content: "hello" }] }, { kind, model }),
    );
  }
  assert.deepEqual(
    calls.map(({ url, body }) => [url, body.model]),
    [
      ["https://openrouter.ai/api/v1/responses", "openai/gpt-oss-120b"],
      ["https://openrouter.ai/api/v1/chat/completions", "openai/gpt-4o-mini"],
      ["https://openrouter.ai/api/v1/embeddings", "baai/bge-m3"],
      ["https://openrouter.ai/api/v1/images/generations", "openai/gpt-image-2"],
    ],
  );
  assert.deepEqual(
    calls.map(({ body }) => body.provider),
    [
      { order: ["anthropic"] },
      { order: ["anthropic"] },
      { order: ["anthropic"] },
      { order: ["anthropic"] },
    ],
  );
});

test("the embedding recommendation is 1024-dimensional and the body is preserved", async () => {
  const subject = provider(async (_url, init) => {
    const body = JSON.parse(init?.body as string);
    assert.deepEqual(body, {
      model: "baai/bge-m3",
      input: ["hello"],
      provider: { order: ["anthropic"] },
    });
    return new Response("ok", { status: 200 });
  });
  await subject.call(
    request({ model: "old-model", input: ["hello"] }, { kind: "embeddings", model: "baai/bge-m3" }),
  );
  const models = await provider(async () => Response.json(catalogExcerpt)).listModels!(account);
  assert.equal(models.find(({ id }) => id === "baai/bge-m3")?.capabilities.contextWindow, 8194);
  assert.equal(
    models.find(({ id }) => id === "baai/bge-m3")?.capabilities.embeddingDimensions,
    1024,
  );
});

test("an embedding model of another size is asked for 1024 numbers", async () => {
  let body: Record<string, unknown> = {};
  const subject = provider(async (_url, init) => {
    body = JSON.parse(init?.body as string);
    return new Response("ok", { status: 200 });
  });
  await subject.call(
    request(
      { model: "old-model", input: "hello" },
      { kind: "embeddings", model: "openai/text-embedding-3-large" },
    ),
  );
  assert.equal(body.dimensions, 1024);
});

test("listModels maps a recorded catalog and reads it each time it is asked", async () => {
  let fetches = 0;
  const subject = provider(async (url) => {
    fetches += 1;
    assert.equal(url, "https://openrouter.ai/api/v1/models?output_modalities=all");
    return Response.json(catalogExcerpt);
  });
  const freshAccount = () =>
    Object.freeze({
      settings: { get: async () => ({ providerPreference: "anthropic" }) },
      get secrets(): never {
        throw new Error("Plugin must not read credentials");
      },
    }) as PluginAccount;
  const first = await subject.listModels!(freshAccount());
  const second = await subject.listModels!(freshAccount());
  assert.equal(fetches, 2);
  assert.deepEqual(first, second);
  assert.deepEqual(first[0], {
    id: "openai/gpt-4o-mini",
    kinds: ["responses", "chat"],
    capabilities: {
      catalog: {
        vision: true,
        audio: false,
        video: false,
        tools: true,
        contextWindow: 128000,
        source: "provider",
      },
      vision: true,
      tools: true,
      contextWindow: 128000,
      formats: ["responses", "chat"],
    },
  });
  assert.ok(first.some(({ id }) => id === "openai/gpt-image-2"));
  assert.equal(
    first.filter(({ id }) => id.startsWith("typesafe/jev-")).length,
    openrouterDecisionModels.length,
  );
});

test("catalog failure falls back to distinct recommendations with known capabilities", async () => {
  const subject = provider(async () => {
    throw new Error("catalog unavailable");
  });
  let models: ProviderModel[] = [];
  await assert.rejects(subject.listModels!(account), (error: unknown) => {
    // Incomplete, so that it never replaces a list read before.
    assert.ok(error instanceof PartialModelCatalogError);
    assert.equal(error.stale, false);
    models = error.models;
    return true;
  });
  assert.equal(new Set(models.map(({ id }) => id)).size, models.length);
  const byId = new Map(models.map((model) => [model.id, model]));
  assert.deepEqual(byId.get("baai/bge-m3")?.kinds, ["embeddings"]);
  assert.equal(byId.get("baai/bge-m3")?.capabilities.embeddingDimensions, 1024);
  assert.deepEqual(byId.get("openai/gpt-image-2")?.kinds, ["images"]);
  assert.deepEqual(byId.get("typesafe/jev-1.14")?.kinds, ["decisions"]);
  assert.deepEqual(byId.get("openai/gpt-4o-mini")?.kinds, ["responses", "chat"]);
  assert.equal(byId.get("openai/gpt-4o-mini")?.capabilities.vision, true);
  assert.equal(byId.get("openai/gpt-4o-mini")?.capabilities.tools, true);
  assert.equal(byId.get("openai/gpt-oss-120b")?.capabilities.tools, true);
});

test("malformed decision requests use the typed DecisionRequestError", async () => {
  const subject = provider(async () => assert.fail("Unexpected fetch"));
  await assert.rejects(subject.call(request({ state: "", questions: [] })), {
    name: "DecisionRequestError",
    code: "invalid_request",
  });
});

for (const status of [402, 429]) {
  test(`HTTP ${status} preserves the response and retry-after`, async () => {
    const body = JSON.stringify({
      error: { code: "QUOTA", message: "fixture" },
    });
    const subject = provider(
      async () => new Response(body, { status, headers: { "retry-after": "12" } }),
    );
    const response = await subject.call(request({ state: "", questions: {} }));
    assert.equal(response.status, status);
    assert.equal(response.headers.get("retry-after"), "12");
    assert.equal(await response.text(), body);
  });
}

test("HTTP 422 becomes a DecisionWireError", async () => {
  const subject = provider(async () =>
    Response.json(
      { detail: [{ msg: "invalid" }] },
      { status: 422, headers: { "x-request-id": "fixture-request" } },
    ),
  );
  const response = await subject.call(request({ state: "", questions: {} }));
  assert.deepEqual(await response.json(), {
    status: 422,
    code: "invalid_request",
    message: "invalid",
    requestId: "fixture-request",
  });
});

test("HTTP 400 decision details become a DecisionWireError", async () => {
  const subject = provider(async () =>
    Response.json({ detail: [{ msg: "invalid" }] }, { status: 400 }),
  );
  const response = await subject.call(request({ state: "", questions: {} }));
  assert.deepEqual(await response.json(), {
    status: 400,
    code: "invalid_request",
    message: "invalid",
  });
});

test("non-JSON and answerless successful decisions remain for decisions-client", async () => {
  const nonJson = provider(async () => new Response("not JSON", { status: 200 }));
  assert.equal(
    await (await nonJson.call(request({ state: "", questions: {} }))).text(),
    "not JSON",
  );
  const answerless = provider(async () => Response.json({ unexpected: true }));
  assert.deepEqual(await (await answerless.call(request({ state: "", questions: {} }))).json(), {
    unexpected: true,
  });
});

test("decision error bodies are capped at 64 KiB", async () => {
  let cancelled = false;
  let chunks = 0;
  const chunk = new Uint8Array(32 * 1024).fill(65);
  const subject = provider(
    async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            if (chunks++ < 4) controller.enqueue(chunk);
            else controller.close();
          },
          cancel() {
            cancelled = true;
          },
        }),
        { status: 500 },
      ),
  );
  const response = await subject.call(request({ state: "", questions: {} }));
  assert.ok((await response.arrayBuffer()).byteLength <= 64 * 1024);
  assert.equal(cancelled, true);
});

test("the key goes with a request to OpenRouter and to no other origin", async () => {
  const seen: Request[] = [];
  const { api, account } = createTestApi({
    manifest: openRouterPlugin.manifest,
    secrets: { apiKey: "fixture-key" },
    fetch: async (url, init) => {
      seen.push(new Request(url, init));
      return new Response("ok");
    },
  });
  await createOpenRouterProvider(api).call(request({ state: "", questions: {} }, { account }));
  assert.equal(seen[0]?.headers.get("authorization"), "Bearer fixture-key");
  await assert.rejects(
    api.fetch("https://example.com/api", {
      account,
      secret: {
        key: "apiKey",
        in: "header",
        name: "authorization",
        prefix: "Bearer ",
      },
    }),
    /secret_origin_mismatch/,
  );
  assert.equal(seen.length, 1);
});

test("listModels drops only versioned Jev ids and keeps other typesafe/jev-* models", async () => {
  let signal: AbortSignal | null | undefined;
  const models = await provider(async (_target, init) => {
    signal = init?.signal;
    return Response.json({
      data: [
        { id: "typesafe/jev-router", input_modalities: ["text"] },
        { id: "typesafe/jev-1.13", input_modalities: ["text"] },
      ],
    });
  }).listModels!(account);
  const ids = models.map(({ id }) => id);
  assert.ok(ids.includes("typesafe/jev-router"));
  assert.ok(!ids.includes("typesafe/jev-1.13"));
  assert.ok(signal instanceof AbortSignal);
});

test("only allowlisted models advertise decisions even with missing endpoints", async () => {
  const subject = provider(async () =>
    Response.json({
      data: [
        { id: "ordinary" },
        {
          id: "other/decision",
          endpoints: ["/decisions", "/chat/completions"],
        },
      ],
    }),
  );
  const models = await subject.listModels!(account);
  assert.ok(models.every((model) => Array.isArray(model.kinds)));
  assert.deepEqual(
    models.filter((model) => model.kinds?.includes("decisions")).map((model) => model.id),
    openrouterDecisionModels,
  );
});

test("a model that takes a reasoning effort, without saying which, has only advice on them", async () => {
  const subject = provider(async () =>
    Response.json({
      data: [{ id: "fixture", supported_parameters: ["reasoning_effort"] }],
    }),
  );
  const [model] = await subject.listModels!(account);
  assert.equal(model!.capabilities.reasoningEffortsAdvisory, true);
});

test("OpenRouter catalog fields give exact vision, efforts and the smaller window", async () => {
  const subject = provider(async () =>
    Response.json({
      data: [
        {
          id: "text-only",
          architecture: {
            input_modalities: ["text"],
            output_modalities: ["text"],
          },
          supported_parameters: ["tools", "reasoning"],
          reasoning: { supported_efforts: ["max", "high", "low", "none"] },
          context_length: 131072,
          top_provider: { context_length: 65536 },
        },
        {
          id: "sees",
          architecture: { input_modalities: ["text", "image"] },
          supported_parameters: ["reasoning_effort"],
          context_length: 32768,
        },
        { id: "bare" },
      ],
    }),
  );
  const byId = new Map((await subject.listModels!(account)).map((model) => [model.id, model]));
  const text = byId.get("text-only")!.capabilities;
  assert.equal(text.vision, false);
  assert.deepEqual(text.reasoningEfforts, ["max", "high", "low", "none"]);
  assert.equal(text.reasoningEffortsAdvisory, undefined);
  assert.equal(text.contextWindow, 65536);
  const sees = byId.get("sees")!.capabilities;
  assert.equal(sees.vision, true);
  assert.equal(sees.reasoningEffortsAdvisory, true);
  assert.equal(sees.contextWindow, 32768);
  const bare = byId.get("bare")!.capabilities;
  assert.equal(bare.vision, undefined);
  assert.equal(bare.contextWindow, undefined);
});

test("OpenRouter models carry catalog capabilities from their own catalog", async () => {
  const subject = provider(async () =>
    Response.json({
      data: [
        {
          id: "fixture/model-a",
          architecture: {
            input_modalities: ["text", "image", "audio"],
            output_modalities: ["text"],
          },
          supported_parameters: ["tools"],
          context_length: 8192,
        },
      ],
    }),
  );
  const models = await subject.listModels!(account);
  assert.deepEqual(models[0]!.capabilities.catalog, {
    text: true,
    vision: true,
    audio: true,
    video: false,
    imageOutput: false,
    tools: true,
    contextWindow: 8192,
    source: "provider",
  });
});

test("a refusal keeps its status, wait and code but no part of a key", async () => {
  const subject = provider(async () =>
    Response.json(
      {
        error: {
          code: "invalid_api_key",
          message: "Incorrect API key provided: sk-ab12****wxyz. See the site.",
        },
      },
      { status: 401, headers: { "retry-after": "7" } },
    ),
  );
  for (const kind of ["responses", "chat", "embeddings", "images"] as const) {
    const response = await subject.call(
      request({ input: "hi" }, { kind, model: "fixture/model-a" }),
    );
    assert.equal(response.status, 401, kind);
    assert.equal(response.headers.get("retry-after"), "7");
    const text = await response.text();
    assert.doesNotMatch(text, /ab12|wxyz/, kind);
    const { error } = JSON.parse(text);
    assert.equal(error.code, "invalid_api_key");
    assert.match(error.message, /^Incorrect API .*See the site\.$/);
  }
});

test("a good answer is handed on before it has ended", async () => {
  const answer = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("data: 1\n\n"));
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
  const response = await provider(async () => answer).call(
    request({ input: "hi" }, { kind: "responses", model: "fixture/model-a" }),
  );
  assert.equal(response, answer);
  assert.equal(response.bodyUsed, false);
});
