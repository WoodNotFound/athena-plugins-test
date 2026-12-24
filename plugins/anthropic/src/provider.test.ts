import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PluginSettingsError } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { checkKey } from "../../../shared/check-key";
import { harness, streamed, sse, eventsIn, KEY } from "../../../test-support/harness";
import { createAnthropicProvider } from "./provider";

const modelsPage = (data: object[], more = false, last = "") =>
  Response.json({ data, has_more: more, ...(last && { last_id: last }) });
const badKeyBody = readFileSync(new URL("./__fixtures__/bad-key.body", import.meta.url), "utf8");
const badKeyStatus = Number.parseInt(
  readFileSync(new URL("./__fixtures__/bad-key.status", import.meta.url), "utf8"),
  10,
);

function setup(answer: (request: any) => Response | Promise<Response>) {
  const h = harness({
    secrets: { apiKey: KEY },
    keyOrigin: "https://api.anthropic.com",
    answer: (request) => {
      if (request.url === "https://api.anthropic.com/v1/models/fixture-model")
        return Response.json({ id: "fixture-model", max_tokens: 777 });
      if (request.url.startsWith("https://openrouter.ai/")) return Response.json({ data: [] });
      if (request.url === "https://models.dev/api.json")
        return Response.json({
          anthropic: {
            models: {
              "fixture-a": {
                id: "fixture-a",
                modalities: { input: ["text"], output: ["text"] },
                limit: { context: 8000, output: 1000 },
              },
              "fixture-b": {
                id: "fixture-b",
                modalities: { input: ["text"], output: ["text"] },
                limit: { context: 8000, output: 1000 },
              },
              "fixture-model": {
                id: "fixture-model",
                modalities: { input: ["text"], output: ["text"] },
                limit: { context: 8000, output: 1000 },
              },
            },
          },
        });
      return answer(request);
    },
  });
  return { ...h, provider: createAnthropicProvider(h.api) };
}

test("Anthropic streams through the SDK with x-api-key and its base path", async () => {
  const h = setup((request) => {
    if (request.url.endsWith("/models/fixture-model"))
      return Response.json({ id: "fixture-model", max_tokens: 777 });
    assert.equal(request.url, "https://api.anthropic.com/v1/messages");
    assert.equal(request.headers.get("x-api-key"), KEY);
    assert.equal(request.headers.get("authorization"), null);
    return streamed(
      sse(
        {
          type: "message_start",
          message: {
            id: "m",
            type: "message",
            role: "assistant",
            content: [],
            model: "fixture-model",
            stop_reason: null,
            usage: { input_tokens: 1, output_tokens: 0 },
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
          delta: { type: "text_delta", text: "hello" },
        },
        {
          type: "message_delta",
          delta: { stop_reason: "end_turn" },
          usage: { output_tokens: 1 },
        },
        { type: "message_stop" },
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
  assert.equal(response.status, 200);
  assert.equal((await eventsIn(response)).at(-1).type, "response.completed");
});

test("Anthropic reads every models page and checks a bad key on /v1/models", async () => {
  const paths: string[] = [];
  const h = setup((request) => {
    paths.push(request.url);
    if (request.url.includes("after_id=fixture-a"))
      return modelsPage([{ id: "fixture-b", type: "model", display_name: "B" }]);
    if (request.url.includes("/v1/models?"))
      return modelsPage([{ id: "fixture-a", type: "model", display_name: "A" }], true, "fixture-a");
    return Response.json(
      { error: { type: "authentication_error", message: "invalid x-api-key" } },
      { status: 401 },
    );
  });
  const models = await h.provider.listModels!(h.account, { asked: true });
  assert.deepEqual(
    models.map((model) => model.id),
    ["fixture-a", "fixture-b"],
  );
  const bad = harness({
    secrets: { apiKey: "bad" },
    keyOrigin: "https://api.anthropic.com",
    answer: () =>
      new Response(badKeyBody, {
        status: badKeyStatus,
        headers: { "content-type": "application/json" },
      }),
  });
  await assert.rejects(
    checkKey(() =>
      bad.api.fetch("https://api.anthropic.com/v1/models", {
        account: bad.account,
        secret: { key: "apiKey", in: "header", name: "x-api-key" },
      }),
    ),
    (error: any) => error.code === "key_rejected" && error.detail === "invalid x-api-key",
  );
  assert.ok(paths.some((path) => path.includes("/v1/models?limit=1000")));
});

test("Anthropic applies three prompt-cache breakpoints and uses a listed output limit", async () => {
  let body: any;
  const h = setup((request) => {
    if (request.url.includes("/v1/models?"))
      return modelsPage([{ id: "fixture-model", max_tokens: 777 }]);
    if (request.url.endsWith("/v1/messages")) {
      body = request.json();
      return streamed(
        sse(
          {
            type: "message_start",
            message: {
              id: "m",
              type: "message",
              role: "assistant",
              content: [],
              model: "fixture-model",
              stop_reason: null,
              usage: { input_tokens: 1, output_tokens: 0 },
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
            delta: { type: "text_delta", text: "ok" },
          },
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn" },
            usage: { output_tokens: 1 },
          },
          { type: "message_stop" },
        ),
      );
    }
    return Response.json({}, { status: 404 });
  });
  await h.provider.listModels!(h.account);
  const response = await h.provider.call!({
    kind: "responses",
    model: "fixture-model",
    body: {
      input: [
        { role: "system", content: "system" },
        { role: "user", content: "question" },
      ],
      tools: [
        {
          type: "function",
          name: "tool",
          description: "tool",
          parameters: { type: "object" },
        },
      ],
      stream: true,
    },
    headers: new Headers(),
    signal: new AbortController().signal,
    account: h.account,
  });
  await response.arrayBuffer();
  assert.equal(body.max_tokens, 777);
  assert.equal(body.tools[0].cache_control.type, "ephemeral");
  assert.equal("strict" in body.tools[0], false);
  assert.equal(body.system.at(-1).cache_control.type, "ephemeral");
  assert.equal(body.messages.at(-1).content.at(-1).cache_control.type, "ephemeral");
});

test("Anthropic maps documented model capabilities and stops on a repeated last_id", async () => {
  let calls = 0;
  const h = setup((request) => {
    if (!request.url.includes("/v1/models?")) return Response.json({}, { status: 404 });
    calls++;
    return modelsPage(
      [
        {
          id: calls === 1 ? "fixture-capable" : "fixture-null",
          display_name: calls === 1 ? "Capable" : "Unknown",
          max_input_tokens: calls === 1 ? 12345 : 0,
          max_tokens: calls === 1 ? 6789 : 0,
          capabilities:
            calls === 1
              ? {
                  image_input: { supported: false },
                  pdf_input: { supported: true },
                  structured_outputs: { supported: true },
                  effort: {
                    supported: true,
                    low: { supported: true },
                    medium: { supported: false },
                    high: { supported: true },
                    max: { supported: true },
                    xhigh: null,
                  },
                }
              : null,
        },
      ],
      true,
      "same-last-id",
    );
  });
  const models = await h.provider.listModels!(h.account, { asked: true });
  const capable = models.find((model) => model.id === "fixture-capable")!;
  const unknown = models.find((model) => model.id === "fixture-null")!;
  assert.equal(capable.label, undefined);
  assert.equal(capable.capabilities.contextWindow, 12345);
  assert.equal(capable.capabilities.vision, false);
  assert.deepEqual(capable.capabilities.reasoningEfforts, ["low", "high", "max"]);
  assert.equal(unknown.capabilities.contextWindow, undefined);
  assert.equal(unknown.capabilities.vision, undefined);
  assert.equal(calls, 2);
});

test("Anthropic passes on why it refused to describe a model", async () => {
  let lookups = 0;
  const h = setup((request) => {
    if (request.url.includes("/models/unknown-model")) {
      lookups++;
      return Response.json(
        {
          type: "error",
          error: { type: "not_found_error", message: "model not found" },
        },
        { status: 404 },
      );
    }
    return Response.json({}, { status: 404 });
  });
  const call = () =>
    h.provider.call!({
      kind: "responses",
      model: "unknown-model",
      body: { input: "hello", stream: true },
      headers: new Headers(),
      signal: new AbortController().signal,
      account: h.account,
    });
  const response = await call();
  assert.equal(lookups, 1);
  assert.equal(response.status, 404);
  assert.match(await response.text(), /model not found/);
});

test("Anthropic validateSettings rejects the recorded bad key", async () => {
  const h = harness({
    secrets: { apiKey: "bad" },
    keyOrigin: "https://api.anthropic.com",
    answer: () =>
      new Response(badKeyBody, {
        status: badKeyStatus,
        headers: { "content-type": "application/json" },
      }),
  });
  const provider = createAnthropicProvider(h.api);
  await assert.rejects(
    provider.validateSettings!({ settings: {}, fetch: h.api.fetch }, h.account),
    (error) =>
      error instanceof PluginSettingsError &&
      error.code === "key_rejected" &&
      error.detail === "invalid x-api-key",
  );
});

test("Anthropic supports the chat kind end to end", async () => {
  const h = setup((request) => {
    assert.equal(request.url, "https://api.anthropic.com/v1/messages");
    return streamed(
      sse(
        {
          type: "message_start",
          message: {
            id: "m",
            type: "message",
            role: "assistant",
            content: [],
            model: "fixture-model",
            stop_reason: null,
            usage: { input_tokens: 1, output_tokens: 0 },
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
          delta: { type: "text_delta", text: "chat" },
        },
        {
          type: "message_delta",
          delta: { stop_reason: "end_turn" },
          usage: { output_tokens: 1 },
        },
        { type: "message_stop" },
      ),
    );
  });
  const response = await h.provider.call!({
    kind: "chat",
    model: "fixture-model",
    body: {
      model: "fixture-model",
      messages: [{ role: "user", content: "hi" }],
      stream: true,
    },
    headers: new Headers(),
    signal: new AbortController().signal,
    account: h.account,
  });
  const chatStream = await response.text();
  assert.match(chatStream, /chat\.completion\.chunk/);
  assert.match(chatStream, /"finish_reason":"stop"/);
});

test("Anthropic sends file and image parts", async () => {
  let body: any;
  const h = setup((request) => {
    body = request.json();
    return streamed(
      sse(
        {
          type: "message_start",
          message: {
            id: "m",
            type: "message",
            role: "assistant",
            content: [],
            model: "fixture-model",
            stop_reason: null,
            usage: { input_tokens: 1, output_tokens: 0 },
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
          delta: { type: "text_delta", text: "ok" },
        },
        {
          type: "message_delta",
          delta: { stop_reason: "end_turn" },
          usage: { output_tokens: 1 },
        },
        { type: "message_stop" },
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
            { type: "input_text", text: "inspect" },
            {
              type: "input_image",
              image_url: "data:image/png;base64,aGVsbG8=",
            },
            {
              type: "input_file",
              file_data: "data:application/pdf;base64,JVBERi0xLjQ=",
              filename: "fixture.pdf",
            },
          ],
        },
      ],
      stream: true,
    },
    headers: new Headers(),
    signal: new AbortController().signal,
    account: h.account,
  });
  await response.arrayBuffer();
  const content = body.messages[0].content;
  assert.ok(content.some((part: any) => part.type === "image"));
  assert.ok(content.some((part: any) => part.type === "document"));
});

test("Anthropic replays empty signed thinking and redacted thinking after a tool result", async () => {
  let round = 0;
  let secondBody: any;
  const h = setup((request) => {
    round++;
    if (round === 2) secondBody = request.json();
    const events =
      round === 1
        ? sse(
            {
              type: "message_start",
              message: {
                id: "m1",
                type: "message",
                role: "assistant",
                content: [],
                model: "fixture-model",
                stop_reason: null,
                usage: { input_tokens: 1, output_tokens: 0 },
              },
            },
            {
              type: "content_block_start",
              index: 0,
              content_block: { type: "thinking", thinking: "" },
            },
            {
              type: "content_block_delta",
              index: 0,
              delta: { type: "signature_delta", signature: "sig-empty" },
            },
            { type: "content_block_stop", index: 0 },
            {
              type: "content_block_start",
              index: 1,
              content_block: {
                type: "redacted_thinking",
                data: "redacted-data",
              },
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
            { type: "content_block_stop", index: 2 },
            {
              type: "message_delta",
              delta: { stop_reason: "tool_use" },
              usage: { output_tokens: 1 },
            },
            { type: "message_stop" },
          )
        : sse(
            {
              type: "message_start",
              message: {
                id: "m2",
                type: "message",
                role: "assistant",
                content: [],
                model: "fixture-model",
                stop_reason: null,
                usage: { input_tokens: 1, output_tokens: 0 },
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
              delta: { type: "text_delta", text: "done" },
            },
            {
              type: "message_delta",
              delta: { stop_reason: "end_turn" },
              usage: { output_tokens: 1 },
            },
            { type: "message_stop" },
          );
    return streamed(events);
  });
  const first = await h.provider.call!({
    kind: "responses",
    model: "fixture-model",
    body: {
      input: "start",
      tools: [{ type: "function", name: "lookup", parameters: { type: "object" } }],
      stream: true,
    },
    headers: new Headers(),
    signal: new AbortController().signal,
    account: h.account,
  });
  const firstEvents = await eventsIn(first);
  const output = firstEvents.at(-1).response.output;
  const call = output.find((item: any) => item.type === "function_call");
  const second = await h.provider.call!({
    kind: "responses",
    model: "fixture-model",
    body: {
      input: [
        ...output,
        {
          type: "function_call_output",
          call_id: call.call_id,
          output: "result",
        },
        { role: "user", content: "continue" },
      ],
      tools: [{ type: "function", name: "lookup", parameters: { type: "object" } }],
      stream: true,
    },
    headers: new Headers(),
    signal: new AbortController().signal,
    account: h.account,
  });
  await second.arrayBuffer();
  const replayed = secondBody.messages.find((message: any) => message.role === "assistant").content;
  assert.deepEqual(
    replayed.slice(0, 3).map((part: any) => part.type),
    ["thinking", "redacted_thinking", "tool_use"],
  );
  assert.equal(replayed[0].thinking, "");
  assert.equal(replayed[0].signature, "sig-empty");
  assert.equal(replayed[1].data, "redacted-data");
});

test("Anthropic drops strict from every tool of a long list", async () => {
  let body: any;
  const h = setup((request) => {
    body = request.json();
    return streamed(
      sse(
        {
          type: "message_start",
          message: {
            id: "m",
            type: "message",
            role: "assistant",
            content: [],
            model: "fixture-model",
            stop_reason: null,
            usage: { input_tokens: 1, output_tokens: 0 },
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
          delta: { type: "text_delta", text: "ok" },
        },
        {
          type: "message_delta",
          delta: { stop_reason: "end_turn" },
          usage: { output_tokens: 1 },
        },
        { type: "message_stop" },
      ),
    );
  });
  const tools = Array.from({ length: 37 }, (_, index) => ({
    type: "function",
    name: `tool_${index}`,
    strict: true,
    parameters: { type: "object", properties: {} },
  }));
  const response = await h.provider.call!({
    kind: "responses",
    model: "fixture-model",
    body: { input: "hello", tools, stream: true },
    headers: new Headers(),
    signal: new AbortController().signal,
    account: h.account,
  });
  await response.arrayBuffer();
  assert.equal(body.tools.length, 37);
  assert.ok(body.tools.every((tool: any) => !("strict" in tool)));
});

test("Anthropic accepts a trailing developer message", async () => {
  const h = setup((request) => {
    assert.equal(request.url, "https://api.anthropic.com/v1/messages");
    return streamed(
      sse(
        {
          type: "message_start",
          message: {
            id: "m",
            type: "message",
            role: "assistant",
            content: [],
            model: "fixture-model",
            stop_reason: null,
            usage: { input_tokens: 1, output_tokens: 0 },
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
          delta: { type: "text_delta", text: "ok" },
        },
        {
          type: "message_delta",
          delta: { stop_reason: "end_turn" },
          usage: { output_tokens: 1 },
        },
        { type: "message_stop" },
      ),
    );
  });
  const response = await h.provider.call!({
    kind: "responses",
    model: "fixture-model",
    body: {
      input: [
        { role: "user", content: "hello" },
        { role: "developer", content: "keep going" },
      ],
      stream: true,
    },
    headers: new Headers(),
    signal: new AbortController().signal,
    account: h.account,
  });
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

test("Anthropic refuses a malformed page after a good one", async () => {
  for (const body of [{}, { data: {} }, null]) {
    const h = setup((request) =>
      request.url.includes("after_id=")
        ? Response.json(body)
        : modelsPage([{ id: "fixture-a" }], true, "fixture-a"),
    );
    await assert.rejects(
      h.provider.listModels!(h.account, { asked: true }),
      /invalid_model_list/,
      JSON.stringify(body),
    );
  }
});
