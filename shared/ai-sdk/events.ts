import type {
  LanguageModelV4FinishReason,
  LanguageModelV4StreamPart,
  LanguageModelV4Usage,
} from "@ai-sdk/provider";

import {
  addText,
  addThought,
  merge,
  type Metadata,
  newText,
  newThought,
  type TextPieces,
  type ThoughtPieces,
} from "./pieces";
import { encodeState } from "./provider-state";

type Json = Record<string, unknown>;
type Part = LanguageModelV4StreamPart;
type ToolCall = Extract<Part, { type: "tool-call" }>;
export type ResponsesEvent = { type: string } & Json;

/** Writes to the log: names and counts only. */
export type Log = (message: string, details: object) => void;

/** One model's streamed answer as Responses events, ready to send. */
export function toResponsesStream(
  parts: ReadableStream<Part>,
  meta: { model: string; log: Log },
): ReadableStream<Uint8Array> {
  const answer = new Answer(meta.model, meta.log);
  const encoder = new TextEncoder();
  const reader = parts.getReader();
  let cancelled = false;
  const next = async (): Promise<ResponsesEvent[]> => {
    try {
      const { done, value } = await reader.read();
      return done ? answer.end() : answer.read(value);
    } catch (error) {
      return answer.fail(error);
    }
  };
  return new ReadableStream({
    async pull(controller) {
      // Many parts say nothing here, and a pull that adds nothing is not
      // called again while a reader waits.
      for (;;) {
        const events = await next();
        if (cancelled) return;
        for (const event of events)
          controller.enqueue(
            encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`),
          );
        if (answer.closed) {
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
          // The vendor may still be sending, or keep the connection open.
          reader.cancel().catch(() => {});
          return;
        }
        if (events.length > 0) return;
      }
    },
    cancel(reason) {
      cancelled = true;
      return reader.cancel(reason);
    },
  });
}

interface Reasoning extends ThoughtPieces {
  type: "reasoning";
  id: string;
  index: number;
  hasSummary: boolean;
}

interface Message extends TextPieces {
  type: "message";
  id: string;
  index: number;
  text: string;
  hasPart: boolean;
}

interface Call {
  type: "function_call";
  id: string;
  index: number;
  callId: string;
  name: string;
  arguments: string;
  metadata?: Metadata;
  /** The SDK gave the whole call; until then it may have been cut. */
  whole: boolean;
}

type Outcome =
  | { status: "completed" }
  | { status: "incomplete"; reason?: string }
  | { status: "failed"; why: string };

/**
 * An answer as it comes in, and the Responses events it makes. A reasoning item
 * closes when its block does; messages and calls close at the end, when it is
 * known whether the answer was cut.
 */
export class Answer {
  /** The terminal event is out; there is nothing more to read. */
  closed = false;

  private id = newId("resp");
  private readonly created = Math.floor(Date.now() / 1000);
  private sequence = 0;
  private started = false;
  private readonly items: Array<Reasoning | Message | Call> = [];
  // The open blocks by the SDK's ids, which some vendors use again.
  private readonly thoughts = new Map<string, Reasoning>();
  private readonly messages = new Map<string, Message>();
  private readonly calls = new Map<string, Call>();
  /** A call that began and is not told of yet. */
  private held?: Call;
  private finish?: {
    reason: LanguageModelV4FinishReason;
    usage: LanguageModelV4Usage;
  };
  private readonly ignored: Record<string, number> = {};

  constructor(
    private readonly model: string,
    private readonly write: Log,
  ) {}

  read(part: Part): ResponsesEvent[] {
    if (part.type === "stream-start" || part.type === "raw") return [];
    if (part.type === "error") return this.fail(part.error);
    if (part.type === "response-metadata" && part.id && !this.started) this.id = part.id;
    return [...this.start(), ...this.release(part), ...this.take(part)];
  }

  /** The answer is over: closes what is open and says how the answer ended. */
  end(): ResponsesEvent[] {
    const outcome = this.outcome();
    this.log();
    if (outcome.status === "failed")
      return this.close("failed", [], {
        error: { code: DEFAULT_CODE, message: outcome.why },
      });
    const { status } = outcome;
    const events = this.start();
    for (const thought of this.thoughts.values()) events.push(...this.closeReasoning(thought));
    for (const item of this.items) {
      if (item.type === "message") events.push(...this.closeMessage(item, status));
      if (item.type === "function_call") events.push(...this.closeCall(item, status));
    }
    const output = this.items.map((item) => itemOf(item, status));
    // As the Chat conversion has it: an answer is never without an item to show.
    if (this.items.every((item) => item.type === "reasoning"))
      output.push(messageItem(newId("item"), "", status));
    const kept = this.keptState();
    if (kept) {
      const output_index = output.length;
      output.push(kept);
      events.push(
        this.event("response.output_item.added", {
          output_index,
          item: {
            type: "reasoning",
            id: kept.id,
            status: "in_progress",
            summary: [],
          },
        }),
        this.event("response.output_item.done", { output_index, item: kept }),
      );
    }
    events.push(
      ...this.close(
        status,
        output,
        outcome.status === "incomplete"
          ? {
              incomplete_details: outcome.reason ? { reason: outcome.reason } : null,
            }
          : {},
      ),
    );
    return events;
  }

  /**
   * The answer broke off. SDK errors can hold the whole conversation, so the
   * response carries only their names, codes and status.
   */
  fail(error: unknown): ResponsesEvent[] {
    this.log();
    return this.close("failed", [], { error: describeError(error) });
  }

  private take(part: Part): ResponsesEvent[] {
    switch (part.type) {
      case "reasoning-start":
        this.thoughts.delete(part.id);
        return this.think(part.id, "", part.providerMetadata, "start");
      case "reasoning-delta":
        return this.think(part.id, part.delta, part.providerMetadata, "delta");
      case "reasoning-end": {
        const events = this.think(part.id, "", part.providerMetadata, "end");
        const thought = this.thoughts.get(part.id);
        this.thoughts.delete(part.id);
        if (thought) events.push(...this.closeReasoning(thought));
        return events;
      }
      case "text-start":
        this.messages.delete(part.id);
        return this.say(part.id, "", part.providerMetadata, "start");
      case "text-delta":
        return this.say(part.id, part.delta, part.providerMetadata, "delta");
      case "text-end": {
        const events = this.say(part.id, "", part.providerMetadata, "end");
        this.messages.delete(part.id);
        return events;
      }
      case "tool-input-start":
        // The vendor runs it itself; `tool-call` counts it.
        if (part.providerExecuted) return [];
        this.begin(part.id, part.toolName, part.providerMetadata);
        return [];
      case "tool-input-delta":
      case "tool-input-end": {
        const call = this.calls.get(part.id);
        if (!call) return [];
        call.metadata = merge(call.metadata, part.providerMetadata);
        return part.type === "tool-input-delta" ? this.addArguments(call, part.delta) : [];
      }
      case "tool-call":
        if (!part.providerExecuted) return this.wholeCall(part);
        if (this.held?.callId === part.toolCallId) {
          this.held = undefined;
          this.calls.delete(part.toolCallId);
        }
        return this.ignore(part.type);
      case "tool-result":
      case "tool-approval-request":
      case "source":
      case "file":
      case "reasoning-file":
        return this.ignore(part.type);
      case "finish":
        // Nothing after it belongs to the answer, and a connection that stays
        // open or breaks now must not hold it back or fail it.
        this.finish = { reason: part.finishReason, usage: part.usage };
        return this.end();
      default:
        return [];
    }
  }

  // Reasoning

  private think(
    block: string,
    text: string,
    metadata: Metadata | undefined,
    at: "start" | "delta" | "end",
  ): ResponsesEvent[] {
    let thought = this.thoughts.get(block);
    // A block that never says anything leaves no item.
    if (!text && !metadata && !thought) return [];
    const events: ResponsesEvent[] = [];
    if (!thought) {
      thought = {
        type: "reasoning",
        id: newId("item"),
        index: this.items.length,
        hasSummary: false,
        ...newThought(),
      };
      this.thoughts.set(block, thought);
      this.items.push(thought);
      events.push(this.itemAdded(thought, { status: "in_progress", summary: [] }));
    }
    addThought(thought, text, metadata, at);
    if (!text) return events;
    if (!thought.hasSummary) {
      thought.hasSummary = true;
      events.push(this.summaryEvent(thought, "part.added", { part: summaryPart("") }));
    }
    events.push(this.summaryEvent(thought, "text.delta", { delta: text }));
    return events;
  }

  private closeReasoning(thought: Reasoning): ResponsesEvent[] {
    const text = thoughtText(thought);
    return [
      ...(thought.hasSummary
        ? [
            this.summaryEvent(thought, "text.done", { text }),
            this.summaryEvent(thought, "part.done", {
              part: summaryPart(text),
            }),
          ]
        : []),
      this.itemDone(thought, "completed"),
    ];
  }

  private summaryEvent(thought: Reasoning, name: string, more: Json): ResponsesEvent {
    return this.event(`response.reasoning_summary_${name}`, {
      output_index: thought.index,
      summary_index: 0,
      item_id: thought.id,
      ...more,
    });
  }

  // Text

  private say(
    block: string,
    text: string,
    metadata: Metadata | undefined,
    at: "start" | "delta" | "end",
  ): ResponsesEvent[] {
    let message = this.messages.get(block);
    if (!text && !metadata && !message) return [];
    const events: ResponsesEvent[] = [];
    if (!message) {
      message = {
        type: "message",
        id: newId("item"),
        index: this.items.length,
        text: "",
        hasPart: false,
        ...newText(),
      };
      this.messages.set(block, message);
      this.items.push(message);
      events.push(
        this.itemAdded(message, {
          role: "assistant",
          status: "in_progress",
          content: [],
        }),
      );
    }
    addText(message, text.length, metadata, at);
    if (!text) return events;
    message.text += text;
    if (!message.hasPart) {
      message.hasPart = true;
      events.push(
        this.event("response.content_part.added", {
          output_index: message.index,
          content_index: 0,
          item_id: message.id,
          part: textPart(""),
        }),
      );
    }
    events.push(
      this.event("response.output_text.delta", {
        output_index: message.index,
        content_index: 0,
        item_id: message.id,
        delta: text,
      }),
    );
    return events;
  }

  private closeMessage(message: Message, status: string): ResponsesEvent[] {
    const at = {
      output_index: message.index,
      content_index: 0,
      item_id: message.id,
    };
    return [
      ...(message.hasPart
        ? [
            this.event("response.output_text.done", {
              ...at,
              text: message.text,
            }),
            this.event("response.content_part.done", {
              ...at,
              part: textPart(message.text),
            }),
          ]
        : []),
      this.itemDone(message, status),
    ];
  }

  // Calls

  private begin(callId: string, name: string, metadata: Metadata | undefined): Call {
    const call: Call = {
      type: "function_call",
      id: newId("item"),
      index: -1,
      callId,
      name,
      arguments: "",
      metadata,
      whole: false,
    };
    this.calls.set(callId, call);
    this.held = call;
    return call;
  }

  /**
   * Tells of the call that began, once this part shows that it is the caller's.
   * xAI starts its hosted tools without a mark and says so only on `tool-call`,
   * after one delta; a reader told of one would run it. So a call waits for its
   * second delta, its `tool-call`, or anything that is not its own.
   */
  private release(part: Part): ResponsesEvent[] {
    const call = this.held;
    if (!call) return [];
    const own =
      part.type === "tool-call"
        ? part.toolCallId === call.callId
        : (part.type === "tool-input-delta" && !call.arguments) || part.type === "tool-input-end"
          ? part.id === call.callId
          : false;
    return own ? [] : this.announce(call);
  }

  private announce(call: Call): ResponsesEvent[] {
    this.held = undefined;
    call.index = this.items.length;
    this.items.push(call);
    return [
      this.itemAdded(call, {
        status: "in_progress",
        call_id: call.callId,
        name: call.name,
        arguments: "",
      }),
      ...this.argumentsDelta(call, call.arguments),
    ];
  }

  private addArguments(call: Call, delta: string): ResponsesEvent[] {
    call.arguments += delta;
    return call === this.held ? [] : this.argumentsDelta(call, delta);
  }

  private argumentsDelta(call: Call, delta: string): ResponsesEvent[] {
    if (!delta) return [];
    return [
      this.event("response.function_call_arguments.delta", {
        output_index: call.index,
        item_id: call.id,
        call_id: call.callId,
        name: call.name,
        delta,
      }),
    ];
  }

  private wholeCall(part: ToolCall): ResponsesEvent[] {
    const { toolCallId, toolName, input, providerMetadata } = part;
    const call = this.calls.get(toolCallId) ?? this.begin(toolCallId, toolName, undefined);
    this.calls.delete(toolCallId);
    call.name = toolName;
    const events = call === this.held ? this.announce(call) : [];
    call.metadata = merge(call.metadata, providerMetadata);
    call.whole = true;
    // Not every SDK streams all of the arguments it ends with.
    if (input.startsWith(call.arguments))
      events.push(...this.addArguments(call, input.slice(call.arguments.length)));
    call.arguments = input;
    return events;
  }

  private closeCall(call: Call, status: string): ResponsesEvent[] {
    return [
      this.event("response.function_call_arguments.done", {
        output_index: call.index,
        item_id: call.id,
        call_id: call.callId,
        name: call.name,
        arguments: argumentsOf(call),
      }),
      this.itemDone(call, status),
    ];
  }

  // The end

  private outcome(): Outcome {
    if (!this.finish)
      return {
        status: "failed",
        why: "the provider's stream ended before the answer did",
      };
    const { unified, raw } = this.finish.reason;
    const means = meaningOf(raw);
    if (unified === "error" || unified === "interrupted" || means === "failed")
      return {
        status: "failed",
        why: `the provider ended the answer with ${named(raw ?? unified)}`,
      };
    if (unified === "length") return { status: "incomplete", reason: "max_output_tokens" };
    if (unified === "content-filter") return { status: "incomplete", reason: "content_filter" };
    if (means === "max_output_tokens" || means === "content_filter")
      return { status: "incomplete", reason: means };
    if (means === "incomplete") return { status: "incomplete" };
    const calls = this.items.filter((item) => item.type === "function_call");
    // A call the SDK never confirmed must not run, nor be dropped in silence.
    if (calls.some((call) => !call.whole))
      return {
        status: "failed",
        why: "the provider ended the answer inside a function call",
      };
    const says = this.items.some((item) => item.type === "message" && item.text.trim());
    if (unified === "other" && !says && calls.length === 0)
      return {
        status: "failed",
        why: `the provider ended without an answer: ${named(raw ?? unified)}`,
      };
    return { status: "completed" };
  }

  /** What texts and calls need back: it has no place in their own items. */
  private keptState(): (Json & { id: string }) | undefined {
    const toolCalls: [string, Metadata][] = [];
    const texts: [string, Message["pieces"]][] = [];
    for (const item of this.items) {
      if (item.type === "function_call" && item.metadata)
        toolCalls.push([item.callId, item.metadata]);
      if (item.type === "message" && item.pieces.some((piece) => piece.metadata))
        texts.push([item.id, item.pieces]);
    }
    if (toolCalls.length + texts.length === 0) return undefined;
    return {
      type: "reasoning",
      id: newId("item"),
      status: "completed",
      summary: [],
      encrypted_content: encodeState({
        ...(toolCalls.length && { toolCalls: Object.fromEntries(toolCalls) }),
        ...(texts.length && { texts: Object.fromEntries(texts) }),
      }),
    };
  }

  private ignore(kind: string): ResponsesEvent[] {
    this.ignored[kind] = (this.ignored[kind] ?? 0) + 1;
    return [];
  }

  /** Says what an answer lost or how oddly it ended: names and counts only. */
  private log(): void {
    const { unified, raw } = this.finish?.reason ?? {};
    const odd =
      unified === "other" ||
      unified === "error" ||
      unified === "interrupted" ||
      (raw !== undefined && !meaningOf(raw));
    if (!odd && Object.keys(this.ignored).length === 0) return;
    this.write("[athena-plugins] an AI SDK answer", {
      model: this.model,
      ...(odd && { finish: unified, raw: raw && named(raw) }),
      ignored: this.ignored,
    });
  }

  // Events

  private start(): ResponsesEvent[] {
    if (this.started) return [];
    this.started = true;
    return [
      this.event("response.created", {
        response: this.response("in_progress", []),
      }),
    ];
  }

  private close(status: string, output: Json[], more: Json): ResponsesEvent[] {
    this.closed = true;
    return [
      ...this.start(),
      this.event(`response.${status}`, {
        response: { ...this.response(status, output), ...more },
      }),
    ];
  }

  private response(status: string, output: Json[]): Json {
    return {
      id: this.id,
      object: "response",
      created_at: this.created,
      completed_at: status === "in_progress" ? null : this.created,
      status,
      model: this.model,
      output,
      usage: usageOf(this.finish?.usage),
    };
  }

  private itemAdded(item: Reasoning | Message | Call, more: Json) {
    return this.event("response.output_item.added", {
      output_index: item.index,
      item: { type: item.type, id: item.id, ...more },
    });
  }

  private itemDone(item: Reasoning | Message | Call, status: string) {
    return this.event("response.output_item.done", {
      output_index: item.index,
      item: itemOf(item, status),
    });
  }

  private event(type: string, more: Json): ResponsesEvent {
    return { type, sequence_number: this.sequence++, ...more };
  }
}

// Items

const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`;

const summaryPart = (text: string) => ({ type: "summary_text", text });

const textPart = (text: string) => ({
  type: "output_text",
  text,
  annotations: [],
  logprobs: [],
});

const thoughtText = (thought: Reasoning) => thought.pieces.map((piece) => piece.text).join("");

const argumentsOf = (call: Call) => call.arguments.trim() || "{}";

const messageItem = (id: string, text: string, status: string): Json => ({
  type: "message",
  id,
  role: "assistant",
  content: [textPart(text)],
  status,
});

/** A finished item, the same in its own event and in the whole response. */
function itemOf(item: Reasoning | Message | Call, status: string): Json {
  if (item.type === "message") return messageItem(item.id, item.text, status);
  if (item.type === "function_call")
    return {
      type: item.type,
      id: item.id,
      call_id: item.callId,
      name: item.name,
      arguments: argumentsOf(item),
      status,
    };
  const text = thoughtText(item);
  return {
    type: item.type,
    id: item.id,
    status: "completed",
    summary: text ? [summaryPart(text)] : [],
    encrypted_content: encodeState({ reasoning: item.pieces }),
  };
}

// Finish words

type Meaning =
  | "finished"
  | "max_output_tokens"
  | "content_filter"
  /** Cut, for a reason the Responses format has no word for. */
  | "incomplete"
  | "failed";

/**
 * What the vendors' own finish words mean, the same for all of them. The SDKs
 * hide some behind `other`, and xAI's hides all of them behind `tool-calls`
 * when a whole answer has a call: a cut answer would look finished. Only words
 * that a vendor's documentation or SDK defines are here. Any other ends an
 * answer that says something as finished, and is logged by its name.
 */
const FINISH_WORDS: Record<Meaning, string[]> = {
  finished: [
    "stop",
    "completed",
    "end_turn",
    "stop_sequence",
    "pause_turn",
    "tool_use",
    "tool_calls",
    "tool-calls",
    "function_call",
    "requires_action",
  ],
  max_output_tokens: [
    "length",
    "max_tokens",
    "max_output_tokens",
    "model_context_window_exceeded",
    "model_length",
    "continuation",
  ],
  content_filter: [
    "content_filter",
    "content-filter",
    "content_filtered",
    "guardrail_intervened",
    "refusal",
    "sensitive",
    // Google's
    "safety",
    "recitation",
    "language",
    "blocklist",
    "prohibited_content",
    "spii",
    "escalation",
    "model_armor",
    "image_safety",
    "image_prohibited_content",
    "image_recitation",
  ],
  incomplete: ["incomplete", "repetition"],
  failed: [
    "error",
    "failed",
    "cancelled",
    "abort",
    "network_error",
    "insufficient_system_resource",
    "schema_enforcement_failed",
    "malformed_model_output",
    "malformed_tool_use",
    // Google's
    "malformed_function_call",
    "malformed_response",
    "unexpected_tool_call",
    "too_many_tool_calls",
    "missing_thought_signature",
    "pup_limited_disabled",
  ],
};

const MEANINGS = new Map(
  Object.entries(FINISH_WORDS).flatMap(([meaning, words]) =>
    words.map((word) => [word, meaning as Meaning] as const),
  ),
);

const meaningOf = (word: string | undefined) => MEANINGS.get(word?.toLowerCase() ?? "");

// Usage and errors

/**
 * Only what the vendor counted. Most SDKs report 0 for the cached and the
 * reasoning tokens it said nothing about, and no request has 0 input tokens,
 * so a 0 there is left out as well.
 */
function usageOf(usage: LanguageModelV4Usage | undefined): Json | null {
  const input = usage?.inputTokens.total;
  const output = usage?.outputTokens.total;
  if (!input && !output) return null;
  const cached = usage?.inputTokens.cacheRead;
  const written = usage?.inputTokens.cacheWrite;
  const reasoning = usage?.outputTokens.reasoning;
  return {
    ...(input && { input_tokens: input }),
    ...(output !== undefined && { output_tokens: output }),
    ...(input && output !== undefined && { total_tokens: input + output }),
    ...((cached || written) && {
      input_tokens_details: {
        ...(cached && { cached_tokens: cached }),
        ...(written && { cache_write_tokens: written }),
      },
    }),
    ...(reasoning && {
      output_tokens_details: { reasoning_tokens: reasoning },
    }),
  };
}

const DEFAULT_CODE = "upstream_stream_error";

/** A name or a code, never a sentence: a vendor's text can quote the chat. */
export const isName = (value: unknown): value is string =>
  typeof value === "string" && /^[\w.-]{1,64}$/.test(value);

const named = (value: string) => (isName(value) ? value : "an unknown reason");

/** The code is what the caller decides by whether to send the request again. */
function describeError(error: unknown): {
  code: string;
  type?: string;
  message: string;
} {
  const { name, type, code, statusCode } = (
    error !== null && typeof error === "object" ? error : {}
  ) as Json;
  // Some vendors number their own errors.
  const status = [statusCode, code].find(
    (value) => typeof value === "number" && value >= 400 && value <= 599,
  );
  const word = [code, type].find(isName);
  const details = [
    isName(name) && name,
    status !== undefined && `status ${String(status)}`,
    word,
  ].filter(Boolean);
  return {
    code:
      status === 429 && word !== "insufficient_quota"
        ? "rate_limit_exceeded"
        : (word ?? DEFAULT_CODE),
    ...(isName(type) && { type }),
    message: `the provider's stream failed${details.length ? ` (${details.join(", ")})` : ""}`,
  };
}
