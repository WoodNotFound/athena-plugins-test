import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PluginSettingsError } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { PartialModelCatalogError } from "@phi-ai/athena-plugin-sdk/model-provider";
import {
  harness,
  KEY,
  sse,
  streamed,
  eventsIn,
  type VendorRequest,
} from "../../../test-support/harness";
import { SPEECH_MODELS } from "./data/speech";
import { createXaiProvider } from "./provider";

const base = "https://api.grok.com/v1";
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
  const provider = createXaiProvider(h.api);
  const call = (
    body: Record<string, unknown>,
    kind: "responses" | "chat" | "image" = "responses",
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
    authenticated(request, "/responses");
    return denied();
  });
  const response = await h.call({ input: "hello" });
  assert.equal(response.status, badStatus);
  assert.deepEqual(await response.json(), JSON.parse(badBody));
  assert.equal(h.requests.length, 1);
  assert.ok(!JSON.stringify(h.logs).includes(KEY));
});

function answer(tool = false, reason?: string) {
  const item = tool
    ? {
        type: "function_call",
        id: "fc_1",
        call_id: "call_1",
        name: "lookup",
        arguments: '{"answer":"x"}',
        status: "completed",
      }
    : {
        type: "message",
        id: "msg_1",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: "hello", annotations: [] }],
      };
  const response = {
    id: "resp_1",
    object: "response",
    created_at: 1,
    model: "fixture-model",
    output: [item],
    status: reason ? "incomplete" : "completed",
    ...(reason && { incomplete_details: { reason } }),
    usage: { input_tokens: 2, output_tokens: 3, total_tokens: 5 },
  };
  return streamed(
    sse(
      {
        type: "response.created",
        response: { ...response, output: [], status: "in_progress" },
      },
      {
        type: "response.output_item.added",
        output_index: 0,
        item: {
          ...item,
          ...(tool ? { arguments: "" } : { content: [] }),
          status: "in_progress",
        },
      },
      tool
        ? {
            type: "response.function_call_arguments.delta",
            item_id: "fc_1",
            output_index: 0,
            delta: '{"answer":"x"}',
          }
        : {
            type: "response.output_text.delta",
            item_id: "msg_1",
            output_index: 0,
            content_index: 0,
            delta: "hello",
          },
      { type: "response.output_item.done", output_index: 0, item },
      { type: reason ? "response.incomplete" : "response.completed", response },
    ),
  );
}

test("streamed and collected responses use store false", async () => {
  const h = setup((request) => {
    authenticated(request, "/responses");
    assert.equal(request.json().store, false);
    assert.ok(request.json().include.includes("reasoning.encrypted_content"));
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
});

test("vision, schema, required tool and second round are sent", async () => {
  let round = 0;
  const h = setup((request) => {
    authenticated(request, "/responses");
    const body = request.json();
    assert.equal(body.store, false);
    if (++round === 1) {
      assert.equal(body.tool_choice, "required");
      assert.equal(body.tools[0].name, "lookup");
      assert.equal(body.text.format.type, "json_schema");
      assert.deepEqual(body.text.format.schema, schema);
      assert.equal(body.input[0].content[1].image_url, picture);
      return answer(true);
    }
    assert.equal(
      body.input.find((item: { type: string }) => item.type === "function_call").call_id,
      "call_1",
    );
    assert.equal(
      body.input.find((item: { type: string }) => item.type === "function_call_output").output,
      "found",
    );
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

test("generation and editing use JSON and return picture bytes", async () => {
  const h = setup((request) => {
    const editing = request.url.endsWith("/edits");
    authenticated(request, editing ? "/images/edits" : "/images/generations");
    assert.match(request.headers.get("content-type")!, /^application\/json/);
    const body = request.json();
    assert.equal(body.prompt, "draw");
    assert.equal(body.resolution, "2k");
    if (editing) assert.equal(body.image.url, picture);
    return Response.json({ data: [{ b64_json: "iVBORw0KGgo=" }] });
  });
  for (const references of [undefined, [{ mimeType: "image/png", base64: "iVBORw0KGgo=" }]]) {
    const response = await h.call(
      { prompt: "draw", n: 1, references, imageSize: "2K" },
      "image",
      "grok-imagine-image",
    );
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).images, [
      { mimeType: "image/png", base64: "iVBORw0KGgo=" },
    ]);
  }
  assert.deepEqual(
    h.requests.map((request) => request.url),
    [base + "/images/generations", base + "/images/edits"],
  );
});

test("the vendor list is parsed with public catalogue descriptions", async () => {
  const body = {
    data: [{ id: "fixture-model" }, { id: "grok-imagine-image" }],
  };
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
    [...body.data, ...SPEECH_MODELS].map(({ id }) => id),
  );
  assert.deepEqual(models[0]?.kinds, ["responses", "chat"]);
  assert.deepEqual(models[1]?.kinds, ["image"]);
  assert.deepEqual(models[1]?.capabilities.imageApis, ["native"]);
});

test("the Chat entry point returns text from the same SDK", async () => {
  const h = setup((request) => {
    authenticated(request, "/responses");
    return answer();
  });
  const response = await h.call(
    { messages: [{ role: "user", content: "hi" }], stream: false },
    "chat",
  );
  assert.equal(response.status, 200);
  assert.equal((await response.json()).choices[0].message.content, "hello");
});

test("token and filter finishes remain incomplete", async () => {
  for (const reason of ["max_output_tokens", "content_filter"]) {
    const h = setup(() => answer(false, reason));
    const events = await eventsIn(await h.call({ input: "hi", stream: true }));
    assert.equal(events.at(-1).type, "response.incomplete");
    assert.equal(events.at(-1).response.incomplete_details.reason, reason);
  }
});

test("the vendor can repeat a rejected key without leaking it to the caller or log", async () => {
  const h = setup((request) => {
    authenticated(request, "/responses");
    return Response.json(
      { code: "invalid-argument", error: "Incorrect API key " + KEY },
      { status: 400 },
    );
  });
  const response = await h.call({ input: "hi" });
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.error, "Incorrect API key ***");
  assert.ok(!JSON.stringify(h.logs).includes(KEY));
});

test("same-origin image downloads are bounded and carry no credential", async () => {
  for (const oversized of [false, true]) {
    const h = setup((request) => {
      if (request.method === "GET") {
        assert.equal(request.headers.get("authorization"), null);
        return new Response(
          oversized ? new Uint8Array(20 * 1024 * 1024 + 1) : Buffer.from("iVBORw0KGgo=", "base64"),
        );
      }
      return Response.json({ data: [{ url: base + "/picture" }] });
    });
    const result = h.call({ prompt: "draw" }, "image", "grok-imagine-image");
    if (oversized) await assert.rejects(result, /download_too_large/);
    else assert.equal((await result).status, 200);
    assert.equal(h.requests.length, 2);
  }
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
    await assert.rejects(
      listed(body),
      (error: unknown) =>
        error instanceof PartialModelCatalogError && error.models.length === SPEECH_MODELS.length,
      JSON.stringify(body),
    );
});

test("an empty vendor model list leaves the models for speech", async () => {
  assert.deepEqual(await listed({ data: [] }), SPEECH_MODELS);
});
