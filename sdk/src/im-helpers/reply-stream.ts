/**
 * One turn's reply in an IM chat: streamed by editing messages in place, then
 * finished with the final text.
 *
 * The idea is dsh-im's `editable-message-stream.mjs` (MIT, xmanrui/dsh-im at
 * 0694642): show text early, edit at most once per interval, and when the
 * text outgrows one message, freeze the full ones and keep editing the last.
 * Platform calls are handed in, so this knows no wire. The text is
 * Markdown, cut into messages between blocks (`splitMarkdown`).
 *
 * Every platform call is queued behind the previous one: edits never race,
 * and `finish` lands after every edit before it. A failed edit is not fatal
 * (the next edit or the final text carries the same text); a failed send
 * ends streaming, and `finish` tries the remaining text once more.
 */
import type { AthenaPluginApi } from "../athena-plugin";
import { splitMarkdown } from "./markdown";
import { DEFAULT_CHUNK_LIMIT } from "./text";

export interface ReplyTarget<Ref> {
  send(text: string): Promise<Ref>;
  edit(ref: Ref, text: string): Promise<void>;
}

export interface ReplyStreamOptions {
  /** Minimum time between two platform calls while streaming. */
  intervalMs?: number;
  /** Characters per message. */
  limit?: number;
  /** How a message is measured against `limit` (`BotChat.measure`). */
  measure?: (markdown: string) => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** Asked before each send or edit; false cancels the stream (`SendOptions`). */
  proceed?: () => boolean;
  /** Where a refused send or edit is written; a plugin gives its `api.log`. */
  log?: Pick<AthenaPluginApi["log"], "debug" | "warn">;
}

export class ReplyStream<Ref> {
  readonly #target: ReplyTarget<Ref>;
  readonly #intervalMs: number;
  readonly #limit: number;
  readonly #measure: ((markdown: string) => number) | undefined;
  readonly #setTimer: (fn: () => void, ms: number) => unknown;
  readonly #clearTimer: (handle: unknown) => void;
  #text = "";
  /** The messages on screen, and the text each one shows. */
  #shown: Array<{ ref: Ref; text: string }> = [];
  #queue: Promise<void> = Promise.resolve();
  #timer: unknown = null;
  #broken = false;
  #finished = false;
  #cancelled = false;
  readonly #proceed: (() => boolean) | undefined;
  readonly #log: ReplyStreamOptions["log"];

  constructor(target: ReplyTarget<Ref>, options: ReplyStreamOptions = {}) {
    this.#target = target;
    this.#intervalMs = options.intervalMs ?? 1_200;
    this.#proceed = options.proceed;
    this.#log = options.log;
    this.#limit = options.limit ?? DEFAULT_CHUNK_LIMIT;
    this.#measure = options.measure;
    this.#setTimer =
      options.setTimer ??
      ((fn, ms) => {
        const handle = setTimeout(fn, ms);
        handle.unref?.();
        return handle;
      });
    this.#clearTimer =
      options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  }

  /** Whether anything has been put on screen. */
  get started(): boolean {
    return this.#shown.length > 0;
  }

  append(delta: string): void {
    if (this.#finished || !delta) return;
    this.#text += delta;
    if (this.#broken || this.#timer !== null) return;
    // The first text shows at once; later text waits for the interval.
    const delay = this.#shown.length === 0 ? 0 : this.#intervalMs;
    this.#timer = this.#setTimer(() => {
      this.#timer = null;
      this.#enqueue(() => this.#render(this.#text));
    }, delay);
  }

  /**
   * Show the final text: `finalText` when given and not shorter than what
   * streamed, else the streamed text. Resolves once it is on screen (or the
   * platform refused it); never rejects.
   */
  async finish(finalText?: string): Promise<void> {
    if (this.#finished) return this.#queue;
    this.#finished = true;
    if (this.#timer !== null) {
      this.#clearTimer(this.#timer);
      this.#timer = null;
    }
    const text =
      finalText !== undefined && finalText.trim() && finalText.length >= this.#text.trim().length
        ? finalText
        : this.#text;
    this.#broken = false;
    if (!this.#cancelled) this.#enqueue(() => this.#render(text));
    return this.#queue;
  }

  /**
   * Send nothing more: text not yet on screen is dropped, and a render that
   * was waiting does not run (one already sending finishes).
   */
  cancel(): void {
    this.#finished = true;
    this.#cancelled = true;
    this.#text = "";
    if (this.#timer !== null) {
      this.#clearTimer(this.#timer);
      this.#timer = null;
    }
  }

  #enqueue(work: () => Promise<void>): void {
    this.#queue = this.#queue.then(work).catch((error: unknown) => {
      this.#log?.warn("reply update failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }

  async #render(text: string): Promise<void> {
    if (this.#broken || this.#cancelled || !text.trim()) return;
    // Cut between Markdown blocks, so each message renders on its own.
    const chunks = splitMarkdown(text, this.#limit, this.#measure);
    for (let index = 0; index < chunks.length; index += 1) {
      if (this.#cancelled) return;
      if (this.#proceed && !this.#proceed()) {
        this.cancel();
        return;
      }
      const chunk = chunks[index]!;
      const shown = this.#shown[index];
      if (!shown) {
        try {
          const ref = await this.#target.send(chunk);
          this.#shown.push({ ref, text: chunk });
        } catch (error) {
          this.#broken = true;
          throw error;
        }
      } else if (shown.text !== chunk) {
        try {
          await this.#target.edit(shown.ref, chunk);
          shown.text = chunk;
        } catch (error) {
          // The next render carries the same text again.
          this.#log?.debug("reply edit refused", {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
  }
}
