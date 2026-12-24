import assert from "node:assert/strict";
import test, { mock } from "node:test";

import { createAnthropic } from "@ai-sdk/anthropic";
import { createDeepSeek } from "@ai-sdk/deepseek";
import { createGoogle } from "@ai-sdk/google";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type {
  LanguageModelV4,
  LanguageModelV4FinishReason,
  LanguageModelV4StreamPart,
  LanguageModelV4Usage,
} from "@ai-sdk/provider";
import { createXai } from "@ai-sdk/xai";

import { checkAnswer } from "../../test-support/requests";
import { toResponsesStream } from "./events";
import { decodeState } from "./provider-state";

type Part = LanguageModelV4StreamPart;

// Tools

const debug = mock.fn((_message: string, _details: object) => {});

const noUsage: LanguageModelV4Usage = {
  inputTokens: {
    total: undefined,
    noCache: undefined,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: undefined, text: undefined, reasoning: undefined },
};

const finish = (
  unified: LanguageModelV4FinishReason["unified"],
  raw?: string,
  usage = noUsage,
): Part => ({ type: "finish", finishReason: { unified, raw }, usage });

const text = (id: string, ...deltas: string[]): Part[] => [
  { type: "text-start", id },
  ...deltas.map((delta): Part => ({ type: "text-delta", id, delta })),
  { type: "text-end", id },
];

const thinking = (id: string, ...deltas: string[]): Part[] => [
  { type: "reasoning-start", id },
  ...deltas.map((delta): Part => ({ type: "reasoning-delta", id, delta })),
  { type: "reasoning-end", id },
];

const toolCall = (id: string, toolName: string, ...deltas: string[]): Part[] => [
  { type: "tool-input-start", id, toolName },
  ...deltas.map((delta): Part => ({ type: "tool-input-delta", id, delta })),
  { type: "tool-input-end", id },
  { type: "tool-call", toolCallId: id, toolName, input: deltas.join("") },
];

const streamOf = <T>(...chunks: T[]) =>
  new ReadableStream<T>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });

/** Every event of a stream, which has to be well-formed and end with [DONE]. */
async function eventsOf(stream: ReadableStream<Uint8Array>): Promise<any[]> {
  const written = await new Response(stream).text();
  const blocks = written.split("\n\n");
  assert.equal(blocks.pop(), "");
  assert.equal(blocks.pop(), "data: [DONE]");
  return blocks.map((block) => {
    const [, name, data] = /^event: (.+)\ndata: (.+)$/.exec(block) ?? [];
    const event = JSON.parse(data!);
    assert.equal(event.type, name);
    return event;
  });
}

const convert = (...parts: Part[]) =>
  eventsOf(
    toResponsesStream(streamOf(...parts), {
      model: "vendor/model",
      log: debug,
    }),
  );

/** The terminal event and its response. */
async function ending(...parts: Part[]) {
  const event = (await convert(...parts)).at(-1);
  return { type: event.type, response: event.response };
}

/** The events with generated ids named by order, to compare two streams. */
function comparable(events: any[]) {
  const names = new Map<string, string>();
  return JSON.parse(
    JSON.stringify(events).replaceAll(/item_[0-9a-f]{32}/g, (id) => {
      if (!names.has(id)) names.set(id, `item ${names.size}`);
      return names.get(id)!;
    }),
    (key, value) => (key === "created_at" || (key === "completed_at" && value) ? 0 : value),
  );
}

type FakeFetch = NonNullable<Exclude<Parameters<typeof createAnthropic>[0], undefined>["fetch"]>;

/** What a vendor's SDK makes of these bytes. */
async function sdkStream(
  make: (fetch: FakeFetch) => LanguageModelV4,
  body: BodyInit,
): Promise<ReadableStream<Part>> {
  const model = make(
    async () => new Response(body, { headers: { "content-type": "text/event-stream" } }),
  );
  const { stream } = await model.doStream({
    prompt: [{ role: "user", content: [{ type: "text", text: "SECRET" }] }],
  });
  return stream;
}

const sse = (...events: object[]) =>
  events
    .map(
      (event) =>
        ("type" in event ? `event: ${event.type}\n` : "") + `data: ${JSON.stringify(event)}\n\n`,
    )
    .join("");

const anthropic = (fetch: FakeFetch) =>
  createAnthropic({ apiKey: "fake", fetch })("claude-opus-5-6");
const google = (fetch: FakeFetch) => createGoogle({ apiKey: "fake", fetch })("gemini-3.8-flash");
const deepseek = (fetch: FakeFetch) => createDeepSeek({ apiKey: "fake", fetch })("deepseek-v4-pro");
const xai = (fetch: FakeFetch) => createXai({ apiKey: "fake", fetch })("grok-5");
const compatible = (fetch: FakeFetch) =>
  createOpenAICompatible({ name: "vendor", baseURL: "https://v.test", fetch })("some-model");

const anthropicStart = {
  type: "message_start",
  message: {
    id: "msg_01",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-6",
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 12, output_tokens: 1 },
  },
};
const anthropicText = [
  {
    type: "content_block_start",
    index: 0,
    content_block: { type: "text", text: "" },
  },
  {
    type: "content_block_delta",
    index: 0,
    delta: { type: "text_delta", text: "Half an ans" },
  },
];
const anthropicStop = (stop_reason: string | null) => [
  { type: "content_block_stop", index: 0 },
  {
    type: "message_delta",
    delta: { stop_reason, stop_sequence: null },
    usage: { output_tokens: 9 },
  },
  { type: "message_stop" },
];

// The events

test("text, thinking and a call come out in order, each item whole", async () => {
  const events = comparable(
    await convert(
      { type: "stream-start", warnings: [] },
      { type: "response-metadata", id: "resp_1" },
      ...thinking("0", "Hm", "m."),
      ...text("1", "Hel", "lo"),
      ...toolCall("c1", "read", '{"a"', ":1}"),
      finish("tool-calls", "tool_calls"),
    ),
  );
  assert.deepEqual(
    events.map(({ sequence_number }) => sequence_number),
    events.map((_event, index) => index),
  );
  assert.deepEqual(
    events
      .slice(1, -1)
      .map((event) => [
        event.type.replace("response.", ""),
        event.output_index,
        event.delta ?? event.text ?? event.arguments ?? event.item?.status,
      ]),
    [
      ["output_item.added", 0, "in_progress"],
      ["reasoning_summary_part.added", 0, undefined],
      ["reasoning_summary_text.delta", 0, "Hm"],
      ["reasoning_summary_text.delta", 0, "m."],
      ["reasoning_summary_text.done", 0, "Hmm."],
      ["reasoning_summary_part.done", 0, undefined],
      ["output_item.done", 0, "completed"],
      ["output_item.added", 1, "in_progress"],
      ["content_part.added", 1, undefined],
      ["output_text.delta", 1, "Hel"],
      ["output_text.delta", 1, "lo"],
      ["output_item.added", 2, "in_progress"],
      ["function_call_arguments.delta", 2, '{"a"'],
      ["function_call_arguments.delta", 2, ":1}"],
      ["output_text.done", 1, "Hello"],
      ["content_part.done", 1, undefined],
      ["output_item.done", 1, "completed"],
      ["function_call_arguments.done", 2, '{"a":1}'],
      ["output_item.done", 2, "completed"],
    ],
  );
  assert.equal(events[0].type, "response.created");
  const { type, response } = events.at(-1);
  assert.equal(type, "response.completed");
  const [thought, message, call] = response.output;
  assert.deepEqual(decodeState(thought.encrypted_content), {
    reasoning: [{ text: "Hmm." }],
  });
  delete thought.encrypted_content;
  assert.deepEqual(response, {
    id: "resp_1",
    object: "response",
    created_at: 0,
    completed_at: 0,
    status: "completed",
    model: "vendor/model",
    output: [
      {
        type: "reasoning",
        id: "item 0",
        status: "completed",
        summary: [{ type: "summary_text", text: "Hmm." }],
      },
      {
        type: "message",
        id: "item 1",
        role: "assistant",
        content: [{ type: "output_text", text: "Hello", annotations: [], logprobs: [] }],
        status: "completed",
      },
      {
        type: "function_call",
        id: "item 2",
        call_id: "c1",
        name: "read",
        arguments: '{"a":1}',
        status: "completed",
      },
    ],
    usage: null,
  });
  // The items close as the whole answer has them.
  const closed = events.filter(({ type }) => type === "response.output_item.done");
  assert.deepEqual(
    closed.slice(1).map(({ item }) => item),
    [message, call],
  );
});

test("parallel calls keep their order, ids and arguments apart", async () => {
  const [a, b] = [toolCall("c1", "read", '{"url":', '"a"}'), toolCall("c2", "read")];
  const events = await convert(a[0]!, b[0]!, ...a.slice(1), ...b.slice(1), finish("tool-calls"));
  const { type, response } = events.at(-1);
  assert.equal(type, "response.completed");
  assert.deepEqual(
    response.output.map((item: any) => [
      item.type,
      item.call_id,
      item.name,
      item.arguments,
      item.status,
    ]),
    [
      ["function_call", "c1", "read", '{"url":"a"}', "completed"],
      ["function_call", "c2", "read", "{}", "completed"],
    ],
  );
  assert.deepEqual(
    events
      .filter((event) => event.type === "response.output_item.done")
      .map((event) => [event.output_index, event.item.id]),
    response.output.map((item: any, index: number) => [index, item.id]),
  );
});

test("a call that arrives whole, or more complete than its deltas, is whole", async () => {
  const events = await convert(
    { type: "tool-call", toolCallId: "c1", toolName: "a", input: '{"x":1}' },
    { type: "tool-input-start", id: "c2", toolName: "b" },
    { type: "tool-input-delta", id: "c2", delta: '{"y"' },
    { type: "tool-call", toolCallId: "c2", toolName: "b", input: '{"y":2}' },
    finish("tool-calls"),
  );
  const argumentsOf = new Map<string, string>();
  for (const { type, item_id, delta } of events)
    if (type === "response.function_call_arguments.delta")
      argumentsOf.set(item_id, (argumentsOf.get(item_id) ?? "") + delta);
  const { output } = events.at(-1).response;
  assert.deepEqual(
    output.map((item: any) => item.arguments),
    ['{"x":1}', '{"y":2}'],
  );
  for (const item of output) assert.equal(argumentsOf.get(item.id), item.arguments);
});

test("a block's id may come back for a new block", async () => {
  // DeepSeek and OpenAI-compatible vendors call every block "reasoning-0".
  const { response } = await ending(
    ...thinking("reasoning-0", "one"),
    ...text("txt-0", "A"),
    ...thinking("reasoning-0", "two"),
    ...text("txt-0", "B"),
    finish("stop"),
  );
  assert.deepEqual(
    response.output.map((item: any) =>
      item.type === "reasoning" ? item.summary[0].text : item.content[0].text,
    ),
    ["one", "A", "two", "B"],
  );
});

test("a block that never held anything leaves no item", async () => {
  const events = await convert(
    ...thinking("0"),
    ...text("1", ""),
    ...text("2", "Hi"),
    finish("stop"),
  );
  const { output } = events.at(-1).response;
  assert.deepEqual(
    output.map((item: any) => item.type),
    ["message"],
  );
  assert.equal(events[1].output_index, 0);
});

// What goes back to the vendor

const stateIn = (item: any) => decodeState(item.encrypted_content);

test("a signature in an empty delta belongs to the whole thinking", async () => {
  const signed = (signature: string) => ({ anthropic: { signature } });
  const events = await convert(
    { type: "reasoning-start", id: "0" },
    {
      type: "reasoning-delta",
      id: "0",
      delta: "Let me ",
      providerMetadata: { anthropic: { estimatedTokens: 3 } },
    },
    {
      type: "reasoning-delta",
      id: "0",
      delta: "think.",
      providerMetadata: { anthropic: { estimatedTokens: 6 } },
    },
    {
      type: "reasoning-delta",
      id: "0",
      delta: "",
      providerMetadata: signed("s1"),
    },
    { type: "reasoning-end", id: "0" },
    {
      type: "reasoning-start",
      id: "1",
      providerMetadata: { anthropic: { redactedData: "r1" } },
    },
    { type: "reasoning-end", id: "1" },
    { type: "reasoning-start", id: "2" },
    {
      type: "reasoning-delta",
      id: "2",
      delta: "",
      providerMetadata: signed("s2"),
    },
    { type: "reasoning-end", id: "2" },
    ...text("3", "Done."),
    finish("stop"),
  );
  const { output } = events.at(-1).response;
  assert.deepEqual(output.slice(0, 3).map(stateIn), [
    {
      reasoning: [
        {
          text: "Let me think.",
          metadata: { anthropic: { estimatedTokens: 6, signature: "s1" } },
        },
      ],
    },
    {
      reasoning: [{ text: "", metadata: { anthropic: { redactedData: "r1" } } }],
    },
    { reasoning: [{ text: "", metadata: signed("s2") }] },
  ]);
  assert.deepEqual(
    output.slice(0, 3).map((item: any) => item.summary),
    [[{ type: "summary_text", text: "Let me think." }], [], []],
  );
  // Nothing opens a summary that has no text.
  assert.equal(
    events.filter(({ type }) => type === "response.reasoning_summary_part.added").length,
    1,
  );
  // The item closes with what the whole response says.
  assert.deepEqual(
    events
      .filter(({ type, item }) => type === "response.output_item.done" && item.type === "reasoning")
      .map(({ item }) => item),
    output.slice(0, 3),
  );
});

test("the end of a thinking block can bring what must go back", async () => {
  const { response } = await ending(
    {
      type: "reasoning-start",
      id: "r",
      providerMetadata: { xai: { itemId: "rs_1" } },
    },
    {
      type: "reasoning-delta",
      id: "r",
      delta: "Hm",
      providerMetadata: { xai: { itemId: "rs_1" } },
    },
    {
      type: "reasoning-delta",
      id: "r",
      delta: "m",
      providerMetadata: { xai: { itemId: "rs_1" } },
    },
    {
      type: "reasoning-end",
      id: "r",
      providerMetadata: {
        xai: { itemId: "rs_1", reasoningEncryptedContent: "sealed" },
      },
    },
    ...text("t", "Hi"),
    finish("stop"),
  );
  assert.deepEqual(stateIn(response.output[0]), {
    reasoning: [
      {
        text: "Hmm",
        metadata: {
          xai: { itemId: "rs_1", reasoningEncryptedContent: "sealed" },
        },
      },
    ],
  });
});

test("a second signature inside one thinking block signs another piece", async () => {
  const signed = (thoughtSignature: string) => ({
    google: { thoughtSignature },
  });
  const { response } = await ending(
    { type: "reasoning-start", id: "0", providerMetadata: signed("s1") },
    {
      type: "reasoning-delta",
      id: "0",
      delta: "one",
      providerMetadata: signed("s1"),
    },
    {
      type: "reasoning-delta",
      id: "0",
      delta: "two",
      providerMetadata: signed("s2"),
    },
    { type: "reasoning-end", id: "0" },
    ...text("1", "Hi"),
    finish("stop"),
  );
  assert.equal(response.output.length, 2);
  assert.deepEqual(stateIn(response.output[0]), {
    reasoning: [
      { text: "one", metadata: signed("s1") },
      { text: "two", metadata: signed("s2") },
    ],
  });
  assert.equal(response.output[0].summary[0].text, "onetwo");
});

test("an empty delta neither moves a signature nor adds a piece", async () => {
  const signed = (thoughtSignature: string) => ({
    google: { thoughtSignature },
  });
  const { response } = await ending(
    { type: "reasoning-start", id: "0" },
    {
      type: "reasoning-delta",
      id: "0",
      delta: "one",
      providerMetadata: signed("s1"),
    },
    {
      type: "reasoning-delta",
      id: "0",
      delta: "",
      providerMetadata: signed("s2"),
    },
    { type: "reasoning-delta", id: "0", delta: "" },
    { type: "reasoning-end", id: "0" },
    { type: "text-start", id: "1" },
    {
      type: "text-delta",
      id: "1",
      delta: "Hi",
      providerMetadata: signed("s3"),
    },
    { type: "text-delta", id: "1", delta: "" },
    { type: "text-end", id: "1" },
    finish("stop"),
  );
  const [thought, message, last] = response.output;
  assert.deepEqual(stateIn(thought), {
    reasoning: [
      { text: "one", metadata: signed("s1") },
      { text: "", metadata: signed("s2") },
    ],
  });
  assert.deepEqual(stateIn(last), {
    texts: { [message.id]: [{ length: 2, metadata: signed("s3") }] },
  });
});

test("metadata of texts and calls goes in one last reasoning item", async () => {
  const signed = (thoughtSignature: string) => ({
    google: { thoughtSignature },
  });
  const events = await convert(
    { type: "text-start", id: "0", providerMetadata: signed("s1") },
    // An emoji counts as two, as `string.length` does.
    {
      type: "text-delta",
      id: "0",
      delta: "On\u{1f600}",
      providerMetadata: signed("s1"),
    },
    { type: "text-delta", id: "0", delta: " and" },
    { type: "text-delta", id: "0", delta: " on" },
    {
      type: "text-delta",
      id: "0",
      delta: " two",
      providerMetadata: signed("s2"),
    },
    { type: "text-delta", id: "0", delta: "", providerMetadata: signed("s3") },
    { type: "text-end", id: "0" },
    ...toolCall("__proto__", "read", "{}").map(
      (part) => ({ ...part, providerMetadata: signed("s4") }) as Part,
    ),
    ...toolCall("c2", "read", "{}"),
    finish("tool-calls"),
  );
  const { output } = events.at(-1).response;
  assert.deepEqual(
    output.map((item: any) => item.type),
    ["message", "function_call", "function_call", "reasoning"],
  );
  assert.deepEqual(output[3].summary, []);
  const state = stateIn(output[3])!;
  assert.deepEqual(Object.keys(state).sort(), ["texts", "toolCalls"]);
  assert.deepEqual(Object.entries(state.toolCalls!), [["__proto__", signed("s4")]]);
  assert.deepEqual(state.texts, {
    [output[0].id]: [
      { length: 4, metadata: signed("s1") },
      { length: 7 },
      { length: 4, metadata: signed("s2") },
      { length: 0, metadata: signed("s3") },
    ],
  });
  assert.equal(output[0].content[0].text.length, 15);
  // It is an item like any other, and the last before the response closes.
  assert.deepEqual(
    events.slice(-3).map(({ type, output_index, item }) => [type, output_index, item?.id]),
    [
      ["response.output_item.added", 3, output[3].id],
      ["response.output_item.done", 3, output[3].id],
      ["response.completed", undefined, undefined],
    ],
  );
});

test("metadata on a text's start or end holds for the whole text", async () => {
  // Claude's compaction and citations.
  const compaction = { anthropic: { type: "compaction", signature: "s" } };
  const citations = { anthropic: { citations: [{ type: "page_location" }] } };
  const { response } = await ending(
    { type: "text-start", id: "0", providerMetadata: compaction },
    { type: "text-delta", id: "0", delta: "So " },
    { type: "text-delta", id: "0", delta: "far" },
    { type: "text-end", id: "0" },
    ...toolCall("c1", "read", "{}"),
    { type: "text-start", id: "1" },
    { type: "text-delta", id: "1", delta: "Ci" },
    { type: "text-delta", id: "1", delta: "ted" },
    { type: "text-end", id: "1", providerMetadata: citations },
    finish("stop"),
  );
  const [first, , second, last] = response.output;
  assert.deepEqual(stateIn(last), {
    texts: {
      [first.id]: [{ length: 6, metadata: compaction }],
      [second.id]: [{ length: 5, metadata: citations }],
    },
  });
});

test("a signature can come on any part of a call", async () => {
  const signed = { google: { thoughtSignature: "s" } };
  for (const index of [0, 1, 2, 3]) {
    const parts = toolCall("c1", "read", "{}");
    Object.assign(parts[index]!, { providerMetadata: signed });
    const { response } = await ending(...parts, finish("tool-calls"));
    assert.deepEqual(stateIn(response.output.at(-1)), {
      toolCalls: { c1: signed },
    });
  }
});

// The end

test("every finish reason ends the response as what it is", async () => {
  const some = text("0", "Hi");
  const cases: [Part[], string, unknown][] = [
    [[...some, finish("stop", "end_turn")], "completed", undefined],
    [[...toolCall("c", "read", "{}"), finish("tool-calls")], "completed", undefined],
    [[...some, finish("length")], "incomplete", "max_output_tokens"],
    [[...some, finish("content-filter")], "incomplete", "content_filter"],
    [[finish("content-filter", "SAFETY")], "incomplete", "content_filter"],
    [[...some, finish("other", "eos")], "completed", undefined],
    [[...toolCall("c", "read", "{}"), finish("other")], "completed", undefined],
    [[...some, finish("error")], "failed", undefined],
    [[...some, finish("interrupted")], "failed", undefined],
    [[finish("other", "OTHER")], "failed", undefined],
    // Thinking is not an answer.
    [[...thinking("0", "Hm"), finish("other", "OTHER")], "failed", undefined],
  ];
  for (const [parts, status, reason] of cases) {
    const { type, response } = await ending(...parts);
    const label = JSON.stringify(parts.at(-1));
    assert.equal(type, `response.${status}`, label);
    assert.equal(response.status, status, label);
    assert.equal(response.incomplete_details?.reason, reason, label);
    assert.equal(response.error != null, status === "failed", label);
    if (status === "failed") assert.deepEqual(response.output, [], label);
  }
});

test("what a token limit or a filter cut is marked incomplete", async () => {
  const { response } = await ending(
    ...text("0", "Hi"),
    // Claude's SDK closes a call that the limit cut.
    ...toolCall("c1", "write", '{"text":"Once upon'),
    { type: "tool-input-start", id: "c2", toolName: "write" },
    { type: "tool-input-delta", id: "c2", delta: '{"te' },
    finish("length", "max_tokens"),
  );
  assert.deepEqual(
    response.output.map((item: any) => [item.status, item.arguments]),
    [
      ["incomplete", undefined],
      ["incomplete", '{"text":"Once upon'],
      ["incomplete", '{"te'],
    ],
  );
});

test("a vendor's own word for a cut answer beats the SDK's", async () => {
  // xAI's SDK says `tool-calls` for any whole answer with a call, and `other`
  // for the statuses it does not know.
  const call = toolCall("c", "read", "{}");
  const cases: [string, LanguageModelV4FinishReason["unified"], string][] = [
    ["max_output_tokens", "tool-calls", "incomplete"],
    ["content_filter", "tool-calls", "incomplete"],
    ["incomplete", "other", "incomplete"],
    ["failed", "other", "failed"],
    ["cancelled", "other", "failed"],
    ["completed", "tool-calls", "completed"],
  ];
  for (const [raw, unified, status] of cases) {
    const { type } = await ending(...call, finish(unified, raw));
    assert.equal(type, `response.${status}`, raw);
  }
});

test("a word with a clear meaning beats the SDK's, whoever sent it", async () => {
  const call = toolCall("c", "read", "{}");
  const cut = {
    max_output_tokens: [
      "length",
      "max_tokens",
      "MAX_TOKENS",
      "max_output_tokens",
      "model_context_window_exceeded",
      "model_length",
    ],
    content_filter: [
      "content_filter",
      "content_filtered",
      "guardrail_intervened",
      "refusal",
      "sensitive",
      "SAFETY",
      "LANGUAGE",
      "MODEL_ARMOR",
      "IMAGE_PROHIBITED_CONTENT",
    ],
  };
  const failed = [
    "error",
    "failed",
    "cancelled",
    "abort",
    "network_error",
    "insufficient_system_resource",
    "schema_enforcement_failed",
    "malformed_model_output",
    "malformed_tool_use",
    "MALFORMED_FUNCTION_CALL",
    "MALFORMED_RESPONSE",
    "UNEXPECTED_TOOL_CALL",
    "TOO_MANY_TOOL_CALLS",
    "MISSING_THOUGHT_SIGNATURE",
  ];
  debug.mock.resetCalls();
  {
    for (const unified of ["other", "tool-calls", "stop"] as const) {
      for (const [reason, words] of Object.entries(cut))
        for (const raw of words) {
          const { type, response } = await ending(...call, finish(unified, raw));
          assert.equal(type, "response.incomplete", raw);
          assert.equal(response.incomplete_details.reason, reason, raw);
        }
      for (const raw of failed) {
        const { type, response } = await ending(...call, finish(unified, raw));
        assert.equal(type, "response.failed", raw);
        assert.match(response.error.message, new RegExp(raw));
      }
      for (const raw of ["incomplete", "repetition"]) {
        const { type, response } = await ending(...call, finish(unified, raw));
        assert.equal(type, "response.incomplete", raw);
        assert.equal(response.incomplete_details, null);
      }
    }
  }
});

test("a normal end stays one, and an unknown word is logged by name", async () => {
  debug.mock.resetCalls();
  {
    const call = toolCall("c", "read", "{}");
    for (const raw of [
      "stop",
      "STOP",
      "completed",
      "end_turn",
      "stop_sequence",
      "pause_turn",
      "tool_use",
      "tool_calls",
      "function_call",
      "requires_action",
    ]) {
      const { type } = await ending(...call, finish("tool-calls", raw));
      assert.equal(type, "response.completed", raw);
    }
    assert.equal(debug.mock.callCount(), 0);
    for (const raw of ["constructor", "OTHER", "eos_token", "compaction"]) {
      for (const unified of ["other", "tool-calls"] as const) {
        debug.mock.resetCalls();
        const { type } = await ending(...call, finish(unified, raw));
        assert.equal(type, "response.completed", raw);
        assert.match(JSON.stringify(debug.mock.calls[0]?.arguments), RegExp(raw));
      }
    }
    // Google's SDK says `content-filter` for a blocked prompt, whose word
    // means nothing by itself.
    const { type } = await ending(finish("content-filter", "OTHER"));
    assert.equal(type, "response.incomplete");
  }
});

test("a call that was begun and never finished does not count as an answer", async () => {
  const { type } = await ending(
    ...text("0", "Hi"),
    { type: "tool-input-start", id: "c1", toolName: "write" },
    { type: "tool-input-delta", id: "c1", delta: '{"te' },
    finish("stop"),
  );
  assert.equal(type, "response.failed");
});

test("a stream that ends without a finish fails", async () => {
  for (const parts of [
    [],
    text("0", "Half an ans"),
    [{ type: "text-start", id: "0" } as Part],
    toolCall("c", "read", "{}"),
  ]) {
    const { type, response } = await ending(...parts);
    assert.equal(type, "response.failed");
    assert.equal(response.error.code, "upstream_stream_error");
  }
});

test("an answer with nothing in it still has a message", async () => {
  const { type, response } = await ending(finish("stop"));
  assert.equal(type, "response.completed");
  assert.equal(response.output.length, 1);
  assert.equal(response.output[0].content[0].text, "");
});

// Failures

test("an error ends the stream there and stops the vendor", async () => {
  let cancelled = false;
  const parts = new ReadableStream<Part>({
    start(controller) {
      for (const part of text("0", "Half")) controller.enqueue(part);
      controller.enqueue({ type: "error", error: new Error("SECRET") });
      controller.enqueue(finish("stop"));
    },
    cancel() {
      cancelled = true;
    },
  });
  const events = await eventsOf(toResponsesStream(parts, { model: "m", log: debug }));
  assert.equal(events.at(-1).type, "response.failed");
  assert.equal(events.filter(({ response }) => response?.status !== undefined).length, 2);
  assert.equal(cancelled, true);
});

test("a connection that breaks fails the response", async () => {
  let first = true;
  const events = await eventsOf(
    toResponsesStream(
      new ReadableStream<Part>({
        pull(controller) {
          if (!first) throw new Error("SECRET");
          first = false;
          controller.enqueue({ type: "text-delta", id: "0", delta: "Half" });
        },
      }),
      { model: "m", log: debug },
    ),
  );
  assert.equal(events.at(-1).type, "response.failed");
  assert.doesNotMatch(JSON.stringify(events), /SECRET/);
});

test("a failure names what the vendor named and quotes nothing", async () => {
  const cases: [unknown, string, RegExp][] = [
    [
      {
        message: "SECRET",
        type: "overloaded_error",
        statusCode: 529,
        data: "SECRET",
      },
      "overloaded_error",
      /529/,
    ],
    [
      { message: "SECRET", type: "rate_limit_error", statusCode: 429 },
      "rate_limit_exceeded",
      /429/,
    ],
    [{ message: "SECRET", code: 429 }, "rate_limit_exceeded", /429/],
    // A vendor's own number is no HTTP status.
    [{ message: "SECRET", code: 1302 }, "upstream_stream_error", /failed$/],
    [{ message: "SECRET", statusCode: 200, code: 429 }, "rate_limit_exceeded", /status 429/],
    [
      { message: "SECRET", code: "insufficient_quota", statusCode: 429 },
      "insufficient_quota",
      /429/,
    ],
    [{ message: "SECRET", type: "invalid_request_error" }, "invalid_request_error", /./],
    [{ message: "SECRET", code: "SECRET words" }, "upstream_stream_error", /./],
    [
      Object.assign(new Error("SECRET"), {
        name: "AI_APICallError",
        requestBodyValues: { messages: ["SECRET"] },
        responseBody: "SECRET",
        cause: "SECRET",
      }),
      "upstream_stream_error",
      /AI_APICallError/,
    ],
    ["SECRET", "upstream_stream_error", /./],
    [undefined, "upstream_stream_error", /./],
  ];
  debug.mock.resetCalls();
  {
    for (const [error, code, message] of cases) {
      const { type, response } = await ending({ type: "error", error });
      assert.equal(type, "response.failed");
      assert.equal(response.error.code, code);
      assert.match(response.error.message, message);
      assert.doesNotMatch(JSON.stringify(response), /SECRET/);
    }
    assert.doesNotMatch(JSON.stringify(debug.mock.calls.map((call) => call.arguments)), /SECRET/);
  }
});

test("a finished answer does not wait for the connection to close", async () => {
  for (const after of [[], [{ type: "error", error: new Error("closed late") } as Part]]) {
    let cancelled = false;
    const stream = toResponsesStream(
      new ReadableStream<Part>({
        start(controller) {
          for (const part of [...text("0", "Hi"), finish("stop"), ...after])
            controller.enqueue(part);
        },
        cancel() {
          cancelled = true;
        },
      }),
      { model: "m", log: debug },
    );
    const open = new Promise<any[]>((resolve) =>
      setTimeout(resolve, 1000, [{ type: "still waiting" }]),
    );
    const events = await Promise.race([eventsOf(stream), open]);
    assert.equal(events.at(-1).type, "response.completed");
    assert.equal(cancelled, true);
  }
});

test("Claude's answer ends at message_stop, on an open connection", async () => {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        new TextEncoder().encode(
          sse(anthropicStart, ...anthropicText, ...anthropicStop("end_turn")),
        ),
      );
    },
  });
  const open = new Promise<any>((resolve) => setTimeout(resolve, 1000, { type: "still waiting" }));
  const stream = await sdkStream(anthropic, body);
  const last = await Promise.race([lastOf(stream), open]);
  assert.equal(last.type, "response.completed");
});

test("a reader that stops stops the vendor", async () => {
  let cancelledWith: unknown;
  const stream = toResponsesStream(
    new ReadableStream<Part>({
      start(controller) {
        controller.enqueue({ type: "text-delta", id: "0", delta: "Hi" });
      },
      cancel(reason) {
        cancelledWith = reason;
      },
    }),
    { model: "m", log: debug },
  );
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  while (!decoder.decode((await reader.read()).value).includes("delta"));
  // The vendor is silent now and the next read waits.
  const waiting = reader.read();
  await reader.cancel("stopped");
  assert.deepEqual(await waiting, { done: true, value: undefined });
  assert.equal(cancelledWith, "stopped");
});

test("parts that say nothing do not stall a waiting reader", async () => {
  const quiet: Part[] = [
    { type: "stream-start", warnings: [] },
    { type: "ping" },
    { type: "raw", rawValue: "SECRET" },
    { type: "text-start", id: "0" },
  ];
  let next = 0;
  const all = [...quiet, ...quiet, ...text("1", "Hi"), finish("stop")];
  const events = await eventsOf(
    toResponsesStream(
      new ReadableStream<Part>({
        async pull(controller) {
          await new Promise((resolve) => setTimeout(resolve, 1));
          if (next === all.length) controller.close();
          else controller.enqueue(all[next++]!);
        },
      }),
      { model: "m", log: debug },
    ),
  );
  assert.equal(events.at(-1).type, "response.completed");
  assert.doesNotMatch(JSON.stringify(events), /SECRET/);
});

// Usage, and what is left out

test("usage says only what the vendor counted", async () => {
  const usageOf = async (usage: LanguageModelV4Usage) =>
    (await ending(...text("0", "Hi"), finish("stop", "stop", usage))).response.usage;
  const usage = (
    [input, cacheRead]: (number | undefined)[],
    [output, reasoning]: (number | undefined)[],
  ): LanguageModelV4Usage => ({
    inputTokens: {
      ...noUsage.inputTokens,
      total: input,
      cacheRead,
    },
    outputTokens: { ...noUsage.outputTokens, total: output, reasoning },
  });
  assert.deepEqual(await usageOf(usage([100, 80], [20, 5])), {
    input_tokens: 100,
    output_tokens: 20,
    total_tokens: 120,
    input_tokens_details: { cached_tokens: 80 },
    output_tokens_details: { reasoning_tokens: 5 },
  });
  const plain = { input_tokens: 100, output_tokens: 20, total_tokens: 120 };
  assert.deepEqual(await usageOf(usage([100], [20])), plain);
  // Most SDKs say 0 where the vendor said nothing.
  assert.deepEqual(await usageOf(usage([100, 0], [20, 0])), plain);
  assert.deepEqual(await usageOf(usage([100], [])), { input_tokens: 100 });
  // An answer without an input count: it was not free, it was not counted.
  for (const input of [undefined, 0])
    assert.deepEqual(await usageOf(usage([input], [20])), {
      output_tokens: 20,
    });
  assert.equal(await usageOf(noUsage), null);
  assert.equal(await usageOf(usage([0, 0], [0, 0])), null);
});

test("a hosted tool that starts without its mark is never heard of", async () => {
  debug.mock.resetCalls();
  {
    const hosted = (id: string, ...rest: Part[]): Part[] => [
      { type: "tool-input-start", id, toolName: "image_generation" },
      { type: "tool-input-delta", id, delta: "{}" },
      { type: "tool-input-end", id },
      {
        type: "tool-call",
        toolCallId: id,
        toolName: "image_generation",
        input: "{}",
        providerExecuted: true,
      },
      ...rest,
    ];
    const events = await convert(
      ...hosted("h1"),
      ...toolCall("c1", "read", '{"a"', ":1}"),
      ...hosted("h2"),
      ...text("0", "Hi"),
      finish("tool-calls"),
    );
    const { type, response } = events.at(-1);
    assert.equal(type, "response.completed");
    assert.deepEqual(
      response.output.map((item: any) => item.call_id ?? item.type),
      ["c1", "message"],
    );
    // Athena would run a call it was told of and does not find at the end.
    assert.doesNotMatch(JSON.stringify(events), /image_generation|h1|h2/);
    assert.deepEqual(
      events
        .filter((event) => event.type === "response.output_item.done")
        .map((event) => event.output_index),
      [0, 1],
    );
  }
});

test("a call is told of while its arguments still come", async () => {
  const [start, first, second] = toolCall("c1", "write", '{"a"', ":1", "}");
  const parts = new ReadableStream<Part>({
    start(controller) {
      for (const part of [start!, first!, second!]) controller.enqueue(part);
    },
  });
  const reader = toResponsesStream(parts, {
    model: "m",
    log: debug,
  }).getReader();
  const decoder = new TextDecoder();
  let seen = "";
  while (!seen.includes('":1"')) seen += decoder.decode((await reader.read()).value);
  assert.match(seen, /response.output_item.added/);
  await reader.cancel();
});

test("what the vendor ran itself, sources and files are left out and counted", async () => {
  debug.mock.resetCalls();
  {
    const { response } = await ending(
      {
        type: "tool-input-start",
        id: "h1",
        toolName: "web_search",
        providerExecuted: true,
      },
      { type: "tool-input-delta", id: "h1", delta: '{"q":"SECRET"}' },
      { type: "tool-input-end", id: "h1" },
      {
        type: "tool-call",
        toolCallId: "h1",
        toolName: "web_search",
        input: '{"q":"SECRET"}',
        providerExecuted: true,
      },
      {
        type: "tool-result",
        toolCallId: "h1",
        toolName: "web_search",
        result: "SECRET",
      },
      {
        type: "source",
        sourceType: "url",
        id: "s1",
        url: "https://SECRET.test",
      },
      {
        type: "source",
        sourceType: "url",
        id: "s2",
        url: "https://SECRET.test",
      },
      {
        type: "file",
        mediaType: "image/png",
        data: { type: "data", data: "SECRET" },
      },
      ...text("0", "Hi"),
      finish("other", "EOS"),
    );
    assert.deepEqual(
      response.output.map((item: any) => item.type),
      ["message"],
    );
    const logged = JSON.stringify(debug.mock.calls.map((call) => call.arguments));
    assert.doesNotMatch(logged, /SECRET/);
    assert.match(logged, /"source":2/);
    assert.match(logged, /"file":1/);
    assert.match(logged, /"tool-call":1/);
    assert.match(logged, /EOS/);
    debug.mock.resetCalls();
    await ending(...text("0", "Hi"), finish("stop", "stop"));
    assert.equal(debug.mock.callCount(), 0);
  }
});

// The vendors' own bytes

const lastOf = async (stream: ReadableStream<Part>) =>
  (await eventsOf(toResponsesStream(stream, { model: "m", log: debug }))).at(-1);

test("a connection the vendor lost never looks complete", async () => {
  const chat = (delta: object) => ({
    id: "1",
    object: "chat.completion.chunk",
    choices: [{ index: 0, delta, finish_reason: null }],
  });
  const cut: [string, (fetch: FakeFetch) => LanguageModelV4, string][] = [
    ["Anthropic", anthropic, sse(anthropicStart, ...anthropicText)],
    ["Google", google, sse({ candidates: [{ content: { parts: [{ text: "Half an ans" }] } }] })],
    ["DeepSeek", deepseek, sse(chat({ content: "Half an ans" }))],
    ["OpenAI-compatible", compatible, sse(chat({ content: "Half an ans" }))],
    [
      "xAI",
      xai,
      sse({
        type: "response.output_text.delta",
        item_id: "m1",
        output_index: 0,
        content_index: 0,
        delta: "Half an ans",
      }),
    ],
  ];
  for (const [name, make, body] of cut) {
    const last = await lastOf(await sdkStream(make, body));
    assert.equal(last.type, "response.failed", name);
  }
});

test("Claude's refusal and its token limit are not normal ends", async () => {
  const ended = async (reason: string) =>
    lastOf(
      await sdkStream(anthropic, sse(anthropicStart, ...anthropicText, ...anthropicStop(reason))),
    );
  const done = await ended("end_turn");
  assert.equal(done.type, "response.completed");
  assert.equal(done.response.id, "msg_01");
  assert.deepEqual(done.response.usage, {
    input_tokens: 12,
    output_tokens: 9,
    total_tokens: 21,
  });
  for (const [reason, said] of [
    ["max_tokens", "max_output_tokens"],
    ["model_context_window_exceeded", "max_output_tokens"],
    ["refusal", "content_filter"],
  ]) {
    const last = await ended(reason!);
    assert.equal(last.type, "response.incomplete", reason);
    assert.equal(last.response.incomplete_details.reason, said, reason);
  }
});

test("a refusal in an OpenAI-compatible answer is not a normal end", async () => {
  const last = await lastOf(
    await sdkStream(
      compatible,
      sse(
        { choices: [{ index: 0, delta: { refusal: "I can't help." } }] },
        { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      ),
    ),
  );
  assert.equal(last.type, "response.incomplete");
  assert.equal(last.response.incomplete_details.reason, "content_filter");
});

test("a vendor's own word survives an SDK that does not know it", async () => {
  debug.mock.resetCalls();
  {
    const ended = async (word: string) =>
      lastOf(
        await sdkStream(
          compatible,
          sse(
            { choices: [{ index: 0, delta: { content: "Half an ans" } }] },
            { choices: [{ index: 0, delta: {}, finish_reason: word }] },
          ),
        ),
      );
    for (const [word, status, reason] of [
      ["sensitive", "incomplete", "content_filter"],
      ["max_tokens", "incomplete", "max_output_tokens"],
      ["model_context_window_exceeded", "incomplete", "max_output_tokens"],
      ["network_error", "failed"],
      ["error", "failed"],
      ["eos", "completed"],
    ] as const) {
      const { type, response } = await ended(word);
      assert.equal(type, `response.${status}`, word);
      assert.equal(response.incomplete_details?.reason, reason, word);
    }
    for (const [word, status] of [
      ["MALFORMED_RESPONSE", "failed"],
      ["LANGUAGE", "incomplete"],
      ["STOP", "completed"],
    ]) {
      const last = await lastOf(
        await sdkStream(
          google,
          sse({
            candidates: [{ content: { parts: [{ text: "Hi" }] }, finishReason: word }],
          }),
        ),
      );
      assert.equal(last.type, `response.${status}`, word);
    }
  }
});

test("xAI's hosted image tool does not fail the answer", async () => {
  debug.mock.resetCalls();
  {
    const last = await lastOf(
      await sdkStream(
        xai,
        sse(
          {
            type: "response.image_generation_call.in_progress",
            item_id: "ig_1",
            output_index: 0,
          },
          {
            type: "response.output_text.delta",
            item_id: "m1",
            output_index: 1,
            content_index: 0,
            delta: "Here.",
          },
          {
            type: "response.completed",
            response: {
              id: "r",
              object: "response",
              model: "grok-5",
              status: "completed",
              output: [],
            },
          },
        ),
      ),
    );
    assert.equal(last.type, "response.completed");
    assert.deepEqual(
      last.response.output.map((item: any) => item.type),
      ["message"],
    );
  }
});

test("an error in the vendor's stream fails the response", async () => {
  debug.mock.resetCalls();
  {
    const error = { type: "overloaded_error", message: "SECRET" };
    const last = await lastOf(
      await sdkStream(anthropic, sse(anthropicStart, ...anthropicText, { type: "error", error })),
    );
    assert.equal(last.type, "response.failed");
    assert.equal(last.response.error.code, "overloaded_error");
    // An event the SDK cannot read, whose error quotes it.
    const broken = await lastOf(
      await sdkStream(google, sse({ candidates: "SECRET" }, { candidates: [] })),
    );
    assert.equal(broken.type, "response.failed");
    assert.doesNotMatch(JSON.stringify([last, broken]), /SECRET/);
    assert.doesNotMatch(JSON.stringify(debug.mock.calls.map((call) => call.arguments)), /SECRET/);
  }
});

test("stopping the reader closes the vendor's connection", async () => {
  for (const [name, make, event] of [
    ["Anthropic", anthropic, sse(anthropicStart, ...anthropicText)],
    ["Google", google, sse({ candidates: [{ content: { parts: [{ text: "Hi" }] } }] })],
  ] as const) {
    const closed = Promise.withResolvers<string>();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(event));
      },
      cancel() {
        closed.resolve("closed");
      },
    });
    const stream = toResponsesStream(await sdkStream(make, body), {
      model: "m",
    });
    const reader = stream.getReader();
    await reader.read();
    await reader.cancel();
    // Anthropic's SDK passes it on a moment later.
    const open = new Promise((resolve) => setTimeout(resolve, 1000, "open"));
    assert.equal(await Promise.race([closed.promise, open]), "closed", name);
  }
});

test("an answer with thinking, text and calls is the saved one", async () => {
  const saved = await checkAnswer("text-thinking-calls", () =>
    toResponsesStream(
      streamOf<Part>(
        ...thinking("0", "Hm", "m"),
        ...text("1", "Hel", "lo"),
        ...toolCall("c1", "read", '{"url"', ':"a"}'),
        {
          type: "tool-call",
          toolCallId: "c2",
          toolName: "read",
          input: "{}",
          providerMetadata: { google: { thoughtSignature: "s" } },
        },
        finish("tool-calls"),
      ),
      { model: "m", log: debug },
    ),
  );
  const deltas = (type: string) =>
    saved.filter((event) => event.type === type).map(({ delta }) => delta);
  assert.deepEqual(deltas("response.output_text.delta"), ["Hel", "lo"]);
  assert.deepEqual(deltas("response.reasoning_summary_text.delta"), ["Hm", "m"]);
  const { output } = saved.at(-1)!.response;
  assert.equal(output[1].content[0].text, "Hello");
  assert.deepEqual(
    output
      .filter((item: any) => item.type === "function_call")
      .map((item: any) => [item.call_id, item.name, item.arguments]),
    [
      ["c1", "read", '{"url":"a"}'],
      ["c2", "read", "{}"],
    ],
  );
});

test("a stream failure keeps both the vendor's code and type", async () => {
  const { response } = await ending({
    type: "error",
    error: { type: "invalid_request_error", code: "context_length_exceeded" },
  });
  assert.equal(response.error.code, "context_length_exceeded");
  assert.equal(response.error.type, "invalid_request_error");
});

test("usage carries cache writes to the usage reader", async () => {
  const usage: LanguageModelV4Usage = {
    inputTokens: {
      ...noUsage.inputTokens,
      total: 100,
      cacheRead: 30,
      cacheWrite: 20,
    },
    outputTokens: { ...noUsage.outputTokens, total: 10 },
  };
  const { response } = await ending(...text("0", "Hi"), finish("stop", "stop", usage));
  assert.deepEqual(response.usage.input_tokens_details, {
    cached_tokens: 30,
    cache_write_tokens: 20,
  });
});
