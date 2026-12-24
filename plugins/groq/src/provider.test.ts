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
import { createGroqProvider } from "./provider";

const base = "https://api.groq.com/openai/v1";
const fixture = (name: string) =>
  readFileSync(new URL("./__fixtures__/" + name, import.meta.url), "utf8");
const badBody = fixture("bad-key.body");
const badStatus = Number.parseInt(fixture("bad-key.status"), 10);
const badMessage = JSON.parse(badBody).error.message;
const schema = {
  type: "object",
  properties: { answer: { type: "string" } },
  required: ["answer"],
  additionalProperties: false,
};
const tools = [{ type: "function", name: "lookup", parameters: schema }];

function setup(answer: (request: VendorRequest) => Response | Promise<Response>) {
  const h = harness({
    secrets: { apiKey: KEY },
    keyOrigin: new URL(base).origin,
    answer,
  });
  const provider = createGroqProvider(h.api);
  const call = (
    body: Record<string, unknown>,
    kind: "responses" | "chat" | "transcribe" = "responses",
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
    authenticated(request, "/models", "GET");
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

test("a successful probe accepts the key but an unrelated 400 does not", async () => {
  let status = 200;
  const h = setup((request) => {
    authenticated(request, "/models", "GET");
    return status === 200
      ? Response.json({ data: [] })
      : Response.json({ error: { message: "unrelated error" } }, { status });
  });
  await h.check();
  status = 400;
  await assert.rejects(
    h.check(),
    (error: unknown) => error instanceof PluginSettingsError && error.code === "vendor_refused",
  );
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

test("required tools and the following tool result reach the SDK endpoint", async () => {
  let round = 0;
  const h = setup((request) => {
    authenticated(request, "/chat/completions");
    const body = request.json();
    if (++round === 1) {
      assert.equal(body.tool_choice, "required");
      assert.equal(body.tools[0].function.name, "lookup");

      return answer(true);
    }
    const assistant = body.messages.find((m: { role: string }) => m.role === "assistant");
    const result = body.messages.find((m: { role: string }) => m.role === "tool");
    assert.equal(assistant.tool_calls[0].id, "call_1");
    assert.equal(result.tool_call_id, "call_1");
    assert.equal(result.content, "found");
    return answer();
  });
  const input = [{ role: "user", content: "hi" }];
  const first = await h.call({ input, tools, tool_choice: "required" });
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

test("OGG transcription sends the recording as multipart data", async () => {
  const h = setup(async (request) => {
    authenticated(request, "/audio/transcriptions");
    const form = await new Response(new Uint8Array(request.bytes), {
      headers: request.headers,
    }).formData();
    assert.equal(form.get("model"), "whisper-large-v3");
    const file = form.get("file");
    assert.ok(file instanceof File);
    assert.equal(file.type, "audio/ogg");
    assert.equal(file.name, "audio.ogg");
    assert.deepEqual(new Uint8Array(await file.arrayBuffer()), new Uint8Array([1, 2]));
    return Response.json({ text: "heard", x_groq: { id: "fixture" } });
  });
  const response = await h.call(
    {
      messages: [
        {
          role: "user",
          content: [
            {
              type: "input_audio",
              input_audio: { data: "AQI=", format: "ogg" },
            },
          ],
        },
      ],
    },
    "transcribe",
    "whisper-large-v3",
  );
  assert.equal(response.status, 200);
  assert.equal((await response.json()).choices[0].message.content, "heard");
});

test("the vendor list is parsed with public catalogue descriptions", async () => {
  const body = { data: [{ id: "fixture-model" }, { id: "whisper-large-v3" }] };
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
  assert.deepEqual(models[1]?.kinds, ["transcribe"]);
});

test("a model supporting schema output receives the schema", async () => {
  const h = setup((request) => {
    authenticated(request, "/chat/completions");
    const body = request.json();
    assert.equal(body.response_format.type, "json_schema");
    assert.deepEqual(body.response_format.json_schema.schema, schema);
    return answer();
  });
  const response = await h.call(
    {
      input: "hi",
      text: { format: { type: "json_schema", name: "result", schema } },
    },
    "responses",
    "moonshotai/kimi-k2-instruct-0905",
  );
  assert.equal(response.status, 200);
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

test("models.dev separates newly listed transcription models", async () => {
  const h = setup((request) => {
    if (request.url === "https://models.dev/api.json")
      return Response.json({
        groq: {
          models: {
            "fixture-audio": {
              id: "fixture-audio",
              modalities: { input: ["audio"], output: ["text"] },
            },
          },
        },
      });
    if (request.url === "https://openrouter.ai/api/v1/models?output_modalities=all")
      return Response.json({ data: [] });
    authenticated(request, "/models", "GET");
    return Response.json({
      data: [{ id: "fixture-audio" }, { id: "whisper-large-v3" }],
    });
  });
  const models = await h.provider.listModels!(h.account);
  assert.deepEqual(
    models.map((model) => model.kinds),
    [["transcribe"], ["transcribe"]],
  );
});

test("unlisted Groq models receive JSON object mode for a schema request", async () => {
  const h = setup((request) => {
    assert.equal(request.json().response_format.type, "json_object");
    return answer();
  });
  const response = await h.call(
    {
      input: "hi",
      text: { format: { type: "json_schema", name: "result", schema } },
    },
    "responses",
    "fixture-model",
  );
  assert.equal(response.status, 200);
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
