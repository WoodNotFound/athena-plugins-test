/**
 * The Slack channel: a bot token and an app-level token, Socket Mode, and
 * the owner's DM.
 *
 * The connection follows dsh-im's `SlackRuntime` in
 * `src/channels/slack/slack-runtime.mjs` (MIT, xmanrui/dsh-im at 0694642):
 * `apps.connections.open` for a WebSocket URL, ack every envelope at once,
 * a fresh URL whenever Slack says `disconnect` or the socket drops.
 *
 * - Socket Mode, not the Events API's HTTP push: Slack never needs to reach
 *   this machine. The app-level token (`xapp-…`, `connections:write`) only
 *   opens the socket; everything the bot says uses the bot token (`xoxb-…`).
 * - Every envelope is acked before it is read, so Slack never retries one
 *   because Athena was slow. A retried event that still comes twice (the
 *   ack was lost with a dropped socket) is read once, by its `event_id`.
 * - Slack sends `disconnect` before it moves a connection (about hourly);
 *   the bot reconnects at once. Other drops back off. A socket that answers
 *   no ping is dropped, since a half-open TCP link would otherwise sit
 *   silent for good.
 * - A revoked or wrong token (either one) stops the bot as `slack-auth`.
 * - Slack keeps no backlog for Socket Mode apps: nothing from before the bot
 *   ran is read, so no cursor is stored.
 * - Text is Markdown and goes out as Slack renders Markdown, as a streamed
 *   reply does: `markdown_text` for messages, a `markdown` block on a card
 *   (whose notification text is plain, `&<>` escaped). Outside code every
 *   `<` is sent as `&lt;` (`escapeAngles`): Slack reads `<!channel>`,
 *   `<!here>` and `<@U…>` in Markdown as mentions, and a model's words never
 *   ping anyone. Bots have no typing indicator in a DM, so `typing` does
 *   nothing there.
 */
import {
  backoff,
  chatSignal,
  clip,
  clipMarkdown,
  escapeAngles,
  ReplyStream,
  sleep,
  StatusWriter,
} from "@phi-ai/athena-plugin-sdk/im-helpers";
import { localizedText } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import WebSocket from "ws";

import {
  ChannelCheckError,
  type BotChat,
  type BotRuntime,
  type ChannelContext,
  type ImBotInfo,
  type ImChannelDriver,
  type InboundEvent,
  type NativeReplyStream,
  type OutboundFile,
  type SendOptions,
} from "@phi-ai/athena-plugin-sdk/im-channel";
import { handOver, stoppedBy, type ImLog } from "../../../shared/im/events";
import { sendPatiently, type FetchLike } from "../../../shared/im/http";
import { SlackAgentStream } from "./agent-stream";
import { BUTTON_ACTION_PREFIX, escapeSlack, readSlackAction, readSlackEvent } from "./inbound";
import {
  looksLikeSlackAppToken,
  looksLikeSlackBotToken,
  SLACK_BUTTON_LABEL_MAX,
  SLACK_BUTTON_VALUE_MAX,
  SLACK_MARKDOWN_BLOCK_MAX,
  SlackApi,
  SlackApiError,
  type SlackBlock,
  type SlackEnvelope,
  type SlackEventPayload,
  type SlackInteractivePayload,
} from "./slack-api";

import { slackSetup } from "./manifest";

/** Well under Slack's 40,000; a reply is split into chunks this long. */
export const SLACK_TEXT_LIMIT = 3_500;
const PING_INTERVAL_MS = 30_000;
const HELLO_TIMEOUT_MS = 30_000;
/** Socket Mode switched off for the app: tried again slowly. */
const DISABLED_RETRY_MS = 60_000;
const SEEN_EVENTS = 200;

export interface SlackDriverOptions {
  fetch?: FetchLike;
  log?: ImLog;
  /** How often the socket is pinged; a missed pong drops it. */
  pingIntervalMs?: number;
  /** How long a new socket may take to say `hello`. */
  helloTimeoutMs?: number;
}

/** The text block a card shows, as Markdown. */
function textBlock(text: string): SlackBlock {
  return {
    type: "markdown",
    text: clipMarkdown(text, SLACK_MARKDOWN_BLOCK_MAX),
  };
}

/** What one bot's chats learned about Slack's agent features, shared across threads. */
interface AgentSupport {
  /** False once Slack refused a session status (not an agent app, or no plan for it). */
  sessions: boolean;
}

/**
 * The owner's DM, or one thread of it. An agent app (`agent_view`) runs one
 * session per thread: the turn answers in the thread of the owner's message,
 * shows Slack's "Working…" with its stop button while it runs (`typing`),
 * streams its reply natively (`openStream`), and ends the session when the
 * turn is over (`settle`). Athena's cards and reports go to the DM itself.
 */
export class SlackChat implements BotChat {
  readonly key: string;
  readonly textLimit = SLACK_TEXT_LIMIT;
  #processing = false;

  constructor(
    readonly botId: string,
    private readonly api: SlackApi,
    readonly channelId: string,
    private readonly signal: AbortSignal,
    readonly thread?: string,
    private readonly support: AgentSupport = { sessions: true },
    private readonly log?: ImLog,
  ) {
    this.key = `${botId}:${channelId}`;
  }

  inThread(thread: string): SlackChat {
    return new SlackChat(
      this.botId,
      this.api,
      this.channelId,
      this.signal,
      thread,
      this.support,
      this.log,
    );
  }

  openStream(options?: SendOptions): NativeReplyStream | undefined {
    if (!this.thread) return undefined;
    const given = {
      ...(options?.proceed ? { proceed: options.proceed } : {}),
      ...(this.log ? { log: this.log } : {}),
    };
    return new SlackAgentStream({
      api: this.api,
      channel: this.channelId,
      threadTs: this.thread,
      signal: this.signal,
      ...given,
      fallback: () =>
        new ReplyStream(
          {
            send: (chunk) => this.send(chunk),
            edit: (ref, chunk) => this.edit(ref, chunk),
          },
          { limit: this.textLimit, ...given },
        ),
    });
  }

  async settle(): Promise<void> {
    if (!this.thread || !this.#processing) return;
    this.#processing = false;
    await this.#setStatus("active");
  }

  async send(text: string): Promise<unknown> {
    const message = await sendPatiently(
      () =>
        this.api.postMessage({
          channel: this.channelId,
          markdownText: escapeAngles(clipMarkdown(text, this.textLimit)),
          ...(this.thread ? { threadTs: this.thread } : {}),
          signal: this.signal,
        }),
      this.signal,
    );
    return message.ts;
  }

  async edit(ref: unknown, text: string): Promise<void> {
    await this.api.updateMessage({
      channel: this.channelId,
      ts: ref as string,
      markdownText: escapeAngles(clipMarkdown(text, this.textLimit)),
      signal: this.signal,
    });
  }

  /** Slack's "Working…" (with its stop button) on the turn's session; once per turn. */
  async typing(): Promise<void> {
    if (!this.thread || this.#processing) return;
    this.#processing = true;
    await this.#setStatus("processing");
  }

  async #setStatus(status: "processing" | "active"): Promise<void> {
    if (!this.thread || !this.support.sessions) return;
    try {
      await this.api.setSessionStatus({
        channel: this.channelId,
        threadTs: this.thread,
        status,
        signal: this.signal,
      });
    } catch (error) {
      // Not an agent app (an older manifest), or a workspace without the
      // feature: answer without the status from now on.
      if (error instanceof SlackApiError && error.answered) {
        this.support.sessions = false;
      }
    }
  }

  async sendButtons(
    text: string,
    buttons: Array<{ label: string; data: string }>,
  ): Promise<unknown> {
    const elements = buttons.map((button, index) => {
      if (button.data.length > SLACK_BUTTON_VALUE_MAX) {
        throw new RangeError("A Slack button value is at most 2000 characters");
      }
      return {
        type: "button",
        action_id: `${BUTTON_ACTION_PREFIX}${index}`,
        text: {
          type: "plain_text",
          text: clip(button.label, SLACK_BUTTON_LABEL_MAX),
          emoji: true,
        },
        value: button.data,
      };
    });
    const message = await sendPatiently(
      () =>
        this.api.postMessage({
          channel: this.channelId,
          // Shown in notifications only; the blocks are the message.
          text: escapeSlack(clip(text, this.textLimit)),
          blocks: [textBlock(text), { type: "actions", elements }],
          ...(this.thread ? { threadTs: this.thread } : {}),
          signal: this.signal,
        }),
      this.signal,
    );
    return message.ts;
  }

  async closeButtons(ref: unknown, text: string): Promise<void> {
    await this.api.updateMessage({
      channel: this.channelId,
      ts: ref as string,
      text: escapeSlack(clip(text, this.textLimit)),
      blocks: [textBlock(text)],
      signal: this.signal,
    });
  }

  async sendFile(file: OutboundFile, options?: SendOptions): Promise<string | undefined> {
    const proceed = options?.proceed;
    return sendPatiently(
      () =>
        this.api.uploadFile({
          channel: this.channelId,
          ...(this.thread ? { threadTs: this.thread } : {}),
          filename: file.filename,
          mediaType: file.mediaType,
          bytes: file.bytes,
          signal: this.signal,
          ...(proceed ? { proceed } : {}),
        }),
      this.signal,
    );
  }
}

/** How one socket ended. `hello`: it got as far as Slack's greeting. */
interface SocketEnd {
  reason: "refresh" | "disabled" | "closed" | "silent" | "stopped";
  hello: boolean;
}

class SlackRuntime implements BotRuntime {
  readonly #context: ChannelContext;
  readonly #api: SlackApi;
  readonly #abort: AbortController;
  readonly #status: StatusWriter;
  readonly #pingIntervalMs: number;
  readonly #helloTimeoutMs: number;
  readonly #seen = new Set<string>();
  readonly #log: ImLog | undefined;
  #botUserId: string;
  #appId: string | undefined;
  #loop: Promise<void> | undefined;
  /** Events reach the core one at a time, in the order Slack sent them. */
  #queue: Promise<void> = Promise.resolve();

  /** A bot added before Athena read its app keeps it, for the "Open in Slack" link. */
  #rememberApp(): void {
    const appId = this.#appId;
    const settings = this.#context.bot.settings ?? {};
    if (!appId || settings.appId === appId) return;
    this.#context.bot = {
      ...this.#context.bot,
      settings: { ...settings, appId },
    };
    void this.#context.report({ settings: { appId } }).catch(() => undefined);
  }

  constructor(
    context: ChannelContext,
    api: SlackApi,
    abort: AbortController,
    options: SlackDriverOptions,
  ) {
    this.#context = context;
    this.#api = api;
    this.#abort = abort;
    this.#status = new StatusWriter({}, ({ status, lastError }, again) =>
      context.report({ status, problem: lastError }, again),
    );
    this.#log = options.log;
    this.#pingIntervalMs = options.pingIntervalMs ?? PING_INTERVAL_MS;
    this.#helloTimeoutMs = options.helloTimeoutMs ?? HELLO_TIMEOUT_MS;
    this.#botUserId = context.bot.platformBotId;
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
    await this.#queue;
  }

  async #run(): Promise<void> {
    const signal = this.#abort.signal;
    let failures = 0;
    let checked = false;
    await this.#status.set("connecting");
    while (!signal.aborted) {
      try {
        if (!checked) {
          // Once per start: a revoked bot token would otherwise only show
          // when the first reply fails.
          const me = await this.#api.authTest(signal);
          if (me.user_id) this.#botUserId = me.user_id;
          checked = true;
          if (!this.#context.bot.settings?.appId && me.bot_id) {
            const app = await this.#api
              .botInfo(me.bot_id, signal)
              .then((info) => info.bot?.app_id)
              .catch(() => undefined);
            if (app) {
              this.#appId = app;
              this.#rememberApp();
            }
          }
        }
        const url = await this.#api.openConnection(signal);
        const end = await this.#socket(url, signal);
        if (end.reason === "stopped" || signal.aborted) return;
        if (end.hello) failures = 0;
        if (end.reason === "refresh") continue;
        if (end.reason === "disabled") {
          await this.#status.set("failed", "slack-socket-disabled");
          await sleep(DISABLED_RETRY_MS, signal);
          continue;
        }
        failures += 1;
        await this.#status.set(
          "connecting",
          end.reason === "silent" ? "slack-socket-silent" : "slack-socket-closed",
        );
        await sleep(backoff(failures), signal);
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof SlackApiError && error.auth) {
          await this.#status.set("failed", "slack-auth");
          return;
        }
        failures += 1;
        await this.#status.set(
          "connecting",
          error instanceof SlackApiError ? error.code : "slack-transport",
        );
        await sleep(backoff(failures), signal);
      }
    }
  }

  /** One Socket Mode connection, until it ends; never rejects. */
  #socket(url: string, signal: AbortSignal): Promise<SocketEnd> {
    return new Promise((resolve) => {
      const socket = new WebSocket(url, {
        handshakeTimeout: this.#helloTimeoutMs,
        maxPayload: 16 * 1024 * 1024,
      });
      let hello = false;
      let alive = true;
      let ended = false;
      let pinger: ReturnType<typeof setInterval> | undefined;
      const helloTimer = setTimeout(() => end("silent"), this.#helloTimeoutMs);
      helloTimer.unref?.();
      const onAbort = () => end("stopped");

      const end = (reason: SocketEnd["reason"]) => {
        if (ended) return;
        ended = true;
        clearTimeout(helloTimer);
        if (pinger) clearInterval(pinger);
        signal.removeEventListener("abort", onAbort);
        socket.removeAllListeners();
        // An error after the end (a late handshake failure) must not throw.
        socket.on("error", () => undefined);
        socket.terminate();
        resolve({ reason, hello });
      };

      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) return end("stopped");

      socket.on("open", () => {
        pinger = setInterval(() => {
          if (!alive) return end("silent");
          alive = false;
          try {
            socket.ping();
          } catch {
            end("closed");
          }
        }, this.#pingIntervalMs);
        pinger.unref?.();
      });
      socket.on("pong", () => (alive = true));
      socket.on("ping", () => (alive = true));
      socket.on("close", () => end("closed"));
      socket.on("error", () => end("closed"));
      socket.on("message", (data, isBinary) => {
        alive = true;
        if (isBinary) return;
        let frame: SlackEnvelope;
        try {
          frame = JSON.parse(data.toString()) as SlackEnvelope;
        } catch {
          return;
        }
        if (frame.envelope_id) {
          socket.send(JSON.stringify({ envelope_id: frame.envelope_id }));
        }
        if (frame.type === "hello") {
          hello = true;
          clearTimeout(helloTimer);
          this.#appId = frame.connection_info?.app_id ?? this.#appId;
          void this.#status.set("running");
          this.#rememberApp();
          return;
        }
        if (frame.type === "disconnect") {
          // `link_disabled`: Socket Mode was turned off for the app.
          end(frame.reason === "link_disabled" ? "disabled" : "refresh");
          return;
        }
        const event = this.#read(frame);
        if (event) this.#enqueue(event);
      });
    });
  }

  #read(frame: SlackEnvelope): InboundEvent | undefined {
    if (!frame.payload || typeof frame.payload !== "object") return undefined;
    const appId = (frame.payload as { api_app_id?: string }).api_app_id;
    // Another app's events never reach this socket; a mismatch is a bug upstream.
    if (this.#appId && appId && appId !== this.#appId) return undefined;
    if (frame.type === "events_api") {
      const payload = frame.payload as SlackEventPayload;
      if (payload.event_id) {
        if (this.#seen.has(payload.event_id)) return undefined;
        this.#seen.add(payload.event_id);
        if (this.#seen.size > SEEN_EVENTS) {
          this.#seen.delete(this.#seen.values().next().value as string);
        }
      }
      return readSlackEvent(payload, this.#api, this.#botUserId);
    }
    if (frame.type === "interactive") {
      return readSlackAction(frame.payload as SlackInteractivePayload, this.#api);
    }
    return undefined;
  }

  #enqueue(event: InboundEvent): void {
    this.#queue = this.#queue.then(() => handOver(this.#context, event, this.#log));
  }
}

export function slackDriver(options: SlackDriverOptions = {}): ImChannelDriver {
  const apiFor = (secrets: Record<string, string>, apiBase?: string) =>
    new SlackApi({
      botToken: secrets.botToken ?? "",
      appToken: secrets.appToken ?? "",
      ...(apiBase ? { baseUrl: apiBase } : {}),
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  return {
    async inspect({ secrets, settings, apiBase, signal }) {
      const botToken = secrets.botToken?.trim() ?? "";
      const appToken = secrets.appToken?.trim() ?? "";
      if (!looksLikeSlackBotToken(botToken) || !looksLikeSlackAppToken(appToken)) {
        throw new ChannelCheckError("invalid_token");
      }
      const api = apiFor({ botToken, appToken }, apiBase);
      let me;
      try {
        [me] = await Promise.all([api.authTest(signal), api.openConnection(signal)]);
      } catch (error) {
        // Slack answered no (a wrong, revoked or mistyped token, Socket Mode
        // off): the tokens. A network failure, a 5xx or a rate limit: Slack.
        const answered = error instanceof SlackApiError && error.answered && error.status !== 429;
        throw new ChannelCheckError(answered ? "token_rejected" : "platform_unreachable");
      }
      if (!me.user_id || !me.bot_id) throw new ChannelCheckError("token_rejected");
      let displayName = me.user;
      try {
        const { user } = await api.userInfo(me.user_id, signal);
        displayName =
          user?.profile?.display_name || user?.real_name || user?.profile?.real_name || displayName;
      } catch {
        // Only the name is missing (`users:read` not granted); the bot works.
      }
      // The app, for a link that opens it in Slack.
      let appId: string | undefined;
      try {
        appId = (await api.botInfo(me.bot_id, signal)).bot?.app_id || undefined;
      } catch {
        // Only the link is missing.
      }
      // The person the bot writes to first, so they need not look for it.
      let contactUserId: string | undefined;
      const email = settings.contactEmail?.trim();
      if (email) {
        try {
          contactUserId = (await api.userByEmail(email, signal)).user?.id || undefined;
        } catch (error) {
          options.log?.debug("no Slack member has that email", {
            error: error instanceof Error ? error.message : String(error),
          });
        }
        if (!contactUserId) throw new ChannelCheckError("contact_not_found");
      }
      return {
        platformBotId: me.user_id,
        ...(me.user ? { username: me.user } : {}),
        displayName: displayName || "Slack bot",
        settings: {
          ...(me.team_id ? { teamId: me.team_id } : {}),
          ...(me.team ? { teamName: me.team } : {}),
          ...(appId ? { appId } : {}),
          ...(contactUserId ? { contactUserId } : {}),
        },
        transientSettings: ["contactEmail"],
      };
    },
    create(context) {
      const api = apiFor(context.secrets, context.apiBase);
      const abort = new AbortController();
      // One per bot: what Slack refused once is not asked again.
      const support: AgentSupport = { sessions: true };
      return {
        runtime: new SlackRuntime(context, api, abort, options),
        chatFor: (chatId, pairing) =>
          new SlackChat(
            context.bot.id,
            api,
            chatId,
            chatSignal(abort.signal, pairing),
            undefined,
            support,
            options.log,
          ),
      };
    },
    // Slack has no link that opens a DM with a payload: the link opens the
    // app, and the user sends the code (or the bot sent it to them first).
    pairingLink: (bot) => slackAppLink(bot),
    async greet({ bot, secrets, apiBase, code, language }) {
      const person = bot.settings?.contactUserId;
      if (!person) return false;
      const api = apiFor(secrets, apiBase);
      const opened = await api.openDirectMessage(person);
      const channel = opened.channel?.id;
      if (!channel) return false;
      await api.postMessage({
        channel,
        text: greeting(bot.displayName, code, language),
      });
      return true;
    },
    appLink: (bot) => slackAppLink(bot),
    setup: slackSetup,
  };
}

/** Opens the app in its workspace (Slack's `app_redirect`). */
export function slackAppLink(bot: ImBotInfo): string | undefined {
  const app = bot.settings?.appId;
  const team = bot.settings?.teamId;
  if (!app || !/^A[A-Z0-9]{4,30}$/.test(app)) return undefined;
  const query = new URLSearchParams({ app });
  if (team && /^[TE][A-Z0-9]{4,30}$/.test(team)) query.set("team", team);
  return `https://slack.com/app_redirect?${query.toString()}`;
}

/** The bot's first words to its person, with the code that makes it theirs. */
export function greeting(name: string, code: string, language: string): string {
  return localizedText(
    {
      en: `Hi, I'm ${name}, your own Athena. To make me yours, send me this code: ${code}\nIt works once, for ten minutes. After that, only you can talk to me here.`,
      zh_CN: `你好，我是 ${name}，你自己的 Athena。把这个配对码发给我，我就只属于你：${code}\n配对码 10 分钟内有效，只能用一次。配对以后，这里只有你能和我说话。`,
    },
    language,
  );
}
