import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PluginSettingsError } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import {
  harness,
  KEY,
  sse,
  streamed,
  eventsIn,
  type VendorRequest,
} from "../../../test-support/harness";
import { createHuggingFaceProvider } from "./provider";

const base = "https://router.huggingface.co/v1";
const fixture = (name: string) =>
  readFileSync(new URL("./__fixtures__/" + name, import.meta.url), "utf8");
const badBody = fixture("bad-key.body");
const badStatus = Number.parseInt(fixture("bad-key.status"), 10);
const badMessage = JSON.parse(badBody).error;
const schema = {
  type: "object",
  properties: { answer: { type: "string" } },
  required: ["answer"],
  additionalProperties: false,
};
const tools = [{ type: "function", name: "lookup", parameters: schema }];
const picture = "data:image/png;base64,iVBORw0KGgo=";

function setup(answer: (request: VendorRequest) => Response | Promise<Response>) {
  const h = harness({
    secrets: { apiKey: KEY },
    keyOrigin: new URL(base).origin,
    answer,
  });
  const provider = createHuggingFaceProvider(h.api);
  const call = (
    body: Record<string, unknown>,
    kind: "responses" | "chat" = "responses",
    model = "fixture-model",
  ) =>
    provider.call!({
      kind,
      model,
      body,
      account: h.account,
      headers: new Headers({ authorization: "Bearer caller-key" }),
      signal: new AbortController().signal,
    });
  const check = () => provider.validateSettings!({ settings: {}, fetch: h.api.fetch }, h.account);
  return { ...h, provider, call, check };
}

function authenticated(request: VendorRequest, path: string, method = "POST") {
  assert.equal(request.url, base + path);
  assert.equal(request.method, method);
  assert.equal(request.headers.get("authorization"), "Bearer " + KEY);
}
function denied() {
  return new Response(badBody, {
    status: badStatus,
    headers: { "content-type": "application/json" },
  });
}

test("the key probe rejects the recorded vendor error with its detail", async () => {
  const h = setup((request) => {
    authenticated(request, "/chat/completions");
    assert.deepEqual(request.json(), {});
    return denied();
  });
  await assert.rejects(
    h.check(),
    (error: unknown) =>
      error instanceof PluginSettingsError &&
      error.code === "key_rejected" &&
      error.detail === badMessage,
  );
  assert.equal(h.requests.length, 1);
});

test("an empty request refused for what it lacks shows that the key is good", async () => {
  let status = 400;
  const h = setup((request) => {
    authenticated(request, "/chat/completions");
    assert.deepEqual(request.json(), {});
    return Response.json({ error: "model is required" }, { status });
  });
  await h.check();
  status = 422;
  await h.check();
  for (const [other, code] of [
    [403, "key_rejected"],
    [404, "vendor_refused"],
    [503, "vendor_unavailable"],
  ] as const) {
    status = other;
    await assert.rejects(h.check(), { code });
  }
});

test("the vendor's HTTP error reaches the caller", async () => {
  const h = setup((request) => {
    authenticated(request, "/chat/completions");
    return denied();
  });
  const response = await h.call({ input: "hello" });
  assert.equal(response.status, badStatus);
  assert.deepEqual(await response.json(), JSON.parse(badBody));
  assert.equal(h.requests.length, 1);
  assert.ok(!JSON.stringify(h.logs).includes(KEY));
});

function answer(tool = false, finish = tool ? "tool_calls" : "stop") {
  const delta = tool
    ? {
        role: "assistant",
        tool_calls: [
          {
            index: 0,
            id: "call_1",
            type: "function",
            function: { name: "lookup", arguments: '{"answer":"x"}' },
          },
        ],
      }
    : { role: "assistant", content: "hello" };
  return streamed(
    sse(
      {
        id: "c",
        object: "chat.completion.chunk",
        created: 1,
        model: "fixture-model",
        choices: [{ index: 0, delta, finish_reason: null }],
      },
      { id: "c", choices: [{ index: 0, delta: {}, finish_reason: finish }] },
      "[DONE]",
    ),
  );
}

test("streamed and collected responses preserve text", async () => {
  const h = setup((request) => {
    authenticated(request, "/chat/completions");
    assert.equal(request.json().stream, true);
    return answer();
  });
  const events = await eventsIn(await h.call({ input: "hi", stream: true }));
  assert.equal(events.at(-1).type, "response.completed");
  assert.ok(
    events.some((event) => event.type === "response.output_text.delta" && event.delta === "hello"),
  );
  const response = await h.call({ input: "hi", stream: false });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.output[0].content[0].text, "hello");
});

test("required tools, JSON schema and the following tool result reach the SDK endpoint", async () => {
  let round = 0;
  const h = setup((request) => {
    authenticated(request, "/chat/completions");
    const body = request.json();
    if (++round === 1) {
      assert.equal(body.tool_choice, "required");
      assert.equal(body.tools[0].function.name, "lookup");
      assert.equal(body.response_format.type, "json_schema");
      assert.deepEqual(body.response_format.json_schema.schema, schema);
      assert.equal(body.messages[0].content[1].image_url.url, picture);
      return answer(true);
    }
    const assistant = body.messages.find((m: { role: string }) => m.role === "assistant");
    const result = body.messages.find((m: { role: string }) => m.role === "tool");
    assert.equal(assistant.tool_calls[0].id, "call_1");
    assert.equal(result.tool_call_id, "call_1");
    assert.equal(result.content, "found");
    return answer();
  });
  const input = [
    {
      role: "user",
      content: [
        { type: "input_text", text: "hi" },
        { type: "input_image", image_url: picture },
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

test("token and filter finishes remain incomplete", async () => {
  for (const [finish, reason] of [
    ["length", "max_output_tokens"],
    ["content_filter", "content_filter"],
  ]) {
    const h = setup(() => answer(false, finish));
    const events = await eventsIn(await h.call({ input: "hi", stream: true }));
    assert.equal(events.at(-1).type, "response.incomplete");
    assert.equal(events.at(-1).response.incomplete_details.reason, reason);
  }
});

test("the vendor list is parsed with public catalogue descriptions", async () => {
  const body = JSON.parse(fixture("models.body"));
  const h = setup((request) => {
    if (request.url === "https://models.dev/api.json") {
      assert.equal(request.headers.get("authorization"), null);
      return Response.json({});
    }
    if (request.url === "https://openrouter.ai/api/v1/models?output_modalities=all")
      return Response.json({ data: [] });
    authenticated(request, "/models", "GET");
    return Response.json(body);
  });
  const models = await h.provider.listModels!(h.account, { asked: true });
  assert.deepEqual(
    models.map((model) => model.id),
    body.data.map((entry: { id: string }) => entry.id),
  );
  assert.deepEqual(models[0]?.kinds, ["responses", "chat"]);
  assert.equal(models[0]?.capabilities.vision, true);
});

test("a public list succeeds even when the token is rejected", async () => {
  const h = setup((request) => {
    if (request.url === base + "/models") return Response.json(JSON.parse(fixture("models.body")));
    if (request.url === "https://models.dev/api.json") return Response.json({});
    if (request.url === "https://openrouter.ai/api/v1/models?output_modalities=all")
      return Response.json({ data: [] });
    authenticated(request, "/chat/completions");
    assert.deepEqual(request.json(), {});
    return denied();
  });
  assert.equal((await h.provider.listModels!(h.account)).length, 2);
  await assert.rejects(
    h.check(),
    (error: unknown) => error instanceof PluginSettingsError && error.code === "key_rejected",
  );
});

test("the Chat entry point returns text from the same SDK", async () => {
  const h = setup((request) => {
    authenticated(request, "/chat/completions");
    return answer();
  });
  const response = await h.call(
    { messages: [{ role: "user", content: "hi" }], stream: false },
    "chat",
  );
  assert.equal(response.status, 200);
  assert.equal((await response.json()).choices[0].message.content, "hello");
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
