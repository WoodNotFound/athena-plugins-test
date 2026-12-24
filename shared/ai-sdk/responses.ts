import type { LanguageModelV4, LanguageModelV4StreamPart, SharedV4Warning } from "@ai-sdk/provider";
import { IMAGES_REPLACED_HEADER } from "@phi-ai/athena-plugin-sdk/request-images";

import { vendorAnswer } from "./errors";
import { Answer, isName, toResponsesStream, type Log } from "./events";
import type { SdkContext, VendorLink } from "./fetch";
import { toCallOptions } from "./request";
import type { VendorRules } from "./rules";

/** One request on its way to the vendor. */
export interface VendorCall {
  model: string;
  body: unknown;
  headers: Headers;
  /** The caller's, which also ends with `end`. */
  signal: AbortSignal;
  /** Stops whatever the vendor may still be doing for this request. */
  end(): void;
  link: VendorLink;
  log: Log;
  /** One line for the log, when there is something to say. */
  report(status: number, downgraded: readonly string[]): void;
}

export interface LanguageOptions {
  language(id: string, context: SdkContext): LanguageModelV4;
  rules: VendorRules | ((model: string) => VendorRules);
  maxOutputTokens?(model: string, context: SdkContext): Promise<number | undefined>;
}

type Parts = ReadableStream<LanguageModelV4StreamPart>;

/**
 * Answers a Responses request with a language model. The vendor is always asked
 * for a stream, also when the caller wants the answer whole: Gemini's SDK puts
 * a signature in the wrong place in a whole answer.
 */
export async function answerResponses(
  call: VendorCall,
  options: LanguageOptions,
): Promise<Response> {
  const { model, link, signal } = call;
  const { rules, maxOutputTokens } = options;
  const language = options.language(model, link.streaming);
  const request = toCallOptions(call.body, {
    rules: typeof rules === "function" ? rules(model) : rules,
    headers: call.headers,
    signal,
    supportedUrls: await language.supportedUrls,
    ...(!hasLimit(call.body) && {
      maxOutputTokens: await maxOutputTokens?.(model, link.context),
    }),
  });
  const { stream, response } = await language.doStream(request.options);
  const headers = headersOf(response?.headers);
  if (request.downgraded.includes("input_image")) headers.set(IMAGES_REPLACED_HEADER, "1");

  let status = 200;
  let warnings: SharedV4Warning[] = [];
  const parts = stream.pipeThrough(
    new TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart>({
      transform(part, controller) {
        if (part.type === "stream-start") warnings = part.warnings;
        controller.enqueue(part);
      },
    }),
  );
  const report = () => call.report(status, [...request.downgraded, ...warnings.map(nameOf)]);

  if (request.stream) {
    headers.set("content-type", "text/event-stream; charset=utf-8");
    headers.set("cache-control", "no-cache");
    const events = toResponsesStream(parts, { model, log: call.log });
    return new Response(
      until(events, signal, () => {
        call.end();
        report();
      }),
      { headers },
    );
  }

  const { answer, error } = await collect(parts, model, call.log);
  // A caller that gave up must not read it as the vendor's failure.
  signal.throwIfAborted();
  call.end();
  if (answer.status !== "failed") {
    report();
    return Response.json(answer, { headers });
  }
  const said = error !== undefined && vendorAnswer(error);
  // As a failed request, so that the callers see it and may ask again.
  const failed =
    said ||
    Response.json(answer, {
      status: codeOf(answer) === "rate_limit_exceeded" ? 429 : 502,
    });
  status = failed.status;
  report();
  return failed;
}

/** The same object that a stream of these parts ends with. */
async function collect(
  parts: Parts,
  model: string,
  log: Log,
): Promise<{ answer: Record<string, unknown>; error?: unknown }> {
  const answer = new Answer(model, log);
  const reader = parts.getReader();
  let error: unknown;
  let events: ReturnType<Answer["read"]> = [];
  while (!answer.closed) {
    try {
      const { done, value } = await reader.read();
      if (value?.type === "error") error = value.error;
      events = done ? answer.end() : answer.read(value);
    } catch (thrown) {
      error = thrown;
      events = answer.fail(thrown);
    }
  }
  reader.cancel().catch(() => {});
  return {
    answer: events.at(-1)!.response as Record<string, unknown>,
    error,
  };
}

/**
 * The stream, broken off as a network answer is when the caller gives up: the
 * end of it would otherwise read as a failure of the vendor. `ended` runs once,
 * however it ends, and stops the vendor by the signal: whether cancelling an
 * SDK's stream reaches the connection is up to each SDK.
 */
function until(
  stream: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  ended: () => void,
): ReadableStream<Uint8Array> {
  const reader = stream.getReader();
  let over = false;
  let stop: () => void = () => {};
  const finish = () => {
    if (over) return;
    over = true;
    signal.removeEventListener("abort", stop);
    ended();
  };
  return new ReadableStream({
    start(controller) {
      stop = () => {
        if (over) return;
        controller.error(signal.reason);
        reader.cancel().catch(() => {});
        finish();
      };
      if (signal.aborted) stop();
      else signal.addEventListener("abort", stop, { once: true });
    },
    async pull(controller) {
      const { done, value } = await reader.read();
      if (over) return;
      if (!done) return controller.enqueue(value);
      controller.close();
      finish();
    },
    cancel() {
      reader.cancel().catch(() => {});
      finish();
    },
  });
}

/** An id to ask the vendor about; the rest is about bytes we do not pass on. */
function headersOf(from: Record<string, string> | undefined): Headers {
  const headers = new Headers();
  for (const name of ["x-request-id", "request-id"])
    if (from?.[name]) headers.set(name, from[name]);
  return headers;
}

/** What a warning is about, without its text, which may quote the request. */
export function nameOf(warning: SharedV4Warning): string {
  const subject =
    warning.type === "unsupported" || warning.type === "compatibility"
      ? warning.feature
      : warning.type === "deprecated"
        ? warning.setting
        : undefined;
  return isName(subject) ? `${warning.type}:${subject}` : warning.type;
}

const codeOf = (answer: Record<string, unknown>) =>
  (answer.error as { code?: unknown } | undefined)?.code;

const hasLimit = (body: unknown) =>
  typeof (body as { max_output_tokens?: unknown } | null)?.max_output_tokens === "number";
