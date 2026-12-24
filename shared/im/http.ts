/** How the IM bots ask their platforms: timeouts, rate limits, files. */
import { sleep } from "@phi-ai/athena-plugin-sdk/im-helpers";

export type FetchLike = (input: string | URL, init: RequestInit) => Promise<Response>;

/** Why there is no answer: the platform took too long, or is out of reach. */
export type NoAnswer = "timeout" | "transport";

export interface Asking {
  /** The platform's own error for a request without an answer. */
  failed(reason: NoAnswer, cause: unknown): Error;
  /** Ends the request; the error is then the caller's own. */
  signal?: AbortSignal;
}

/** Athena takes no larger file. */
export const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;
/** A rate limit is waited out this long at most, once. */
const MAX_RATE_WAIT_SECONDS = 30;

/** Athena says of such a file that it is too large, by the error's name. */
export class FileTooLargeError extends Error {
  constructor() {
    super("the file is too large");
    this.name = "FileTooLargeError";
  }
}

export function linkedSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function noAnswer(cause: unknown, { failed, signal }: Asking): unknown {
  if (signal?.aborted) return cause;
  const { name } = (cause ?? {}) as { name?: string };
  return failed(name === "TimeoutError" ? "timeout" : "transport", cause);
}

/** The answer, whatever its status. A redirect is refused unless `init` says so. */
export async function request(
  url: string | URL,
  init: RequestInit,
  asking: Asking & { fetch: FetchLike; timeoutMs: number },
): Promise<Response> {
  try {
    return await asking.fetch(url, {
      redirect: "error",
      ...init,
      signal: linkedSignal(asking.signal, asking.timeoutMs),
    });
  } catch (cause) {
    throw noAnswer(cause, asking);
  }
}

/** An answer's bytes. Reading stops where the file gets larger than `limit`. */
export async function downloadFile(
  response: Response,
  { limit = MAX_DOWNLOAD_BYTES, ...asking }: Asking & { limit?: number },
): Promise<Uint8Array> {
  const { body } = response;
  if (!body) return new Uint8Array();
  if (Number(response.headers.get("content-length")) > limit) {
    await body.cancel().catch(() => undefined);
    throw new FileTooLargeError();
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) break;
      chunks.push(value);
    }
  } catch (cause) {
    throw noAnswer(cause, asking);
  }
  if (size > limit) {
    await reader.cancel().catch(() => undefined);
    throw new FileTooLargeError();
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}

/** Waits as long as the platform asks. False: do not try again. */
export async function waitedOut(
  seconds: number | undefined,
  signal: AbortSignal = new AbortController().signal,
): Promise<boolean> {
  if (seconds === undefined || seconds > MAX_RATE_WAIT_SECONDS) return false;
  await sleep(seconds * 1_000, signal);
  return !signal.aborted;
}

/** Sends, and once more when the platform's rate limit is short enough. */
export async function sendPatiently<T>(send: () => Promise<T>, signal: AbortSignal): Promise<T> {
  try {
    return await send();
  } catch (error) {
    const { retryAfterSeconds } = (error ?? {}) as {
      retryAfterSeconds?: number;
    };
    if (!(await waitedOut(retryAfterSeconds, signal))) throw error;
    return send();
  }
}
