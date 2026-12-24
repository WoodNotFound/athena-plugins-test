/**
 * The Telegram channel: a bot token, the long poll, and the owner's chat.
 *
 * The loop's shape follows dsh-im's `telegram-runtime.mjs` (MIT,
 * xmanrui/dsh-im at 0694642): long-poll `getUpdates`, keep the next
 * `update_id` as the resume point, back off on failures.
 *
 * - The first start skips the backlog (`offset: -1`): strangers' messages and
 *   stale pairing codes from before the bot was added are never read.
 * - 401 (the token was revoked) stops the bot; 409 (another program polls this
 *   token, or a webhook is set on it) is shown as `conflict` and tried again
 *   slowly. The bot's webhook is never deleted from here.
 * - Pictures go out with `sendPhoto`, every other file with `sendDocument`.
 * - Text goes out as HTML (`telegram-html.ts`). When Telegram cannot parse
 *   it, the same message goes out once more as plain text, so nothing is
 *   lost to a markup slip.
 */
import {
  backoff,
  chatSignal,
  clipMarkdown,
  DEFAULT_CHUNK_LIMIT,
  sleep,
  StatusWriter,
} from "@phi-ai/athena-plugin-sdk/im-helpers";

import {
  ChannelCheckError,
  type BotChat,
  type BotRuntime,
  type ChannelContext,
  type ImChannelDriver,
  type OutboundFile,
} from "@phi-ai/athena-plugin-sdk/im-channel";
import { handOver, stoppedBy, type ImLog } from "../../../shared/im/events";
import { sendPatiently, type FetchLike } from "../../../shared/im/http";
import { readTelegramUpdate } from "./inbound";
import { looksLikeTelegramToken, TelegramApi, TelegramApiError } from "./telegram-api";
import { telegramHtml, telegramLength, telegramPlain } from "./telegram-html";
import { telegramCommandMenus } from "./commands";

const POLL_SECONDS = 25;
const CONFLICT_RETRY_MS = 60_000;
/** Telegram shows these as photos; anything else is a document. */
const PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const PHOTO_MAX_BYTES = 10 * 1024 * 1024;

export class TelegramChat implements BotChat {
  readonly key: string;
  readonly textLimit = DEFAULT_CHUNK_LIMIT;

  constructor(
    readonly botId: string,
    private readonly api: TelegramApi,
    readonly chatId: number,
    private readonly signal: AbortSignal,
    private readonly log?: ImLog,
  ) {
    this.key = `${botId}:${chatId}`;
  }

  measure(markdown: string): number {
    return telegramLength(markdown);
  }

  async send(text: string): Promise<unknown> {
    const message = await sendPatiently(
      () =>
        this.#formatted(text, (body) =>
          this.api.sendMessage({
            chatId: this.chatId,
            ...body,
            signal: this.signal,
          }),
        ),
      this.signal,
    );
    return message.message_id;
  }

  async edit(ref: unknown, text: string): Promise<void> {
    await this.#formatted(text, (body) =>
      this.api.editMessageText({
        chatId: this.chatId,
        messageId: ref as number,
        ...body,
        signal: this.signal,
      }),
    );
  }

  async typing(): Promise<void> {
    await this.api.sendChatAction({ chatId: this.chatId, signal: this.signal });
  }

  async sendButtons(
    text: string,
    buttons: Array<{ label: string; data: string }>,
  ): Promise<unknown> {
    const message = await sendPatiently(
      () =>
        this.#formatted(text, (body) =>
          this.api.sendMessage({
            chatId: this.chatId,
            ...body,
            replyMarkup: {
              inline_keyboard: buttons.map((button) => [
                { text: button.label, callback_data: button.data },
              ]),
            },
            signal: this.signal,
          }),
        ),
      this.signal,
    );
    return message.message_id;
  }

  async closeButtons(ref: unknown, text: string): Promise<void> {
    await this.#formatted(text, (body) =>
      this.api.editMessageText({
        chatId: this.chatId,
        messageId: ref as number,
        ...body,
        replyMarkup: { inline_keyboard: [] },
        signal: this.signal,
      }),
    );
  }

  async sendFile(file: OutboundFile): Promise<number> {
    const photo =
      PHOTO_TYPES.has(file.mediaType.toLowerCase()) && file.bytes.byteLength <= PHOTO_MAX_BYTES;
    const message = await sendPatiently(
      () =>
        this.api.sendFile({
          chatId: this.chatId,
          kind: photo ? "photo" : "document",
          filename: file.filename,
          mediaType: file.mediaType,
          bytes: file.bytes,
          signal: this.signal,
        }),
      this.signal,
    );
    return message.message_id;
  }

  /**
   * `call` with the text as HTML; once more as plain text when Telegram
   * cannot parse the HTML. The text is cut to one message first.
   */
  async #formatted<T>(
    markdown: string,
    call: (body: { text: string; parseMode?: "HTML" }) => Promise<T>,
  ): Promise<T> {
    const text = clipMarkdown(markdown, this.textLimit, telegramLength);
    try {
      return await call({ text: telegramHtml(text), parseMode: "HTML" });
    } catch (error) {
      if (!(error instanceof TelegramApiError) || !error.badMarkup) throw error;
      this.log?.warn("Telegram refused a message's HTML; sent as plain text", {
        botId: this.botId,
      });
      return call({ text: telegramPlain(text) });
    }
  }
}

class TelegramRuntime implements BotRuntime {
  readonly #context: ChannelContext;
  readonly #api: TelegramApi;
  readonly #abort: AbortController;
  readonly #status: StatusWriter;
  #loop: Promise<void> | undefined;

  constructor(
    context: ChannelContext,
    api: TelegramApi,
    abort: AbortController,
    private readonly log?: ImLog,
  ) {
    this.#context = context;
    this.#api = api;
    this.#abort = abort;
    this.#status = new StatusWriter({}, ({ status, lastError }, again) =>
      context.report({ status, problem: lastError }, again),
    );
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
  }

  async #run(): Promise<void> {
    const signal = this.#abort.signal;
    const api = this.#api;
    const cursorOf = this.#context.bot.cursor;
    let cursor = cursorOf ? Number(cursorOf) : undefined;
    let failures = 0;
    await this.#status.set("connecting");
    for (const { commands, languageCode } of telegramCommandMenus()) {
      void api.setMyCommands(commands, signal, languageCode).catch(() => undefined);
    }

    while (!signal.aborted) {
      try {
        if (cursor === undefined) {
          // First start: skip whatever waited before the bot was added.
          const backlog = await api.getUpdates({
            offset: -1,
            timeoutSeconds: 0,
            signal,
          });
          const last = backlog.at(-1);
          if (last) {
            cursor = last.update_id + 1;
            await this.#context.saveCursor(String(cursor));
          }
        }
        const updates = await api.getUpdates({
          ...(cursor !== undefined ? { offset: cursor } : {}),
          timeoutSeconds: POLL_SECONDS,
          signal,
        });
        failures = 0;
        await this.#status.set("running");
        for (const update of updates) {
          // What was handed over is not to be asked for again.
          if (signal.aborted) break;
          const event = readTelegramUpdate(update, api);
          if (event) await handOver(this.#context, event, this.log);
          cursor = update.update_id + 1;
        }
        if (updates.length > 0 && cursor !== undefined) {
          await this.#context.saveCursor(String(cursor));
        }
      } catch (error) {
        if (signal.aborted) return;
        const code = error instanceof TelegramApiError ? error.providerCode : undefined;
        if (code === 401 || code === 404) {
          await this.#status.set("failed", `telegram-${code}`);
          return;
        }
        if (code === 409) {
          await this.#status.set("failed", "conflict");
          await sleep(CONFLICT_RETRY_MS, signal);
          continue;
        }
        failures += 1;
        await this.#status.set(
          "connecting",
          error instanceof TelegramApiError ? error.code : "telegram-transport",
        );
        await sleep(backoff(failures), signal);
      }
    }
  }
}

export function telegramDriver(options: { fetch?: FetchLike; log?: ImLog } = {}): ImChannelDriver {
  const apiFor = (token: string, apiBase?: string) =>
    new TelegramApi({
      token,
      ...(apiBase ? { baseUrl: apiBase } : {}),
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  return {
    async inspect({ secrets, apiBase, signal }) {
      const token = secrets.token?.trim() ?? "";
      if (!looksLikeTelegramToken(token)) {
        throw new ChannelCheckError("invalid_token");
      }
      let me;
      try {
        me = await apiFor(token, apiBase).getMe(signal);
      } catch (error) {
        const code = (error as { providerCode?: number }).providerCode;
        throw new ChannelCheckError(
          code === 401 || code === 404 ? "token_rejected" : "platform_unreachable",
        );
      }
      if (!me.is_bot) throw new ChannelCheckError("token_rejected");
      return {
        platformBotId: String(me.id),
        ...(me.username ? { username: me.username } : {}),
        displayName:
          [me.first_name, me.last_name].filter(Boolean).join(" ") || me.username || "Telegram bot",
      };
    },
    create(context) {
      const api = apiFor(context.secrets.token ?? "", context.apiBase);
      const abort = new AbortController();
      return {
        runtime: new TelegramRuntime(context, api, abort, options.log),
        chatFor: (chatId, pairing) =>
          new TelegramChat(
            context.bot.id,
            api,
            Number(chatId),
            chatSignal(abort.signal, pairing),
            options.log,
          ),
      };
    },
    pairingLink(bot, code) {
      return bot.platformUsername
        ? `https://t.me/${bot.platformUsername}?start=${code}`
        : undefined;
    },
  };
}
