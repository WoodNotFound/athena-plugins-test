/**
 * The Telegram Bot API, as much of it as a private-chat bot needs.
 *
 * Ported from dsh-im's `src/channels/telegram/telegram-api.mjs` (MIT,
 * xmanrui/dsh-im at 0694642), without its media, menus and rich messages.
 * This is the only file that knows Telegram's wire: methods, field names,
 * error bodies. Nothing here logs the token or a message's text.
 */

import { blobOf } from "@phi-ai/athena-plugin-sdk/im-helpers";
import { downloadFile, request, type FetchLike, type NoAnswer } from "../../../shared/im/http";

const DEFAULT_BASE_URL = "https://api.telegram.org";
const DEFAULT_TIMEOUT_MS = 15_000;
/** Telegram's own cap on `callback_data`. */
export const CALLBACK_DATA_MAX_BYTES = 64;
/** Telegram refuses a message longer than this many UTF-16 units. */
export const TELEGRAM_TEXT_LIMIT = 4_096;

export interface TelegramUser {
  id: number;
  is_bot: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
}

export interface TelegramChat {
  id: number;
  type: "private" | "group" | "supergroup" | "channel";
}

/** The file fields every Telegram media object has. */
export interface TelegramFileRef {
  file_id: string;
  file_unique_id?: string;
  file_size?: number;
  file_name?: string;
  mime_type?: string;
}

export interface TelegramPhotoSize extends TelegramFileRef {
  width: number;
  height: number;
}

export interface TelegramMessage {
  message_id: number;
  date: number;
  chat: TelegramChat;
  from?: TelegramUser;
  text?: string;
  caption?: string;
  photo?: TelegramPhotoSize[];
  document?: TelegramFileRef;
  voice?: TelegramFileRef;
  audio?: TelegramFileRef;
  video?: TelegramFileRef;
  video_note?: TelegramFileRef;
  animation?: TelegramFileRef;
  sticker?: unknown;
}

export interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

export interface InlineButton {
  text: string;
  callback_data: string;
}

export interface InlineKeyboard {
  inline_keyboard: InlineButton[][];
}

/**
 * A Telegram call that failed. `code` is program-built (`telegram-<n>`,
 * `telegram-transport`, `telegram-timeout`, `telegram-invalid-response`);
 * the platform's description is kept off it so it never reaches storage.
 */
export class TelegramApiError extends Error {
  /** Telegram could not parse the message's HTML ("can't parse entities"). */
  readonly badMarkup: boolean;

  constructor(
    readonly code: string,
    readonly method: string,
    readonly providerCode?: number,
    readonly retryAfterSeconds?: number,
    options?: { cause?: unknown; badMarkup?: boolean },
  ) {
    super(
      `Telegram ${method} failed (${code})`,
      options?.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = "TelegramApiError";
    this.badMarkup = options?.badMarkup ?? false;
  }
}

export interface TelegramApiOptions {
  token: string;
  baseUrl?: string;
  fetch?: FetchLike;
}

/** A bot token's shape: `<digits>:<35 url-safe characters>`, roughly. */
export function looksLikeTelegramToken(value: string): boolean {
  return /^\d{3,20}:[A-Za-z0-9_-]{30,64}$/.test(value.trim());
}

const failed = (method: string) => (reason: NoAnswer, cause: unknown) =>
  new TelegramApiError(`telegram-${reason}`, method, undefined, undefined, {
    cause,
  });

export class TelegramApi {
  readonly #token: string;
  readonly #baseUrl: string;
  readonly #fetch: FetchLike;

  constructor(options: TelegramApiOptions) {
    const token = options.token.trim();
    if (!token) throw new TypeError("A Telegram bot token is required");
    this.#token = token;
    this.#baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, "");
    this.#fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  }

  getMe(signal?: AbortSignal): Promise<TelegramUser> {
    return this.call<TelegramUser>("getMe", {}, { signal });
  }

  /**
   * Long-poll for updates. `offset` is the first update id still wanted;
   * Telegram forgets every update below it once this call is made.
   */
  getUpdates(params: {
    offset?: number;
    timeoutSeconds: number;
    signal?: AbortSignal;
  }): Promise<TelegramUpdate[]> {
    return this.call<TelegramUpdate[]>(
      "getUpdates",
      {
        ...(params.offset !== undefined ? { offset: params.offset } : {}),
        timeout: params.timeoutSeconds,
        allowed_updates: ["message", "callback_query"],
      },
      // The HTTP call outlives the long poll by a margin.
      { signal: params.signal, timeoutMs: (params.timeoutSeconds + 10) * 1000 },
    );
  }

  sendMessage(params: {
    chatId: number;
    text: string;
    replyMarkup?: InlineKeyboard;
    parseMode?: "HTML";
    signal?: AbortSignal;
  }): Promise<TelegramMessage> {
    return this.call<TelegramMessage>(
      "sendMessage",
      {
        chat_id: params.chatId,
        text: params.text,
        link_preview_options: { is_disabled: true },
        ...(params.parseMode ? { parse_mode: params.parseMode } : {}),
        ...(params.replyMarkup ? { reply_markup: params.replyMarkup } : {}),
      },
      { signal: params.signal },
    );
  }

  editMessageText(params: {
    chatId: number;
    messageId: number;
    text: string;
    replyMarkup?: InlineKeyboard;
    parseMode?: "HTML";
    signal?: AbortSignal;
  }): Promise<unknown> {
    return this.call(
      "editMessageText",
      {
        chat_id: params.chatId,
        message_id: params.messageId,
        text: params.text,
        link_preview_options: { is_disabled: true },
        ...(params.parseMode ? { parse_mode: params.parseMode } : {}),
        ...(params.replyMarkup ? { reply_markup: params.replyMarkup } : {}),
      },
      { signal: params.signal },
    );
  }

  sendChatAction(params: { chatId: number; signal?: AbortSignal }): Promise<boolean> {
    return this.call<boolean>(
      "sendChatAction",
      { chat_id: params.chatId, action: "typing" },
      { signal: params.signal },
    );
  }

  answerCallbackQuery(params: {
    callbackQueryId: string;
    text?: string;
    signal?: AbortSignal;
  }): Promise<boolean> {
    return this.call<boolean>(
      "answerCallbackQuery",
      {
        callback_query_id: params.callbackQueryId,
        ...(params.text ? { text: params.text } : {}),
      },
      { signal: params.signal },
    );
  }

  /** Where a file is, for `downloadFile`; bots may fetch files up to 20 MB. */
  getFile(
    fileId: string,
    signal?: AbortSignal,
  ): Promise<{ file_path?: string; file_size?: number }> {
    return this.call("getFile", { file_id: fileId }, { signal });
  }

  /** A file's bytes, by the `file_path` `getFile` gave. */
  async downloadFile(filePath: string, signal?: AbortSignal): Promise<Uint8Array> {
    const url = `${this.#baseUrl}/file/bot${this.#token}/${filePath
      .split("/")
      .map(encodeURIComponent)
      .join("/")}`;
    const asking = { failed: failed("file"), ...(signal ? { signal } : {}) };
    const response = await request(
      url,
      { method: "GET" },
      { ...asking, fetch: this.#fetch, timeoutMs: 60_000 },
    );
    if (!response.ok) {
      throw new TelegramApiError(`telegram-${response.status}`, "file", response.status);
    }
    return downloadFile(response, asking);
  }

  /** A picture (`sendPhoto`) or any file (`sendDocument`), uploaded with the call. */
  sendFile(params: {
    chatId: number;
    kind: "photo" | "document";
    filename: string;
    mediaType: string;
    bytes: Uint8Array;
    signal?: AbortSignal;
  }): Promise<TelegramMessage> {
    const form = new FormData();
    form.append("chat_id", String(params.chatId));
    form.append(params.kind, blobOf(params.bytes, params.mediaType), params.filename);
    return this.call<TelegramMessage>(
      params.kind === "photo" ? "sendPhoto" : "sendDocument",
      form,
      { signal: params.signal, timeoutMs: 120_000 },
    );
  }

  setMyCommands(
    commands: Array<{ command: string; description: string }>,
    signal?: AbortSignal,
    /** The clients' language this menu is for; absent: the default menu. */
    languageCode?: string,
  ): Promise<boolean> {
    return this.call<boolean>(
      "setMyCommands",
      {
        commands,
        scope: { type: "all_private_chats" },
        ...(languageCode ? { language_code: languageCode } : {}),
      },
      { signal },
    );
  }

  private async call<T>(
    method: string,
    payload: Record<string, unknown> | FormData,
    options: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<T> {
    const url = `${this.#baseUrl}/bot${this.#token}/${method}`;
    const multipart = payload instanceof FormData;
    const response = await request(
      url,
      {
        method: "POST",
        ...(multipart ? {} : { headers: { "content-type": "application/json" } }),
        body: multipart ? payload : JSON.stringify(payload),
      },
      {
        fetch: this.#fetch,
        failed: failed(method),
        timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        ...(options.signal ? { signal: options.signal } : {}),
      },
    );
    let body: {
      ok?: boolean;
      result?: unknown;
      error_code?: unknown;
      description?: unknown;
      parameters?: { retry_after?: unknown };
    };
    try {
      body = (await response.json()) as typeof body;
    } catch (cause) {
      throw new TelegramApiError("telegram-invalid-response", method, undefined, undefined, {
        cause,
      });
    }
    if (!response.ok || body?.ok !== true) {
      const providerCode = Number.isInteger(body?.error_code)
        ? (body.error_code as number)
        : response.status;
      const retryAfter = Number(body?.parameters?.retry_after);
      throw new TelegramApiError(
        `telegram-${providerCode}`,
        method,
        providerCode,
        Number.isFinite(retryAfter) && retryAfter >= 0 ? retryAfter : undefined,
        {
          badMarkup:
            providerCode === 400 &&
            typeof body?.description === "string" &&
            /can't parse entities/i.test(body.description),
        },
      );
    }
    return body.result as T;
  }
}
