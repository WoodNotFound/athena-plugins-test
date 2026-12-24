import type {
  LanguageModelV4CallOptions,
  LanguageModelV4FilePart,
  LanguageModelV4FunctionTool,
  LanguageModelV4Message,
  LanguageModelV4Prompt,
  LanguageModelV4TextPart,
  LanguageModelV4ToolCallPart,
  LanguageModelV4ToolChoice,
  LanguageModelV4ToolResultPart,
  SharedV4ProviderMetadata,
} from "@ai-sdk/provider";
import { isFullMediaType, isUrlSupported } from "@ai-sdk/provider-utils";
import { ConvertError } from "@phi-ai/athena-plugin-sdk/errors";
import { IMAGE_NOTE, lastSaid } from "@phi-ai/athena-plugin-sdk/request-images";

import { decodeState, type ProviderState } from "./provider-state";
import type { VendorRules } from "./rules";

type Item = Record<string, unknown>;
type UserPart = LanguageModelV4TextPart | LanguageModelV4FilePart;
type AssistantPart = Extract<LanguageModelV4Message, { role: "assistant" }>["content"][number];

interface CallContext {
  rules: VendorRules;
  headers: Headers;
  signal: AbortSignal;
  maxOutputTokens?: number;
  /** The model's own, already awaited. */
  supportedUrls: Record<string, RegExp[]>;
}

interface InputContext extends Pick<CallContext, "rules" | "supportedUrls"> {
  /** What the vendor will not see as it was asked for, by Responses name. */
  downgraded: Set<string>;
}

/**
 * One OpenAI Responses request as an AI SDK call. Every vendor plugin built on
 * an AI SDK package goes through here; `rules` holds what differs.
 *
 * The same history must always convert to the same prompt: vendors cache by
 * prefix, and Claude refuses a thinking block whose prefix changed.
 */
export function toCallOptions(
  body: unknown,
  context: CallContext,
): {
  options: LanguageModelV4CallOptions;
  stream: boolean;
  downgraded: string[];
} {
  if (!isObject(body)) invalid("the request must be an object");
  refuseStoredFeatures(body);
  const { rules } = context;
  const downgraded = new Set<string>();
  const { responseFormat, instruction } = formatOf(body.text, rules);
  if (instruction) downgraded.add("text.format");
  const prompt = promptOf(body, { ...context, downgraded });
  if (instruction) addInstruction(prompt, instruction);
  let tools = toolsOf(body.tools, rules, downgraded);
  let toolChoice = tools && toolChoiceOf(body.tool_choice);
  if (
    rules.toolChoice === "auto" &&
    tools &&
    toolChoice &&
    (toolChoice.type === "required" || toolChoice.type === "tool")
  ) {
    if (toolChoice.type === "tool") {
      const name = toolChoice.toolName;
      tools = tools.filter((tool) => tool.name === name);
      if (!tools.length) invalid("tool_choice names a tool that was not offered");
      addInstruction(prompt, `You must call the ${name} tool now.`);
    } else {
      addInstruction(prompt, "You must call a tool now.");
    }
    downgraded.add("tool_choice");
    toolChoice = { type: "auto" };
  }
  // The SDK has no common setting for it.
  if (tools && body.parallel_tool_calls === false && !rules.parallelToolCalls)
    downgraded.add("parallel_tool_calls");
  const sampling = (name: "temperature" | "top_p") => {
    const value = body[name];
    if (typeof value !== "number") return undefined;
    if (rules.sampling) return value;
    downgraded.add(name);
    return undefined;
  };
  const maxOutputTokens =
    typeof body.max_output_tokens === "number" ? body.max_output_tokens : context.maxOutputTokens;
  const options: LanguageModelV4CallOptions = {
    prompt,
    abortSignal: context.signal,
    headers: headersOf(context.headers),
    ...given("maxOutputTokens", maxOutputTokens),
    ...given("temperature", sampling("temperature")),
    ...given("topP", sampling("top_p")),
    ...given("stopSequences", stopsOf(body.stop)),
    ...given("reasoning", effortOf(body.reasoning, downgraded)),
    ...given("responseFormat", responseFormat),
    ...given("tools", tools),
    ...given("toolChoice", toolChoice),
    ...given("providerOptions", rules.providerOptions),
  };
  return {
    options: rules.cache?.(options) ?? options,
    stream: body.stream === true,
    downgraded: [...downgraded],
  };
}

/** Not in Responses: a Chat request brings it. */
function stopsOf(value: unknown): string[] | undefined {
  const stops = (Array.isArray(value) ? value : [value]).filter(
    (stop): stop is string => typeof stop === "string",
  );
  return stops.length > 0 ? stops : undefined;
}

function refuseStoredFeatures(body: Item): void {
  if (body.additional_tools !== undefined) refuseAppendOnlyTools();
  if (body.previous_response_id)
    unsupported("previous_response_id requires native Responses storage");
  if (body.background) unsupported("background requires native Responses execution");
  if (body.conversation) unsupported("conversation requires native Responses storage");
}

function refuseAppendOnlyTools(): never {
  throw new ConvertError("append_only_tools", "additional_tools requires append-only tool support");
}

/** The SDK writes the body and the host adds the key, so neither comes along. */
export function headersOf(headers: Headers): Record<string, string> {
  const kept: Record<string, string> = {};
  headers.forEach((value, name) => {
    if (!["authorization", "content-type", "content-length"].includes(name)) kept[name] = value;
  });
  return kept;
}

// The prompt

/** One user message, or one turn of the assistant with its calls' results. */
type Entry = { role: "user"; parts: UserPart[] } | Turn;

interface Turn {
  role: "assistant";
  items: Item[];
  calls: Array<{ item: Item; result?: Item }>;
}

function promptOf(body: Item, context: InputContext): LanguageModelV4Prompt {
  const items = itemsOf(body.input);
  const system: string[] = [];
  if (typeof body.instructions === "string") system.push(body.instructions);
  // Google's and Bedrock's SDKs refuse a system message anywhere else.
  let start = 0;
  for (; start < items.length; start++) {
    const text = systemTextOf(items[start]!);
    if (text === undefined) break;
    system.push(text);
  }
  const sent: SentAs = {
    id: callIds(context.rules.toolCallIds),
    name: toolNames(body.tools, context),
  };
  const messages = entriesOf(items.slice(start), context).flatMap((entry) =>
    entry.role === "user"
      ? [userMessage(entry.parts, context)]
      : turnMessages(entry, sent, context),
  );
  const systemMessages = system
    .filter(hasText)
    .map((content) => ({ role: "system" as const, content }));
  if (messages.length === 0 && systemMessages.length === 0) invalid("the request has no input");
  // Some vendors refuse a conversation that the assistant began or that holds
  // nothing but the system prompt.
  if (messages[0]?.role !== "user")
    messages.unshift({
      role: "user",
      content: [textPart("(Start of the conversation)")],
    });
  return [...systemMessages, ...messages];
}

function itemsOf(input: unknown): Item[] {
  if (input === undefined || input === null) return [];
  if (typeof input === "string") return [{ role: "user", content: input }];
  if (!Array.isArray(input)) invalid("input must be a string or a list");
  return input.map((item) => {
    if (typeof item === "string") return { role: "user", content: item };
    if (!isObject(item)) invalid("an input item must be an object");
    // Content that stands alone, without its message.
    return String(item.type).startsWith("input_") ? { role: "user", content: [item] } : item;
  });
}

const isMessage = (item: Item) => item.type === undefined || item.type === "message";
const isSystem = (item: Item) => item.role === "system" || item.role === "developer";
const isText = (part: Item) =>
  part.type === "input_text" || part.type === "output_text" || part.type === "text";

/** A system message's text; `undefined` when it is not one, or holds more. */
function systemTextOf(item: Item): string | undefined {
  if (!isMessage(item) || !isSystem(item)) return undefined;
  const parts = partsOf(item.content);
  if (!parts.every(isText)) return undefined;
  return parts.map((part) => String(part.text ?? "")).join("\n\n");
}

/** Groups the assistant's consecutive items, and gives each call its result. */
function entriesOf(items: Item[], context: InputContext): Entry[] {
  const entries: Entry[] = [];
  const justSaid = lastSaid(items);
  let open: Turn | undefined;
  // The newest turn that made a call with this id: ids can come back.
  const turnOfCall = new Map<unknown, Turn>();
  const addToTurn = (item: Item): Turn => {
    if (!open) {
      open = { role: "assistant", items: [], calls: [] };
      entries.push(open);
    }
    open.items.push(item);
    return open;
  };
  for (const [index, item] of items.entries()) {
    if (isMessage(item)) {
      if (item.role === "assistant") {
        addToTurn(item);
      } else if (item.role === "user" || isSystem(item)) {
        const parts = partsOf(item.content).flatMap((part) =>
          userParts(part, context, justSaid.has(index)),
        );
        // Nothing of it is sent, so it must not split the assistant's turn.
        if (parts.length === 0) continue;
        open = undefined;
        entries.push({ role: "user", parts });
      } else {
        invalid("a message has an unknown role");
      }
      continue;
    }
    switch (item.type) {
      case "reasoning":
        addToTurn(item);
        break;
      case "function_call": {
        const turn = addToTurn(item);
        turn.calls.push({ item });
        turnOfCall.set(item.call_id, turn);
        break;
      }
      case "function_call_output": {
        const calls = turnOfCall
          .get(item.call_id)
          ?.calls.filter((call) => call.item.call_id === item.call_id);
        const call = calls?.find((call) => !call.result) ?? calls?.at(-1);
        if (!call) {
          // Refusing it would fail this and every later turn.
          context.downgraded.add("function_call_output");
          break;
        }
        open = undefined;
        call.result = item;
        break;
      }
      case "additional_tools":
        refuseAppendOnlyTools();
      case "item_reference":
        unsupported("item_reference requires native Responses storage");
      default:
        // What another provider's own tools left behind.
        context.downgraded.add("input_item");
    }
  }
  return entries;
}

function userMessage(parts: UserPart[], { rules }: InputContext): LanguageModelV4Message {
  if (!rules.separateTexts) return { role: "user", content: parts };
  const first = parts.findIndex((part) => part.type === "text");
  return {
    role: "user",
    content: parts.map((part, index) =>
      part.type === "text" && index > first ? afterBlankLine(part) : part,
    ),
  };
}

/** What calls and tools are called in this request. */
interface SentAs {
  id: (id: string) => string;
  name: (name: string) => string;
}

const NO_RESULT = "No result was recorded; the outcome is unknown.";

/** The assistant's message, then its calls' results and the images in them. */
function turnMessages(turn: Turn, sent: SentAs, context: InputContext): LanguageModelV4Message[] {
  const { rules, downgraded } = context;
  // A signature can stand after the call or text it belongs to, so every
  // reasoning item is read before anything is converted.
  const states = new Map<Item, ProviderState | undefined>();
  const callMetadata = new Map<unknown, SharedV4ProviderMetadata>();
  const textPieces = new Map<unknown, TextPieces>();
  const madeCalls = new Set(turn.calls.map(({ item }) => item.call_id));
  const written = new Set(turn.items.filter(isMessage).map(({ id }) => id));
  for (const item of turn.items) {
    if (typeof item.encrypted_content !== "string") continue;
    const state = decodeState(item.encrypted_content);
    if (!state) downgraded.add("reasoning");
    states.set(item, state);
    for (const [id, metadata] of Object.entries(state?.toolCalls ?? {})) {
      callMetadata.set(id, metadata);
      if (!madeCalls.has(id)) downgraded.add("reasoning");
    }
    for (const [id, pieces] of Object.entries(state?.texts ?? {})) {
      textPieces.set(id, pieces);
      if (!written.has(id)) downgraded.add("reasoning");
    }
  }

  const results = new Map(turn.calls.map((call) => [call.item, call.result]));
  const parts: AssistantPart[] = [];
  const toolResults: LanguageModelV4ToolResultPart[] = [];
  const returned: UserPart[] = [];
  let lastText: LanguageModelV4TextPart | undefined;
  for (const item of turn.items) {
    if (item.type === "reasoning") {
      parts.push(...reasoningParts(item, states));
    } else if (item.type === "function_call") {
      // Vendors refuse a call without a name.
      if (!item.call_id || !item.name) {
        downgraded.add("function_call");
        continue;
      }
      const call = callPart(item, sent, callMetadata.get(item.call_id), context);
      parts.push(call);
      // They also refuse a call without a result (its run was cut short).
      // Leaving the call out instead would change what a later thinking block
      // was signed for, or end the request on the assistant.
      const result = results.get(item);
      if (!result) downgraded.add("function_call");
      const { text, others } = resultOf(result?.output ?? NO_RESULT, context);
      toolResults.push({
        type: "tool-result",
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        output: { type: "text", value: text },
      });
      if (others.length)
        returned.push(textPart(`Returned by tool call ${call.toolCallId}:`), ...others);
    } else {
      for (const [first, ...rest] of answerTexts(item, textPieces.get(item.id), context)) {
        const apart =
          rules.separateTexts && lastText && !lastText.providerOptions && !first.providerOptions;
        parts.push(apart ? afterBlankLine(first) : first, ...rest);
        lastText = rest.at(-1) ?? first;
      }
    }
  }
  // Reasoning alone says nothing, and Claude refuses a request that ends in it.
  const says = parts.some(
    (part) => part.type === "tool-call" || (part.type === "text" && hasText(part.text)),
  );
  if (!says) return [];
  if (
    rules.missingReasoning &&
    toolResults.length &&
    !parts.some((part) => part.type === "reasoning" && part.text)
  )
    parts.unshift({ type: "reasoning", text: rules.missingReasoning });
  return [
    { role: "assistant", content: parts },
    ...(toolResults.length ? [{ role: "tool" as const, content: toolResults }] : []),
    ...(returned.length ? [userMessage(returned, context)] : []),
  ];
}

function reasoningParts(item: Item, states: Map<Item, ProviderState | undefined>): AssistantPart[] {
  if (states.has(item))
    return (states.get(item)?.reasoning ?? []).map(({ text, metadata }) => ({
      type: "reasoning",
      text,
      ...given("providerOptions", metadata),
    }));
  // No vendor's state: a model behind another provider wrote its thoughts out.
  const text = partsOf(item.summary)
    .map((part) => String(part.text ?? ""))
    .filter(Boolean)
    .join("\n");
  return text ? [{ type: "reasoning", text }] : [];
}

type TextPieces = NonNullable<ProviderState["texts"]>[string];

/** A message's texts, each in the pieces that its signatures divide it into. */
function answerTexts(
  item: Item,
  pieces: TextPieces | undefined,
  { downgraded }: InputContext,
): Array<[LanguageModelV4TextPart, ...LanguageModelV4TextPart[]]> {
  const texts = partsOf(item.content)
    .map((part) => part.text ?? part.refusal)
    .filter((text) => typeof text === "string");
  const whole = texts.join("");
  const asWritten = () =>
    texts.filter(hasText).map((text): [LanguageModelV4TextPart] => [textPart(text)]);
  if (!pieces?.some((piece) => piece.metadata)) return asWritten();
  // Somebody shortened the text: nothing says where a piece ends now.
  if (pieces.reduce((sum, { length }) => sum + length, 0) !== whole.length) {
    downgraded.add("reasoning");
    return asWritten();
  }
  let end = 0;
  const [first, ...rest] = pieces
    .map(({ length, metadata }) => ({
      ...textPart(whole.slice(end, (end += length))),
      ...given("providerOptions", metadata),
    }))
    .filter((part) => part.text || part.providerOptions);
  return first ? [[first, ...rest]] : [];
}

function callPart(
  item: Item,
  sent: SentAs,
  metadata: SharedV4ProviderMetadata | undefined,
  { downgraded }: InputContext,
): LanguageModelV4ToolCallPart {
  let input: unknown = {};
  if (item.arguments) {
    try {
      input = JSON.parse(String(item.arguments));
    } catch {
      input = undefined;
    }
    if (!isObject(input)) {
      downgraded.add("function_call.arguments");
      input = {};
    }
  }
  return {
    type: "tool-call",
    toolCallId: sent.id(String(item.call_id)),
    toolName: sent.name(String(item.name)),
    input,
    ...given("providerOptions", metadata),
  };
}

/**
 * Gives every call of one request the id it is sent under. Some models number
 * their calls anew in every answer, and Claude refuses an id that appears twice.
 */
function callIds(accepted: RegExp | undefined): (id: string) => string {
  const sent = new Set<string>();
  const uses = new Map<string, number>();
  return (id) => {
    let use = uses.get(id) ?? 0;
    let unique: string;
    do {
      use++;
      unique = acceptedId(use === 1 ? id : `${id}_${use}`, accepted);
    } while (sent.has(unique));
    uses.set(id, use);
    sent.add(unique);
    return unique;
  };
}

/** The id, or when the vendor refuses it, a hash of it in a form that fits. */
function acceptedId(id: string, accepted: RegExp | undefined): string {
  if (!accepted || accepted.test(id)) return id;
  const digits = hashOf(id);
  for (let length = digits.length; length > 0; length--) {
    // The last digits, because the first one is nearly always the same few.
    const fitting = digits.slice(-length);
    if (accepted.test(fitting)) return fitting;
  }
  return digits;
}

/** Gives each tool the name it is sent under, always the same for a name. */
function toolNames(tools: unknown, { rules, downgraded }: InputContext): (name: string) => string {
  const accepted = rules.toolNames;
  const offered = new Set(
    Array.isArray(tools) ? tools.filter(isObject).map(({ name }) => name) : [],
  );
  return (name) => {
    if (!accepted || accepted.test(name) || offered.has(name)) return name;
    downgraded.add("function_call.name");
    const readable = name.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40);
    for (let n = 1; ; n++) {
      const hash = hashOf(n === 1 ? name : `${name}_${n}`);
      const similar = `${readable}_${hash}`;
      // Some vendors want a letter first.
      const safe = accepted.test(similar) ? similar : `tool_${hash}`;
      if (!offered.has(safe)) return safe;
    }
  };
}

/** 13 lowercase letters and digits: a name needs no cryptographic hash. */
function hashOf(text: string): string {
  // FNV-1a, 64 bits.
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < text.length; index++)
    hash = BigInt.asUintN(64, (hash ^ BigInt(text.charCodeAt(index))) * 0x100000001b3n);
  return hash.toString(36).padStart(13, "0");
}

/** Most SDKs send a result that is not plain text as JSON, images included. */
function resultOf(output: unknown, context: InputContext): { text: string; others: UserPart[] } {
  if (isObject(output)) return { text: JSON.stringify(output), others: [] };
  const parts = partsOf(output);
  return {
    text: parts
      .filter(isText)
      .map((part) => String(part.text ?? ""))
      .join("\n"),
    others: parts.filter((part) => !isText(part)).flatMap((part) => userParts(part, context)),
  };
}

// Content

function partsOf(content: unknown): Item[] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  if (content === undefined || content === null) return [];
  return Array.isArray(content) ? content.filter(isObject) : [];
}

function userParts(part: Item, context: InputContext, justSaid = false): UserPart[] {
  if (isText(part)) {
    const text = String(part.text ?? "");
    return hasText(text) ? [textPart(text)] : [];
  }
  if (part.type === "input_image") {
    const image = imagePart(part.image_url, context);
    if (typeof image !== "string") return [image];
    // The person must learn that it was not seen. Later, or when a tool made
    // it, the same error would fail every turn from here on.
    if (justSaid) invalid(image);
    context.downgraded.add("input_image");
    return [textPart(IMAGE_NOTE)];
  }
  if (part.type === "input_file") {
    const file = context.rules.files && filePart(part);
    if (file) return [file];
    // One file must not fail this and every later turn.
    context.downgraded.add("input_file");
    return [
      textPart(
        typeof part.filename === "string"
          ? `[The attached file ${part.filename} was not sent to the model.]`
          : "[An attached file was not sent to the model.]",
      ),
    ];
  }
  context.downgraded.add("input_content");
  return [textPart("[A part of this message was not sent to the model.]")];
}

/** The image, or why the model cannot have it. */
function imagePart(
  value: unknown,
  { rules, supportedUrls }: InputContext,
): LanguageModelV4FilePart | string {
  if (!rules.images) return "the model does not accept images";
  const wrongType = "the model does not accept images of this type";
  const takes = (mediaType: string) => rules.imageTypes?.includes(mediaType) ?? true;
  const inline = readDataUrl(value);
  if (inline?.mediaType.startsWith("image/")) {
    const mediaType = inline.mediaType === "image/jpg" ? "image/jpeg" : inline.mediaType;
    if (!isFullMediaType(mediaType) || !takes(mediaType)) return wrongType;
    return {
      type: "file",
      mediaType,
      data: { type: "data", data: inline.data },
    };
  }
  if (typeof value === "string" && /^https:/i.test(value)) {
    const url = URL.parse(value);
    const mediaType = url && imageTypeOf(url);
    if (!mediaType || !isUrlSupported({ mediaType, url: url.href, supportedUrls }))
      return "the model cannot load an image from this address";
    if (!takes(mediaType)) return wrongType;
    return { type: "file", mediaType, data: { type: "url", url } };
  }
  return "an image must be a base64 data URL or an https URL";
}

/** Some models list the image types they load, so the address has to tell. */
function imageTypeOf(url: URL): string {
  const extension = /\.(png|jpe?g|webp|gif|bmp)$/i.exec(url.pathname)?.[1]?.toLowerCase();
  if (!extension) return "image/*";
  return `image/${extension === "jpg" ? "jpeg" : extension}`;
}

/** A PDF or text file sent inline; `undefined` for anything else. */
function filePart(part: Item): LanguageModelV4FilePart | undefined {
  const file = readDataUrl(part.file_data);
  if (!file) return undefined;
  const isPdf = file.mediaType === "application/pdf";
  if (!isPdf && !file.mediaType.startsWith("text/")) return undefined;
  return {
    type: "file",
    // Anthropic's SDK takes no other kind of text.
    mediaType: isPdf ? file.mediaType : "text/plain",
    data: { type: "data", data: file.data },
    ...(typeof part.filename === "string" && { filename: part.filename }),
  };
}

/** The media type and base64 data of a data URL that holds some. */
function readDataUrl(value: unknown): { mediaType: string; data: string } | undefined {
  if (typeof value !== "string") return undefined;
  const head = /^data:([^;,]+)([^,]*),/i.exec(value);
  if (!head) return undefined;
  let data = value.slice(head[0].length);
  if (!/;base64$/i.test(head[2]!)) {
    try {
      data = Buffer.from(decodeURIComponent(data)).toString("base64");
    } catch {
      return undefined;
    }
  }
  data = data.replace(/\s+/g, "");
  if (!data || /[^A-Za-z0-9+/=]/.test(data)) return undefined;
  return { mediaType: head[1]!.toLowerCase(), data };
}

// Settings

const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

function effortOf(
  reasoning: unknown,
  downgraded: Set<string>,
): (typeof EFFORTS)[number] | undefined {
  const value = isObject(reasoning) ? reasoning.effort : undefined;
  if (value === undefined || value === null) return undefined;
  const effort = EFFORTS.find((known) => known === value);
  if (!effort) downgraded.add("reasoning.effort");
  return effort;
}

function toolsOf(
  tools: unknown,
  rules: VendorRules,
  downgraded: Set<string>,
): LanguageModelV4FunctionTool[] | undefined {
  if (tools === undefined || tools === null) return undefined;
  if (!Array.isArray(tools)) invalid("tools must be a list");
  const converted = tools.map((tool): LanguageModelV4FunctionTool => {
    if (!isObject(tool)) invalid("a tool must be an object");
    if (tool.type === "web_search" || tool.type === "web_search_preview")
      throw new ConvertError("web_search", "hosted web search requires a native provider");
    if (tool.type !== "function") unsupported("hosted tools require a native provider");
    if (typeof tool.name !== "string") invalid("a tool needs a name");
    if (tool.strict === true && !rules.strictTools) downgraded.add("tools.strict");
    return {
      type: "function",
      name: tool.name,
      ...(typeof tool.description === "string" && {
        description: tool.description,
      }),
      inputSchema: isObject(tool.parameters) ? tool.parameters : { type: "object", properties: {} },
      ...(rules.strictTools && typeof tool.strict === "boolean" && { strict: tool.strict }),
    };
  });
  return converted.length ? converted : undefined;
}

function toolChoiceOf(value: unknown): LanguageModelV4ToolChoice | undefined {
  if (value === undefined || value === null) return undefined;
  if (value === "auto" || value === "none") return { type: value };
  let choice: LanguageModelV4ToolChoice;
  if (value === "required") choice = { type: "required" };
  else if (!isObject(value)) invalid("tool_choice is unknown");
  else if (value.type !== "function" || typeof value.name !== "string")
    unsupported("tool_choice names something other than a function");
  else choice = { type: "tool", toolName: value.name };
  return choice;
}

/** The response format, or what to tell a model whose vendor has no such one. */
function formatOf(
  text: unknown,
  { structuredOutput }: VendorRules,
): {
  responseFormat?: LanguageModelV4CallOptions["responseFormat"];
  instruction?: string;
} {
  const format = isObject(text) ? text.format : undefined;
  if (format === undefined || format === null) return {};
  if (!isObject(format)) invalid("text.format must be an object");
  if (format.type === "text") return {};
  if (format.type === "json_object")
    return structuredOutput === "none"
      ? { instruction: "Answer with one JSON object and nothing else." }
      : { responseFormat: { type: "json" } };
  if (format.type !== "json_schema") unsupported("text.format is unknown");
  const { schema, name, description } = format;
  if (!isObject(schema)) invalid("text.format needs a schema");
  if (structuredOutput === "schema")
    return {
      responseFormat: {
        type: "json",
        schema,
        ...(typeof name === "string" && { name }),
        ...(typeof description === "string" && { description }),
      },
    };
  return {
    ...(structuredOutput === "json-object" && {
      responseFormat: { type: "json" },
    }),
    instruction:
      "Answer with one JSON object and nothing else. It must follow this " +
      `JSON Schema:\n${JSON.stringify(schema)}`,
  };
}

function addInstruction(prompt: LanguageModelV4Prompt, text: string): void {
  const last = prompt.findLast((message) => message.role === "system");
  if (last) last.content = `${last.content}\n\n${text}`;
  else prompt.unshift({ role: "system", content: text });
}

// Small helpers

const isObject = (value: unknown): value is Item =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Vendors refuse a text of nothing, or of nothing but spaces. */
const hasText = (text: string) => text.trim() !== "";

const textPart = (text: string): LanguageModelV4TextPart => ({
  type: "text",
  text,
});

const afterBlankLine = (part: LanguageModelV4TextPart): LanguageModelV4TextPart => ({
  ...part,
  text: `\n\n${part.text}`,
});

/** `{ [name]: value }`, or nothing when there is no value. */
function given<Name extends string, Value>(
  name: Name,
  value: Value | undefined,
): { [key in Name]?: Value } {
  return (value === undefined ? {} : { [name]: value }) as {
    [key in Name]?: Value;
  };
}

function invalid(message: string): never {
  throw new ConvertError("invalid_request", message);
}

function unsupported(message: string): never {
  throw new ConvertError("unsupported_provider_capability", message);
}
