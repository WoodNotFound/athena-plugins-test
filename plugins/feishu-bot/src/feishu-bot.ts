/**
 * The Feishu (and Lark) channel: an app id and secret, the long connection,
 * and the owner's chat.
 *
 * The long connection is the one the official SDK's `WSClient` opens
 * (`@larksuiteoapi/node-sdk` 1.73.0), written here without the SDK: ask
 * `/callback/ws/endpoint` for a URL, connect, ping every `PingInterval`,
 * and answer every event frame with the same frame plus `biz_rt` and
 * `{"code":200}`. Feishu needs that answer within 3 seconds or it sends the
 * event again, so a message is answered before the core reads it; a card
 * press is answered when the core acknowledges it (with its notice as a
 * toast), or after `ACK_WAIT_MS` without one.
 *
 * - A refused app id or secret stops the bot (`feishu-auth`); a full
 *   connection quota (`exceed_conn_limit`) is shown as `conflict` and tried
 *   again slowly; anything else is tried again with backoff.
 * - No backlog is skipped and no cursor is kept: the long connection only
 *   delivers what happens while it is open (and Feishu's own re-sends of an
 *   event that was not answered, which `event_id` drops).
 */
import { backoff, chatSignal, sleep, StatusWriter } from "@phi-ai/athena-plugin-sdk/im-helpers";
import WebSocket from "ws";

import {
  ChannelCheckError,
  type BotChat,
  type BotRuntime,
  type ChannelContext,
  type ImChannelDriver,
  type InboundEvent,
  type OutboundFile,
  type SendOptions,
} from "@phi-ai/athena-plugin-sdk/im-channel";
import { handOver, stoppedBy, type ImLog } from "../../../shared/im/events";
import type { FetchLike } from "../../../shared/im/http";
import { buildCard } from "./cards";
import {
  FeishuApi,
  FeishuApiError,
  feishuBaseUrl,
  feishuDomain,
  FILE_MAX_BYTES,
  IMAGE_MAX_BYTES,
  looksLikeFeishuApp,
  pingIntervalOf,
  type FeishuWsEndpoint,
} from "./feishu-api";
import { decodeFrame, encodeFrame, FRAME_CONTROL, FRAME_DATA, headerOf, type Frame } from "./frame";
import { readFeishuEvent, type FeishuEnvelope } from "./inbound";

/** Feishu's code for a call the app has no permission for. */
const NO_PERMISSION = 99991672;

/** Characters one card's text holds; the card's 30 KB cap is checked again. */
export const FEISHU_TEXT_LIMIT = 8_000;
const DEFAULT_PING_MS = 120_000;
/** Feishu re-sends an event not answered within 3 s. */
const ACK_WAIT_MS = 2_500;
const CONFLICT_RETRY_MS = 60_000;
/** A connection open this long counts as having worked. */
const STABLE_SESSION_MS = 60_000;
const HANDSHAKE_TIMEOUT_MS = 15_000;
/** Chunks of one event that never complete are dropped after this. */
const CHUNK_TTL_MS = 10_000;
/** How many recent `event_id`s are remembered, to drop Feishu's re-sends. */
const SEEN_EVENTS = 500;
/** `/callback/ws/endpoint` codes worth trying again: system busy, internal error. */
const RETRYABLE_ENDPOINT_CODES = new Set([1, 1000040343]);
const CONNECTION_LIMIT_CODE = 1000040350;
/** The handshake's `handshake-status` when the app's credentials are refused. */
const AUTH_HANDSHAKE_STATUSES = new Set(["403", "514"]);
/** Feishu shows these as pictures; anything else is a file. */
const IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/bmp",
  "image/tiff",
]);

export interface FeishuDriverOptions {
  fetch?: FetchLike;
  log?: ImLog;
  /** The wait before a reconnect after `failures` failures (tests shorten it). */
  backoff?: (failures: number) => number;
  /** How long a card press waits for the core's acknowledgement. */
  ackWaitMs?: number;
}

export class FeishuChat implements BotChat {
  readonly key: string;
  readonly textLimit = FEISHU_TEXT_LIMIT;

  constructor(
    readonly botId: string,
    private readonly api: FeishuApi,
    readonly chatId: string,
    private readonly signal: AbortSignal,
  ) {
    this.key = `${botId}:${chatId}`;
  }

  send(text: string): Promise<unknown> {
    return this.api.sendMessage({
      chatId: this.chatId,
      msgType: "interactive",
      content: buildCard(text),
      signal: this.signal,
    });
  }

  async edit(ref: unknown, text: string): Promise<void> {
    await this.api.patchCard({
      messageId: String(ref),
      content: buildCard(text),
      signal: this.signal,
    });
  }

  /** Feishu has no typing indicator for bots. */
  async typing(): Promise<void> {}

  sendButtons(text: string, buttons: Array<{ label: string; data: string }>): Promise<unknown> {
    return this.api.sendMessage({
      chatId: this.chatId,
      msgType: "interactive",
      content: buildCard(text, buttons),
      signal: this.signal,
    });
  }

  async closeButtons(ref: unknown, text: string): Promise<void> {
    await this.edit(ref, text);
  }

  async sendFile(file: OutboundFile, options?: SendOptions): Promise<string | undefined> {
    try {
      return await this.#sendFile(file, options?.proceed);
    } catch (error) {
      // Feishu's "no permission" on an upload: the app lacks `im:resource`,
      // which the user can grant; Athena says so (`missingPermission`).
      if (
        error instanceof FeishuApiError &&
        error.providerCode === NO_PERMISSION &&
        (error.operation === "upload_file" || error.operation === "upload_image")
      ) {
        throw Object.assign(error, { missingPermission: "im:resource" });
      }
      throw error;
    }
  }

  async #sendFile(
    file: OutboundFile,
    proceed: (() => boolean) | undefined,
  ): Promise<string | undefined> {
    const size = file.bytes.byteLength;
    const image = IMAGE_TYPES.has(file.mediaType.toLowerCase()) && size <= IMAGE_MAX_BYTES;
    if (!image && size > FILE_MAX_BYTES) {
      throw new FeishuApiError("feishu-file-too-large", "upload_file");
    }
    const upload = {
      bytes: file.bytes,
      mediaType: file.mediaType,
      filename: file.filename,
      signal: this.signal,
    };
    if (image) {
      const imageKey = await this.api.uploadImage(upload);
      // Uploaded, not yet sent: the chat may have stopped being the bot's.
      if (proceed && !proceed()) return;
      return this.api.sendMessage({
        chatId: this.chatId,
        msgType: "image",
        content: JSON.stringify({ image_key: imageKey }),
        signal: this.signal,
      });
    }
    const fileKey = await this.api.uploadFile(upload);
    if (proceed && !proceed()) return;
    return this.api.sendMessage({
      chatId: this.chatId,
      msgType: "file",
      content: JSON.stringify({ file_key: fileKey }),
      signal: this.signal,
    });
  }
}

type SessionEnd = "closed" | "unopened" | "auth";

class FeishuRuntime implements BotRuntime {
  readonly #context: ChannelContext;
  readonly #api: FeishuApi;
  readonly #abort: AbortController;
  readonly #status: StatusWriter;
  readonly #backoff: (failures: number) => number;
  readonly #ackWaitMs: number;
  readonly #log: ImLog | undefined;
  readonly #chunks = new Map<string, { parts: Array<Uint8Array | undefined>; at: number }>();
  readonly #seen = new Set<string>();
  /** Events reach the core one after another, in the order they came. */
  #queue: Promise<void> = Promise.resolve();
  #loop: Promise<void> | undefined;

  constructor(
    context: ChannelContext,
    api: FeishuApi,
    abort: AbortController,
    options: FeishuDriverOptions,
  ) {
    this.#context = context;
    this.#api = api;
    this.#abort = abort;
    this.#status = new StatusWriter({}, ({ status, lastError }, again) =>
      context.report({ status, problem: lastError }, again),
    );
    this.#log = options.log;
    this.#backoff = options.backoff ?? backoff;
    this.#ackWaitMs = options.ackWaitMs ?? ACK_WAIT_MS;
  }

  get id(): string {
    return this.#context.bot.id;
  }

  start(): void {
    if (this.#loop) return;
    this.#loop = this.#run().catch((error: unknown) => stoppedBy(error, this.id, this.#log));
  }

  async stop(): Promise<void> {
    this.#abort.abort();
    await this.#loop;
  }

  async #run(): Promise<void> {
    const signal = this.#abort.signal;
    let failures = 0;
    await this.#status.set("connecting");
    while (!signal.aborted) {
      let endpoint: FeishuWsEndpoint;
      try {
        endpoint = await this.#api.wsEndpoint(signal);
      } catch (error) {
        if (signal.aborted) return;
        const code = error instanceof FeishuApiError ? error.providerCode : undefined;
        const status = error instanceof FeishuApiError ? error.httpStatus : undefined;
        if (code === CONNECTION_LIMIT_CODE) {
          await this.#status.set("failed", "conflict");
          await sleep(CONFLICT_RETRY_MS, signal);
          continue;
        }
        const retryable =
          code === undefined || code === 0
            ? status === undefined || status >= 500 || status === 429
            : RETRYABLE_ENDPOINT_CODES.has(code);
        if (!retryable) {
          await this.#status.set("failed", "feishu-auth");
          return;
        }
        failures += 1;
        await this.#status.set(
          "connecting",
          error instanceof FeishuApiError ? error.code : "feishu-transport",
        );
        await sleep(this.#backoff(failures), signal);
        continue;
      }
      const began = Date.now();
      const end = await this.#session(endpoint);
      if (signal.aborted) return;
      if (end === "auth") {
        await this.#status.set("failed", "feishu-auth");
        return;
      }
      // A connection that held a while starts the count again; one that
      // keeps closing at once backs off like any other failure.
      failures = end === "closed" && Date.now() - began > STABLE_SESSION_MS ? 1 : failures + 1;
      await this.#status.set("connecting", end === "closed" ? null : "feishu-transport");
      await sleep(this.#backoff(failures), signal);
    }
  }

  /** One connection, from the handshake until it closes. */
  #session(endpoint: FeishuWsEndpoint): Promise<SessionEnd> {
    const signal = this.#abort.signal;
    const serviceId = Number(new URL(endpoint.url).searchParams.get("service_id") ?? 0);
    let pingMs = endpoint.pingIntervalMs ?? DEFAULT_PING_MS;
    return new Promise<SessionEnd>((resolve) => {
      let opened = false;
      let ended = false;
      let pingTimer: ReturnType<typeof setTimeout> | undefined;
      let lastInbound = Date.now();
      const socket = new WebSocket(endpoint.url, {
        handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
      });

      const finish = (end: SessionEnd) => {
        if (ended) return;
        ended = true;
        if (pingTimer) clearTimeout(pingTimer);
        signal.removeEventListener("abort", onAbort);
        resolve(end);
      };
      const onAbort = () => {
        socket.terminate();
        finish("closed");
      };
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) onAbort();

      const send = (frame: Frame) => {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(encodeFrame(frame), () => undefined);
        }
      };
      const ping = () => {
        // No frame at all for three pings: the connection is gone without a
        // close; end it so the loop connects again.
        if (Date.now() - lastInbound > pingMs * 3) {
          socket.terminate();
          return;
        }
        send({
          seqId: 0n,
          logId: 0n,
          service: serviceId,
          method: FRAME_CONTROL,
          headers: [{ key: "type", value: "ping" }],
        });
        pingTimer = setTimeout(ping, pingMs);
        pingTimer.unref?.();
      };

      socket.on("unexpected-response", (_request, response) => {
        const status = String(response.headers["handshake-status"] ?? "");
        response.resume();
        finish(AUTH_HANDSHAKE_STATUSES.has(status) ? "auth" : "unopened");
        socket.terminate();
      });
      socket.on("open", () => {
        opened = true;
        lastInbound = Date.now();
        void this.#status.set("running");
        ping();
      });
      socket.on("message", (data, isBinary) => {
        lastInbound = Date.now();
        if (!isBinary) return;
        let frame: Frame;
        try {
          frame = decodeFrame(new Uint8Array(data as Buffer));
        } catch {
          return;
        }
        if (frame.method === FRAME_CONTROL) {
          if (headerOf(frame, "type") === "pong" && frame.payload?.byteLength) {
            try {
              const next = pingIntervalOf(JSON.parse(new TextDecoder().decode(frame.payload)));
              if (next) pingMs = next;
            } catch {
              // A pong without a readable config keeps the interval.
            }
          }
          return;
        }
        if (frame.method === FRAME_DATA) this.#onData(frame, send);
      });
      socket.on("error", () => {
        // `close` follows; a failed handshake ends the session there.
      });
      socket.on("close", () => finish(opened ? "closed" : "unopened"));
    });
  }

  #onData(frame: Frame, send: (frame: Frame) => void): void {
    const type = headerOf(frame, "type");
    if (type !== "event" && type !== "card") return;
    const payload = this.#assemble(frame);
    if (!payload) return;
    const started = Date.now();
    let answered = false;
    const answer = (result?: unknown) => {
      if (answered) return;
      answered = true;
      const body: { code: number; data?: string } = { code: 200 };
      if (result !== undefined) {
        body.data = Buffer.from(JSON.stringify(result)).toString("base64");
      }
      send({
        ...frame,
        headers: [...frame.headers, { key: "biz_rt", value: String(Date.now() - started) }],
        payload: new TextEncoder().encode(JSON.stringify(body)),
      });
    };

    let envelope: FeishuEnvelope;
    try {
      envelope = JSON.parse(new TextDecoder().decode(payload)) as FeishuEnvelope;
    } catch {
      // Nothing to read: answer anyway so Feishu does not send it again.
      answer();
      return;
    }
    const eventId = envelope.header?.event_id;
    if (eventId) {
      if (this.#seen.has(eventId)) {
        answer();
        return;
      }
      this.#seen.add(eventId);
      if (this.#seen.size > SEEN_EVENTS) {
        this.#seen.delete(this.#seen.values().next().value as string);
      }
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    const event: InboundEvent | undefined = readFeishuEvent(envelope, this.#api, async (notice) => {
      if (timer) clearTimeout(timer);
      answer(notice ? { toast: { type: "info", content: notice } } : undefined);
    });
    if (event?.kind === "press") {
      timer = setTimeout(() => answer(), this.#ackWaitMs);
      timer.unref?.();
    } else {
      answer();
    }
    if (!event) return;
    this.#queue = this.#queue.then(() => handOver(this.#context, event, this.#log));
  }

  /** The event's whole payload, once every chunk (`sum`, `seq`) has come. */
  #assemble(frame: Frame): Uint8Array | undefined {
    const sum = Number(headerOf(frame, "sum") ?? 1);
    const payload = frame.payload ?? new Uint8Array();
    if (!Number.isInteger(sum) || sum <= 1) return payload;
    const seq = Number(headerOf(frame, "seq") ?? 0);
    const id = headerOf(frame, "message_id") ?? "";
    if (!Number.isInteger(seq) || seq < 0 || seq >= sum) return undefined;
    const now = Date.now();
    for (const [key, entry] of this.#chunks) {
      if (now - entry.at > CHUNK_TTL_MS) this.#chunks.delete(key);
    }
    const entry = this.#chunks.get(id) ?? {
      parts: Array.from<Uint8Array | undefined>({ length: sum }),
      at: now,
    };
    entry.parts[seq] = payload;
    this.#chunks.set(id, entry);
    if (entry.parts.some((part) => part === undefined)) return undefined;
    this.#chunks.delete(id);
    const parts = entry.parts as Uint8Array[];
    const whole = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0));
    let offset = 0;
    for (const part of parts) {
      whole.set(part, offset);
      offset += part.byteLength;
    }
    return whole;
  }
}

export function feishuDriver(options: FeishuDriverOptions = {}): ImChannelDriver {
  const apiFor = (appId: string, appSecret: string, domain: string | undefined, apiBase?: string) =>
    new FeishuApi({
      appId,
      appSecret,
      baseUrl: feishuBaseUrl(feishuDomain(domain), apiBase),
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  return {
    async inspect({ secrets, settings, apiBase, signal }) {
      const appId = settings.appId?.trim() ?? "";
      const appSecret = secrets.appSecret?.trim() ?? "";
      if (!looksLikeFeishuApp(appId, appSecret)) {
        throw new ChannelCheckError("invalid_token");
      }
      const domain = feishuDomain(settings.domain);
      const api = apiFor(appId, appSecret, domain, apiBase);
      let bot;
      try {
        await api.tenantToken(signal);
        bot = await api.botInfo(signal);
      } catch (error) {
        const code = error instanceof FeishuApiError ? error.code : undefined;
        const answered =
          error instanceof FeishuApiError &&
          error.providerCode !== undefined &&
          (error.httpStatus ?? 200) < 500;
        throw new ChannelCheckError(
          code === "feishu-auth" || answered ? "token_rejected" : "platform_unreachable",
        );
      }
      // No `open_id`: the app has no bot capability, so nobody can chat with it.
      if (!bot.open_id) throw new ChannelCheckError("token_rejected");
      return {
        platformBotId: bot.open_id,
        displayName: bot.app_name || "Feishu bot",
        settings: { appId, domain },
      };
    },
    create(context) {
      const settings = context.bot.settings ?? {};
      const api = apiFor(
        settings.appId ?? "",
        context.secrets.appSecret ?? "",
        settings.domain,
        context.apiBase,
      );
      const abort = new AbortController();
      return {
        runtime: new FeishuRuntime(context, api, abort, options),
        chatFor: (chatId, pairing) =>
          new FeishuChat(context.bot.id, api, chatId, chatSignal(abort.signal, pairing)),
      };
    },
  };
}
