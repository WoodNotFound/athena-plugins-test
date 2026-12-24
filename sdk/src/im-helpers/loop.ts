/**
 * What every channel's connection loop shares: waiting that a stop cuts
 * short, backing off, clipping text to a platform's limit, and writing the
 * bot's status only when it changes.
 */
import type { ImBotStatus } from "../im-channel";

export const RETRY_MIN_MS = 2_000;
export const RETRY_MAX_MS = 60_000;

/** Wait `ms`, or less when `signal` aborts; never rejects. */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/** The wait before the next try after `failures` failures in a row. */
export function backoff(failures: number): number {
  return Math.min(RETRY_MIN_MS * 2 ** Math.max(0, failures - 1), RETRY_MAX_MS);
}

/** `text` cut to `limit` characters, with an ellipsis when cut. */
export function clip(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

/** The runtime's signal, and a pairing's when there is one. */
export function chatSignal(runtime: AbortSignal, pairing: AbortSignal | undefined): AbortSignal {
  return pairing ? AbortSignal.any([runtime, pairing]) : runtime;
}

/** Writes a bot's status only when it changed, and never throws. */
export class StatusWriter {
  #status: ImBotStatus | undefined;
  #lastError: string | null;

  /**
   * `bot` is what is stored now. A caller that cannot see it leaves the status
   * out, and the first one set is always written.
   */
  constructor(
    bot: { status?: ImBotStatus; lastError?: string | null },
    private readonly save: (
      change: { status: ImBotStatus; lastError: string | null },
      repeatedConflict?: true,
    ) => Promise<unknown>,
  ) {
    this.#status = bot.status;
    this.#lastError = bot.lastError ?? null;
  }

  async set(status: ImBotStatus, lastError: string | null = null): Promise<void> {
    if (this.#status === status && this.#lastError === lastError) {
      if (status === "failed" && lastError === "conflict")
        await this.save({ status, lastError }, true).catch(() => undefined);
      return;
    }
    this.#status = status;
    this.#lastError = lastError;
    await this.save({ status, lastError }).catch(() => undefined);
  }
}

/** A loopback http(s) URL, or undefined: development API bases go nowhere else. */
export function loopbackBase(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") {
      return undefined;
    }
    return value.replace(/\/+$/, "");
  } catch {
    return undefined;
  }
}

/** Bytes as a `Blob` for a multipart upload (copied onto a plain ArrayBuffer). */
export function blobOf(bytes: Uint8Array, mediaType: string): Blob {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy.buffer], { type: mediaType });
}
