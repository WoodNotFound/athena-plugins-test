import assert from "node:assert/strict";
import { unmetNeed } from "@phi-ai/athena-plugin-sdk/model-needs";
import { test } from "node:test";
import {
  harness,
  eventsIn,
  KEY,
  sse,
  streamed,
  type VendorRequest,
} from "../../../test-support/harness";
import { createXinferenceProvider } from "./provider";

const base = "http://127.0.0.1:9997";
const probe = "/v1/models";
const model = "fixture-model";
const tool = {
  type: "function",
  name: "lookup",
  parameters: { type: "object", properties: {} },
};
const schema = { type: "object", properties: { ok: { type: "boolean" } } };

function setup(
  answer: (request: VendorRequest) => Response | Promise<Response>,
  key: string | undefined = KEY,
  baseUrl = base,
) {
  const h = harness({
    settings: { baseUrl },
    secrets: key ? { apiKey: key } : {},
    keyOrigin: new URL(baseUrl).origin,
    answer,
  });
  return { ...h, provider: createXinferenceProvider(h.api) };
}

function chunk(delta: object, finish_reason: string | null = null) {
  return { id: "chat-id", choices: [{ index: 0, delta, finish_reason }] };
}

function reply(text = "hello", reason = "stop") {
  return streamed(sse(chunk({ role: "assistant", content: text }), chunk({}, reason), "[DONE]"));
}

function call(
  h: ReturnType<typeof setup>,
  body: unknown,
  kind: "responses" | "chat" | "embeddings" = "responses",
) {
  return h.provider.call!({
    kind,
    model,
    body,
    headers: new Headers(),
    signal: new AbortController().signal,
    account: h.account,
  });
}

function validate(h: ReturnType<typeof setup>) {
  return h.provider.validateSettings!({ settings: h.settings, fetch: h.api.fetch }, h.account);
}

test("Xinference serves stream and whole Responses via the SDK, with one Bearer header and canonical /v1", async () => {
  for (const address of [base, base + "/", base + "/v1", base + "/v1/"]) {
    const h = setup(() => reply(), KEY, address);
    const response = await call(h, { input: "hi", stream: true });
    assert.equal(response.status, 200);
    assert.equal((await eventsIn(response)).at(-1).type, "response.completed");
    const whole = await call(h, { input: "hi", stream: false });
    assert.equal(whole.status, 200);
    assert.equal((await whole.json()).output[0].content[0].text, "hello");
    assert.equal(h.requests.length, 2);
    for (const request of h.requests) {
      assert.equal(request.method, "POST");
      assert.equal(request.url, base + "/v1/chat/completions");
      assert.equal(request.headers.get("authorization"), "Bearer " + KEY);
      assert.equal(request.json().model, model);
    }
  }
});

test("Xinference supports Chat calls with no key or placeholder header", async () => {
  const h = setup(() => reply(), "");
  const response = await call(h, { messages: [{ role: "user", content: "hi" }] }, "chat");
  assert.equal(response.status, 200);
  assert.equal((await response.json()).choices[0].message.content, "hello");
  assert.equal(h.requests[0]?.headers.has("authorization"), false);
});

test("Xinference keeps both rounds of a tool conversation and required tool choice", async () => {
  let rounds = 0;
  const h = setup(() =>
    ++rounds === 1
      ? streamed(
          sse(
            chunk({
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "call_1",
                  type: "function",
                  function: { name: "lookup", arguments: "{}" },
                },
              ],
            }),
            chunk({}, "tool_calls"),
            "[DONE]",
          ),
        )
      : reply("done"),
  );
  const first = await call(h, {
    input: "find",
    tools: [tool],
    tool_choice: "required",
    stream: false,
  });
  assert.equal(first.status, 200);
  const items = (await first.json()).output;
  const found = items.find((item: { type: string }) => item.type === "function_call");
  assert.equal(found.name, "lookup");
  assert.equal(found.arguments, "{}");
  assert.equal(h.requests[0]?.json().tool_choice, "required");
  const second = await call(h, {
    input: [
      { role: "user", content: "find" },
      ...items,
      {
        type: "function_call_output",
        call_id: found.call_id,
        output: "result",
      },
    ],
    tools: [tool],
    stream: false,
  });
  assert.equal(second.status, 200);
  assert.equal((await second.json()).output[0].content[0].text, "done");
  const messages = h.requests[1]?.json().messages;
  assert.equal(messages[1].tool_calls[0].id, found.call_id);
  assert.equal(messages[2].tool_call_id, found.call_id);
  assert.equal(messages[2].content, "result");
});

test("Xinference sends an image and a JSON schema", async () => {
  const h = setup(() => reply('{"ok":true}'));
  const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB";
  const response = await call(h, {
    input: [
      {
        role: "user",
        content: [
          { type: "input_text", text: "look" },
          { type: "input_image", image_url: image },
        ],
      },
    ],
    text: { format: { type: "json_schema", name: "verdict", schema } },
    stream: false,
  });
  assert.equal(response.status, 200);
  const request = h.requests[0]?.json();
  assert.equal(request.messages[0].content[1].image_url.url, image);
  assert.equal(request.response_format.type, "json_schema");
  assert.deepEqual(request.response_format.json_schema.schema, schema);
});

test("Xinference maps the SDK stop and cut finish words", async () => {
  for (const [word, type] of [
    ["stop", "response.completed"],
    ["length", "response.incomplete"],
    ["content_filter", "response.incomplete"],
  ]) {
    const h = setup(() => reply("partial", word));
    const response = await call(h, { input: "hi", stream: true });
    const final = (await eventsIn(response)).at(-1);
    assert.equal(final.type, type);
    if (word !== "stop")
      assert.equal(
        final.response.incomplete_details.reason,
        word === "length" ? "max_output_tokens" : "content_filter",
      );
  }
});

test("Xinference returns 1024-number embeddings via the SDK", async () => {
  const vector = Array.from({ length: 1024 }, (_, i) => i / 1024);
  const h = setup(() =>
    Response.json({
      object: "list",
      data: [{ object: "embedding", index: 0, embedding: vector }],
      model,
      usage: { prompt_tokens: 2, total_tokens: 2 },
    }),
  );
  const response = await call(h, { input: "embed" }, "embeddings");
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data[0].embedding, vector);
  assert.equal(h.requests[0]?.url, base + "/v1/embeddings");
  assert.equal(h.requests[0]?.headers.get("authorization"), "Bearer " + KEY);
  assert.equal(h.requests[0]?.json().dimensions, 1024);
  assert.deepEqual(h.requests[0]?.json().input, ["embed"]);
});

test("Xinference validates the saved address and optional Bearer key on the list endpoint", async () => {
  for (const address of [base, base + "/", base + "/v1", base + "/v1/"]) {
    for (const key of [KEY, ""]) {
      const h = setup(() => Response.json({}), key, address);
      await validate(h);
      assert.equal(h.requests.length, 1);
      assert.equal(h.requests[0]?.url, base + probe);
      assert.equal(h.requests[0]?.method, "GET");
      assert.equal(h.requests[0]?.headers.get("authorization"), key ? "Bearer " + key : null);
    }
  }
});

test("Xinference refuses a bad key and other unrelated failures", async () => {
  for (const [status, code] of [
    [401, "key_rejected"],
    [403, "key_rejected"],
    [400, "vendor_refused"],
    [503, "vendor_unavailable"],
  ] as const) {
    const h = setup(
      () => Response.json({ error: { message: "refused by fixture" } }, { status }),
      "invalid-key-for-check",
    );
    await assert.rejects(validate(h), { code, detail: "refused by fixture" });
    assert.equal(h.requests[0]?.url, base + probe);
    assert.equal(h.requests[0]?.headers.get("authorization"), "Bearer invalid-key-for-check");
  }
});

test("Xinference reports an unreachable stopped service", async () => {
  const h = setup(() => {
    throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
  }, "");
  await assert.rejects(validate(h), {
    code: "address_unreachable",
  });
});

test("Xinference derives kinds, vision, tools and embedding size from the server", async () => {
  const h = setup(
    () =>
      Response.json({
        data: [
          {
            id: "fixture-chat",
            model_type: "LLM",
            model_ability: ["chat", "vision", "tools"],
          },
          {
            id: "fixture-text",
            model_type: "LLM",
            model_ability: ["generate"],
          },
          { id: "fixture-embed", model_type: "embedding", dimensions: 1024 },
          { id: "fixture-small", model_type: "embedding", dimensions: 768 },
          { id: "fixture-unknown-size", model_type: "embedding" },
          { id: "fixture-rerank", model_type: "rerank" },
        ],
      }),
    "",
    base + "/v1/",
  );
  const models = await h.provider.listModels!(h.account, { asked: true });
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0]?.url, base + "/v1/models");
  assert.equal(h.requests[0]?.headers.has("authorization"), false);
  assert.deepEqual(
    models.map((m) => [m.id, m.kinds]),
    [
      ["fixture-chat", ["responses", "chat"]],
      ["fixture-text", []],
      ["fixture-embed", ["embeddings"]],
      ["fixture-small", ["embeddings"]],
      ["fixture-unknown-size", ["embeddings"]],
      ["fixture-rerank", []],
    ],
  );
  assert.equal(models[0]?.capabilities.vision, true);
  assert.equal(models[0]?.capabilities.tools, true);
  assert.equal(models[1]?.capabilities.tools, false);
  assert.equal(models[1]?.capabilities.vision, false);
  assert.equal(models[2]?.capabilities.embeddingDimensions, 1024);
  assert.equal(models[3]?.capabilities.embeddingDimensions, 768);
  assert.equal(models[4]?.capabilities.embeddingDimensions, undefined);
  assert.equal(unmetNeed(h.provider, models[2]!, ["embedding"]), undefined);
  assert.equal(unmetNeed(h.provider, models[3]!, ["embedding"]), "embedding_dimensions");
  assert.equal(unmetNeed(h.provider, models[4]!, ["embedding"]), "embedding_unverified");
});

test("Xinference gives a key-required error for a sign-in protected server with no key", async () => {
  const h = setup(() => Response.json({}, { status: 401 }), "");
  await assert.rejects(validate(h), {
    code: "key_rejected",
  });
  assert.equal(h.requests[0]?.headers.has("authorization"), false);
});

test("Xinference omits effort for models with no declared effort", async () => {
  const h = setup(() => reply());
  const response = await call(h, {
    input: "think",
    reasoning: { effort: "high" },
    stream: false,
  });
  assert.equal(response.status, 200);
  assert.equal("reasoning_effort" in h.requests[0]!.json(), false);
  assert.ok(
    h.logs.some((line) => line.details?.downgraded?.includes("unsupported:reasoning_effort")),
  );
});

test("Xinference validates candidate settings without sending the old key", async () => {
  const saved = setup(() => assert.fail("the saved fetch was used"));
  const candidate = setup(() => Response.json({}), "candidate-key", base + "/other/v1/");
  await saved.provider.validateSettings!(
    { settings: candidate.settings, fetch: candidate.api.fetch },
    saved.account,
  );
  assert.equal(saved.requests.length, 0);
  assert.equal(candidate.requests.length, 1);
  assert.equal(candidate.requests[0]?.url, base + "/other" + probe);
  assert.equal(candidate.requests[0]?.headers.get("authorization"), "Bearer candidate-key");
});

test("Xinference preserves the vendor's HTTP failure without exposing the key", async () => {
  const h = setup(() =>
    Response.json(
      {
        error: {
          message: "model refused this request: " + KEY,
          code: "model_error",
        },
      },
      { status: 422 },
    ),
  );
  const response = await call(h, { input: "hi", stream: false });
  assert.equal(response.status, 422);
  assert.deepEqual(await response.json(), {
    error: { message: "model refused this request: ***", code: "model_error" },
  });
  assert.equal(JSON.stringify(h.logs).includes(KEY), false);
  assert.equal(h.requests.length, 1);
});

test("Xinference explains sign-in requirements while keeping the vendor's 401 detail", async () => {
  const h = setup(
    () => Response.json({ error: { message: "Sign-in required" } }, { status: 401 }),
    "",
  );
  await assert.rejects(validate(h), {
    code: "key_rejected",
    detail: "Sign-in required",
  });
});
