import assert from "node:assert/strict";
import test, { mock } from "node:test";

import type {
  LanguageModelV4,
  LanguageModelV4Content,
  LanguageModelV4StreamPart,
} from "@ai-sdk/provider";

import { decodeState } from "./provider-state";
import { answerResponses, type VendorCall } from "./responses";

const debug = mock.fn((_message: string, _details: object) => {});

/** What a caller that wants no stream gets when the model answers this. */
async function convert(
  content: LanguageModelV4Content[],
  rest: Partial<Finish & { id: string; more: object }> = {},
): Promise<any> {
  const { id, more, ...finish } = rest;
  const parts = [
    ...(id ? [{ type: "response-metadata", id }] : []),
    ...content.flatMap(partsOf),
    {
      type: "finish",
      finishReason: { unified: "stop", raw: "stop" },
      usage: {
        inputTokens: {
          total: 10,
          noCache: 6,
          cacheRead: 4,
          cacheWrite: undefined,
        },
        outputTokens: { total: 5, text: undefined, reasoning: undefined },
      },
      ...finish,
      ...more,
    },
  ] as LanguageModelV4StreamPart[];
  const response = await answerResponses(
    {
      model: "vendor/model",
      body: { input: "go" },
      headers: new Headers(),
      signal: new AbortController().signal,
      end() {},
      link: {} as VendorCall["link"],
      log: debug,
      report() {},
    },
    {
      language: () =>
        ({
          supportedUrls: {},
          doStream: async () => ({ stream: ReadableStream.from(parts) }),
        }) as unknown as LanguageModelV4,
      rules: {
        toolChoice: "any",
        structuredOutput: "schema",
        sampling: true,
        images: true,
        files: false,
        strictTools: false,
      },
    },
  );
  const answer = (await response.json()) as { status: string };
  assert.equal(response.ok, answer.status !== "failed");
  return answer;
}

type Finish = Pick<
  Extract<LanguageModelV4StreamPart, { type: "finish" }>,
  "finishReason" | "usage"
>;

/** The content as a stream has it, a piece of one text at a time. */
function partsOf(part: LanguageModelV4Content, at: number): object[] {
  const { providerMetadata } = part;
  const id = String(at);
  if (part.type === "text" || part.type === "reasoning")
    return [
      { type: `${part.type}-start`, id, providerMetadata },
      { type: `${part.type}-delta`, id, delta: part.text },
      { type: `${part.type}-end`, id },
    ];
  return [part];
}

const text = (value: string): LanguageModelV4Content => ({
  type: "text",
  text: value,
});
const call = (toolCallId: string, input = "{}"): LanguageModelV4Content => ({
  type: "tool-call",
  toolCallId,
  toolName: "read",
  input,
});

test("a whole answer becomes a whole response", async () => {
  const response = await convert(
    [
      {
        type: "reasoning",
        text: "Hmm",
        providerMetadata: { anthropic: { signature: "s" } },
      },
      text("Reading."),
      call("c1", '{"url":"a"}'),
      call("c2", ""),
    ],
    {
      finishReason: { unified: "tool-calls", raw: "tool_use" },
      id: "msg_1",
    },
  );
  const { created_at, completed_at, output, ...rest } = response;
  assert.equal(Number.isInteger(created_at), true);
  assert.equal(completed_at, created_at);
  assert.deepEqual(rest, {
    id: "msg_1",
    object: "response",
    status: "completed",
    model: "vendor/model",
    usage: {
      input_tokens: 10,
      output_tokens: 5,
      total_tokens: 15,
      input_tokens_details: { cached_tokens: 4 },
    },
  });
  for (const item of output) {
    assert.match(item.id, /^item_[0-9a-f]{32}$/);
    delete item.id;
  }
  assert.deepEqual(decodeState(output[0].encrypted_content), {
    reasoning: [{ text: "Hmm", metadata: { anthropic: { signature: "s" } } }],
  });
  delete output[0].encrypted_content;
  assert.deepEqual(output, [
    {
      type: "reasoning",
      status: "completed",
      summary: [{ type: "summary_text", text: "Hmm" }],
    },
    {
      type: "message",
      role: "assistant",
      status: "completed",
      content: [
        {
          type: "output_text",
          text: "Reading.",
          annotations: [],
          logprobs: [],
        },
      ],
    },
    {
      type: "function_call",
      status: "completed",
      call_id: "c1",
      name: "read",
      arguments: '{"url":"a"}',
    },
    {
      type: "function_call",
      status: "completed",
      call_id: "c2",
      name: "read",
      arguments: "{}",
    },
  ]);
});

test("thinking blocks in a row stay apart", async () => {
  const redacted = { anthropic: { redactedData: "r" } };
  const { output } = await convert([
    {
      type: "reasoning",
      text: "Hm",
      providerMetadata: { anthropic: { signature: "s" } },
    },
    { type: "reasoning", text: "", providerMetadata: redacted },
    text("Hi"),
  ]);
  assert.deepEqual(
    output.slice(0, 2).map((item: any) => decodeState(item.encrypted_content)),
    [
      {
        reasoning: [{ text: "Hm", metadata: { anthropic: { signature: "s" } } }],
      },
      { reasoning: [{ text: "", metadata: redacted }] },
    ],
  );
});

test("a whole answer ends as a stream would", async () => {
  const cases = [
    ["stop", "stop", "completed", undefined],
    ["length", "length", "incomplete", "max_output_tokens"],
    ["content-filter", "refusal", "incomplete", "content_filter"],
    // What xAI's SDK says when an answer with a call was cut.
    ["tool-calls", "max_output_tokens", "incomplete", "max_output_tokens"],
    ["tool-calls", "length", "incomplete", "max_output_tokens"],
    // What Bedrock's SDK does not know.
    ["other", "malformed_tool_use", "failed", undefined],
    ["other", "model_context_window_exceeded", "incomplete", "max_output_tokens"],
    ["error", "MALFORMED_FUNCTION_CALL", "failed", undefined],
    ["interrupted", undefined, "failed", undefined],
    ["other", "eos", "completed", undefined],
  ] as const;
  for (const [unified, raw, status, reason] of cases) {
    const response = await convert([text("Hi"), call("c1")], {
      finishReason: { unified, raw },
    });
    assert.equal(response.status, status, unified);
    assert.equal(response.incomplete_details?.reason, reason, unified);
    assert.equal(response.error != null, status === "failed", unified);
    if (status === "failed") assert.deepEqual(response.output, []);
  }
  const nothing = await convert([], {
    finishReason: { unified: "other", raw: "OTHER" },
  });
  assert.equal(nothing.status, "failed");
});

test("nothing of the call or the vendor's body is kept or logged", async () => {
  debug.mock.resetCalls();
  {
    const response = await convert(
      [
        { ...call("h", '{"q":"SECRET"}'), providerExecuted: true } as never,
        {
          type: "file",
          mediaType: "image/png",
          data: { type: "data", data: "SECRET" },
        },
        text("Hi"),
      ],
      {
        id: "r",
        more: { providerMetadata: { google: { finishMessage: "SECRET" } } },
      },
    );
    assert.deepEqual(
      response.output.map((item: any) => item.type),
      ["message"],
    );
    assert.equal(debug.mock.callCount(), 1);
    assert.doesNotMatch(JSON.stringify([response, debug.mock.calls[0]!.arguments]), /SECRET/);
  }
});
