import assert from "node:assert/strict";
import test from "node:test";

import {
  answerChat,
  chatRequestToResponses,
  responsesToChatObject,
  responsesToChatStream,
} from "./chat";

const json = (value: unknown) => JSON.stringify(value);
const sse = (...events: Record<string, unknown>[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      for (const event of events)
        controller.enqueue(encoder.encode(`event: ${event.type}\ndata: ${json(event)}\n\n`));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });

const call = (body: unknown, extra: Partial<Record<string, unknown>> = {}) =>
  ({
    model: "vendor-model",
    body,
    headers: new Headers(),
    signal: new AbortController().signal,
    end() {},
    link: {},
    report() {},
    ...extra,
  }) as any;

async function read(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const chunks: string[] = [];
  const decoder = new TextDecoder();
  for (;;) {
    const next = await reader.read();
    if (next.done) return chunks.join("");
    chunks.push(decoder.decode(next.value));
  }
}

function dataLines(text: string): Record<string, unknown>[] {
  return text
    .split("\n")
    .filter((line) => line.startsWith("data: ") && !line.endsWith("[DONE]"))
    .map((line) => JSON.parse(line.slice(6)) as Record<string, unknown>);
}

test("converts the approval Chat request and the supported Chat fields", () => {
  const result = chatRequestToResponses({
    model: "vendor-model",
    messages: [
      { role: "system", content: "follow this" },
      { role: "developer", content: "be concise" },
      {
        role: "user",
        content: [
          { type: "text", text: "look" },
          {
            type: "image_url",
            image_url: { url: "data:image/png;base64,AA" },
          },
        ],
      },
      {
        role: "assistant",
        reasoning_content: "think first",
        content: "checking",
        tool_calls: [
          {
            id: "call-1",
            type: "function",
            function: { name: "read", arguments: '{"path":"a"}' },
          },
        ],
      },
      {
        role: "tool",
        tool_call_id: "call-1",
        content: [{ type: "text", text: "file contents" }],
      },
    ],
    max_tokens: 123,
    max_completion_tokens: 456,
    stream: true,
    stream_options: { include_usage: true },
    response_format: {
      type: "json_schema",
      json_schema: {
        name: "answer",
        description: "an answer",
        schema: { type: "object" },
        strict: true,
      },
    },
    tool_choice: { type: "function", function: { name: "read" } },
    tools: [
      {
        type: "function",
        function: {
          name: "read",
          description: "read a file",
          parameters: { type: "object" },
          strict: true,
        },
      },
    ],
  });
  assert.deepEqual(result, {
    model: "vendor-model",
    input: [
      { role: "system", content: "follow this" },
      { role: "developer", content: "be concise" },
      {
        role: "user",
        content: [
          { type: "input_text", text: "look" },
          { type: "input_image", image_url: "data:image/png;base64,AA" },
        ],
      },
      {
        type: "reasoning",
        summary: [{ type: "summary_text", text: "think first" }],
      },
      { role: "assistant", content: "checking" },
      {
        type: "function_call",
        call_id: "call-1",
        name: "read",
        arguments: '{"path":"a"}',
      },
      {
        type: "function_call_output",
        call_id: "call-1",
        output: [{ type: "input_text", text: "file contents" }],
      },
    ],
    max_output_tokens: 456,
    stream: true,
    text: {
      format: {
        type: "json_schema",
        name: "answer",
        description: "an answer",
        schema: { type: "object" },
        strict: true,
      },
    },
    tools: [
      {
        type: "function",
        name: "read",
        description: "read a file",
        parameters: { type: "object" },
        strict: true,
      },
    ],
    tool_choice: { type: "function", name: "read" },
  });
});

test("rejects more than one Chat choice", () => {
  assert.throws(
    () => chatRequestToResponses({ model: "m", messages: [], n: 2 }),
    /n must be 1 or omitted/,
  );
});

test("maps json_object and every Chat tool choice form", () => {
  for (const choice of ["none", "auto", "required"] as const) {
    const result = chatRequestToResponses({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      response_format: { type: "json_object" },
      tool_choice: choice,
    });
    assert.equal((result.text as any).format.type, "json_object");
    assert.equal(result.tool_choice, choice);
  }
  assert.deepEqual(
    chatRequestToResponses({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      tool_choice: { type: "function", function: { name: "read" } },
    }).tool_choice,
    { type: "function", name: "read" },
  );
});

test("converts streamed text, reasoning, parallel tools, usage and finish", async () => {
  const stream = responsesToChatStream(
    sse(
      {
        type: "response.created",
        response: { id: "resp-1", model: "vendor-model", created_at: 10 },
      },
      {
        type: "response.output_item.added",
        output_index: 0,
        item: { type: "reasoning", id: "reason-1" },
      },
      { type: "response.reasoning_summary_text.delta", delta: "think" },
      {
        type: "response.output_item.added",
        output_index: 1,
        item: { type: "message", id: "message-1", role: "assistant" },
      },
      { type: "response.output_text.delta", delta: "hello" },
      {
        type: "response.output_item.added",
        output_index: 2,
        item: {
          type: "function_call",
          id: "item-call-1",
          call_id: "call-1",
          name: "read",
        },
      },
      {
        type: "response.output_item.added",
        output_index: 3,
        item: {
          type: "function_call",
          id: "item-call-2",
          call_id: "call-2",
          name: "write",
        },
      },
      {
        type: "response.function_call_arguments.delta",
        output_index: 2,
        call_id: "call-1",
        delta: '{"path":"a"}',
      },
      {
        type: "response.function_call_arguments.delta",
        output_index: 3,
        call_id: "call-2",
        delta: '{"path":"b"}',
      },
      {
        type: "response.completed",
        response: {
          id: "resp-1",
          model: "vendor-model",
          usage: { input_tokens: 4, output_tokens: 5, total_tokens: 9 },
          output: [{ type: "message" }, { type: "function_call" }, { type: "function_call" }],
        },
      },
    ),
    { model: "vendor-model" },
  );
  const chunks = dataLines(await read(stream));
  assert.equal(
    chunks.find((chunk) => chunk.choices?.[0]?.finish_reason)?.choices?.[0]?.finish_reason,
    "tool_calls",
  );
  assert.equal(
    chunks.find((chunk) => chunk.choices?.[0]?.delta?.content)?.choices?.[0]?.delta?.content,
    "hello",
  );
  assert.equal(
    chunks.find((chunk) => chunk.choices?.[0]?.delta?.reasoning_content)?.choices?.[0]?.delta
      ?.reasoning_content,
    "think",
  );
  const toolDeltas = chunks.flatMap((chunk) => chunk.choices?.[0]?.delta?.tool_calls ?? []);
  assert.deepEqual(
    toolDeltas.map((tool) => tool.index),
    [0, 1, 0, 1],
  );
  assert.equal(chunks.at(-1)?.usage?.total_tokens, 9);
});

test("converts an object answer and preserves reasoning_content", () => {
  const result = responsesToChatObject(
    {
      id: "resp-2",
      model: "vendor-model",
      created_at: 20,
      status: "completed",
      output: [
        {
          type: "reasoning",
          summary: [{ type: "summary_text", text: "think" }],
        },
        {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "done" }],
        },
      ],
      usage: { input_tokens: 2, output_tokens: 3, total_tokens: 5 },
    },
    { model: "vendor-model" },
  ) as any;
  assert.equal(result.choices[0].message.reasoning_content, "think");
  assert.equal(result.choices[0].message.content, "done");
  assert.equal(result.usage.total_tokens, 5);
});

test("ends a cut stream with length and a failed stream with an error", async () => {
  const cut = dataLines(
    await read(
      responsesToChatStream(
        sse({
          type: "response.incomplete",
          response: {
            id: "cut",
            model: "m",
            incomplete_details: { reason: "max_output_tokens" },
          },
        }),
        { model: "m" },
      ),
    ),
  );
  assert.equal(
    cut.find((item) => item.choices?.[0]?.finish_reason)?.choices?.[0]?.finish_reason,
    "length",
  );
  const failed = await read(
    responsesToChatStream(
      sse({
        type: "response.failed",
        response: { error: { code: "provider_error", message: "broken" } },
      }),
      { model: "m" },
    ),
  );
  assert.match(failed, /"error":\{.*"message":"broken"/);
  assert.doesNotMatch(failed, /finish_reason.*stop/);
});

test("passes a failed Responses object through as an OpenAI error with its status", async () => {
  const response = await answerChat(
    call({
      model: "vendor-model",
      messages: [{ role: "user", content: "hi" }],
    }),
    async () =>
      Response.json(
        { error: { code: "rate_limit_exceeded", message: "slow down" } },
        { status: 429, headers: { "retry-after": "2" } },
      ),
  );
  assert.equal(response.status, 429);
  assert.deepEqual(await response.json(), {
    error: { code: "rate_limit_exceeded", message: "slow down" },
  });
  assert.equal(response.headers.get("retry-after"), "2");
});

test("answers a Chat request through a fake Responses answerer", async () => {
  let received: unknown;
  const answered = async (request: { body: unknown }) => {
    received = request.body;
    return Response.json({
      id: "resp-3",
      model: "vendor-model",
      status: "completed",
      output: [
        {
          type: "message",
          content: [{ type: "output_text", text: "hello" }],
        },
      ],
    });
  };
  const response = await answerChat(
    call({
      model: "vendor-model",
      messages: [{ role: "user", content: "hi" }],
    }),
    answered,
  );
  assert.deepEqual(received, {
    model: "vendor-model",
    input: [{ role: "user", content: "hi" }],
  });
  assert.equal(((await response.json()) as any).choices[0].message.content, "hello");
});

test("refuses a content part it has no form for, wherever it stands", () => {
  const audio = { type: "input_audio", input_audio: { data: "AA==" } };
  for (const message of [
    { role: "user", content: [{ type: "text", text: "hi" }, audio] },
    { role: "tool", tool_call_id: "call-1", content: [audio] },
  ])
    assert.throws(() => chatRequestToResponses({ messages: [message] }), {
      code: "unsupported_provider_capability",
    });
});

test("keeps a picture's detail and a picture a tool gave", () => {
  const picture = (url: string) => ({
    type: "image_url",
    image_url: { url, detail: "low" },
  });
  const { input } = chatRequestToResponses({
    messages: [
      { role: "user", content: [picture("https://a.test/1.png")] },
      {
        role: "tool",
        tool_call_id: "call-1",
        content: [picture("https://a.test/2.png")],
      },
    ],
  });
  const made = (image_url: string) => [{ type: "input_image", image_url, detail: "low" }];
  assert.deepEqual(input, [
    { role: "user", content: made("https://a.test/1.png") },
    {
      type: "function_call_output",
      call_id: "call-1",
      output: made("https://a.test/2.png"),
    },
  ]);
});

test("cancelling the Chat output cancels the Responses input", async () => {
  let cancelled = false;
  const input = new ReadableStream<Uint8Array>({
    cancel() {
      cancelled = true;
    },
  });
  const output = responsesToChatStream(input, { model: "vendor-model" });
  await output.cancel("stop");
  assert.equal(cancelled, true);
});

test("keeps pulling when a Responses chunk contains no event", async () => {
  const encoder = new TextEncoder();
  let index = 0;
  const input = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index++ === 0) controller.enqueue(encoder.encode(": keep-alive\n\n"));
      else if (index === 2)
        controller.enqueue(
          encoder.encode(
            'event: response.created\ndata: {"type":"response.created","response":{"id":"r","model":"m"}}\n\n',
          ),
        );
      else if (index === 3) {
        controller.enqueue(
          encoder.encode(
            'event: response.completed\ndata: {"type":"response.completed","response":{"id":"r","model":"m","output":[]}}\n\n',
          ),
        );
      } else {
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      }
    },
  });
  const text = await read(responsesToChatStream(input, { model: "m" }));
  assert.match(text, /chat\.completion\.chunk/);
  assert.match(text, /\[DONE\]/);
});

test("unknown Chat tools are refused", () => {
  for (const type of ["web_search", "custom", "computer"]) {
    assert.throws(
      () =>
        chatRequestToResponses({
          messages: [{ role: "user", content: "go" }],
          tools: [{ type }],
        }),
      {
        code: type === "web_search" ? "web_search" : "unsupported_provider_capability",
      },
    );
  }
});

test("Chat usage also carries cache writes", () => {
  const result = responsesToChatObject(
    {
      id: "answer",
      status: "completed",
      output: [],
      usage: {
        input_tokens: 100,
        output_tokens: 10,
        input_tokens_details: { cache_write_tokens: 20 },
      },
    },
    { model: "vendor-model" },
  ) as any;
  assert.deepEqual(result.usage.prompt_tokens_details, {
    cache_write_tokens: 20,
  });
});

test("a broken event is told apart from an event that says nothing", async () => {
  const read = (data: string) =>
    new Response(
      responsesToChatStream(new Response(`data: ${data}\n\n`).body!, {
        model: "m",
      }),
    ).text();
  assert.match(await read("{"), /contained invalid JSON.*\n\ndata: \[DONE\]/);
  for (const data of ["null", "1", "[]"])
    assert.match(await read(data), /contained an invalid event.*\n\ndata: \[DONE\]/, data);
});
