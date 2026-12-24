import assert from "node:assert/strict";
import test from "node:test";

import { createAnthropic } from "@ai-sdk/anthropic";
import { createDeepSeek } from "@ai-sdk/deepseek";
import { createGoogle } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { createMiniMax } from "@ai-sdk/minimax";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModelV4, LanguageModelV4CallOptions } from "@ai-sdk/provider";
import { createXai } from "@ai-sdk/xai";

import { checkAnswer, readRequest } from "../../test-support/requests";
import { toResponsesStream } from "./events";
import { toCallOptions } from "./request";
import { answerResponses, type VendorCall } from "./responses";
import type { VendorRules } from "./rules";

/**
 * One turn goes round: the vendor's bytes through its real SDK and this
 * folder's conversion give the saved answer; the saved request, which Athena
 * makes from that answer for the next turn, goes through the request conversion
 * and the SDK again. `test-support/requests.ts` says who saves what.
 */

type FakeFetch = NonNullable<Exclude<Parameters<typeof createAnthropic>[0], undefined>["fetch"]>;
type Json = Record<string, any>;

interface Vendor {
  make(fetch: FakeFetch): LanguageModelV4;
  /** The name of the saved answer and of the request that follows it. */
  sample: string;
  /** The turn as the vendor streams it. */
  stream: Json[];
  /** The assistant's part of the second request's prompt. */
  prompt: Json[];
  /** Finds that turn in the body the vendor receives, and what it must be. */
  sent(body: Json): unknown;
  wire: unknown;
}

const rules: VendorRules = {
  toolChoice: "any",
  structuredOutput: "schema",
  sampling: true,
  images: true,
  files: false,
  strictTools: false,
};

const tools = [
  {
    name: "read",
    description: "Read a page",
    parameters: {
      type: "object" as const,
      properties: { url: { type: "string" as const } },
    },
  },
];
const asked = {
  role: "user" as const,
  content: [{ type: "text" as const, text: "go" }],
};
const callPart = (toolCallId: string, url: string, providerOptions?: Json) => ({
  type: "tool-call",
  toolCallId,
  toolName: "read",
  input: { url },
  ...(providerOptions && { providerOptions }),
});

// What the vendors answer

const chatChunk = (delta: Json, finish_reason: string | null = null): Json => ({
  id: "chatcmpl-1",
  object: "chat.completion.chunk",
  created: 1766460000,
  model: "vendor-model",
  choices: [{ index: 0, delta, finish_reason }],
});
const chatCall = (id: string, args: string, more: Json = {}): Json => ({
  id,
  type: "function",
  function: { name: "read", arguments: args },
  ...more,
});
/** A Chat Completions vendor whose reasoning is in this field. */
function chatTurn(field: string, more: Json = {}) {
  const usage = { prompt_tokens: 50, completion_tokens: 20, total_tokens: 70 };
  return {
    stream: [
      chatChunk({ role: "assistant", content: null, [field]: "The user " }),
      chatChunk({ [field]: "wants two pages." }),
      chatChunk({ content: "Reading " }),
      chatChunk({ content: "both." }),
      chatChunk({
        tool_calls: [{ index: 0, ...chatCall("c1", "", more) }],
      }),
      chatChunk({
        tool_calls: [{ index: 0, function: { arguments: '{"url":' } }],
      }),
      chatChunk({
        tool_calls: [{ index: 0, function: { arguments: '"a"}' } }],
      }),
      chatChunk({
        tool_calls: [{ index: 1, ...chatCall("c2", '{"url":"b"}') }],
      }),
      { ...chatChunk({}, "tool_calls"), usage },
    ],
  };
}
const chatWire = (field: string, more: Json = {}) => ({
  role: "assistant",
  content: "Reading both.",
  [field]: "The user wants two pages.",
  tool_calls: [chatCall("c1", '{"url":"a"}', more), chatCall("c2", '{"url":"b"}')],
});
const chatPrompt = (first?: Json) => [
  { type: "reasoning", text: "The user wants two pages." },
  { type: "text", text: "Reading both." },
  callPart("c1", "a", first),
  callPart("c2", "b"),
];
const chatSent = (body: Json) =>
  body.messages.find((message: Json) => message.role === "assistant");

// Long, and with the characters base64 has and base64url has not.
const CLAUDE_SIGNATURE = `EqQB${"Ck+/8Aw".repeat(60)}==`;
const REDACTED = `EmwK${"Ag/+x9".repeat(40)}=`;
const claudeBlocks = [
  {
    type: "thinking",
    thinking: "Two pages. \u{1f914} Read both.",
    signature: CLAUDE_SIGNATURE,
  },
  { type: "redacted_thinking", data: REDACTED },
  { type: "text", text: "Reading both." },
  {
    type: "tool_use",
    id: "toolu_1",
    name: "read",
    input: { url: "a" },
    caller: { type: "direct" },
  },
  { type: "tool_use", id: "toolu_2", name: "read", input: { url: "b" } },
];
const claudeMessage = {
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "claude-opus-5-6",
  stop_sequence: null,
};
const blockDelta = (index: number, delta: Json) => ({
  type: "content_block_delta",
  index,
  delta,
});
const claude = {
  stream: [
    {
      type: "message_start",
      message: {
        ...claudeMessage,
        content: [],
        stop_reason: null,
        usage: {
          input_tokens: 10,
          cache_read_input_tokens: 40,
          output_tokens: 1,
        },
      },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "thinking", thinking: "", signature: "" },
    },
    { type: "ping" },
    blockDelta(0, { type: "thinking_delta", thinking: "Two pages. " }),
    blockDelta(0, {
      type: "thinking_delta",
      thinking: "\u{1f914} Read both.",
    }),
    blockDelta(0, { type: "signature_delta", signature: CLAUDE_SIGNATURE }),
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: claudeBlocks[1] },
    { type: "content_block_stop", index: 1 },
    {
      type: "content_block_start",
      index: 2,
      content_block: { type: "text", text: "" },
    },
    blockDelta(2, { type: "text_delta", text: "Reading " }),
    blockDelta(2, { type: "text_delta", text: "both." }),
    { type: "content_block_stop", index: 2 },
    {
      type: "content_block_start",
      index: 3,
      content_block: { ...claudeBlocks[3], input: {} },
    },
    blockDelta(3, { type: "input_json_delta", partial_json: "" }),
    blockDelta(3, { type: "input_json_delta", partial_json: '{"url":' }),
    blockDelta(3, { type: "input_json_delta", partial_json: '"a"}' }),
    { type: "content_block_stop", index: 3 },
    {
      type: "content_block_start",
      index: 4,
      content_block: { ...claudeBlocks[4], input: {} },
    },
    blockDelta(4, { type: "input_json_delta", partial_json: '{"url":"b"}' }),
    { type: "content_block_stop", index: 4 },
    {
      type: "message_delta",
      delta: { stop_reason: "tool_use", stop_sequence: null },
      usage: { output_tokens: 30 },
    },
    { type: "message_stop" },
  ],
  prompt: [
    {
      type: "reasoning",
      text: "Two pages. \u{1f914} Read both.",
      providerOptions: { anthropic: { signature: CLAUDE_SIGNATURE } },
    },
    {
      type: "reasoning",
      text: "",
      providerOptions: { anthropic: { redactedData: REDACTED } },
    },
    { type: "text", text: "Reading both." },
    callPart("toolu_1", "a", { anthropic: { caller: { type: "direct" } } }),
    callPart("toolu_2", "b"),
  ],
  sent: (body: Json) => body.messages.find((message: Json) => message.role === "assistant").content,
  wire: claudeBlocks,
};

const geminiParts = [
  { text: "The user wants two pages.", thought: true },
  { text: "Reading ", thoughtSignature: "CoQBa+/1==" },
  { text: "both.", thoughtSignature: "CoQBa+/2==" },
  {
    functionCall: { id: "f1", name: "read", args: { url: "a" } },
    thoughtSignature: "CoQBa+/3==",
  },
  { functionCall: { id: "f2", name: "read", args: { url: "b" } } },
];
const geminiAnswer = (parts: Json[], finishReason?: string): Json => ({
  responseId: "gem-1",
  modelVersion: "gemini-3.8-flash",
  candidates: [
    {
      index: 0,
      content: { role: "model", parts },
      ...(finishReason && { finishReason }),
    },
  ],
  usageMetadata: {
    promptTokenCount: 50,
    cachedContentTokenCount: 40,
    candidatesTokenCount: 20,
    thoughtsTokenCount: 10,
    totalTokenCount: 80,
  },
});
const thought = (n: number) => ({
  google: { thoughtSignature: `CoQBa+/${n}==` },
});

const grokItems = [
  {
    type: "reasoning",
    id: "rs_1",
    summary: [{ type: "summary_text", text: "Two pages." }],
    status: "completed",
    encrypted_content: "AbC+/9==",
  },
  {
    type: "message",
    id: "msg_1",
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text: "Reading both.", annotations: [] }],
  },
  {
    type: "function_call",
    id: "fc_1",
    call_id: "c1",
    name: "read",
    arguments: '{"url":"a"}',
    status: "completed",
  },
  {
    type: "function_call",
    id: "fc_2",
    call_id: "c2",
    name: "read",
    arguments: '{"url":"b"}',
    status: "completed",
  },
];
const grokResponse = (more: Json): Json => ({
  id: "resp_1",
  object: "response",
  created_at: 1766460000,
  model: "grok-5",
  ...more,
});
const grokUsage = { input_tokens: 50, output_tokens: 20, total_tokens: 70 };

const sealed = { google: { thought_signature: "Sig+/==" } };

const vendors: Record<string, Vendor> = {
  Anthropic: {
    sample: "anthropic",
    make: (fetch) => createAnthropic({ apiKey: "fake", fetch })("claude-opus-5-6"),
    ...claude,
  },
  // Its SDK is Anthropic's, under another name.
  MiniMax: {
    sample: "minimax",
    make: (fetch) => createMiniMax({ apiKey: "fake", fetch })("MiniMax-M4"),
    ...claude,
  },
  Google: {
    sample: "google",
    make: (fetch) => createGoogle({ apiKey: "fake", fetch })("gemini-3.8-flash"),
    stream: [
      geminiAnswer([geminiParts[0]!]),
      geminiAnswer([geminiParts[1]!]),
      geminiAnswer([geminiParts[2]!]),
      geminiAnswer([geminiParts[3]!, geminiParts[4]!], "STOP"),
    ],
    prompt: [
      { type: "reasoning", text: "The user wants two pages." },
      { type: "text", text: "Reading ", providerOptions: thought(1) },
      { type: "text", text: "both.", providerOptions: thought(2) },
      callPart("f1", "a", thought(3)),
      callPart("f2", "b"),
    ],
    sent: (body) => body.contents.find((message: Json) => message.role === "model").parts,
    wire: geminiParts,
  },
  DeepSeek: {
    sample: "deepseek",
    make: (fetch) => createDeepSeek({ apiKey: "fake", fetch })("deepseek-v4-pro"),
    ...chatTurn("reasoning_content"),
    prompt: chatPrompt(),
    sent: chatSent,
    wire: chatWire("reasoning_content"),
  },
  "OpenAI-compatible": {
    sample: "openai-compatible",
    make: (fetch) =>
      createOpenAICompatible({
        name: "vendor",
        baseURL: "https://vendor.test/v1",
        fetch,
      })("some-model"),
    ...chatTurn("reasoning_content", { extra_content: sealed }),
    prompt: chatPrompt({ vendor: { thoughtSignature: "Sig+/==" } }),
    sent: chatSent,
    wire: chatWire("reasoning_content", { extra_content: sealed }),
  },
  Groq: {
    sample: "groq",
    make: (fetch) => createGroq({ apiKey: "fake", fetch })("some-model"),
    ...chatTurn("reasoning"),
    prompt: chatPrompt(),
    sent: chatSent,
    wire: chatWire("reasoning"),
  },
  xAI: {
    sample: "xai",
    make: (fetch) => createXai({ apiKey: "fake", fetch })("grok-5"),
    stream: [
      {
        type: "response.created",
        response: grokResponse({ status: "in_progress", output: [] }),
      },
      {
        type: "response.reasoning_summary_part.added",
        item_id: "rs_1",
        output_index: 0,
        summary_index: 0,
        part: { type: "summary_text", text: "" },
      },
      ...["Two ", "pages."].map((delta) => ({
        type: "response.reasoning_summary_text.delta",
        item_id: "rs_1",
        output_index: 0,
        summary_index: 0,
        delta,
      })),
      {
        type: "response.output_item.done",
        output_index: 0,
        item: grokItems[0],
      },
      ...["Reading ", "both."].map((delta) => ({
        type: "response.output_text.delta",
        item_id: "msg_1",
        output_index: 1,
        content_index: 0,
        delta,
      })),
      {
        type: "response.output_item.done",
        output_index: 1,
        item: grokItems[1],
      },
      ...[2, 3].flatMap((index) => [
        {
          type: "response.output_item.added",
          output_index: index,
          item: { ...grokItems[index], arguments: "", status: "in_progress" },
        },
        {
          type: "response.function_call_arguments.delta",
          item_id: grokItems[index]!.id,
          output_index: index,
          delta: grokItems[index]!.arguments,
        },
        {
          type: "response.output_item.done",
          output_index: index,
          item: grokItems[index],
        },
      ]),
      {
        type: "response.completed",
        response: grokResponse({
          status: "completed",
          output: grokItems,
          usage: grokUsage,
        }),
      },
    ],
    prompt: [
      {
        type: "reasoning",
        text: "Two pages.",
        providerOptions: {
          xai: { itemId: "rs_1", reasoningEncryptedContent: "AbC+/9==" },
        },
      },
      { type: "text", text: "Reading both." },
      callPart("c1", "a"),
      callPart("c2", "b"),
    ],
    sent: (body) =>
      body.input
        .filter((item: Json) => item.type === "reasoning")
        .map(({ id, summary, encrypted_content }: Json) => ({
          id,
          summary,
          encrypted_content,
        })),
    wire: [
      {
        id: "rs_1",
        summary: [{ type: "summary_text", text: "Two pages." }],
        encrypted_content: "AbC+/9==",
      },
    ],
  },
};

// The way round

const firstCall: LanguageModelV4CallOptions = {
  prompt: [asked],
  tools: tools.map(({ parameters, ...tool }) => ({
    type: "function",
    ...tool,
    inputSchema: parameters,
  })),
};

const answering =
  (body: string, type: string): FakeFetch =>
  async () =>
    new Response(body, { headers: { "content-type": type } });

const sse = (events: Json[]) =>
  events
    .map(
      (event) =>
        (event.type ? `event: ${event.type}\n` : "") + `data: ${JSON.stringify(event)}\n\n`,
    )
    .join("");

async function streamed({ make, stream }: Vendor, model: string) {
  const result = await make(answering(sse(stream), "text/event-stream")).doStream(firstCall);
  return toResponsesStream(result.stream, { model, log() {} });
}

/** The answer to a caller that does not want a stream. */
async function whole({ make, stream }: Vendor, model: string): Promise<Json> {
  const response = await answerResponses(
    {
      model,
      body: {
        input: "go",
        tools: tools.map((tool) => ({ type: "function", ...tool })),
      },
      headers: new Headers(),
      signal: new AbortController().signal,
      end() {},
      link: {} as VendorCall["link"],
      log() {},
      report() {},
    },
    {
      language: () => make(answering(sse(stream), "text/event-stream")),
      rules,
    },
  );
  return response.json() as Promise<Json>;
}

const callOptions = (body: Json) =>
  toCallOptions(body, {
    rules,
    headers: new Headers(),
    signal: new AbortController().signal,
    supportedUrls: {},
  });

const turnIn = ({ prompt }: LanguageModelV4CallOptions) =>
  prompt.filter(({ role }) => role === "assistant").map((m) => m.content);

/** The body the vendor receives. */
async function wire({ make }: Vendor, options: LanguageModelV4CallOptions) {
  let body: Json = {};
  const model = make(async (_url, init) => {
    body = JSON.parse(String(init?.body));
    return new Response("", { status: 418 });
  });
  await assert.rejects(async () => model.doStream(options), {
    statusCode: 418,
  });
  return body;
}

for (const [name, vendor] of Object.entries(vendors)) {
  test(`${name} gets back what it sent, streamed`, async () => {
    await checkAnswer(vendor.sample, () => streamed(vendor, "m"));
    const { options, downgraded } = callOptions(readRequest(vendor.sample));
    assert.deepEqual(turnIn(options), [vendor.prompt]);
    assert.equal(downgraded.includes("reasoning"), false);
    assert.deepEqual(vendor.sent(await wire(vendor, options)), vendor.wire);
  });

  test(`${name} gets back the same from a whole answer`, async () => {
    const response = await whole(vendor, "m");
    assert.equal(response.status, "completed");
    const { options } = callOptions({
      input: [
        { role: "user", content: "go" },
        ...response.output,
        ...response.output
          .filter((item: Json) => item.type === "function_call")
          .map(({ call_id }: Json) => ({
            type: "function_call_output",
            call_id,
            output: "result",
          })),
      ],
    });
    assert.deepEqual(turnIn(options), [vendor.prompt]);
  });
}

test("another model or another account does not get the first one's state", () => {
  // The answer of `google.answer.json`, followed by a request to another model.
  const { options } = callOptions(readRequest("google-other-model"));
  assert.deepEqual(turnIn(options), [
    [{ type: "text", text: "Reading both." }, callPart("f1", "a"), callPart("f2", "b")],
  ]);
});

test("Gemini's closing signature comes back on a piece of its own", async () => {
  const signed = (text: string) => ({ text, thoughtSignature: "End+/==" });
  const cases: [Json[], Json[]][] = [
    [
      [{ text: "Hm", thought: true }, { text: "Hi" }, signed("")],
      [{ text: "Hm", thought: true }, { text: "Hi" }, signed("")],
    ],
    // With no text before it: the message that holds it has none.
    [
      [{ text: "Hm", thought: true }, signed(""), geminiParts[3]!],
      [{ text: "Hm", thought: true }, signed(""), geminiParts[3]!],
    ],
  ];
  for (const [parts, wanted] of cases) {
    const vendor = {
      ...vendors.Google!,
      stream: parts.map((part, index) =>
        geminiAnswer([part], index === parts.length - 1 ? "STOP" : undefined),
      ),
    };
    const body = await new Response(await streamed(vendor, "m")).text();
    const last = JSON.parse(body.split("\n\n").at(-3)!.split("\ndata: ")[1]!).response;
    assert.equal(last.status, "completed");
    const { options } = callOptions({
      input: [
        "go",
        ...last.output,
        ...last.output
          .filter((item: Json) => item.type === "function_call")
          .map(({ call_id }: Json) => ({
            type: "function_call_output",
            call_id,
            output: "result",
          })),
      ],
    });
    assert.deepEqual(vendor.sent(await wire(vendor, options)), wanted);
  }
});

test("Gemini's signatures stay on the pieces they came with", async () => {
  const parts = [
    { text: "one ", thought: true },
    { text: "two ", thought: true, thoughtSignature: "T+/2==" },
    { text: "three ", thought: true },
    { text: "four ", thought: true, thoughtSignature: "T+/4==" },
    { text: "five", thought: true, thoughtSignature: "T+/4==" },
    { text: "a " },
    { text: "b ", thoughtSignature: "X+/2==" },
    { text: "c ", thoughtSignature: "X+/2==" },
    { text: "d" },
    geminiParts[3]!,
  ];
  const vendor = {
    ...vendors.Google!,
    stream: parts.map((part, index) =>
      geminiAnswer([part], index === parts.length - 1 ? "STOP" : undefined),
    ),
  };
  await checkAnswer("google-signed-pieces", () => streamed(vendor, "m"));
  const { options } = callOptions(readRequest("google-signed-pieces"));
  assert.deepEqual(vendor.sent(await wire(vendor, options)), parts);

  const { output } = await whole(vendor, "m");
  const again = callOptions({
    input: [
      { role: "user", content: "go" },
      ...output,
      { type: "function_call_output", call_id: "f1", output: "result" },
    ],
  });
  assert.deepEqual(turnIn(again.options), turnIn(options));
});

/** The last event's response in the saved answer, which the code still gives. */
const answered = async (vendor: Vendor, sample = vendor.sample) =>
  (await checkAnswer(sample, () => streamed(vendor, "m"))).at(-1)!.response;

test("the item that holds the signatures has no words", async () => {
  const { output } = await answered(vendors.Google!);
  assert.deepEqual(
    output.map(({ type, summary }: Json) => [type, summary]),
    [
      ["reasoning", [{ type: "summary_text", text: "The user wants two pages." }]],
      ["message", undefined],
      ["function_call", undefined],
      ["function_call", undefined],
      ["reasoning", []],
    ],
  );
});

test("an answer whose input was not counted gives no total", async () => {
  const chat = chatTurn("reasoning_content");
  const last = chat.stream.at(-1)!;
  const vendor = {
    ...vendors.DeepSeek!,
    stream: [
      ...chat.stream.slice(0, -1),
      { ...last, usage: { prompt_tokens: 0, completion_tokens: 20 } },
    ],
  };
  const { usage } = await answered(vendor, "input-not-counted");
  // A sum without the input would be wrong.
  assert.deepEqual(usage, { output_tokens: 20 });
});

test("an answer has the usage the vendor reported", async () => {
  const usage = async (name: string) => (await answered(vendors[name]!)).usage;
  assert.deepEqual(await usage("Anthropic"), {
    input_tokens: 50,
    output_tokens: 30,
    total_tokens: 80,
    input_tokens_details: { cached_tokens: 40 },
  });
  assert.deepEqual(await usage("Google"), {
    input_tokens: 50,
    output_tokens: 30,
    total_tokens: 80,
    input_tokens_details: { cached_tokens: 40 },
    output_tokens_details: { reasoning_tokens: 10 },
  });
  assert.deepEqual(await usage("DeepSeek"), {
    input_tokens: 50,
    output_tokens: 20,
    total_tokens: 70,
  });
});
