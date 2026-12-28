import { SpeechError } from "@phi-ai/athena-plugin-sdk/model-provider";
import { record } from "../record";

export type SpeechFailure = SpeechError["code"];

/** What a status means when the vendor's own code says nothing better. */
export function failureOf(status: number): SpeechFailure {
  if (status === 401 || status === 403) return "key_rejected";
  if (status === 402 || status === 429) return "quota";
  if (status === 413) return "unsupported";
  return status >= 500 ? "unreachable" : "refused";
}

/**
 * The vendor's answer, or a `SpeechError`. `codes` sorts the vendor's own codes
 * where the status is not enough. Only the status and codes are kept of what it
 * says: a message may repeat what was said, and the error goes into the log.
 */
export async function answered(
  request: Promise<Response>,
  codes: Readonly<Record<string, SpeechFailure>> = {},
): Promise<Response> {
  let response: Response;
  try {
    response = await request;
  } catch (error) {
    throw noAnswer(error);
  }
  if (response.ok) return response;
  const { status } = response;
  const body = record(await response.json().catch(() => undefined));
  const said = [record(body.detail), record(body.error), body]
    .flatMap(({ status, code, type }) => [status, code, type])
    .filter(isCode);
  const known = said.find((code) => Object.hasOwn(codes, code));
  throw new SpeechError(
    known ? codes[known]! : failureOf(status),
    [status, known ?? said[0]].filter(Boolean).join(" "),
  );
}

/** Athena's own refusals and a stopped request are thrown on as they are. */
function noAnswer(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const { name, message } = error;
  return name === "TimeoutError" || message === "fetch failed" || message === "address_unavailable"
    ? new SpeechError("unreachable", message)
    : error;
}

const isCode = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z][a-z0-9_.-]{0,63}$/i.test(value);
