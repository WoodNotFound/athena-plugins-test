import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { PluginSettingsError } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import type { RequestKind } from "@phi-ai/athena-plugin-sdk/model-provider";
import {
  harness,
  KEY,
  sse,
  streamed,
  eventsIn,
  type VendorRequest,
} from "../../../test-support/harness";
import { createVercelProvider } from "./provider";

const origin = "https://ai-gateway.vercel.sh";
const fixture = (name: string) =>
  readFileSync(new URL("./__fixtures__/" + name, import.meta.url), "utf8");
const badBody = fixture("bad-key.body");
const badStatus = Number.parseInt(fixture("bad-key.status"), 10);
const badMessage = JSON.parse(badBody).error.message;
const modelList = JSON.parse(fixture("models.body"));
const schema = {
  type: "object",
  properties: { answer: { type: "string" } },
  required: ["answer"],
  additionalProperties: false,
};
const tools = [{ type: "function", name: "lookup", parameters: schema }];
const png = "iVBORw0KGgo=";
const model = "fixture-provider/fixture-model";

function setup(answer: (request: VendorRequest) => Response | Promise<Response>) {
  const h = harness({ secrets: { apiKey: KEY }, keyOrigin: origin, answer });
  const provider = createVercelProvider(h.api);
  const call = (body: Record<string, unknown>, kind: RequestKind = "responses") =>
    provider.call!({
      kind,
      model,
      body,
      account: h.account,
      headers: new Headers({
        authorization: "Bearer caller-key",
        "x-vercel-oidc-token": "caller-oidc",
      }),
      signal: new AbortController().signal,
    });
  const check = () => provider.validateSettings!({ settings: {}, fetch: h.api.fetch }, h.account);
  return { ...h, provider, call, check };
}

function authenticated(request: VendorRequest, path: string, method = "POST") {
  assert.equal(request.url, origin + path);
  assert.equal(request.method, method);
  assert.equal(request.headers.get("authorization"), "Bearer " + KEY);
  assert.equal(request.headers.get("x-vercel-oidc-token"), null);
  assert.ok(!request.body.includes(KEY));
}

function denied() {
  return new Response(badBody, {
    status: badStatus,
    headers: { "content-type": "application/json" },
  });
}

function finish(
  unified: "stop" | "tool-calls" | "other" = "stop",
  raw = "stop",
): LanguageModelV4StreamPart {
  return {
    type: "finish",
    finishReason: { unified, raw },
    usage: {
      inputTokens: {
        total: 4,
        noCache: 4,
        cacheRead: undefined,
        cacheWrite: undefined,
      },
      outputTokens: { total: 3, text: 3, reasoning: undefined },
    },
  };
}

function answer(last = finish()) {
  return streamed(
    sse(
      { type: "text-start", id: "t" },
      { type: "text-delta", id: "t", delta: "hello" },
      { type: "text-end", id: "t" },
      last,
    ),
  );
}

function language(request: VendorRequest) {
  authenticated(request, "/v4/ai/language-model");
  assert.equal(request.headers.get("ai-language-model-id"), model);
  assert.equal(request.headers.get("ai-language-model-specification-version"), "4");
  assert.equal(request.headers.get("ai-language-model-streaming"), "true");
}

test("a public model list succeeds while the recorded bad key fails on credits", async () => {
  const h = setup((request) => {
    if (request.url === "https://models.dev/api.json") {
      assert.equal(request.headers.get("authorization"), null);
      return Response.json({});
    }
    if (request.url === "https://openrouter.ai/api/v1/models?output_modalities=all") {
      assert.equal(request.headers.get("authorization"), null);
      return Response.json({ data: [] });
    }
    if (request.url === origin + "/v1/models") {
      authenticated(request, "/v1/models", "GET");
      return Response.json(modelList);
    }
    authenticated(request, "/v1/credits", "GET");
    return denied();
  });
  const models = await h.provider.listModels!(h.account, { asked: true });
  const [chat, embedding, image, tagged] = modelList.data;
  assert.deepEqual(
    models.map((entry) => entry.id),
    [chat.id, embedding.id, image.id, tagged.id],
  );
  assert.deepEqual(
    models.map((entry) => entry.kinds),
    [["responses", "chat"], ["embeddings"], ["image"], ["responses", "chat", "image"]],
  );
  assert.equal(models[0]?.capabilities.contextWindow, chat.context_window);
  assert.equal(models[0]?.capabilities.vision, true);
  assert.equal(models[0]?.capabilities.tools, true);
  assert.equal(models[1]?.capabilities.embeddingDimensions, undefined);
  assert.deepEqual(models[2]?.capabilities.imageApis, ["native"]);
  assert.deepEqual(models[3]?.capabilities.imageApis, ["native"]);
  await assert.rejects(
    h.check(),
    (error: unknown) =>
      error instanceof PluginSettingsError &&
      error.code === "key_rejected" &&
      error.detail === badMessage,
  );
  assert.equal(h.requests.filter((request) => request.url === origin + "/v1/credits").length, 1);
});

test("credits accepts a successful request and rejects an unrelated 400", async () => {
  let status = 200;
  const h = setup((request) => {
    authenticated(request, "/v1/credits", "GET");
    return status === 200
      ? Response.json({})
      : Response.json({ error: { message: "unrelated error" } }, { status });
  });
  await h.check();
  status = 400;
  await assert.rejects(
    h.check(),
    (error: unknown) =>
      error instanceof PluginSettingsError &&
      error.code === "vendor_refused" &&
      error.detail === "unrelated error",
  );
  assert.equal(h.requests.length, 2);
});

test("streamed and collected text and the Chat entry point use the gateway SDK", async () => {
  const h = setup((request) => {
    language(request);
    assert.equal(request.json().prompt[0].content[0].text, "hi");
    return answer();
  });
  const events = await eventsIn(await h.call({ input: "hi", stream: true }));
  assert.equal(events.at(-1).type, "response.completed");
  assert.ok(
    events.some((event) => event.type === "response.output_text.delta" && event.delta === "hello"),
  );
  const response = await h.call({ input: "hi", stream: false });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).output[0].content[0].text, "hello");
  const chat = await h.call({ messages: [{ role: "user", content: "hi" }] }, "chat");
  assert.equal(chat.status, 200);
  assert.equal((await chat.json()).choices[0].message.content, "hello");
  assert.equal(h.requests.length, 3);
});

test("vision, schema, required tools and the reasoning signature survive two rounds", async () => {
  const signed = { anthropic: { signature: "fixture-signature" } };
  let round = 0;
  const h = setup((request) => {
    language(request);
    const body = request.json();
    if (++round === 1) {
      assert.deepEqual(body.toolChoice, { type: "required" });
      assert.equal(body.tools[0].name, "lookup");
      assert.deepEqual(body.responseFormat.schema, schema);
      assert.equal(body.responseFormat.type, "json");
      assert.equal(body.prompt[0].content[1].type, "file");
      assert.equal(body.prompt[0].content[1].mediaType, "image/png");
      assert.deepEqual(body.prompt[0].content[1].data, {
        type: "data",
        data: png,
      });
      return streamed(
        sse(
          { type: "reasoning-start", id: "r" },
          { type: "reasoning-delta", id: "r", delta: "think" },
          { type: "reasoning-end", id: "r", providerMetadata: signed },
          { type: "tool-input-start", id: "call_1", toolName: "lookup" },
          { type: "tool-input-delta", id: "call_1", delta: '{"answer":"x"}' },
          { type: "tool-input-end", id: "call_1" },
          {
            type: "tool-call",
            toolCallId: "call_1",
            toolName: "lookup",
            input: '{"answer":"x"}',
          },
          finish("tool-calls", "tool_use"),
        ),
      );
    }
    const assistant = body.prompt.find((message: { role: string }) => message.role === "assistant");
    assert.deepEqual(assistant.content[0], {
      type: "reasoning",
      text: "think",
      providerOptions: signed,
    });
    assert.deepEqual(assistant.content[1], {
      type: "tool-call",
      toolCallId: "call_1",
      toolName: "lookup",
      input: { answer: "x" },
    });
    const result = body.prompt.find((message: { role: string }) => message.role === "tool");
    assert.equal(result.content[0].toolCallId, "call_1");
    assert.deepEqual(result.content[0].output, {
      type: "text",
      value: "found",
    });
    return answer();
  });
  const input = [
    {
      role: "user",
      content: [
        { type: "input_text", text: "hi" },
        { type: "input_image", image_url: "data:image/png;base64," + png },
      ],
    },
  ];
  const first = await h.call({
    input,
    tools,
    tool_choice: "required",
    text: { format: { type: "json_schema", name: "result", schema } },
  });
  assert.equal(first.status, 200);
  const output = (await first.json()).output;
  assert.equal(
    output.find((item: { type: string }) => item.type === "function_call").call_id,
    "call_1",
  );
  assert.ok(output.find((item: { type: string }) => item.type === "reasoning").encrypted_content);
  const second = await h.call({
    input: [
      ...input,
      ...output,
      { type: "function_call_output", call_id: "call_1", output: "found" },
    ],
    tools,
  });
  assert.equal(second.status, 200);
  assert.equal((await second.json()).output[0].content[0].text, "hello");
  assert.equal(round, 2);
});

test("the gateway passes on upstream finish words", async () => {
  for (const [raw, reason] of [
    ["max_tokens", "max_output_tokens"],
    ["safety", "content_filter"],
  ]) {
    const h = setup((request) => {
      language(request);
      return answer(finish("other", raw));
    });
    const events = await eventsIn(await h.call({ input: "hi", stream: true }));
    assert.equal(events.at(-1).type, "response.incomplete");
    assert.equal(events.at(-1).response.incomplete_details.reason, reason);
  }
});

test("the gateway SDK error preserves vendor status and words without the key", async () => {
  let echo = false;
  const h = setup((request) => {
    language(request);
    return echo
      ? Response.json(
          {
            error: { message: "Rejected " + KEY, type: "authentication_error" },
          },
          { status: badStatus },
        )
      : denied();
  });
  const response = await h.call({ input: "hi" });
  assert.equal(response.status, badStatus);
  assert.deepEqual(await response.json(), JSON.parse(badBody));
  echo = true;
  const echoed = await h.call({ input: "hi" });
  assert.equal(echoed.status, badStatus);
  const body = await echoed.text();
  assert.match(body, /Rejected/);
  assert.ok(!body.includes(KEY));
  assert.equal(h.requests.length, 2);
  assert.ok(!JSON.stringify(h.logs).includes(KEY));
});

test("embeddings ask the gateway for 1024 dimensions", async () => {
  const vector = Array.from({ length: 1024 }, (_, index) => index / 1024);
  const h = setup((request) => {
    authenticated(request, "/v4/ai/embedding-model");
    assert.equal(request.headers.get("ai-model-id"), model);
    assert.equal(request.headers.get("ai-embedding-model-specification-version"), "4");
    assert.deepEqual(request.json().values, ["hi"]);
    assert.equal(request.json().dimensions, 1024);
    return Response.json({ embeddings: [vector], usage: { tokens: 1 } });
  });
  const response = await h.call({ input: "hi" }, "embeddings");
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data, [
    { object: "embedding", index: 0, embedding: vector },
  ]);
  assert.equal(h.requests.length, 1);
});

test("image generation and references reach the gateway SDK", async () => {
  const h = setup((request) => {
    authenticated(request, "/v4/ai/image-model");
    assert.equal(request.headers.get("ai-model-id"), model);
    assert.equal(request.headers.get("ai-image-model-specification-version"), "4");
    const body = request.json();
    assert.equal(body.prompt, "draw");
    assert.equal(body.n, 1);
    assert.equal(body.aspectRatio, "1:1");
    assert.deepEqual(body.files, [{ type: "file", mediaType: "image/png", data: png }]);
    return Response.json({ images: [png] });
  });
  const response = await h.call(
    {
      prompt: "draw",
      aspectRatio: "1:1",
      references: [{ mimeType: "image/png", base64: png }],
    },
    "image",
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    images: [{ mimeType: "image/png", base64: png }],
  });
  assert.equal(h.requests.length, 1);
});

/** What the plugin lists when the vendor answers `body`. */
function listed(body: unknown) {
  const h = setup((request) =>
    request.url === "https://models.dev/api.json"
      ? Response.json({})
      : request.url.startsWith("https://openrouter.ai/")
        ? Response.json({ data: [] })
        : Response.json(body),
  );
  return h.provider.listModels!(h.account, { asked: true });
}

test("malformed vendor model list is refused", async () => {
  for (const body of [{ unexpected: [] }, {}, { data: {} }, null])
    await assert.rejects(listed(body), /invalid_model_list/, JSON.stringify(body));
});

test("an empty vendor model list is empty", async () => {
  assert.deepEqual(await listed({ data: [] }), []);
});
