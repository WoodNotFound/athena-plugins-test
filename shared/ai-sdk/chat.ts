import { ConvertError } from "@phi-ai/athena-plugin-sdk/errors";

import type { VendorCall } from "./responses";

type Json = Record<string, any>;

const isObject = (value: unknown): value is Json =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const text = (value: unknown): string => (typeof value === "string" ? value : "");

function fail(message: string, code: ConvertError["code"] = "invalid_request"): never {
  throw new ConvertError(code, message);
}

/** A part that has no form here is refused, not left out: the model would answer without it. */
const unknownPart = (part: Json): never =>
  fail(
    `content type ${JSON.stringify(part.type)} is not supported`,
    "unsupported_provider_capability",
  );

function imageUrl(value: unknown): string {
  if (typeof value === "string") return value;
  return isObject(value) ? text(value.url) : "";
}

function inputPart(part: unknown): Json {
  if (typeof part === "string") return { type: "input_text", text: part };
  if (!isObject(part)) return fail("a content part must be an object");
  if (part.type === "text" || part.type === "input_text")
    return { type: "input_text", text: text(part.text) };
  if (part.type === "image_url" || part.type === "input_image") {
    const url = imageUrl(part.image_url);
    if (!url) fail("image_url requires a URL or data URI");
    const detail = isObject(part.image_url) ? part.image_url.detail : part.detail;
    return {
      type: "input_image",
      image_url: url,
      ...(detail !== undefined ? { detail } : {}),
    };
  }
  return unknownPart(part);
}

function inputContent(value: unknown): string | Json[] {
  return Array.isArray(value) ? value.map(inputPart) : text(value);
}

function outputContent(value: unknown): unknown {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return value == null ? "" : value;
  return value
    .filter(isObject)
    .filter((part) => part.type === "text" || part.type === "output_text")
    .map((part) => ({ type: "output_text", text: text(part.text) }));
}

function inputMessages(messages: unknown): Json[] {
  if (!Array.isArray(messages)) fail("messages must be an array");
  const result: Json[] = [];
  for (const raw of messages) {
    if (!isObject(raw)) fail("a message must be an object");
    const role = text(raw.role);
    if (!["system", "developer", "user", "assistant", "tool"].includes(role))
      fail(`unknown message role ${JSON.stringify(role)}`);
    if (role === "tool") {
      result.push({
        type: "function_call_output",
        call_id: text(raw.tool_call_id),
        output: inputContent(raw.content),
      });
      continue;
    }
    if (role === "assistant") {
      const reasoning = text(raw.reasoning_content);
      if (reasoning)
        result.push({
          type: "reasoning",
          summary: [{ type: "summary_text", text: reasoning }],
        });
      const content = outputContent(raw.content);
      if (
        (typeof content === "string" && content !== "") ||
        (Array.isArray(content) && content.length > 0)
      )
        result.push({ role, content });
      if (Array.isArray(raw.tool_calls))
        for (const call of raw.tool_calls) {
          if (!isObject(call)) continue;
          const fn = isObject(call.function) ? call.function : {};
          result.push({
            type: "function_call",
            call_id: text(call.id),
            name: text(fn.name),
            arguments: text(fn.arguments),
          });
        }
      continue;
    }
    result.push({ role, content: inputContent(raw.content) });
  }
  return result;
}

function responsesTools(tools: unknown): Json[] | undefined {
  if (tools === undefined || tools === null) return undefined;
  if (!Array.isArray(tools)) fail("tools must be a list");
  if (tools.length === 0) return undefined;
  return tools.map((raw) => {
    if (!isObject(raw)) fail("a tool must be an object");
    const fn = isObject(raw.function) ? raw.function : raw;
    if (raw.type === "web_search" || raw.type === "web_search_preview")
      fail("hosted web search requires a native provider", "web_search");
    if (raw.type !== undefined && raw.type !== "function")
      fail("hosted tools require a native provider", "unsupported_provider_capability");
    return {
      type: "function",
      name: text(fn.name),
      ...(fn.description !== undefined ? { description: fn.description } : {}),
      ...(fn.parameters !== undefined ? { parameters: fn.parameters } : {}),
      ...(fn.strict !== undefined ? { strict: fn.strict } : {}),
    };
  });
}

function responseFormat(value: unknown): Json | undefined {
  if (!isObject(value)) return undefined;
  switch (text(value.type)) {
    case "json_object":
      return { type: "json_object" };
    case "text":
      return { type: "text" };
    case "json_schema": {
      if (!isObject(value.json_schema)) fail("json_schema must be an object");
      return { type: "json_schema", ...value.json_schema };
    }
    default:
      fail(`unsupported response_format ${JSON.stringify(value.type)}`);
  }
}

function toolChoice(value: unknown): unknown {
  if (typeof value === "string") return value;
  if (!isObject(value)) return value;
  if (value.type !== "function") return value;
  const name = text(value.name) || (isObject(value.function) ? text(value.function.name) : "");
  return name ? { type: "function", name } : { type: "function" };
}

/** Converts one OpenAI Chat Completions request to the Responses request used by the SDK layer. */
export function chatRequestToResponses(body: unknown): Record<string, unknown> {
  if (!isObject(body)) fail("Chat request must be an object");
  if (body.n !== undefined && body.n !== 1) fail("n must be 1 or omitted");
  const output: Json = {
    model: body.model,
    input: inputMessages(body.messages),
  };
  if (body.stream === true) output.stream = true;
  if (typeof body.max_completion_tokens === "number")
    output.max_output_tokens = body.max_completion_tokens;
  else if (typeof body.max_tokens === "number") output.max_output_tokens = body.max_tokens;
  for (const name of [
    "temperature",
    "top_p",
    "stop",
    "parallel_tool_calls",
    "service_tier",
    "user",
  ])
    if (body[name] !== undefined) output[name] = body[name];
  if (body.reasoning_effort !== undefined) output.reasoning = { effort: body.reasoning_effort };
  const tools = responsesTools(body.tools);
  if (tools) output.tools = tools;
  if (body.tool_choice !== undefined) output.tool_choice = toolChoice(body.tool_choice);
  const format = responseFormat(body.response_format);
  if (format) output.text = { format };
  return output;
}

function usageOf(value: unknown): Json | undefined {
  if (!isObject(value)) return undefined;
  const input = Number.isFinite(value.input_tokens) ? value.input_tokens : 0;
  const output = Number.isFinite(value.output_tokens) ? value.output_tokens : 0;
  const total = Number.isFinite(value.total_tokens) ? value.total_tokens : input + output;
  const usage: Json = {
    prompt_tokens: input,
    completion_tokens: output,
    total_tokens: total,
  };
  const inputDetails = isObject(value.input_tokens_details)
    ? value.input_tokens_details
    : undefined;
  if (
    inputDetails &&
    (Number.isFinite(inputDetails.cached_tokens) ||
      Number.isFinite(inputDetails.cache_write_tokens))
  )
    usage.prompt_tokens_details = {
      ...(Number.isFinite(inputDetails.cached_tokens) && {
        cached_tokens: inputDetails.cached_tokens,
      }),
      ...(Number.isFinite(inputDetails.cache_write_tokens) && {
        cache_write_tokens: inputDetails.cache_write_tokens,
      }),
    };
  const outputDetails = isObject(value.output_tokens_details)
    ? value.output_tokens_details
    : undefined;
  if (outputDetails && Number.isFinite(outputDetails.reasoning_tokens))
    usage.completion_tokens_details = {
      reasoning_tokens: outputDetails.reasoning_tokens,
    };
  return usage;
}

function textFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(isObject)
    .filter((part) => part.type === "output_text" || part.type === "text")
    .map((part) => text(part.text))
    .join("\n\n");
}

function reasoningFromItem(item: Json): string {
  const values = item.summary ?? item.content;
  if (!Array.isArray(values)) return "";
  return values.map((part) => (isObject(part) ? text(part.text) : "")).join("\n");
}

/** Converts one complete Responses object to an OpenAI Chat Completions object. */
export function responsesToChatObject(response: unknown, meta: { model: string }): object {
  const value = isObject(response) ? response : {};
  if (value.status === "failed" || value.error) {
    return { error: errorBody(value.error ?? value) };
  }
  const output = Array.isArray(value.output) ? value.output : [];
  let content = "";
  let reasoning = "";
  const tools: Json[] = [];
  for (const raw of output) {
    if (!isObject(raw)) continue;
    if (raw.type === "reasoning") reasoning += reasoningFromItem(raw);
    if (raw.type === "message") content += textFromContent(raw.content);
    if (raw.type === "function_call")
      tools.push({
        id: text(raw.call_id),
        type: "function",
        function: { name: text(raw.name), arguments: text(raw.arguments) },
      });
  }
  const incomplete = value.status === "incomplete";
  const reason = isObject(value.incomplete_details) ? text(value.incomplete_details.reason) : "";
  const finishReason = incomplete
    ? reason === "content_filter"
      ? "content_filter"
      : "length"
    : tools.length
      ? "tool_calls"
      : "stop";
  const message: Json = {
    role: "assistant",
    content,
    ...(reasoning ? { reasoning_content: reasoning } : {}),
    ...(tools.length ? { tool_calls: tools } : {}),
  };
  return {
    id: text(value.id) || `chatcmpl_${crypto.randomUUID().replaceAll("-", "")}`,
    object: "chat.completion",
    created: Number.isFinite(value.created_at) ? value.created_at : Math.floor(Date.now() / 1000),
    model: text(value.model) || meta.model,
    choices: [{ index: 0, message, finish_reason: finishReason, logprobs: null }],
    ...(usageOf(value.usage) ? { usage: usageOf(value.usage) } : {}),
  };
}

interface ToolState {
  index: number;
  id: string;
  name: string;
}

interface StreamState {
  id: string;
  created: number;
  model: string;
  tools: Map<number, ToolState>;
  terminal: boolean;
  ended: boolean;
}

function chunk(state: StreamState, choices: Json[], usage?: Json): Uint8Array {
  const body: Json = {
    id: state.id,
    object: "chat.completion.chunk",
    created: state.created,
    model: state.model,
    choices,
  };
  if (usage) body.usage = usage;
  return new TextEncoder().encode(`data: ${JSON.stringify(body)}\n\n`);
}

function errorBody(value: unknown): Json {
  if (isObject(value) && isObject(value.error)) return value.error;
  if (isObject(value)) {
    const message = text(value.message) || "the provider's answer failed";
    return {
      message,
      type: text(value.type) || "provider_error",
      code: value.code,
    };
  }
  return { message: "the provider's answer failed", type: "provider_error" };
}

function streamError(value: unknown): Uint8Array {
  return new TextEncoder().encode(
    `data: ${JSON.stringify({
      error: errorBody(value),
    })}\n\n`,
  );
}

/** Converts Responses SSE events to OpenAI Chat Completions SSE events. */
export function responsesToChatStream(
  stream: ReadableStream<Uint8Array>,
  meta: { model: string; includeUsage?: boolean },
): ReadableStream<Uint8Array> {
  const input = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let data: string[] = [];
  let cancelled = false;
  const state: StreamState = {
    id: `chatcmpl_${crypto.randomUUID().replaceAll("-", "")}`,
    created: Math.floor(Date.now() / 1000),
    model: meta.model,
    tools: new Map(),
    terminal: false,
    ended: false,
  };
  const emit = (event: Json): Uint8Array[] => {
    if (event.type === "response.created") {
      const response = isObject(event.response) ? event.response : {};
      state.id = text(response.id) || state.id;
      state.model = text(response.model) || state.model;
      if (Number.isFinite(response.created_at)) state.created = response.created_at;
      return [];
    }
    if (event.type === "response.output_item.added") {
      const item = isObject(event.item) ? event.item : {};
      if (item.type === "function_call") {
        const outputIndex = Number(event.output_index);
        const tool = {
          index: state.tools.size,
          id: text(item.call_id),
          name: text(item.name),
        };
        state.tools.set(outputIndex, tool);
        return [
          chunk(state, [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: tool.index,
                    id: tool.id,
                    type: "function",
                    function: { name: tool.name, arguments: "" },
                  },
                ],
              },
              finish_reason: null,
            },
          ]),
        ];
      }
      if (item.type === "message")
        return [chunk(state, [{ index: 0, delta: { role: "assistant" }, finish_reason: null }])];
      return [];
    }
    if (event.type === "response.reasoning_summary_text.delta")
      return [
        chunk(state, [
          {
            index: 0,
            delta: { reasoning_content: text(event.delta) },
            finish_reason: null,
          },
        ]),
      ];
    if (event.type === "response.output_text.delta")
      return [
        chunk(state, [
          {
            index: 0,
            delta: { content: text(event.delta) },
            finish_reason: null,
          },
        ]),
      ];
    if (event.type === "response.function_call_arguments.delta") {
      const tool = state.tools.get(Number(event.output_index));
      if (!tool) return [];
      return [
        chunk(state, [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: tool.index,
                  function: { arguments: text(event.delta) },
                },
              ],
            },
            finish_reason: null,
          },
        ]),
      ];
    }
    if (event.type === "response.failed") {
      state.terminal = true;
      const response = isObject(event.response) ? event.response : event;
      return [streamError(response.error ?? response)];
    }
    if (event.type === "response.completed" || event.type === "response.incomplete") {
      state.terminal = true;
      const response = isObject(event.response) ? event.response : {};
      const incomplete = event.type === "response.incomplete";
      const reason = isObject(response.incomplete_details)
        ? text(response.incomplete_details.reason)
        : "";
      const finishReason = incomplete
        ? reason === "content_filter"
          ? "content_filter"
          : "length"
        : state.tools.size
          ? "tool_calls"
          : "stop";
      const usage = meta.includeUsage === false ? undefined : usageOf(response.usage);
      return [
        chunk(state, [{ index: 0, delta: {}, finish_reason: finishReason }], undefined),
        ...(usage ? [chunk(state, [], usage)] : []),
      ];
    }
    return [];
  };
  const dispatch = (): Uint8Array[] => {
    if (data.length === 0) return [];
    const payload = data.join("\n").trim();
    data = [];
    if (payload === "[DONE]" || payload === "") return [];
    let event: unknown;
    try {
      event = JSON.parse(payload);
    } catch {
      state.terminal = true;
      return [streamError({ message: "upstream stream contained invalid JSON" })];
    }
    if (isObject(event)) return emit(event);
    state.terminal = true;
    return [streamError({ message: "upstream stream contained an invalid event" })];
  };
  const consume = (textChunk: string): Uint8Array[] => {
    buffer += textChunk;
    const output: Uint8Array[] = [];
    for (;;) {
      const newline = buffer.indexOf("\n");
      if (newline < 0) break;
      const line = buffer.slice(0, newline).replace(/\r$/, "");
      buffer = buffer.slice(newline + 1);
      if (!line) output.push(...dispatch());
      else if (line.startsWith("event:")) continue;
      else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    }
    return output;
  };
  const flush = (): Uint8Array[] => {
    const output = consume(decoder.decode());
    if (buffer) {
      const line = buffer.replace(/\r$/, "");
      buffer = "";
      if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      output.push(...dispatch());
    }
    return output;
  };
  const close = (controller: ReadableStreamDefaultController<Uint8Array>) => {
    if (state.ended || cancelled) return;
    state.ended = true;
    if (!state.terminal)
      controller.enqueue(streamError({ message: "upstream stream ended before completion" }));
    controller.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
    controller.close();
  };
  return new ReadableStream({
    async pull(controller) {
      for (;;) {
        if (cancelled || state.ended) return;
        try {
          const next = await input.read();
          if (cancelled || state.ended) return;
          if (next.done) {
            const rest = flush();
            for (const bytes of rest) controller.enqueue(bytes);
            close(controller);
            return;
          }
          const output = consume(decoder.decode(next.value, { stream: true }));
          for (const bytes of output) controller.enqueue(bytes);
          if (state.terminal) {
            close(controller);
            return;
          }
          if (output.length > 0) return;
        } catch (error) {
          if (!cancelled) {
            controller.enqueue(streamError(error));
            state.terminal = true;
            close(controller);
          }
          return;
        }
      }
    },
    cancel(reason) {
      cancelled = true;
      return input.cancel(reason);
    },
  });
}

type AnswerResponses = (call: VendorCall) => Promise<Response>;

function copyError(response: Response, body: unknown): Response {
  const headers = new Headers(response.headers);
  headers.set("content-type", "application/json");
  return Response.json({ error: errorBody(body) }, { status: response.status, headers });
}

/** Answers a Chat request with the function that answers a Responses one. */
export async function answerChat(
  call: VendorCall,
  answerResponses: AnswerResponses,
): Promise<Response> {
  const body = chatRequestToResponses(call.body);
  const response = await answerResponses({ ...call, body });
  if (!response.ok) {
    const raw = await response.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = { message: raw };
    }
    return copyError(response, parsed);
  }
  const stream = body.stream === true;
  if (stream) {
    if (!response.body)
      return Response.json(
        {
          error: {
            message: "the provider returned no stream",
            type: "provider_error",
          },
        },
        { status: 502 },
      );
    const headers = new Headers(response.headers);
    headers.set("content-type", "text/event-stream; charset=utf-8");
    return new Response(
      responsesToChatStream(response.body, {
        model: call.model,
        includeUsage:
          !isObject(call.body) ||
          !isObject(call.body.stream_options) ||
          call.body.stream_options.include_usage !== false,
      }),
      { status: response.status, headers },
    );
  }
  const raw = await response.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = { message: raw };
  }
  const output = responsesToChatObject(parsed, { model: call.model }) as Json;
  if (output.error) return copyError(response, output);
  const headers = new Headers(response.headers);
  headers.set("content-type", "application/json");
  return Response.json(output, { status: response.status, headers });
}
