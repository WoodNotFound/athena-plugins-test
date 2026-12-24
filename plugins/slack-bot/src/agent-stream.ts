/**
 * One run's reply as a Slack agent stream (`chat.startStream`,
 * `chat.appendStream`, `chat.stopStream`): the text appears as Slack renders
 * an agent writing, as markdown, in the turn's thread.
 *
 * - The stream starts with the first text and takes appends in batches (at
 *   most one call per `intervalMs`; Slack allows about 100 a minute).
 * - Slack caps a stream at 12,000 characters and ten minutes. Near either,
 *   the stream is finalized and the rest continues as plain messages.
 * - When Slack refuses the stream (an app that is not an agent, a workspace
 *   without the feature), the whole reply goes out as plain messages edited
 *   in place, so nothing is lost.
 * - When the user pressed Slack's stop button, Slack takes no more appends
 *   (`stopped_by_user`): the rest is dropped; the run is being stopped anyway.
 * - Finishing leaves the session `processing`: a turn can have several runs,
 *   and the chat's `settle` sets it `active` once the last one ended.
 * - Every `<` outside code goes out as `&lt;`, as the chat's messages do,
 *   so `<!channel>` or `<@U…>` in a model's words is never a mention. The
 *   escaper reads the stream as it comes, so a piece is sent as it arrives.
 */
import { AngleEscaper } from "@phi-ai/athena-plugin-sdk/im-helpers";

import type { NativeReplyStream } from "@phi-ai/athena-plugin-sdk/im-channel";
import type { ImLog } from "../../../shared/im/events";
import { SlackApiError, type SlackApi } from "./slack-api";

/** Below Slack's 12,000-character stream cap, so the final text still fits. */
const STREAM_TEXT_LIMIT = 11_000;
/** Below Slack's ten minutes. */
const STREAM_AGE_LIMIT_MS = 9 * 60_000;

/** The plain-message reply a stream falls back to. */
export interface FallbackReply {
  append(delta: string): void;
  finish(finalText?: string): Promise<void>;
  cancel(): void;
}

export interface AgentStreamOptions {
  api: SlackApi;
  channel: string;
  threadTs: string;
  signal: AbortSignal;
  /** A plain-message reply in the same thread. */
  fallback: () => FallbackReply;
  /** Asked before each call that shows something; false cancels (`SendOptions`). */
  proceed?: () => boolean;
  log?: ImLog;
  intervalMs?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

type Mode = "idle" | "native" | "fallback" | "stopped";

export class SlackAgentStream implements NativeReplyStream {
  readonly #o: AgentStreamOptions;
  #mode: Mode = "idle";
  #ts: string | undefined;
  #startedAt = 0;
  /** What the stream shows. */
  #streamed = "";
  /** Text not yet sent. */
  #pending = "";
  #fallback: FallbackReply | undefined;
  /** The fallback got the whole reply, so the final text may replace it. */
  #fallbackWhole = false;
  /** Escapes what the native stream shows, across its pieces. */
  readonly #escaper = new AngleEscaper();
  #queue: Promise<void> = Promise.resolve();
  #timer: unknown = null;
  #finished = false;
  #cancelled = false;

  constructor(options: AgentStreamOptions) {
    this.#o = options;
  }

  append(delta: string): void {
    if (this.#finished || !delta) return;
    if (this.#mode === "fallback") {
      this.#fallback!.append(delta);
      return;
    }
    if (this.#mode === "stopped") return;
    this.#pending += delta;
    if (this.#timer !== null) return;
    const delay = this.#mode === "idle" ? 0 : (this.#o.intervalMs ?? 800);
    this.#timer = this.#setTimer(() => {
      this.#timer = null;
      this.#enqueue(() => this.#flush());
    }, delay);
  }

  async finish(finalText?: string): Promise<void> {
    if (this.#finished) return this.#queue;
    this.#finished = true;
    if (this.#timer !== null) {
      this.#clearTimer(this.#timer);
      this.#timer = null;
    }
    this.#enqueue(async () => {
      await this.#flush();
      if (this.#mode === "idle" && finalText?.trim()) {
        // Nothing streamed: the final text is the whole reply.
        this.#pending = finalText;
        await this.#flush();
      } else if (
        this.#mode === "native" &&
        finalText &&
        finalText.length > this.#streamed.length &&
        finalText.startsWith(this.#streamed)
      ) {
        this.#pending = finalText.slice(this.#streamed.length);
        await this.#flush();
      }
      if (this.#mode === "native" && this.#ts) {
        await this.#o.api
          .stopStream({
            channel: this.#o.channel,
            ts: this.#ts,
            sessionStatus: "processing",
            signal: this.#o.signal,
          })
          .catch(() => undefined);
      } else if (this.#mode === "fallback") {
        await this.#fallback!.finish(this.#fallbackWhole ? finalText : undefined);
      }
    });
    return this.#queue;
  }

  /**
   * Send nothing more (the chat is no longer the bot's paired one): pending
   * text is dropped and a native stream is closed with what it showed.
   */
  cancel(): void {
    if (this.#cancelled) return;
    this.#cancelled = true;
    this.#finished = true;
    this.#pending = "";
    if (this.#timer !== null) {
      this.#clearTimer(this.#timer);
      this.#timer = null;
    }
    const was = this.#mode;
    this.#mode = "stopped";
    if (was === "fallback") {
      this.#fallback?.cancel();
    } else if (was === "native" && this.#ts) {
      const ts = this.#ts;
      this.#enqueue(() =>
        this.#o.api
          .stopStream({
            channel: this.#o.channel,
            ts,
            signal: this.#o.signal,
          })
          .then(() => undefined)
          .catch(() => undefined),
      );
    }
  }

  /** Whether the chat may still get this reply; cancels it when not. */
  #mayShow(): boolean {
    if (this.#cancelled) return false;
    if (this.#o.proceed && !this.#o.proceed()) {
      this.cancel();
      return false;
    }
    return true;
  }

  async #flush(): Promise<void> {
    const text = this.#pending;
    if (!text) return;
    if (!this.#mayShow()) return;
    this.#pending = "";
    if (this.#mode === "fallback") {
      this.#fallback!.append(text);
      return;
    }
    if (this.#mode === "stopped") return;
    const api = this.#o.api;
    if (this.#mode === "idle") {
      try {
        const started = await api.startStream({
          channel: this.#o.channel,
          threadTs: this.#o.threadTs,
          markdownText: this.#escaper.push(text),
          signal: this.#o.signal,
        });
        if (!started.ts) throw new Error("no stream ts");
        if (this.#cancelled) {
          // Cancelled while the stream was starting: close it at once.
          await api
            .stopStream({
              channel: this.#o.channel,
              ts: started.ts,
              signal: this.#o.signal,
            })
            .catch(() => undefined);
          return;
        }
        this.#ts = started.ts;
        this.#startedAt = this.#now();
        this.#streamed = text;
        this.#mode = "native";
      } catch (error) {
        this.#o.log?.debug("a Slack stream was refused; messages instead", {
          error: error instanceof Error ? error.message : String(error),
        });
        this.#toFallback(text, true);
      }
      return;
    }
    // Native: over a cap, finalize and go on in plain messages.
    if (
      this.#streamed.length + text.length > STREAM_TEXT_LIMIT ||
      this.#now() - this.#startedAt > STREAM_AGE_LIMIT_MS
    ) {
      await api
        .stopStream({
          channel: this.#o.channel,
          ts: this.#ts!,
          sessionStatus: "processing",
          signal: this.#o.signal,
        })
        .catch(() => undefined);
      this.#toFallback(text, false);
      return;
    }
    try {
      await api.appendStream({
        channel: this.#o.channel,
        ts: this.#ts!,
        markdownText: this.#escaper.push(text),
        signal: this.#o.signal,
      });
      this.#streamed += text;
    } catch (error) {
      if (error instanceof SlackApiError && error.providerError === "stopped_by_user") {
        this.#mode = "stopped";
        return;
      }
      this.#toFallback(text, false);
    }
  }

  #toFallback(text: string, whole: boolean): void {
    // Cancelled while a call was failing: no reply of any kind is opened.
    if (!this.#mayShow()) return;
    this.#mode = "fallback";
    this.#fallbackWhole = whole;
    this.#fallback = this.#o.fallback();
    this.#fallback.append(text);
  }

  #enqueue(work: () => Promise<void>): void {
    this.#queue = this.#queue.then(work).catch((error: unknown) => {
      this.#o.log?.warn("a Slack stream update failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }

  #now(): number {
    return (this.#o.now ?? Date.now)();
  }

  #setTimer(fn: () => void, ms: number): unknown {
    if (this.#o.setTimer) return this.#o.setTimer(fn, ms);
    const handle = setTimeout(fn, ms);
    handle.unref?.();
    return handle;
  }

  #clearTimer(handle: unknown): void {
    if (this.#o.clearTimer) this.#o.clearTimer(handle);
    else clearTimeout(handle as ReturnType<typeof setTimeout>);
  }
}
