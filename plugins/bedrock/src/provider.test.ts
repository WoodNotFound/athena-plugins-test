import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { crc32 } from "node:zlib";
import { PluginSettingsError } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { eventsIn, harness, KEY, type VendorRequest } from "../../../test-support/harness";
import { createBedrockProvider } from "./provider";

const region = "us-east-1";
const origin = "https://bedrock-runtime.us-east-1.amazonaws.com";
const claude = "us.anthropic.claude-sonnet-4-20250514-v1:0";
const gpt = "openai.gpt-oss-120b-1:0";
const badKeyBody = readFileSync(new URL("./__fixtures__/bad-key.body", import.meta.url), "utf8");
const badKeyStatus = Number(
  readFileSync(new URL("./__fixtures__/bad-key.status", import.meta.url), "utf8").split(" ")[0],
);
const entry = (id: string, npm?: string) => ({
  id,
  modalities: { input: ["text", "image"], output: ["text"] },
  tool_call: true,
  limit: { context: 40000, output: 1234 },
  ...(npm && { provider: { npm } }),
});
const entries = [
  entry(claude),
  entry("global.anthropic.claude-sonnet-4-20250514-v1:0"),
  entry("anthropic.claude-sonnet-4-20250514-v1:0"),
  entry("us.anthropic.claude-only-us"),
  entry("us.anthropic.claude-regional"),
  entry("eu.anthropic.claude-regional"),
  entry("global.anthropic.claude-regional"),
  entry(gpt),
  entry("amazon.nova-fixture"),
  entry("openai.gpt-mantle", "@ai-sdk/amazon-bedrock/mantle"),
];
const tools = [
  {
    type: "function",
    name: "lookup",
    strict: true,
    parameters: { type: "object", properties: { city: { type: "string" } } },
  },
];
const schema = {
  type: "object",
  properties: { city: { type: "string" } },
  required: ["city"],
  additionalProperties: false,
};

function setup(
  answer: (request: VendorRequest) => Response | Promise<Response>,
  selected = region,
  keyOrigin = origin,
  models = entries,
) {
  const h = harness({
    settings: { region: selected },
    secrets: { apiKey: KEY },
    keyOrigin,
    answer(request) {
      if (
        request.url === "https://models.dev/api.json" ||
        request.url.startsWith("https://openrouter.ai/")
      ) {
        assert.equal(request.headers.get("authorization"), null);
        return Response.json(
          request.url.startsWith("https://models.dev/")
            ? {
                "amazon-bedrock": {
                  models: Object.fromEntries(models.map((model) => [model.id, model])),
                },
              }
            : { data: [] },
        );
      }
      assert.equal(request.headers.get("authorization"), `Bearer ${KEY}`);
      assert.equal(request.headers.get("x-api-key"), null);
      assert.equal(request.headers.get("x-amz-security-token"), null);
      assert.equal(request.method, "POST");
      assert.ok(
        request.url.startsWith(`https://bedrock-runtime.${selected}.amazonaws.com/model/`),
        request.url,
      );
      return answer(request);
    },
  });
  const provider = createBedrockProvider(h.api);
  const call = (model: string, body: unknown, kind: "responses" | "chat" = "responses") =>
    provider.call!({
      kind,
      model,
      body,
      headers: new Headers(),
      signal: new AbortController().signal,
      account: h.account,
    });
  const check = (settings = h.settings) =>
    provider.validateSettings!({ settings, fetch: h.api.fetch }, h.account);
  return { ...h, provider, call, check };
}

// AWS event-stream framing includes a CRC of the prelude and of the full message.
function frame(event: string, payload: object): Buffer {
  const headers = Buffer.concat(
    Object.entries({
      ":message-type": "event",
      ":event-type": event,
      ":content-type": "application/json",
    }).map(([name, value]) => {
      const length = Buffer.alloc(2);
      length.writeUInt16BE(Buffer.byteLength(value));
      return Buffer.concat([
        Buffer.from([Buffer.byteLength(name)]),
        Buffer.from(name),
        Buffer.from([7]),
        length,
        Buffer.from(value),
      ]);
    }),
  );
  const body = Buffer.from(JSON.stringify(payload));
  const bytes = Buffer.alloc(16 + headers.length + body.length);
  bytes.writeUInt32BE(bytes.length, 0);
  bytes.writeUInt32BE(headers.length, 4);
  bytes.writeUInt32BE(crc32(bytes.subarray(0, 8)), 8);
  headers.copy(bytes, 12);
  body.copy(bytes, 12 + headers.length);
  bytes.writeUInt32BE(crc32(bytes.subarray(0, -4)), bytes.length - 4);
  return bytes;
}

function binary(events: [string, object][]): Response {
  const bytes = Buffer.concat(events.map(([event, payload]) => frame(event, payload)));
  // Split frames across chunks, including the length prelude and CRC.
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 17) controller.enqueue(bytes.subarray(i, i + 17));
        controller.close();
      },
    }),
    { headers: { "content-type": "application/vnd.amazon.eventstream" } },
  );
}

const usage = { inputTokens: 3, outputTokens: 2, totalTokens: 5 };
function converse(reason = "end_turn", content?: [string, object][]) {
  return binary([
    ["messageStart", { role: "assistant" }],
    ...(content ??
      ([
        ["contentBlockDelta", { contentBlockIndex: 0, delta: { text: "hello" } }],
        ["contentBlockStop", { contentBlockIndex: 0 }],
      ] as [string, object][])),
    ["messageStop", { stopReason: reason }],
    ["metadata", { usage }],
  ]);
}

function claudeStream(
  blocks: object[] = [
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text: "" },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: "hello" },
    },
    { type: "content_block_stop", index: 0 },
  ],
  reason = "end_turn",
) {
  return binary(
    [
      {
        type: "message_start",
        message: {
          id: "m",
          type: "message",
          role: "assistant",
          content: [],
          model: claude,
          stop_reason: null,
          usage: { input_tokens: 3, output_tokens: 0 },
        },
      },
      ...blocks,
      {
        type: "message_delta",
        delta: { stop_reason: reason },
        usage: { output_tokens: 2 },
      },
      { type: "message_stop" },
    ].map((event) => ["chunk", { bytes: Buffer.from(JSON.stringify(event)).toString("base64") }]),
  );
}

function path(model: string, endpoint: string) {
  return `/model/${encodeURIComponent(model)}/${endpoint}`;
}

test("listModels selects existing regional profiles, then global, then direct, excluding Mantle and Nova", async () => {
  const us = setup(() => assert.fail("list must use public catalogs"));
  const list = await us.provider.listModels!(us.account, { asked: true });
  assert.deepEqual(
    list.map(({ id }) => id),
    [claude, "us.anthropic.claude-only-us", "us.anthropic.claude-regional", gpt],
  );
  assert.ok(
    list.every((model) => model.kinds?.includes("responses") && model.capabilities.vision === true),
  );
  const eu = setup(() => assert.fail("list must use public catalogs"), "eu-west-1");
  assert.deepEqual(
    (await eu.provider.listModels!(eu.account)).map(({ id }) => id),
    ["global.anthropic.claude-sonnet-4-20250514-v1:0", "eu.anthropic.claude-regional", gpt],
  );
});

test("validateSettings probes the first eligible model with empty Converse JSON", async () => {
  for (const [body, headers] of [
    [{ type: "ValidationException", message: "messages is required" }, {}],
    [{ message: "messages is required" }, { "x-amzn-errortype": "ValidationException" }],
  ] as const) {
    const h = setup((request) => {
      assert.equal(request.url, origin + path(claude, "converse"));
      assert.deepEqual(request.json(), {});
      return Response.json(body, { status: 400, headers });
    });
    await h.check();
    assert.equal(h.requests.filter((request) => request.url.startsWith(origin)).length, 1);
  }
});

test("validateSettings rejects recorded invalid key and arbitrary 400, and accepts throttling", async () => {
  for (const [status, body, code] of [
    [badKeyStatus, badKeyBody, "key_rejected"],
    [400, JSON.stringify({ message: "unrelated error" }), "vendor_refused"],
    [429, "{}", undefined],
  ] as const) {
    const h = setup((request) => {
      assert.ok(request.url.startsWith(origin + "/model/"));
      return new Response(body, {
        status,
        headers: { "content-type": "application/json" },
      });
    });
    if (code)
      await assert.rejects(
        h.check(),
        (error) =>
          error instanceof PluginSettingsError &&
          error.code === code &&
          (status !== badKeyStatus || error.detail === JSON.parse(badKeyBody).Message),
      );
    else await h.check();
  }
});

test("a changed region cannot send a key bound to the old region", async () => {
  const h = setup(() => assert.fail("old key went to another region"));
  await assert.rejects(h.check({ region: "eu-west-1" }), /secret_origin_mismatch/);
  assert.equal(h.requests.filter((request) => request.url.includes("bedrock-runtime")).length, 0);
});

test("Converse and Claude invoke streams are decoded by the real SDK, with catalog output limits", async () => {
  const h = setup((request) => {
    if (request.url === origin + path(claude, "invoke-with-response-stream")) {
      assert.equal(request.json().max_tokens, 1234);
      return claudeStream();
    }
    assert.equal(request.url, origin + path(gpt, "converse-stream"));
    assert.equal(request.json().inferenceConfig.maxTokens, 1234);
    return converse();
  });
  for (const model of [claude, gpt]) {
    const streamed = await h.call(model, { input: "hi", stream: true });
    assert.equal(streamed.status, 200);
    const events = await eventsIn(streamed);
    assert.equal(events.at(-1).type, "response.completed");
    assert.ok(
      events.some(
        (event) => event.type === "response.output_text.delta" && event.delta === "hello",
      ),
    );
    const whole = await h.call(model, { input: "hi", stream: false });
    assert.equal(whole.status, 200);
    const body = await whole.json();
    assert.equal(body.status, "completed");
    assert.equal(body.output[0].content[0].text, "hello");
  }
  const chat = await h.call(
    gpt,
    { messages: [{ role: "user", content: "hi" }], stream: false },
    "chat",
  );
  assert.equal(chat.status, 200);
  assert.equal((await chat.json()).choices[0].message.content, "hello");
});

test("Claude keeps cache points, images, PDFs, required tools and a trailing developer message", async () => {
  const h = setup((request) => {
    assert.equal(request.url, origin + path(claude, "invoke-with-response-stream"));
    const body = request.json();
    assert.equal(body.system.at(-1).cache_control.type, "ephemeral");
    assert.equal(body.tools[0].cache_control.type, "ephemeral");
    assert.equal(body.tools[0].strict, undefined);
    assert.equal(body.tool_choice.type, "any");
    assert.ok(
      body.messages.some((message: any) =>
        message.content.some((part: any) => part.type === "image"),
      ),
    );
    assert.ok(
      body.messages.some((message: any) =>
        message.content.some((part: any) => part.type === "document"),
      ),
    );
    assert.match(JSON.stringify(body.messages), /keep going/);
    assert.equal(body.messages.at(-1).content.at(-1).cache_control.type, "ephemeral");
    return claudeStream();
  });
  const response = await h.call(claude, {
    input: [
      { role: "system", content: "system" },
      {
        role: "user",
        content: [
          { type: "input_text", text: "inspect" },
          { type: "input_image", image_url: "data:image/png;base64,aGVsbG8=" },
          {
            type: "input_file",
            filename: "fixture.pdf",
            file_data: "data:application/pdf;base64,JVBERi0xLjQ=",
          },
        ],
      },
      { role: "developer", content: "keep going" },
    ],
    tools,
    tool_choice: "required",
    stream: true,
  });
  assert.equal(response.status, 200);
  assert.equal((await eventsIn(response)).at(-1).type, "response.completed");
});

test("Claude tool turn replays signed thinking and redacted data verbatim", async () => {
  let round = 0;
  const h = setup((request) => {
    if (++round === 1)
      return claudeStream(
        [
          {
            type: "content_block_start",
            index: 0,
            content_block: { type: "thinking", thinking: "" },
          },
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "thinking_delta", thinking: "think" },
          },
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "signature_delta", signature: "signature" },
          },
          { type: "content_block_stop", index: 0 },
          {
            type: "content_block_start",
            index: 1,
            content_block: { type: "redacted_thinking", data: "redacted" },
          },
          { type: "content_block_stop", index: 1 },
          {
            type: "content_block_start",
            index: 2,
            content_block: {
              type: "tool_use",
              id: "toolu_1",
              name: "lookup",
              input: {},
            },
          },
          {
            type: "content_block_delta",
            index: 2,
            delta: {
              type: "input_json_delta",
              partial_json: '{"city":"Paris"}',
            },
          },
          { type: "content_block_stop", index: 2 },
        ],
        "tool_use",
      );
    const body = request.json();
    const assistant = body.messages.find((message: any) => message.role === "assistant").content;
    assert.equal(assistant[0].thinking, "think");
    assert.equal(assistant[0].signature, "signature");
    assert.equal(assistant[1].data, "redacted");
    assert.equal(assistant[2].id, "toolu_1");
    const result = body.messages.at(-1).content[0];
    assert.equal(result.tool_use_id, "toolu_1");
    assert.match(JSON.stringify(result), /sunny/);
    return claudeStream();
  });
  const first = await h.call(claude, { input: "weather", tools, stream: true });
  const terminal = (await eventsIn(first)).at(-1);
  assert.equal(terminal.type, "response.completed");
  const output = terminal.response.output;
  const call = output.find((item: any) => item.type === "function_call");
  assert.equal(call.arguments, '{"city":"Paris"}');
  const second = await h.call(claude, {
    input: [
      { role: "user", content: "weather" },
      ...output,
      { type: "function_call_output", call_id: call.call_id, output: "sunny" },
    ],
    tools,
    stream: true,
  });
  assert.equal((await eventsIn(second)).at(-1).type, "response.completed");
  assert.equal(round, 2);
});

function converseTool(name = "lookup"): [string, object][] {
  return [
    [
      "contentBlockStart",
      {
        contentBlockIndex: 0,
        start: { toolUse: { toolUseId: "call_1", name } },
      },
    ],
    [
      "contentBlockDelta",
      {
        contentBlockIndex: 0,
        delta: { toolUse: { input: '{"city":"Paris"}' } },
      },
    ],
    ["contentBlockStop", { contentBlockIndex: 0 }],
  ];
}

test("GPT sends required tools and replays their results in Converse", async () => {
  let round = 0;
  const h = setup((request) => {
    const body = request.json();
    assert.deepEqual(body.toolConfig.toolChoice, { any: {} });
    if (++round === 1) return converse("tool_use", converseTool());
    assert.equal(
      body.messages.find((message: any) => message.role === "assistant").content[0].toolUse
        .toolUseId,
      "call_1",
    );
    const result = body.messages.at(-1).content[0].toolResult;
    assert.equal(result.toolUseId, "call_1");
    assert.match(JSON.stringify(result), /sunny/);
    return converse();
  });
  const first = await h.call(gpt, {
    input: "weather",
    tools,
    tool_choice: "required",
    stream: true,
  });
  const terminal = (await eventsIn(first)).at(-1);
  assert.equal(terminal.type, "response.completed");
  const second = await h.call(gpt, {
    input: [
      { role: "user", content: "weather" },
      ...terminal.response.output,
      { type: "function_call_output", call_id: "call_1", output: "sunny" },
    ],
    tools,
    tool_choice: "required",
    stream: true,
  });
  assert.equal((await eventsIn(second)).at(-1).type, "response.completed");
  assert.equal(round, 2);
});

test("GPT JSON schema is sent through the SDK's JSON response tool", async () => {
  const h = setup((request) => {
    const config = request.json().toolConfig;
    assert.deepEqual(config.tools[0].toolSpec.inputSchema.json, schema);
    assert.deepEqual(config.toolChoice, { any: {} });
    return converse("tool_use", converseTool("json"));
  });
  const response = await h.call(gpt, {
    input: "city",
    text: { format: { type: "json_schema", name: "city", schema } },
    stream: false,
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).output[0].content[0].text, '{"city":"Paris"}');
});

const finishWords = [
  ["end_turn", "completed"],
  ["stop_sequence", "completed"],
  ["tool_use", "completed"],
  ["max_tokens", "incomplete", "max_output_tokens"],
  ["model_context_window_exceeded", "incomplete", "max_output_tokens"],
  ["content_filtered", "incomplete", "content_filter"],
  ["guardrail_intervened", "incomplete", "content_filter"],
  ["malformed_model_output", "failed"],
  ["malformed_tool_use", "failed"],
  ["schema_enforcement_failed", "failed"],
  ["stop", "completed"],
  ["length", "incomplete", "max_output_tokens"],
  ["content-filter", "incomplete", "content_filter"],
  ["tool-calls", "completed"],
] as const;

for (const [word, status, reason] of finishWords) {
  test(`real Bedrock SDK finish ${word} streams and answers whole as ${status}`, async () => {
    const h = setup(() => converse(word));
    const response = await h.call(gpt, { input: "hello", stream: true });
    const terminal = (await eventsIn(response)).at(-1);
    assert.equal(terminal.type, `response.${status}`);
    assert.equal(terminal.response.incomplete_details?.reason, reason);
    const whole = await (await h.call(gpt, { input: "hello" })).json();
    assert.equal(whole.status, status);
    assert.equal(whole.incomplete_details?.reason, reason);
  });
}

test("Claude passes a JSON schema to the SDK and returns its structured answer", async () => {
  const h = setup((request) => {
    const body = request.json();
    const sent =
      body.output_config?.format?.schema ??
      body.tools?.find((tool: any) => tool.name === "json")?.input_schema;
    assert.deepEqual(sent, schema);
    if (body.output_config)
      return claudeStream([
        {
          type: "content_block_start",
          index: 0,
          content_block: { type: "text", text: "" },
        },
        {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: '{"city":"Paris"}' },
        },
        { type: "content_block_stop", index: 0 },
      ]);
    return claudeStream(
      [
        {
          type: "content_block_start",
          index: 0,
          content_block: {
            type: "tool_use",
            id: "toolu_json",
            name: "json",
            input: {},
          },
        },
        {
          type: "content_block_delta",
          index: 0,
          delta: { type: "input_json_delta", partial_json: '{"city":"Paris"}' },
        },
        { type: "content_block_stop", index: 0 },
      ],
      "tool_use",
    );
  });
  const response = await h.call(claude, {
    input: "city",
    text: { format: { type: "json_schema", name: "city", schema } },
    stream: false,
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).output[0].content[0].text, '{"city":"Paris"}');
});

test("both clients preserve the vendor's HTTP error body without leaking the key", async () => {
  for (const model of [claude, gpt]) {
    const h = setup(() => Response.json({ Message: "invalid key", detail: KEY }, { status: 403 }));
    const response = await h.call(model, { input: "hi", stream: true });
    assert.equal(response.status, 403);
    const body = await response.text();
    assert.equal(JSON.parse(body).Message, "invalid key");
    assert.ok(!body.includes(KEY));
    assert.ok(!JSON.stringify(h.logs).includes(KEY));
  }
});

test("an unknown catalog output limit requires an explicit limit for Claude", async () => {
  const h = setup(() => claudeStream(), region, origin, []);
  await assert.rejects(h.call(claude, { input: "hi", stream: false }), /output_limit_unknown/);
  assert.equal(h.requests.filter((request) => request.url.startsWith(origin)).length, 0);
  const explicit = await h.call(claude, {
    input: "hi",
    max_output_tokens: 100,
    stream: false,
  });
  assert.equal(explicit.status, 200);
  assert.equal(h.requests.at(-1)!.json().max_tokens, 100);
});

test("validateSettings reports an unavailable catalog and sends no key", async () => {
  const h = setup(() => assert.fail("no candidate model"), region, origin, []);
  await assert.rejects(
    h.check(),
    (error) => error instanceof PluginSettingsError && error.code === "vendor_unavailable",
  );
  assert.ok(h.requests.every((request) => request.headers.get("authorization") === null));
});

test("Converse leaves the output limit unset if the catalog is unavailable", async () => {
  const h = setup(
    (request) => {
      assert.equal(request.json().inferenceConfig?.maxTokens, undefined);
      return converse();
    },
    region,
    origin,
    [],
  );
  const response = await h.call(gpt, { input: "hi", stream: false });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, "completed");
});

for (const [word, status, reason] of [
  ["pause_turn", "completed"],
  ["stop_sequence", "completed"],
  ["max_tokens", "incomplete", "max_output_tokens"],
  ["model_context_window_exceeded", "incomplete", "max_output_tokens"],
  ["refusal", "incomplete", "content_filter"],
  ["schema_enforcement_failed", "failed"],
] as const) {
  test(`Bedrock Claude finish ${word} yields ${status}`, async () => {
    const h = setup(() => claudeStream(undefined, word));
    const response = await h.call(claude, { input: "hi", stream: true });
    const terminal = (await eventsIn(response)).at(-1);
    assert.equal(terminal.type, `response.${status}`);
    assert.equal(terminal.response.incomplete_details?.reason, reason);
  });
}

test("a model-specific 403 allows checking another Bedrock model", async () => {
  let attempts = 0;
  const h = setup(() =>
    ++attempts === 1
      ? Response.json({ message: "Access denied to this model" }, { status: 403 })
      : Response.json({ type: "ValidationException" }, { status: 400 }),
  );
  await h.check();
  assert.equal(attempts, 2);
});
