import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";

import { createAnthropic } from "@ai-sdk/anthropic";
import { createBaseten } from "@ai-sdk/baseten";
import { createDeepSeek } from "@ai-sdk/deepseek";
import { createGoogle } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { createMiniMax } from "@ai-sdk/minimax";
import { createMoonshotAI } from "@ai-sdk/moonshotai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
  APICallError,
  type LanguageModelV4,
  type LanguageModelV4StreamPart,
} from "@ai-sdk/provider";
import { createXai } from "@ai-sdk/xai";
import { createZai } from "@ai-sdk/zai";
import { PluginSettingsError } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { PartialModelCatalogError } from "@phi-ai/athena-plugin-sdk/model-provider";
import { IMAGES_REPLACED_HEADER } from "@phi-ai/athena-plugin-sdk/request-images";

import { checkKey } from "../check-key";
import { eventsIn, harness, KEY, sse, streamed } from "../../test-support/harness";
import {
  type AiSdkProviderOptions,
  createAiSdkProvider,
  PLACEHOLDER_KEY,
  type SdkContext,
  type VendorRules,
} from "./provider";

const bearer = {
  key: "apiKey",
  name: "authorization",
  prefix: "Bearer ",
} as const;
const rules: VendorRules = {
  toolChoice: "any",
  structuredOutput: "schema",
  sampling: true,
  images: true,
  files: true,
  strictTools: true,
};

const compatible = (id: string, context: SdkContext): LanguageModelV4 =>
  createOpenAICompatible({
    name: "vendor",
    apiKey: PLACEHOLDER_KEY,
    baseURL: context.baseUrl,
    fetch: context.fetch({ ...bearer, optional: true }),
  })(id);

type Setup = Parameters<typeof harness>[0] & {
  provider?: Partial<AiSdkProviderOptions>;
};

function provider({ provider: options, ...setup }: Setup = {}) {
  const h = harness({ secrets: { apiKey: KEY }, ...setup });
  const made = createAiSdkProvider(h.api, {
    id: "vendor",
    address: () => "https://api.vendor.test/v1",
    language: compatible,
    rules,
    listModels: async () => [],
    check: async () => {},
    ...options,
  });
  const ask = (
    body: Record<string, unknown> = {},
    more: { signal?: AbortSignal; kind?: "responses" | "chat" } = {},
  ) =>
    made.call({
      kind: more.kind ?? "responses",
      model: "some-model",
      body: { input: "SECRET question", ...body },
      headers: new Headers(),
      signal: more.signal ?? new AbortController().signal,
      account: h.account,
    });
  return { ...h, made, ask };
}

const chunk = (delta: object, finish_reason: string | null = null) => ({
  id: "chat_1",
  created: 1,
  model: "some-model",
  choices: [{ index: 0, delta, finish_reason }],
});
const hello = [chunk({ content: "Hel" }), chunk({ content: "lo" }, "stop")];
const chatAnswer = () => streamed(sse(...hello, "[DONE]"));

/** A model that gives these parts, for what no vendor's stand-in can be made to do. */
const giving =
  (...parts: LanguageModelV4StreamPart[]) =>
  (): LanguageModelV4 =>
    ({
      specificationVersion: "v4",
      provider: "vendor",
      modelId: "some-model",
      supportedUrls: {},
      doStream: async () => ({
        stream: new ReadableStream({
          start(controller) {
            for (const part of parts) controller.enqueue(part);
            controller.close();
          },
        }),
      }),
    }) as unknown as LanguageModelV4;

const usage = {
  inputTokens: { total: 1 },
  outputTokens: { total: 1 },
} as never;
const said: LanguageModelV4StreamPart[] = [
  { type: "text-start", id: "1" },
  { type: "text-delta", id: "1", delta: "Hello" },
  { type: "text-end", id: "1" },
  { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage },
];

test("what a provider supports follows from what it was given", () => {
  const model = (() => undefined) as never;
  const supports = (options: Partial<AiSdkProviderOptions>) =>
    provider({ provider: { language: undefined, ...options } }).made.supports;
  assert.deepEqual(supports({ language: compatible }), ["responses", "chat"]);
  assert.deepEqual(
    supports({
      language: compatible,
      embedding: { model, size: {} },
      image: model,
      speech: { model, voices: ["a"], defaultVoice: "a" },
      transcription: model,
    }),
    ["responses", "chat", "embeddings", "image", "speech", "transcribe"],
  );
  assert.deepEqual(supports({ image: model }), ["image"]);
});

test("a Chat request is answered in the Chat form, whole or streamed", async () => {
  const { ask, requests } = provider({ answer: chatAnswer });
  const body = {
    input: undefined,
    messages: [{ role: "user", content: "hi" }],
    stop: "END",
  };
  const whole = (await (await ask(body, { kind: "chat" })).json()) as any;
  assert.equal(whole.object, "chat.completion");
  assert.equal(whole.choices[0].message.content, "Hello");
  assert.equal(whole.choices[0].finish_reason, "stop");
  const response = await ask({ ...body, stream: true }, { kind: "chat" });
  const events = (await response.text())
    .split("\n\n")
    .filter((line) => line.startsWith("data: {"))
    .map((line) => JSON.parse(line.slice(6)));
  assert.ok(events.every(({ object }) => object === "chat.completion.chunk"));
  assert.equal(events.map(({ choices }) => choices[0]?.delta.content ?? "").join(""), "Hello");
  assert.equal(requests.length, 2);
  for (const request of requests)
    assert.deepEqual(JSON.parse(request.body as string).stop, ["END"]);
});

test("a Chat request that cannot be put to the vendor is refused with 422", async () => {
  const { ask, requests } = provider({ answer: chatAnswer });
  const response = await ask(
    {
      input: undefined,
      messages: [{ role: "user", content: [{ type: "input_audio" }] }],
    },
    { kind: "chat" },
  );
  assert.equal(response.status, 422);
  assert.equal(requests.length, 0);
});

test("a kind that is not there is refused before anything is sent", async () => {
  const { ask, requests } = provider({
    provider: { language: undefined },
    answer: chatAnswer,
  });
  await assert.rejects(ask(), { message: "unsupported_request_kind" });
  assert.equal(requests.length, 0);
});

test("an answer is streamed as Responses events", async () => {
  const { ask, requests, logs } = provider({
    answer: () =>
      streamed(sse(...hello, "[DONE]"), {
        "x-request-id": "req_1",
        "set-cookie": "a=b",
      }),
  });
  const response = await ask({ stream: true, max_output_tokens: 5 });
  assert.equal(response.status, 200);
  assert.deepEqual(Object.fromEntries(response.headers), {
    "cache-control": "no-cache",
    "content-type": "text/event-stream; charset=utf-8",
    "x-request-id": "req_1",
  });
  const events = await eventsIn(response);
  assert.equal(events[0].type, "response.created");
  assert.equal(events.at(-1).type, "response.completed");
  assert.equal(events.at(-1).response.model, "some-model");
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.url, "https://api.vendor.test/v1/chat/completions");
  assert.equal(requests[0]!.headers.get("authorization"), `Bearer ${KEY}`);
  assert.equal(requests[0]!.json().max_tokens, 5);
  assert.deepEqual(logs, []);
});

test("an answer asked for whole is the one its stream ends with", async () => {
  const { ask, requests } = provider({ answer: chatAnswer });
  const response = await ask();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type")!, /^application\/json/);
  const whole = await response.json();
  // Gemini's SDK misplaces a signature in a whole answer.
  assert.equal(requests[0]!.json().stream, true);
  const last = (await eventsIn(await ask({ stream: true }))).at(-1).response;
  const plain = (value: any) =>
    JSON.parse(JSON.stringify(value).replaceAll(/item_[0-9a-f]{32}/g, "item"), (key, inner) =>
      /^(created|completed)_at$/.test(key) ? 0 : inner,
    );
  assert.deepEqual(plain(whole), plain(last));
  assert.equal(whole.output[0].content[0].text, "Hello");
});

test("a request without a saved key has no auth header", async () => {
  const { ask, requests } = provider({
    secrets: {},
    settings: { baseUrl: "http://localhost:11434" },
    keyOrigin: "http://localhost:11434",
    answer: chatAnswer,
    provider: { address: { field: "baseUrl", path: "/v1" } },
  });
  assert.equal((await ask()).status, 200);
  assert.equal(requests[0]!.url, "http://localhost:11434/v1/chat/completions");
  assert.equal(requests[0]!.headers.has("authorization"), false);
  assert.ok(![...requests[0]!.headers.values()].join().includes(PLACEHOLDER_KEY));
});

test("the vendor's refusal keeps its status, words and wait, streamed or not", async () => {
  for (const status of [400, 401, 429, 500])
    for (const stream of [true, false]) {
      const { ask, requests, logs } = provider({
        answer: () =>
          Response.json(
            { error: { message: `No, ${KEY}`, code: "x", param: "y" } },
            { status, headers: { "retry-after": "9" } },
          ),
      });
      const response = await ask({ stream });
      assert.equal(response.status, status);
      assert.equal(response.headers.get("retry-after"), "9");
      assert.deepEqual(await response.json(), {
        error: { message: "No, ***", code: "x", param: "y" },
      });
      // Asking again is up to Athena.
      assert.equal(requests.length, 1);
      assert.deepEqual(logs, [
        {
          level: "warn",
          message: "[athena-plugins] a model request",
          details: {
            provider: "vendor",
            kind: "responses",
            model: "some-model",
            status,
            downgraded: [],
          },
        },
      ]);
    }
});

test("a refusal with status 200 is one, streamed or not", async () => {
  const error = { error: { message: "No credit", code: "no_credit" } };
  for (const stream of [true, false]) {
    const { ask } = provider({ answer: () => Response.json(error) });
    const response = await ask({ stream });
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), error);
  }
});

test("a whole answer that failed on the way has a status to retry on", async () => {
  const failing = async (...parts: LanguageModelV4StreamPart[]) => {
    const { ask, logs } = provider({
      provider: { language: giving(...parts) },
    });
    const response = await ask();
    assert.equal(logs[0]!.level, "warn");
    assert.equal(logs[0]!.details.status, response.status);
    return { status: response.status, body: await response.json() };
  };
  assert.deepEqual(await failing({ type: "error", error: { message: "Busy", code: 503 } }), {
    status: 503,
    body: { error: { message: "Busy", code: 503 } },
  });
  const cut = await failing(said[0]!, said[1]!);
  assert.equal(cut.status, 502);
  assert.equal(cut.body.status, "failed");
  assert.equal(cut.body.error.code, "upstream_stream_error");
  const limited = await failing({
    type: "error",
    error: Object.assign(new Error("SECRET"), { statusCode: 429 }),
  });
  assert.equal(limited.status, 429);
  assert.doesNotMatch(JSON.stringify(limited.body), /SECRET/);
});

test("a request the vendor cannot take is refused by what is wrong with it", async () => {
  const { ask, requests } = provider({ answer: chatAnswer });
  const response = await ask({ previous_response_id: "resp_1" });
  assert.equal(response.status, 422);
  const { error } = await response.json();
  assert.equal(typeof error.code, "string");
  assert.match(error.message, /previous_response_id/);
  assert.equal(requests.length, 0);
});

test("an SDK's own error does not show the conversation", async () => {
  const { ask, logs } = provider({
    provider: {
      language: () =>
        ({
          supportedUrls: {},
          doStream: async ({ prompt }: { prompt: unknown }) => {
            throw Object.assign(new Error(JSON.stringify(prompt)), {
              name: "AI_InvalidPromptError",
              prompt,
            });
          },
        }) as unknown as LanguageModelV4,
    },
  });
  await assert.rejects(ask(), (error: Error) => {
    assert.equal(error.message, "the AI SDK could not make the request (AI_InvalidPromptError)");
    assert.deepEqual(Object.keys(error), []);
    return true;
  });
  assert.doesNotMatch(JSON.stringify(logs), /SECRET/);
});

test("a picture the model cannot see is told of on the response", async () => {
  const input = [
    {
      role: "user",
      content: [
        {
          type: "input_image",
          image_url: "data:image/png;base64,iVBORw0KGgo=",
        },
      ],
    },
    { role: "assistant", content: "I see" },
    { role: "user", content: "go on" },
  ];
  const { ask, logs } = provider({
    answer: chatAnswer,
    provider: { rules: () => ({ ...rules, images: false }) },
  });
  for (const stream of [true, false]) {
    const response = await ask({ input, stream });
    assert.equal(response.headers.get(IMAGES_REPLACED_HEADER), "1");
    await response.text();
  }
  assert.equal(logs.length, 2);
  for (const { level, details } of logs) {
    assert.equal(level, "debug");
    assert.deepEqual(details.downgraded, ["input_image"]);
  }
  assert.equal((await ask()).headers.has(IMAGES_REPLACED_HEADER), false);
});

test("what the SDK left out reaches the log, without its words", async () => {
  const language = giving(
    {
      type: "stream-start",
      warnings: [
        { type: "unsupported", feature: "seed", details: "SECRET" },
        { type: "compatibility", feature: "SECRET words, many of them" },
        { type: "other", message: "SECRET" },
      ],
    },
    ...said,
  );
  for (const stream of [true, false]) {
    const { ask, logs } = provider({
      provider: { language, rules: { ...rules, sampling: false } },
    });
    await (await ask({ stream, temperature: 1 })).text();
    assert.deepEqual(logs, [
      {
        level: "debug",
        message: "[athena-plugins] a model request",
        details: {
          provider: "vendor",
          kind: "responses",
          model: "some-model",
          status: 200,
          downgraded: ["temperature", "unsupported:seed", "compatibility", "other"],
        },
      },
    ]);
  }
});

test("a limit is looked up only when the request has none", async () => {
  let asked = 0;
  const { ask, requests } = provider({
    answer: chatAnswer,
    provider: {
      maxOutputTokens: async (model) => {
        assert.equal(model, "some-model");
        asked++;
        return 1234;
      },
    },
  });
  await ask({ max_output_tokens: 5 });
  assert.equal(asked, 0);
  await ask();
  await ask({ max_output_tokens: null });
  assert.equal(asked, 2);
  assert.deepEqual(
    requests.map((request) => request.json().max_tokens),
    [5, 1234, 1234],
  );
});

test("a refusal while the limit is looked up is the vendor's", async () => {
  const { ask } = provider({
    answer: chatAnswer,
    provider: {
      maxOutputTokens: async () => {
        throw new APICallError({
          message: "SECRET",
          url: "https://api.vendor.test",
          requestBodyValues: {},
          statusCode: 401,
          responseBody: '{"error":"bad key"}',
        });
      },
    },
  });
  const response = await ask();
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "bad key" });
  const coded = provider({
    provider: {
      maxOutputTokens: async () => {
        throw new Error("output_limit_unknown");
      },
    },
  });
  await assert.rejects(coded.ask(), { message: "output_limit_unknown" });
});

test("the model list is read whatever is stored, and fails as it is", async () => {
  const calls: boolean[] = [];
  const models = [{ id: "a", capabilities: {} }];
  const { made, account } = provider({
    provider: {
      listModels: async (context, { asked }) => {
        calls.push(asked);
        await context.fetch(bearer)(`${context.baseUrl}/models`);
        return models as never;
      },
    },
    answer: () => Response.json({}),
  });
  assert.deepEqual(await made.listModels!(account, { stored: true }), models);
  assert.deepEqual(await made.listModels!(account, { asked: true }), models);
  assert.deepEqual(calls, [false, true]);

  const throwing = (error: unknown) => {
    const { made, account } = provider({
      provider: {
        listModels: async () => {
          throw error;
        },
      },
    });
    return made.listModels!(account);
  };
  const partial = new PartialModelCatalogError(models as never);
  await assert.rejects(throwing(partial), (error) => error === partial);
  await assert.rejects(throwing(new Error("models_http_500")), {
    message: "models_http_500",
  });
  await assert.rejects(throwing(new Error("SECRET words")), {
    message: "the AI SDK could not make the request (Error)",
  });
});

test("a key is checked with the fetch and the address being saved", async () => {
  const check = (context: SdkContext) =>
    checkKey(() => context.fetch(bearer)(`${context.baseUrl}/key`));
  const saved = provider({
    settings: { baseUrl: "https://old.test" },
    answer: () => assert.fail("the saved settings were used"),
    provider: { check, address: { field: "baseUrl" } },
  });
  const settings = { baseUrl: "https://new.test/api" };
  const typed = (status: number, body: object = {}) =>
    harness({
      settings,
      secrets: { apiKey: "typed-key" },
      keyOrigin: "https://new.test",
      answer: () => Response.json(body, { status }),
    });
  const good = typed(200);
  await saved.made.validateSettings!({ settings, fetch: good.api.fetch }, saved.account);
  assert.equal(good.requests[0]!.url, "https://new.test/api/key");
  assert.equal(good.requests[0]!.headers.get("authorization"), "Bearer typed-key");
  const bad = typed(401, { error: { message: "No" } });
  await assert.rejects(
    saved.made.validateSettings!({ settings, fetch: bad.api.fetch }, saved.account),
    (error) =>
      error instanceof PluginSettingsError &&
      error.code === "key_rejected" &&
      error.detail === "No",
  );
  const down = harness({
    settings,
    secrets: { apiKey: "typed-key" },
    keyOrigin: "https://new.test",
    answer: () => {
      throw new TypeError("fetch failed");
    },
  });
  await assert.rejects(
    saved.made.validateSettings!({ settings, fetch: down.api.fetch }, saved.account),
    { code: "address_unreachable" },
  );
});

// Every SDK, over a real connection

const anthropicEvents = [
  {
    type: "message_start",
    message: {
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "m",
      content: [],
      stop_reason: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  },
  {
    type: "content_block_start",
    index: 0,
    content_block: { type: "text", text: "" },
  },
  {
    type: "content_block_delta",
    index: 0,
    delta: { type: "text_delta", text: "Hello" },
  },
];
const googleEvents = [{ candidates: [{ content: { role: "model", parts: [{ text: "Hello" }] } }] }];
const xaiEvents = [
  {
    type: "response.created",
    response: {
      id: "r",
      object: "response",
      created_at: 1,
      model: "m",
      output: [],
    },
  },
  {
    type: "response.output_item.added",
    output_index: 0,
    item: {
      type: "message",
      id: "i",
      role: "assistant",
      status: "in_progress",
      content: [],
    },
  },
  {
    type: "response.output_text.delta",
    item_id: "i",
    output_index: 0,
    content_index: 0,
    delta: "Hello",
  },
];
const chatEvents = [chunk({ role: "assistant", content: "Hello" })];

const common = (
  context: SdkContext,
  secret: { key: string; name: string; prefix?: string } = bearer,
) => ({
  apiKey: PLACEHOLDER_KEY,
  baseURL: context.baseUrl,
  fetch: context.fetch(secret),
});
const own = (name: string) => ({ key: "apiKey", name });

const vendors: Record<
  string,
  {
    model: (id: string, context: SdkContext) => LanguageModelV4;
    header: string;
    events: object[];
  }
> = {
  anthropic: {
    model: (id, c) => createAnthropic(common(c, own("x-api-key")))(id),
    header: "x-api-key",
    events: anthropicEvents,
  },
  minimax: {
    model: (id, c) => createMiniMax(common(c, own("x-api-key")))(id),
    header: "x-api-key",
    events: anthropicEvents,
  },
  google: {
    model: (id, c) => createGoogle(common(c, own("x-goog-api-key")))(id),
    header: "x-goog-api-key",
    events: googleEvents,
  },
  xai: {
    model: (id, c) => createXai(common(c))(id),
    header: "authorization",
    events: xaiEvents,
  },
  groq: {
    model: (id, c) => createGroq(common(c))(id),
    header: "authorization",
    events: chatEvents,
  },
  deepseek: {
    model: (id, c) => createDeepSeek(common(c))(id),
    header: "authorization",
    events: chatEvents,
  },
  moonshot: {
    model: (id, c) => createMoonshotAI(common(c))(id),
    header: "authorization",
    events: chatEvents,
  },
  zai: {
    model: (id, c) => createZai(common(c))(id),
    header: "authorization",
    events: chatEvents,
  },
  baseten: {
    model: (id, c) => createBaseten(common(c))(id),
    header: "authorization",
    events: chatEvents,
  },
  compatible: {
    model: (id, c) => createOpenAICompatible({ name: "v", ...common(c) })(id),
    header: "authorization",
    events: chatEvents,
  },
};

const unhandled: unknown[] = [];
process.on("unhandledRejection", (error) => unhandled.push(error));

/** A vendor that starts an answer and never ends it. */
const server = createServer((request, response) => {
  request.resume();
  serve(response);
});
let serve: (response: ServerResponse) => void = () => {};
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
after(() => {
  server.closeAllConnections();
  server.close();
});
const local = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

function overTheWire(vendor: (typeof vendors)[string]) {
  const headers: ServerResponse["req"]["headers"][] = [];
  const closed = new Promise<void>((resolve) => {
    serve = (response) => {
      headers.push(response.req.headers);
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(sse(...vendor.events));
      response.on("close", resolve);
    };
  });
  const p = provider({
    settings: { baseUrl: local },
    keyOrigin: local,
    provider: { language: vendor.model, address: { field: "baseUrl" } },
  });
  return { ...p, headers, closed };
}

const soon = async (what: Promise<unknown>, name: string) => {
  let timer: NodeJS.Timeout;
  await Promise.race([
    what,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${name} did not`)), 3000);
    }),
  ]).finally(() => clearTimeout(timer));
};

for (const [name, vendor] of Object.entries(vendors)) {
  test(`${name}: one key, and the vendor stops when the reader leaves`, async () => {
    const { ask, headers, closed } = overTheWire(vendor);
    const reader = (await ask({ stream: true })).body!.getReader();
    await reader.read();
    await reader.cancel();
    await soon(closed, "the connection close");
    const [sent] = headers;
    assert.ok(String(sent![vendor.header]).endsWith(KEY));
    assert.doesNotMatch(JSON.stringify(sent), new RegExp(PLACEHOLDER_KEY));
    assert.equal(JSON.stringify(sent).split(KEY).length, 2);
    assert.equal(
      ["authorization", "x-api-key", "x-goog-api-key"].filter((h) => sent![h]).length,
      1,
    );
  });

  test(`${name}: a call given up ends with its caller's reason`, async () => {
    const reason = new Error("the caller's reason");
    const streaming = overTheWire(vendor);
    const one = new AbortController();
    const response = await streaming.ask({ stream: true }, { signal: one.signal });
    const reader = response.body!.getReader();
    await reader.read();
    one.abort(reason);
    await assert.rejects(
      async () => {
        for (;;) if ((await reader.read()).done) return;
      },
      (error) => error === reason,
    );
    await soon(streaming.closed, "the connection close");

    const whole = overTheWire(vendor);
    const two = new AbortController();
    const answer = whole.ask({}, { signal: two.signal });
    setTimeout(() => two.abort(reason), 50);
    await assert.rejects(answer, (error) => error === reason);
    await soon(whole.closed, "the connection close");
    assert.deepEqual(whole.logs, []);
  });
}

test("a call given up before it began sends nothing", async () => {
  const { ask, requests } = provider({ answer: chatAnswer });
  const reason = new Error("too late");
  await assert.rejects(ask({}, { signal: AbortSignal.abort(reason) }), (error) => error === reason);
  assert.equal(requests.length, 0);
});

test("a vendor that keeps the connection open is left when the answer is over", async () => {
  for (const stream of [true, false]) {
    let signal: AbortSignal | undefined;
    const { ask } = provider({
      provider: {
        language: () => ({
          ...giving()(),
          doStream: async ({ abortSignal }) => {
            signal = abortSignal;
            return {
              stream: new ReadableStream({
                start(controller) {
                  for (const part of said) controller.enqueue(part);
                },
              }),
            };
          },
        }),
      },
    });
    const response = await ask({ stream });
    assert.match(await response.text(), /Hello/);
    assert.ok(signal!.aborted);
  }
});

test("a connection that fails is thrown as the host threw it", async () => {
  const closedPort = await new Promise<number>((resolve) => {
    const other = createServer().listen(0, "127.0.0.1", () => {
      const { port } = other.address() as AddressInfo;
      other.close(() => resolve(port));
    });
  });
  const baseUrl = `http://127.0.0.1:${closedPort}`;
  for (const { model } of Object.values(vendors)) {
    const { ask } = provider({
      settings: { baseUrl },
      keyOrigin: baseUrl,
      provider: { language: model, address: { field: "baseUrl" } },
    });
    await assert.rejects(ask({ stream: true }), (error: any) => {
      assert.ok(error instanceof TypeError);
      assert.equal(error.message, "fetch failed");
      assert.equal((error.cause as any).code, "ECONNREFUSED");
      return true;
    });
  }
});

test("a connection that breaks in the middle is a failure to retry", async () => {
  for (const [name, vendor] of Object.entries(vendors)) {
    const { ask } = overTheWire(vendor);
    serve = (response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(sse(...vendor.events));
      setTimeout(() => response.destroy(), 20);
    };
    const response = await ask();
    assert.equal(response.status, 502, name);
    assert.ok((await response.json()).error.code, name);
  }
});

test("nothing was left to fail on its own", async () => {
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(unhandled, []);
});
