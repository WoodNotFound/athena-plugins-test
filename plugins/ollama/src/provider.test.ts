import assert from "node:assert/strict";
import { test } from "node:test";
import {
  harness,
  eventsIn,
  KEY,
  sse,
  streamed,
  type VendorRequest,
} from "../../../test-support/harness";
import { createOllamaProvider } from "./provider";

const base = "http://127.0.0.1:11434";
const probe = "/api/tags";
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
  return { ...h, provider: createOllamaProvider(h.api) };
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

test("Ollama serves stream and whole Responses via the SDK, with one Bearer header and canonical /v1", async () => {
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

test("Ollama supports Chat calls with no key or placeholder header", async () => {
  const h = setup(() => reply(), "");
  const response = await call(h, { messages: [{ role: "user", content: "hi" }] }, "chat");
  assert.equal(response.status, 200);
  assert.equal((await response.json()).choices[0].message.content, "hello");
  assert.equal(h.requests[0]?.headers.has("authorization"), false);
});

test("Ollama keeps both rounds of a tool conversation and required tool choice", async () => {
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

test("Ollama sends an image and a JSON schema", async () => {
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

test("Ollama maps the SDK stop and cut finish words", async () => {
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

test("Ollama returns 1024-number embeddings via the SDK", async () => {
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

test("Ollama validates the saved address and optional Bearer key on the list endpoint", async () => {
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

test("Ollama refuses a bad key and other unrelated failures", async () => {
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

test("Ollama reports an unreachable stopped service", async () => {
  const h = setup(() => {
    throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
  }, "");
  await assert.rejects(validate(h), {
    code: "address_unreachable",
  });
});

test("Ollama reads tags and at most four show requests at once, keeping other models when one fails", async () => {
  const names = [
    "fixture-chat",
    "fixture-embed",
    "fixture-text",
    "fixture-broken",
    "fixture-idle",
    "fixture-other",
  ];
  let active = 0;
  let peak = 0;
  const h = setup(
    async (request) => {
      if (request.url === base + "/api/tags")
        return Response.json({ models: names.map((name) => ({ name })) });
      if (request.url === base + "/api/ps")
        return Response.json({
          models: [{ name: names[0], context_length: 4096 }],
        });
      assert.equal(request.url, base + "/api/show");
      assert.equal(request.method, "POST");
      const name = request.json().model;
      assert.ok(names.includes(name));
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active--;
      if (name === names[3]) return Response.json({ error: "not found" }, { status: 404 });
      return Response.json({
        capabilities:
          name === names[1]
            ? ["embedding"]
            : name === names[0]
              ? ["completion", "vision", "tools"]
              : ["completion"],
        model_info: { "fixture.context_length": 128000 },
      });
    },
    KEY,
    base + "/v1/",
  );
  const models = await h.provider.listModels!(h.account, { asked: true });
  assert.deepEqual(
    models.map((m) => m.id),
    names,
  );
  assert.ok(peak > 1 && peak <= 4, String(peak));
  assert.deepEqual(models[0]?.kinds, ["responses", "chat"]);
  assert.equal(models[0]?.capabilities.tools, true);
  assert.equal(models[0]?.capabilities.vision, true);
  assert.equal(models[0]?.capabilities.contextWindow, 4096);
  assert.deepEqual(models[1]?.kinds, ["embeddings"]);
  assert.equal(models[1]?.capabilities.embeddingDimensions, undefined);
  assert.equal(models[2]?.capabilities.vision, false);
  assert.equal(models[2]?.capabilities.tools, false);
  assert.equal(models[3]?.capabilities.vision, undefined);
  assert.equal(models[4]?.capabilities.contextWindow, undefined);
  assert.equal(h.requests.length, 8);
  const shows = h.requests.filter((request) => request.url === base + "/api/show");
  assert.deepEqual(shows.map((request) => request.json().model).sort(), [...names].sort());
  assert.ok(shows.every((request) => request.method === "POST"));
  for (const request of h.requests)
    assert.equal(request.headers.get("authorization"), "Bearer " + KEY);
});

test("Ollama validates candidate settings without sending the old key", async () => {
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

test("Ollama preserves the vendor's HTTP failure without exposing the key", async () => {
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

test("Ollama is told how hard to think only for a model that thinks", async () => {
  for (const [name, capabilities, sent] of [
    ["fixture-thinks", ["completion", "thinking"], "high"],
    ["fixture-does-not", ["completion"], undefined],
    ["fixture-unknown", undefined, undefined],
  ] as const) {
    const h = setup((request) => {
      if (!request.url.endsWith("/api/show")) return reply();
      return capabilities
        ? Response.json({ capabilities })
        : Response.json({ error: "not found" }, { status: 404 });
    });
    const ask = () =>
      h.provider.call!({
        kind: "responses",
        model: name,
        body: { input: "hi", reasoning: { effort: "high" } },
        headers: new Headers(),
        signal: new AbortController().signal,
        account: h.account,
      });
    assert.equal((await ask()).status, 200);
    assert.equal((await ask()).status, 200);
    const chats = h.requests.filter(({ url }) => url.endsWith("/chat/completions"));
    assert.deepEqual(
      chats.map((request) => request.json().reasoning_effort),
      [sent, sent],
      name,
    );
    if (capabilities) assert.equal(h.requests.length, 3, "asked once");
  }
});
