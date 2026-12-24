/**
 * The Discord channel: a bot token, the Gateway, and the owner's DM.
 *
 * The Gateway loop follows dsh-im's `discord-runtime.mjs` (MIT,
 * xmanrui/dsh-im at 0694642): `GET /gateway/bot`, HELLO, a jittered first
 * heartbeat, IDENTIFY or RESUME, and a reconnect when Discord asks for one or
 * an acknowledgement goes missing.
 *
 * - Only DMs are asked for (DIRECT_MESSAGES). MESSAGE_CONTENT is asked for
 *   too: Discord exempts a DM's text from that intent, but its docs do not
 *   say the same of its attachments. The user turns it on in the Developer
 *   Portal; without it Discord closes with 4014 and the bot shows that.
 * - The Gateway has no backlog to skip: what was sent while the bot was
 *   offline is never delivered, so there is no cursor to keep.
 * - 4004 (the token was revoked or is wrong) and the intent and version close
 *   codes stop the bot; anything else reconnects, resuming the session when
 *   Discord still has it.
 * - A button press is answered (DEFERRED_UPDATE_MESSAGE) as soon as it
 *   arrives, because Discord gives an interaction 3 s and Athena may take
 *   longer. The core then edits the card itself through `closeButtons`, whose
 *   new text says what the press did, so its notice is not sent again.
 */
import {
  backoff,
  chatSignal,
  clip,
  clipMarkdown,
  sleep,
  StatusWriter,
} from "@phi-ai/athena-plugin-sdk/im-helpers";
import { WebSocket, type RawData } from "ws";

import {
  ChannelCheckError,
  type BotChat,
  type BotRuntime,
  type ChannelContext,
  type ImChannelDriver,
  type InboundEvent,
  type OutboundFile,
} from "@phi-ai/athena-plugin-sdk/im-channel";
import { handOver, stoppedBy, type ImLog } from "../../../shared/im/events";
import type { FetchLike } from "../../../shared/im/http";
import {
  DiscordApi,
  DiscordApiError,
  discordInviteUrl,
  looksLikeDiscordToken,
  normalizeDiscordToken,
  type DiscordActionRow,
  type DiscordInteraction,
  type DiscordMessage,
} from "./discord-api";
import { discordLength, discordMarkdown } from "./discord-markdown";
import { readDiscordInteraction, readDiscordMessage } from "./inbound";

/** Below Discord's 2000 so an edit never trips the limit on a boundary. */
export const DISCORD_TEXT_LIMIT = 1_900;
/** GATEWAY_INTENTS: DIRECT_MESSAGES | MESSAGE_CONTENT. */
export const DISCORD_INTENTS = (1 << 12) | (1 << 15);
const BUTTONS_PER_ROW = 5;
const MAX_ROWS = 5;
const BUTTON_LABEL_MAX = 80;
/** Gateway opcodes. */
const OP = {
  dispatch: 0,
  heartbeat: 1,
  identify: 2,
  resume: 6,
  reconnect: 7,
  invalidSession: 9,
  hello: 10,
  heartbeatAck: 11,
} as const;
/** Our own close when we mean to resume: any code but 1000/1001 keeps the session. */
const RESUME_CLOSE = 4_000;
/**
 * Close codes after which trying again cannot help: authentication failed,
 * invalid shard, sharding required, invalid API version, invalid or
 * disallowed intents.
 */
const FATAL_CLOSES = new Set([4004, 4010, 4011, 4012, 4013, 4014]);
/** Close codes after which the session cannot be resumed: invalid seq, session timed out. */
const FRESH_CLOSES = new Set([4007, 4009]);
/** An unexpected drop after a good session waits this long before the next one. */
const REDIAL_MS = 1_000;
/** How long `stop()` lets an event being handled finish. */
const STOP_GRACE_MS = 1_000;
/** Interaction callback types. */
const DEFERRED_UPDATE_MESSAGE = 6;

interface GatewayPacket {
  op: number;
  d?: unknown;
  s?: number | null;
  t?: string | null;
}

/** How one Gateway connection ended. */
interface ConnectionEnd {
  code: number;
  /** READY or RESUMED arrived. */
  ready: boolean;
  /** We closed it to reconnect (op 7, op 9, a missing heartbeat ACK). */
  requested: boolean;
  /** Wait this long before the next connection (op 9 asks for 1-5 s). */
  waitMs?: number;
}

export class DiscordChat implements BotChat {
  readonly key: string;
  readonly textLimit = DISCORD_TEXT_LIMIT;

  constructor(
    readonly botId: string,
    private readonly api: DiscordApi,
    readonly channelId: string,
    private readonly signal: AbortSignal,
  ) {
    this.key = `${botId}:${channelId}`;
  }

  measure(markdown: string): number {
    return discordLength(markdown);
  }

  /** Markdown as Discord shows it, cut to one message. */
  #content(markdown: string): string {
    return discordMarkdown(clipMarkdown(markdown, this.textLimit, discordLength));
  }

  async send(text: string): Promise<unknown> {
    const message = await this.api.createMessage({
      channelId: this.channelId,
      content: this.#content(text),
      signal: this.signal,
    });
    return message.id;
  }

  async edit(ref: unknown, text: string): Promise<void> {
    await this.api.editMessage({
      channelId: this.channelId,
      messageId: String(ref),
      content: this.#content(text),
      signal: this.signal,
    });
  }

  async typing(): Promise<void> {
    await this.api.triggerTyping({
      channelId: this.channelId,
      signal: this.signal,
    });
  }

  async sendButtons(
    text: string,
    buttons: Array<{ label: string; data: string }>,
  ): Promise<unknown> {
    const message = await this.api.createMessage({
      channelId: this.channelId,
      content: this.#content(text),
      components: actionRows(buttons),
      signal: this.signal,
    });
    return message.id;
  }

  async closeButtons(ref: unknown, text: string): Promise<void> {
    await this.api.editMessage({
      channelId: this.channelId,
      messageId: String(ref),
      content: this.#content(text),
      components: [],
      signal: this.signal,
    });
  }

  async sendFile(file: OutboundFile): Promise<string> {
    const message = await this.api.createFileMessage({
      channelId: this.channelId,
      filename: file.filename,
      mediaType: file.mediaType,
      bytes: file.bytes,
      signal: this.signal,
    });
    return message.id;
  }
}

/** Up to five buttons a row, five rows a message (Discord's own caps). */
function actionRows(buttons: Array<{ label: string; data: string }>): DiscordActionRow[] {
  const rows: DiscordActionRow[] = [];
  buttons.slice(0, BUTTONS_PER_ROW * MAX_ROWS).forEach((button, index) => {
    if (index % BUTTONS_PER_ROW === 0) rows.push({ type: 1, components: [] });
    rows.at(-1)!.components.push({
      type: 2,
      // The first choice stands out, as a primary button.
      style: index === 0 ? 1 : 2,
      label: clip(button.label, BUTTON_LABEL_MAX),
      custom_id: button.data,
    });
  });
  return rows;
}

/** The Gateway URL to dial; only Discord's `wss:`, or a loopback `ws:` in development. */
function socketUrl(base: string, development: boolean): string {
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    throw new DiscordApiError("discord-gateway-url", "gateway");
  }
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.protocol !== "wss:" && !(development && url.protocol === "ws:" && loopback)) {
    throw new DiscordApiError("discord-gateway-url", "gateway");
  }
  url.searchParams.set("v", "10");
  url.searchParams.set("encoding", "json");
  return url.href;
}

function textOf(raw: RawData): string {
  if (Array.isArray(raw)) return Buffer.concat(raw).toString("utf8");
  if (raw instanceof ArrayBuffer) return Buffer.from(raw).toString("utf8");
  return raw.toString("utf8");
}

/** Waits a test may shorten. */
export interface DiscordTiming {
  invalidSessionWaitMs?: number;
}

class DiscordRuntime implements BotRuntime {
  readonly #context: ChannelContext;
  readonly #api: DiscordApi;
  readonly #abort: AbortController;
  readonly #status: StatusWriter;
  #loop: Promise<void> | undefined;
  /** Events are handed to the core one at a time, in Gateway order. */
  #queue: Promise<void> = Promise.resolve();
  #sessionId: string | undefined;
  #resumeUrl: string | undefined;
  #seq: number | null = null;
  #botUserId: string | undefined;

  constructor(
    context: ChannelContext,
    api: DiscordApi,
    abort: AbortController,
    private readonly timing: DiscordTiming,
    private readonly log?: ImLog,
  ) {
    this.#context = context;
    this.#api = api;
    this.#abort = abort;
    this.#status = new StatusWriter({}, ({ status, lastError }, again) =>
      context.report({ status, problem: lastError }, again),
    );
    this.#botUserId = context.bot.platformBotId || undefined;
  }

  get id(): string {
    return this.#context.bot.id;
  }

  start(): void {
    if (this.#loop) return;
    this.#loop = this.#run().catch((error: unknown) => stoppedBy(error, this.id, this.log));
  }

  async stop(): Promise<void> {
    this.#abort.abort();
    await this.#loop;
    await Promise.race([this.#queue, sleep(STOP_GRACE_MS, new AbortController().signal)]);
  }

  /** Discord asks for a random 1-5 s before identifying after op 9. */
  #invalidSessionWaitMs(): number {
    return this.timing.invalidSessionWaitMs ?? 1_000 + Math.floor(Math.random() * 4_000);
  }

  #forgetSession(): void {
    this.#sessionId = undefined;
    this.#resumeUrl = undefined;
    this.#seq = null;
  }

  async #run(): Promise<void> {
    const signal = this.#abort.signal;
    let failures = 0;
    let gatewayUrl: string | undefined;
    await this.#status.set("connecting");

    while (!signal.aborted) {
      let end: ConnectionEnd;
      try {
        const resume = this.#sessionId && this.#resumeUrl ? this.#resumeUrl : undefined;
        if (!resume && !gatewayUrl) {
          gatewayUrl = (await this.#api.getGatewayBot(signal)).url;
        }
        end = await this.#connect(
          socketUrl(resume ?? gatewayUrl!, this.#api.development),
          Boolean(resume),
        );
      } catch (error) {
        if (signal.aborted) return;
        const status = error instanceof DiscordApiError ? error.status : undefined;
        if (status === 401) {
          await this.#status.set("failed", "discord-401");
          return;
        }
        failures += 1;
        gatewayUrl = undefined;
        await this.#status.set(
          "connecting",
          error instanceof DiscordApiError ? error.code : "discord-transport",
        );
        await sleep(backoff(failures), signal);
        continue;
      }
      if (signal.aborted) return;
      if (FATAL_CLOSES.has(end.code)) {
        await this.#status.set("failed", `discord-${end.code}`);
        return;
      }
      if (FRESH_CLOSES.has(end.code)) this.#forgetSession();
      if (end.ready) {
        failures = 0;
        if (!end.requested) {
          await this.#status.set("connecting", `discord-close-${end.code}`);
        }
        await sleep(end.waitMs ?? (end.requested ? 0 : REDIAL_MS), signal);
        continue;
      }
      failures += 1;
      // A gateway that keeps failing may have moved; ask for it again.
      if (failures > 1) gatewayUrl = undefined;
      await this.#status.set("connecting", `discord-close-${end.code}`);
      await sleep(end.waitMs ?? backoff(failures), signal);
    }
  }

  /** One Gateway connection, from dial to close; never rejects once dialled. */
  #connect(url: string, resume: boolean): Promise<ConnectionEnd> {
    const signal = this.#abort.signal;
    return new Promise((resolve) => {
      const socket = new WebSocket(url, { handshakeTimeout: 15_000 });
      let ready = false;
      let requested = false;
      let waitMs: number | undefined;
      let acked = true;
      let heartbeat: NodeJS.Timeout | undefined;

      const send = (packet: GatewayPacket) => {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(packet));
      };
      const close = (code: number) => {
        try {
          socket.close(code);
        } catch {
          socket.terminate();
        }
      };
      const reconnect = (wait?: number) => {
        requested = true;
        waitMs = wait;
        close(RESUME_CLOSE);
      };
      const beat = () => {
        acked = false;
        send({ op: OP.heartbeat, d: this.#seq });
      };
      const startHeartbeat = (interval: number) => {
        clearTimeout(heartbeat);
        const tick = () => {
          // No ACK since the last beat: the connection is a zombie.
          if (!acked) return reconnect();
          beat();
          heartbeat = setTimeout(tick, interval);
          heartbeat.unref?.();
        };
        heartbeat = setTimeout(tick, Math.floor(interval * Math.random()));
        heartbeat.unref?.();
      };
      const onAbort = () => close(1000);
      signal.addEventListener("abort", onAbort, { once: true });

      socket.on("message", (raw) => {
        let packet: GatewayPacket;
        try {
          packet = JSON.parse(textOf(raw)) as GatewayPacket;
        } catch {
          return;
        }
        if (typeof packet.s === "number") this.#seq = packet.s;
        switch (packet.op) {
          case OP.hello: {
            const interval = Number(
              (packet.d as { heartbeat_interval?: unknown } | undefined)?.heartbeat_interval,
            );
            if (!Number.isFinite(interval) || interval <= 0) return reconnect();
            startHeartbeat(interval);
            const token = this.#api.token;
            if (resume && this.#sessionId) {
              send({
                op: OP.resume,
                d: { token, session_id: this.#sessionId, seq: this.#seq },
              });
            } else {
              send({
                op: OP.identify,
                d: {
                  token,
                  intents: DISCORD_INTENTS,
                  properties: {
                    os: process.platform,
                    browser: "athena",
                    device: "athena",
                  },
                },
              });
            }
            return;
          }
          case OP.heartbeatAck:
            acked = true;
            return;
          case OP.heartbeat:
            beat();
            return;
          case OP.reconnect:
            return reconnect();
          case OP.invalidSession:
            // `d: true` means the session can still be resumed.
            if (packet.d !== true) this.#forgetSession();
            return reconnect(this.#invalidSessionWaitMs());
          case OP.dispatch:
            if (this.#dispatch(packet.t ?? "", packet.d)) {
              ready = true;
            }
            return;
          default:
            return;
        }
      });
      // A failed dial emits `error` and then `close`; the close says it all.
      socket.on("error", () => undefined);
      socket.on("close", (code) => {
        clearTimeout(heartbeat);
        signal.removeEventListener("abort", onAbort);
        resolve({
          code,
          ready,
          requested,
          ...(waitMs !== undefined ? { waitMs } : {}),
        });
      });
    });
  }

  /** Handle one dispatch; true when it made the connection ready. */
  #dispatch(type: string, data: unknown): boolean {
    if (type === "READY") {
      const ready = data as {
        session_id?: string;
        resume_gateway_url?: string;
        user?: { id?: string };
      };
      this.#sessionId = ready.session_id;
      this.#resumeUrl = ready.resume_gateway_url;
      if (ready.user?.id) this.#botUserId = ready.user.id;
      void this.#status.set("running");
      return true;
    }
    if (type === "RESUMED") {
      void this.#status.set("running");
      return true;
    }
    if (type === "MESSAGE_CREATE") {
      const event = readDiscordMessage(data as DiscordMessage, this.#api, this.#botUserId);
      if (event) this.#enqueue(event);
      return false;
    }
    if (type === "INTERACTION_CREATE") {
      const interaction = data as DiscordInteraction;
      const answer = () =>
        this.#api.createInteractionResponse({
          interactionId: interaction.id,
          interactionToken: interaction.token,
          body: { type: DEFERRED_UPDATE_MESSAGE },
        });
      let deferred: Promise<boolean> = Promise.resolve(false);
      const event = readDiscordInteraction(interaction, async () => {
        // Answered on arrival; only a failed answer is tried again.
        if (!(await deferred)) await answer();
      });
      if (!event) return false;
      // Answer now, inside Discord's 3 s, whatever the core takes.
      deferred = answer().then(
        () => true,
        () => false,
      );
      this.#enqueue(event);
    }
    return false;
  }

  #enqueue(event: InboundEvent): void {
    this.#queue = this.#queue.then(async () => {
      if (!this.#abort.signal.aborted) await handOver(this.#context, event, this.log);
    });
  }
}

export function discordDriver(
  options: { fetch?: FetchLike; timing?: DiscordTiming; log?: ImLog } = {},
): ImChannelDriver {
  const apiFor = (token: string, apiBase?: string) =>
    new DiscordApi({
      token,
      ...(apiBase ? { baseUrl: apiBase } : {}),
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  const checkError = (error: unknown) => {
    const status = (error as { status?: number }).status;
    return new ChannelCheckError(
      status === 401 || status === 403 ? "token_rejected" : "platform_unreachable",
    );
  };
  return {
    async inspect({ secrets, apiBase, signal }) {
      const token = normalizeDiscordToken(secrets.token ?? "");
      if (!looksLikeDiscordToken(token)) {
        throw new ChannelCheckError("invalid_token");
      }
      const api = apiFor(token, apiBase);
      let me;
      let application;
      try {
        me = await api.getCurrentUser(signal);
        application = await api.getCurrentApplication(signal);
      } catch (error) {
        throw checkError(error);
      }
      if (me.bot !== true) throw new ChannelCheckError("token_rejected");
      return {
        platformBotId: me.id,
        ...(me.username ? { username: me.username } : {}),
        displayName: me.global_name || me.username || "Discord bot",
        ...(application?.id ? { settings: { applicationId: application.id } } : {}),
      };
    },
    create(context) {
      const api = apiFor(context.secrets.token ?? "", context.apiBase);
      const abort = new AbortController();
      return {
        runtime: new DiscordRuntime(context, api, abort, options.timing ?? {}, options.log),
        chatFor: (chatId, pairing) =>
          new DiscordChat(context.bot.id, api, chatId, chatSignal(abort.signal, pairing)),
      };
    },
    // No `pairingLink`: Discord has no link that opens a DM with a text in it.
    appLink({ settings }) {
      const id = settings?.applicationId;
      return id && /^\d{5,25}$/.test(id) ? discordInviteUrl(id) : undefined;
    },
  };
}
