import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { eventsIn, harness, KEY, sse, streamed } from "../../../test-support/harness";
import { encodeState } from "../../../shared/ai-sdk/provider-state";
import { createGeminiProvider } from "./provider";

const badKeyBody = readFileSync(new URL("../__fixtures__/bad-key.body", import.meta.url), "utf8");
const badKeyStatus = Number.parseInt(
  readFileSync(new URL("../__fixtures__/bad-key.status", import.meta.url), "utf8"),
  10,
);

function setup(answer: (request: any) => Response | Promise<Response>) {
  const h = harness({
    secrets: { apiKey: KEY },
    keyOrigin: "https://generativelanguage.googleapis.com",
    answer,
  });
  return { ...h, provider: createGeminiProvider(h.api) };
}

test("Gemini uses streamGenerateContent and x-goog-api-key", async () => {
  const h = setup((request) => {
    assert.equal(
      request.url,
      "https://generativelanguage.googleapis.com/v1beta/models/fixture-model:streamGenerateContent?alt=sse",
    );
    assert.equal(request.headers.get("x-goog-api-key"), KEY);
    return streamed(
      sse(
        {
          candidates: [
            {
              content: { role: "model", parts: [{ text: "hello" }] },
              finishReason: "STOP",
            },
          ],
        },
        "[DONE]",
      ),
    );
  });
  const response = await h.provider.call!({
    kind: "responses",
    model: "fixture-model",
    body: { input: "hi", stream: true },
    headers: new Headers(),
    signal: new AbortController().signal,
    account: h.account,
  });
  assert.equal((await eventsIn(response)).at(-1).type, "response.completed");
});

test("Gemini carries a tool result into the next round", async () => {
  let round = 0;
  const h = setup((request) => {
    if (request.url === "https://models.dev/api.json") return new Response("", { status: 503 });
    if (round++ === 0) {
      return streamed(
        sse(
          {
            candidates: [
              {
                content: {
                  role: "model",
                  parts: [
                    {
                      functionCall: {
                        name: "lookup",
                        args: { q: "one" },
                        id: "call-1",
                      },
                      thoughtSignature: "signature-one",
                    },
                  ],
                },
                finishReason: "STOP",
              },
            ],
          },
          "[DONE]",
        ),
      );
    }
    const toolResponse = request
      .json()
      .contents.flatMap((content: any) => content.parts)
      .find((part: any) => part.functionResponse);
    assert.deepEqual(toolResponse.functionResponse, {
      id: "call-1",
      name: "lookup",
      response: { name: "lookup", content: "result" },
    });
    return streamed(
      sse(
        {
          candidates: [
            {
              content: { role: "model", parts: [{ text: "done" }] },
              finishReason: "STOP",
            },
          ],
        },
        "[DONE]",
      ),
    );
  });
  const first = await h.provider.call!({
    kind: "responses",
    model: "fixture-model",
    body: { input: "look up one", stream: true },
    headers: new Headers(),
    signal: new AbortController().signal,
    account: h.account,
  });
  const final = (await eventsIn(first)).at(-1);
  const output = final.response.output as unknown[];
  await h.provider.call!({
    kind: "responses",
    model: "fixture-model",
    body: {
      input: [
        { role: "user", content: "look up one" },
        ...output,
        { type: "function_call_output", call_id: "call-1", output: "result" },
        { role: "user", content: "continue" },
      ],
      stream: true,
    },
    headers: new Headers(),
    signal: new AbortController().signal,
    account: h.account,
  });
});

test("Gemini accepts a developer message at the end of the input", async () => {
  const h = setup((request) => {
    const body = request.json();
    assert.deepEqual(body.contents.at(-1), {
      role: "user",
      parts: [{ text: "developer at the end" }],
    });
    return streamed(
      sse(
        {
          candidates: [
            {
              content: { role: "model", parts: [{ text: "ok" }] },
              finishReason: "STOP",
            },
          ],
        },
        "[DONE]",
      ),
    );
  });
  await h.provider.call!({
    kind: "responses",
    model: "fixture-model",
    body: {
      input: [
        { role: "user", content: "hello" },
        { role: "developer", content: "developer at the end" },
      ],
      stream: true,
    },
    headers: new Headers(),
    signal: new AbortController().signal,
    account: h.account,
  });
});

test("Gemini collects a non-stream answer with vision, JSON schema and required tools", async () => {
  const h = setup((request) => {
    const body = request.json();
    assert.deepEqual(body.contents[0].parts[1].inlineData, {
      mimeType: "image/png",
      data: "AQI=",
    });
    assert.equal(body.generationConfig.responseMimeType, "application/json");
    assert.deepEqual(body.generationConfig.responseJsonSchema, {
      type: "object",
      properties: { ok: { type: "boolean" } },
      required: ["ok"],
      additionalProperties: false,
    });
    assert.equal(body.tools[0].functionDeclarations[0].name, "lookup");
    assert.equal(body.toolConfig.functionCallingConfig.mode, "ANY");
    return streamed(
      sse(
        {
          candidates: [
            {
              content: { role: "model", parts: [{ text: '{"ok":true}' }] },
              finishReason: "STOP",
            },
          ],
        },
        "[DONE]",
      ),
    );
  });
  const response = await h.provider.call!({
    kind: "responses",
    model: "fixture-model",
    body: {
      input: [
        {
          role: "user",
          content: [
            { type: "input_text", text: "look" },
            { type: "input_image", image_url: "data:image/png;base64,AQI=" },
          ],
        },
      ],
      text: {
        format: {
          type: "json_schema",
          name: "answer",
          schema: {
            type: "object",
            properties: { ok: { type: "boolean" } },
            required: ["ok"],
            additionalProperties: false,
          },
        },
      },
      tools: [
        {
          type: "function",
          name: "lookup",
          parameters: {
            type: "object",
            properties: { q: { type: "string" } },
            required: ["q"],
            additionalProperties: false,
          },
        },
      ],
      tool_choice: "required",
      stream: false,
    },
    headers: new Headers(),
    signal: new AbortController().signal,
    account: h.account,
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, "completed");
});

test("Gemini returns a thoughtSignature only on the first parallel tool call", async () => {
  const h = setup((request) => {
    const body = request.json();
    const calls = body.contents
      .flatMap((content: any) => content.parts)
      .filter((part: any) => part.functionCall);
    assert.equal(calls[0].thoughtSignature, "signature-one");
    assert.equal(calls[1].thoughtSignature, undefined);
    return streamed(
      sse(
        {
          candidates: [
            {
              content: { role: "model", parts: [{ text: "done" }] },
              finishReason: "STOP",
            },
          ],
        },
        "[DONE]",
      ),
    );
  });
  await h.provider.call!({
    kind: "responses",
    model: "fixture-model",
    body: {
      input: [
        { role: "user", content: "call both" },
        { type: "function_call", call_id: "one", name: "one", arguments: "{}" },
        { type: "function_call", call_id: "two", name: "two", arguments: "{}" },
        {
          type: "reasoning",
          summary: [],
          encrypted_content: encodeState({
            toolCalls: {
              one: { google: { thoughtSignature: "signature-one" } },
            },
          }),
        },
        { type: "function_call_output", call_id: "one", output: "first" },
        { type: "function_call_output", call_id: "two", output: "second" },
      ],
      stream: true,
    },
    headers: new Headers(),
    signal: new AbortController().signal,
    account: h.account,
  });
});

test("Gemini normalizes 1024-dimensional embeddings", async () => {
  const h = setup((request) => {
    assert.equal(
      request.url,
      "https://generativelanguage.googleapis.com/v1beta/models/text-embedding:embedContent",
    );
    assert.equal(request.json().outputDimensionality, 1024);
    return Response.json({ embedding: { values: Array(1024).fill(1) } });
  });
  const response = await h.provider.call!({
    kind: "embeddings",
    model: "text-embedding",
    body: { input: "hello" },
    headers: new Headers(),
    signal: new AbortController().signal,
    account: h.account,
  });
  const values = (await response.json()).data[0].embedding as number[];
  assert.equal(values.length, 1024);
  assert.ok(Math.abs(Math.hypot(...values) - 1) < 1e-12);
});

test("Gemini image generation sends reference images through generateContent", async () => {
  const h = setup((request) => {
    assert.equal(
      request.url,
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-image:generateContent",
    );
    assert.equal(request.json().generationConfig.imageConfig.imageSize, "2K");
    const part = request.json().contents[0].parts[1];
    assert.deepEqual(part.inlineData, {
      mimeType: "image/png",
      data: "AQI=",
    });
    return Response.json({
      candidates: [
        {
          content: {
            role: "model",
            parts: [
              {
                inlineData: {
                  mimeType: "image/png",
                  data: "iVBORw0KGgo=",
                },
              },
            ],
          },
          finishReason: "STOP",
        },
      ],
    });
  });
  const response = await h.provider.call!({
    kind: "image",
    model: "gemini-image",
    body: {
      prompt: "edit this",
      imageSize: "2K",
      references: [{ mimeType: "image/png", base64: "AQI=" }],
    },
    headers: new Headers(),
    signal: new AbortController().signal,
    account: h.account,
  });
  assert.deepEqual(await response.json(), {
    images: [{ mimeType: "image/png", base64: "iVBORw0KGgo=" }],
  });
});

test("Gemini lists all pages and maps names, methods and context windows", async () => {
  const h = setup((request) => {
    if (request.url === "https://models.dev/api.json")
      return Response.json({
        google: {
          models: Object.fromEntries(
            [
              ["gemini-draws", ["text", "image"]],
              ["gemini-speaks", ["audio"]],
            ].map(([id, output]) => [id, { id, modalities: { input: ["text"], output } }]),
          ),
        },
      });
    if (request.url === "https://generativelanguage.googleapis.com/v1beta/models")
      return Response.json({
        models: [
          ...["gemini-draws", "gemini-speaks"].map((id) => ({
            name: `models/${id}`,
            supportedGenerationMethods: ["generateContent"],
          })),
          {
            name: "models/makes-films",
            supportedGenerationMethods: ["predictLongRunning"],
          },
          {
            name: "models/gemini-a",
            supportedGenerationMethods: ["generateContent"],
            inputTokenLimit: 4096,
          },
        ],
        nextPageToken: "next",
      });
    assert.equal(
      request.url,
      "https://generativelanguage.googleapis.com/v1beta/models?pageToken=next",
    );
    return Response.json({
      models: [
        {
          name: "models/text-embedding",
          supportedGenerationMethods: ["embedContent"],
          inputTokenLimit: 2048,
        },
      ],
    });
  });
  const models = await h.provider.listModels!(h.account, { asked: true });
  assert.deepEqual(
    models.map((model) => [model.id, model.kinds, model.capabilities.contextWindow]),
    [
      ["gemini-draws", ["responses", "chat", "image"], undefined],
      ["gemini-a", ["responses", "chat"], 4096],
      ["text-embedding", ["embeddings"], 2048],
    ],
  );
});

test("Gemini validates a key with the recorded 400 API_KEY_INVALID response", async () => {
  const h = harness({
    secrets: { apiKey: "invalid-key-for-check" },
    keyOrigin: "https://generativelanguage.googleapis.com",
    answer: (request) => {
      assert.equal(request.url, "https://generativelanguage.googleapis.com/v1beta/models");
      assert.equal(request.headers.get("x-goog-api-key"), "invalid-key-for-check");
      return new Response(badKeyBody, {
        status: badKeyStatus,
        headers: { "content-type": "application/json" },
      });
    },
  });
  const provider = createGeminiProvider(h.api);
  await assert.rejects(
    provider.validateSettings!({ settings: {}, fetch: h.api.fetch }, h.account),
    (error: any) => error.code === "key_rejected",
  );
});

test("malformed vendor model list is refused", async () => {
  const h = setup((request) =>
    request.url === "https://models.dev/api.json"
      ? Response.json({})
      : request.url.startsWith("https://openrouter.ai/")
        ? Response.json({ data: [] })
        : Response.json({ unexpected: [] }),
  );
  await assert.rejects(h.provider.listModels!(h.account, { asked: true }), /invalid_model_list/);
});
