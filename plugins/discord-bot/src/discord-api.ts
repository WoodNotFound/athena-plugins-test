/**
 * Discord's REST API, as much of it as a DM bot needs.
 *
 * Ported from dsh-im's `src/channels/discord/discord-api.mjs` (MIT,
 * xmanrui/dsh-im at 0694642), without its threads, reactions and replies.
 * This file and `discord-bot.ts`'s Gateway loop are the only places that
 * know Discord's wire. Nothing here logs the token or a message's text.
 *
 * - Every message goes out with `allowed_mentions: { parse: [] }`, so text the
 *   model wrote can never ping a user, a role or `@everyone`.
 * - A 429 is waited out once, when Discord asks for a short enough wait.
 * - Attachments are fetched without the token: Discord's CDN needs none, and
 *   the token must never leave for a host that is not the API.
 */

import { blobOf } from "@phi-ai/athena-plugin-sdk/im-helpers";
import {
  downloadFile,
  request,
  waitedOut,
  type FetchLike,
  type NoAnswer,
} from "../../../shared/im/http";

export const DISCORD_API_BASE = "https://discord.com/api/v10";
const DEFAULT_TIMEOUT_MS = 15_000;
const UPLOAD_TIMEOUT_MS = 120_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;
/** Where Discord serves attachments from. */
const CDN_HOSTS = new Set(["cdn.discordapp.com", "media.discordapp.net"]);
const NO_MENTIONS = { parse: [] as string[] };

export interface DiscordUser {
  id: string;
  username: string;
  global_name?: string | null;
  bot?: boolean;
}

export interface DiscordApplication {
  id: string;
  name?: string;
}

export interface DiscordAttachment {
  id: string;
  filename: string;
  content_type?: string;
  size?: number;
  url: string;
}

export interface DiscordMessage {
  id: string;
  channel_id: string;
  guild_id?: string;
  type?: number;
  author?: DiscordUser;
  content?: string;
  flags?: number;
  attachments?: DiscordAttachment[];
}

export interface DiscordInteraction {
  id: string;
  application_id: string;
  type: number;
  token: string;
  guild_id?: string;
  channel_id?: string;
  channel?: { id: string };
  user?: DiscordUser;
  member?: { user?: DiscordUser };
  message?: { id: string; channel_id?: string };
  data?: { custom_id?: string; component_type?: number };
}

export interface DiscordButton {
  type: 2;
  style: 1 | 2;
  label: string;
  custom_id: string;
}

export interface DiscordActionRow {
  type: 1;
  components: DiscordButton[];
}

/**
 * A Discord call that failed. `code` is program-built (`discord-<status>`,
 * `discord-transport`, `discord-timeout`, `discord-invalid-response`); the
 * platform's message is kept off it so it never reaches storage.
 */
export class DiscordApiError extends Error {
  constructor(
    readonly code: string,
    readonly route: string,
    readonly status?: number,
    readonly providerCode?: number,
    readonly retryAfterSeconds?: number,
    options?: { cause?: unknown },
  ) {
    super(`Discord ${route} failed (${code})`, options);
    this.name = "DiscordApiError";
  }
}

export interface DiscordApiOptions {
  token: string;
  baseUrl?: string;
  fetch?: FetchLike;
}

/**
 * The token as Discord takes it: people paste it with the `Bot ` prefix the
 * header uses, so that is dropped.
 */
export function normalizeDiscordToken(value: string): string {
  return value.trim().replace(/^Bot\s+/i, "");
}

/** A bot token's shape: three dot-separated url-safe base64 parts. */
export function looksLikeDiscordToken(value: string): boolean {
  return /^[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{20,}$/.test(
    normalizeDiscordToken(value),
  );
}

/** A Discord id; anything else would become part of a request path. */
export function snowflake(value: string, what: string): string {
  if (!/^\d{5,30}$/.test(value)) throw new TypeError(`Invalid Discord ${what}`);
  return value;
}

const failed = (route: string) => (reason: NoAnswer, cause: unknown) =>
  new DiscordApiError(`discord-${reason}`, route, undefined, undefined, undefined, { cause });

export class DiscordApi {
  readonly #token: string;
  readonly #baseUrl: string;
  readonly #fetch: FetchLike;

  constructor(options: DiscordApiOptions) {
    const token = normalizeDiscordToken(options.token);
    if (!token) throw new TypeError("A Discord bot token is required");
    this.#token = token;
    this.#baseUrl = (options.baseUrl ?? DISCORD_API_BASE).replace(/\/+$/, "");
    this.#fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  }

  /** The token, for the Gateway's IDENTIFY and RESUME only. */
  get token(): string {
    return this.#token;
  }

  /** Whether this client talks to a development stand-in, not Discord. */
  get development(): boolean {
    return this.#baseUrl !== DISCORD_API_BASE;
  }

  getCurrentUser(signal?: AbortSignal): Promise<DiscordUser> {
    return this.#request("GET", "/users/@me", { signal });
  }

  getCurrentApplication(signal?: AbortSignal): Promise<DiscordApplication> {
    return this.#request("GET", "/oauth2/applications/@me", { signal });
  }

  getGatewayBot(signal?: AbortSignal): Promise<{ url: string }> {
    return this.#request("GET", "/gateway/bot", { signal });
  }

  createMessage(params: {
    channelId: string;
    content: string;
    components?: DiscordActionRow[];
    signal?: AbortSignal;
  }): Promise<DiscordMessage> {
    return this.#request(
      "POST",
      `/channels/${snowflake(params.channelId, "channel id")}/messages`,
      {
        signal: params.signal,
        body: {
          content: params.content,
          allowed_mentions: NO_MENTIONS,
          ...(params.components ? { components: params.components } : {}),
        },
      },
    );
  }

  editMessage(params: {
    channelId: string;
    messageId: string;
    content: string;
    components?: DiscordActionRow[];
    signal?: AbortSignal;
  }): Promise<DiscordMessage> {
    return this.#request(
      "PATCH",
      `/channels/${snowflake(params.channelId, "channel id")}/messages/${snowflake(
        params.messageId,
        "message id",
      )}`,
      {
        signal: params.signal,
        body: {
          content: params.content,
          allowed_mentions: NO_MENTIONS,
          ...(params.components ? { components: params.components } : {}),
        },
      },
    );
  }

  async triggerTyping(params: { channelId: string; signal?: AbortSignal }): Promise<void> {
    await this.#request("POST", `/channels/${snowflake(params.channelId, "channel id")}/typing`, {
      signal: params.signal,
      expectBody: false,
    });
  }

  /** One file as one message; Discord shows a picture inline by itself. */
  createFileMessage(params: {
    channelId: string;
    filename: string;
    mediaType: string;
    bytes: Uint8Array;
    signal?: AbortSignal;
  }): Promise<DiscordMessage> {
    const form = new FormData();
    form.append(
      "payload_json",
      JSON.stringify({
        allowed_mentions: NO_MENTIONS,
        attachments: [{ id: 0, filename: params.filename }],
      }),
    );
    form.append("files[0]", blobOf(params.bytes, params.mediaType), params.filename);
    return this.#request(
      "POST",
      `/channels/${snowflake(params.channelId, "channel id")}/messages`,
      { signal: params.signal, body: form, timeoutMs: UPLOAD_TIMEOUT_MS },
    );
  }

  /** Answer an interaction (a button press); Discord waits 3 s for it. */
  async createInteractionResponse(params: {
    interactionId: string;
    interactionToken: string;
    body: Record<string, unknown>;
    signal?: AbortSignal;
  }): Promise<void> {
    await this.#request(
      "POST",
      `/interactions/${snowflake(params.interactionId, "interaction id")}/${encodeURIComponent(
        params.interactionToken,
      )}/callback`,
      {
        signal: params.signal,
        body: params.body,
        expectBody: false,
        // An interaction token answers for itself; the bot token is not needed.
        auth: false,
        // A late answer is refused anyway, so a rate limit is not waited out.
        retry: false,
      },
    );
  }

  /** An attachment's bytes, from Discord's CDN (or the development stand-in). */
  async downloadAttachment(url: string, signal?: AbortSignal): Promise<Uint8Array> {
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      throw new DiscordApiError("discord-attachment-url", "attachment");
    }
    const allowed =
      (target.protocol === "https:" && CDN_HOSTS.has(target.hostname)) ||
      (this.development && target.origin === new URL(this.#baseUrl).origin);
    if (!allowed) throw new DiscordApiError("discord-attachment-url", "attachment");
    const asking = {
      failed: failed("attachment"),
      ...(signal ? { signal } : {}),
    };
    const response = await request(
      target,
      { method: "GET" },
      { ...asking, fetch: this.#fetch, timeoutMs: DOWNLOAD_TIMEOUT_MS },
    );
    if (!response.ok) {
      throw new DiscordApiError(`discord-${response.status}`, "attachment", response.status);
    }
    return downloadFile(response, asking);
  }

  async #request<T>(
    method: string,
    path: string,
    options: {
      body?: Record<string, unknown> | FormData;
      signal?: AbortSignal;
      timeoutMs?: number;
      expectBody?: boolean;
      auth?: boolean;
      retry?: boolean;
    },
  ): Promise<T> {
    const route = `${method} ${path.replace(/\/\d{5,30}|\/[A-Za-z0-9_.-]{40,}/g, "/:id")}`;
    const multipart = options.body instanceof FormData;
    const response = await request(
      `${this.#baseUrl}${path}`,
      {
        method,
        headers: {
          ...(options.auth === false ? {} : { authorization: `Bot ${this.#token}` }),
          ...(options.body && !multipart ? { "content-type": "application/json" } : {}),
          // Discord asks every bot for a User-Agent of this shape.
          "user-agent": "DiscordBot (https://github.com/phibrowser/athena-plugins, 1.0)",
        },
        ...(options.body === undefined
          ? {}
          : {
              body: multipart ? (options.body as FormData) : JSON.stringify(options.body),
            }),
      },
      {
        fetch: this.#fetch,
        failed: failed(route),
        timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        ...(options.signal ? { signal: options.signal } : {}),
      },
    );
    let body: unknown = undefined;
    const text = await response.text().catch(() => "");
    if (text) {
      try {
        body = JSON.parse(text);
      } catch (cause) {
        if (response.ok && options.expectBody !== false) {
          throw new DiscordApiError(
            "discord-invalid-response",
            route,
            response.status,
            undefined,
            undefined,
            { cause },
          );
        }
      }
    }
    if (!response.ok) {
      const fields = (body ?? {}) as { code?: unknown; retry_after?: unknown };
      const retryAfter = Number(fields.retry_after);
      const error = new DiscordApiError(
        `discord-${response.status}`,
        route,
        response.status,
        Number.isInteger(fields.code) ? (fields.code as number) : undefined,
        Number.isFinite(retryAfter) && retryAfter >= 0 ? retryAfter : undefined,
      );
      if (
        response.status === 429 &&
        options.retry !== false &&
        (await waitedOut(error.retryAfterSeconds, options.signal))
      )
        return this.#request<T>(method, path, { ...options, retry: false });
      throw error;
    }
    if (options.expectBody === false) return undefined as T;
    if (body === undefined) {
      throw new DiscordApiError("discord-invalid-response", route, response.status);
    }
    return body as T;
  }
}

/**
 * The link that adds the bot to a server the user owns, with no permissions.
 * A DM needs a server the user and the bot share: Discord does not say a
 * user install (`integration_type=1`) opens a plain DM with the bot.
 */
export function discordInviteUrl(applicationId: string): string {
  const url = new URL("https://discord.com/oauth2/authorize");
  url.searchParams.set("client_id", snowflake(applicationId, "application id"));
  url.searchParams.set("scope", "bot");
  url.searchParams.set("permissions", "0");
  return url.href;
}
