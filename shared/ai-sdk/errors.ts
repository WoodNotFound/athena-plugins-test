import { AISDKError, APICallError } from "@ai-sdk/provider";
import { isProviderStreamError } from "@ai-sdk/provider-utils";

import { refusalText } from "../refusal";
import { isName } from "./events";
import type { VendorLink } from "./fetch";

type Json = Record<string, unknown>;

/** What Athena reads on a response that is not a success. */
const KEPT_HEADERS = ["retry-after", "x-request-id", "request-id"];

/**
 * What to answer when a request to the vendor failed: what the vendor said, or
 * else an error to throw as the other providers do.
 */
export async function refusal(
  error: unknown,
  link: Pick<VendorLink, "failures">,
): Promise<Response> {
  // Vercel's package gives a request that timed out here a status of its own.
  if (hostError(error, link.failures) === undefined) {
    const answer = vendorAnswer(error);
    if (answer) return answer;
  }
  throw safeError(error, link.failures);
}

/** The vendor's status, words and wait, from an SDK error that holds its answer. */
export function vendorAnswer(error: unknown): Response | undefined {
  const errors = [...causesOf(error)];
  // Vercel's package puts the vendor's answer in an error around this one.
  const answered = errors.find(
    (item) => APICallError.isInstance(item) && item.statusCode !== undefined,
  ) as APICallError | undefined;
  if (answered) {
    const { statusCode, responseBody, responseHeaders } = answered;
    const failed = isFailure(statusCode);
    // A success the SDK could not read may be the model's answer.
    const body = failed || tellsOfFailure(parsed(responseBody)) ? responseBody : undefined;
    return respond(
      failed ? statusCode : 502,
      body ?? described(answered, statusCode),
      new Headers(responseHeaders),
    );
  }
  // An error in the middle of an answer. Some SDKs hand on the vendor's object.
  const said = isProviderStreamError(error)
    ? error.data
    : isObject(error) && !(error instanceof Error)
      ? { error }
      : undefined;
  if (said !== undefined) {
    const status = statusIn(error);
    return respond(status ?? 502, JSON.stringify(said));
  }
  const other = errors.find((item) => isFailure(item.statusCode));
  return other && respond(other.statusCode as number, described(other));
}

function hostError(error: unknown, failures: VendorLink["failures"]): unknown {
  for (const item of causesOf(error)) if (failures.has(item)) return failures.get(item);
  return undefined;
}

/**
 * What to throw when the vendor did not answer: the host's own error as it was,
 * which Athena reads, or else a name. An SDK's error, its message included,
 * can hold the whole conversation. A code such as "output_limit_unknown" is a
 * message a plugin can throw itself.
 */
export function safeError(error: unknown, failures: VendorLink["failures"]): unknown {
  const known = hostError(error, failures);
  if (known !== undefined) return known;
  const { message, name } = (isObject(error) ? error : {}) as Json;
  if (
    typeof message === "string" &&
    !AISDKError.isInstance(error) &&
    /^[a-z][a-z0-9]*(_[a-z0-9]+)+$/.test(message)
  )
    return new Error(message);
  return new Error(`the AI SDK could not make the request (${isName(name) ? name : "unknown"})`);
}

/**
 * Some vendors answer a request for a stream with 200 and an error as JSON. The
 * SDKs find no event in it and say only that the answer was interrupted, so it
 * becomes the refusal it is.
 */
export async function refusalInPlaceOfStream(response: Response): Promise<Response> {
  const type = response.headers.get("content-type") ?? "";
  if (!response.ok || !/^application\/([\w.-]+\+)?json\b/i.test(type)) return response;
  const text = await response.text();
  const body = parsed(text);
  // Events under the wrong label.
  if (body === undefined) return new Response(text, { headers: { "content-type": type } });
  const headers = new Headers(response.headers);
  // The body is no longer as it was sent.
  headers.delete("content-encoding");
  headers.delete("content-length");
  return tellsOfFailure(body)
    ? new Response(text, { status: statusIn(body) ?? 502, headers })
    : Response.json(
        {
          error: {
            code: "streaming_unsupported",
            message: "the provider did not stream its answer",
          },
        },
        { status: 502 },
      );
}

function respond(status: number, body: string, from = new Headers()): Response {
  const headers = new Headers();
  for (const name of KEPT_HEADERS) {
    const value = from.get(name);
    if (value !== null) headers.set(name, value);
  }
  const type = from.get("content-type");
  headers.set(
    "content-type",
    parsed(body) !== undefined
      ? "application/json"
      : type && !type.includes("event-stream")
        ? type
        : "text/plain; charset=utf-8",
  );
  return new Response(refusalText(body), { status, headers });
}

/** An error by its names, codes and status, in OpenAI's form. */
function described(error: unknown, status: unknown = (error as Json).statusCode): string {
  const { name, type, code } = error as Json;
  const word = [code, type].find(isName);
  const facts = [isName(name) && name, `status ${String(status)}`, word].filter(Boolean);
  return JSON.stringify({
    error: {
      code: word ?? "provider_error",
      message: `${
        isFailure(status)
          ? "the provider refused the request"
          : "the provider's answer could not be read"
      } (${facts.join(", ")})`,
    },
  });
}

/** Whether a body is about a failure: no answer of a model has these. */
function tellsOfFailure(body: unknown): boolean {
  if (!isObject(body)) return false;
  return (
    Boolean(body.error) ||
    isObject(body.base_resp) ||
    typeof body.message === "string" ||
    typeof body.msg === "string"
  );
}

/** Some vendors give the HTTP status as their own code. */
function statusIn(body: unknown): number | undefined {
  if (!isObject(body)) return undefined;
  const inner = isObject(body.error) ? body.error : {};
  return [body.statusCode, body.code, body.status, inner.code, inner.status].find(isFailure);
}

const isFailure = (status: unknown): status is number =>
  typeof status === "number" && status >= 400 && status <= 599;

function* causesOf(error: unknown): Generator<Json> {
  const seen = new Set<unknown>();
  while (isObject(error) && !seen.has(error)) {
    seen.add(error);
    yield error;
    error = error.cause;
  }
}

function parsed(text: string | undefined): unknown {
  try {
    return JSON.parse(text ?? "");
  } catch {
    return undefined;
  }
}

const isObject = (value: unknown): value is Json => value !== null && typeof value === "object";
