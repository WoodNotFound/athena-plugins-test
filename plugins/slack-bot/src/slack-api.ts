/**
 * The Slack Web API, as much of it as a direct-message bot needs.
 *
 * Ported from dsh-im's `src/channels/slack/slack-api.mjs` (MIT,
 * xmanrui/dsh-im at 0694642), without its streaming, reactions and Markdown
 * blocks. This is the only file that knows Slack's wire: methods, field
 * names, error bodies, and which hosts may see the bot token. Nothing here
 * logs a token or a message's text.
 *
 * - Every call is form-encoded, nested values as JSON strings: Slack takes
 *   that for every method, while some (`auth.test`, `files.info`,
 *   `files.getUploadURLExternal`) refuse a JSON body.
 * - The bot token is only ever sent to the API base and to Slack's file host.
 *   With a development base, URLs Slack hands back (the socket, uploads,
 *   downloads) must be on that base's own host instead.
 */

import {
  downloadFile,
  linkedSignal,
  request,
  type FetchLike,
  type NoAnswer,
} from "../../../shared/im/http";

const DEFAULT_BASE_URL = "https://slack.com/api";
const DEFAULT_TIMEOUT_MS = 15_000;
const FILE_TIMEOUT_MS = 120_000;
const FILE_HOST = "files.slack.com";
/** Slack refuses a button `value` longer than this. */
export const SLACK_BUTTON_VALUE_MAX = 2_000;
/** Slack's cap on a `markdown` block's text (12,000 across a message). */
export const SLACK_MARKDOWN_BLOCK_MAX = 11_000;
export const SLACK_BUTTON_LABEL_MAX = 75;

/** The errors that mean a token no longer works; the bot stops on them. */
const AUTH_ERRORS = new Set([
  "invalid_auth",
  "not_authed",
  "token_revoked",
  "token_expired",
  "account_inactive",
]);

export interface SlackAuth {
  user_id: string;
  user?: string;
  team_id?: string;
  team?: string;
  bot_id?: string;
  url?: string;
}

export interface SlackFile {
  id?: string;
  name?: string;
  title?: string;
  mimetype?: string;
  filetype?: string;
  size?: number;
  url_private?: string;
  url_private_download?: string;
  /** `slack_audio` / `slack_video` for a clip recorded in the app. */
  subtype?: string;
  /** Present on recorded audio clips only. */
  audio_wave_samples?: unknown;
  /** `check_file_info`: the event left the URLs out; `files.info` has them. */
  file_access?: string;
}

export interface SlackMessageEvent {
  type: string;
  subtype?: string;
  channel?: string;
  channel_type?: string;
  user?: string;
  bot_id?: string;
  app_id?: string;
  text?: string;
  ts?: string;
  thread_ts?: string;
  files?: SlackFile[];
  user_profile?: { name?: string; display_name?: string; real_name?: string };
}

/** One message of a thread, as `conversations.replies` lists it. */
export interface SlackThreadMessage {
  ts?: string;
  subtype?: string;
  user?: string;
  bot_id?: string;
  text?: string;
  /** What a message drawn with blocks shows, when its `text` is empty. */
  blocks?: unknown[];
  files?: SlackFile[];
}

export interface SlackEventPayload {
  type?: string;
  event_id?: string;
  api_app_id?: string;
  team_id?: string;
  event?: SlackMessageEvent;
}

export interface SlackBlockAction {
  action_id?: string;
  block_id?: string;
  type?: string;
  value?: string;
}

export interface SlackInteractivePayload {
  type?: string;
  api_app_id?: string;
  user?: { id?: string; username?: string; name?: string };
  channel?: { id?: string };
  container?: { type?: string; message_ts?: string; channel_id?: string };
  message?: { ts?: string; user?: string; bot_id?: string };
  actions?: SlackBlockAction[];
}

/** A Socket Mode frame (`hello`, `disconnect`, or an envelope to ack). */
export interface SlackEnvelope {
  type?: string;
  envelope_id?: string;
  reason?: string;
  retry_attempt?: number;
  connection_info?: { app_id?: string };
  payload?: unknown;
}

export type SlackBlock = Record<string, unknown>;

/**
 * A Slack call that failed. `code` is program-built (`slack-<error>`,
 * `slack-auth`, `slack-http-<n>`, `slack-transport`, `slack-timeout`,
 * `slack-invalid-response`, `slack-unsafe-url`, `slack-file-access`).
 * `providerError` is Slack's own error identifier, never free text.
 */
export class SlackApiError extends Error {
  constructor(
    readonly code: string,
    readonly method: string,
    readonly providerError?: string,
    readonly status?: number,
    readonly retryAfterSeconds?: number,
    options?: { cause?: unknown },
  ) {
    super(`Slack ${method} failed (${code})`, options);
    this.name = "SlackApiError";
  }

  /** The token was refused for good: the bot cannot run on it. */
  get auth(): boolean {
    return this.code === "slack-auth";
  }

  /** Slack answered (as opposed to a network failure or a 5xx). */
  get answered(): boolean {
    return this.providerError !== undefined && (this.status ?? 200) < 500;
  }
}

export interface SlackApiOptions {
  botToken?: string;
  appToken?: string;
  /** Replaces `https://slack.com/api` (development only). */
  baseUrl?: string;
  fetch?: FetchLike;
}

export function looksLikeSlackBotToken(value: string): boolean {
  return /^xoxb-[A-Za-z0-9-]{16,}$/.test(value.trim());
}

export function looksLikeSlackAppToken(value: string): boolean {
  return /^xapp-[A-Za-z0-9-]{16,}$/.test(value.trim());
}

/** Slack's own error identifiers are short snake_case words; nothing else is kept. */
function errorName(value: unknown): string {
  return typeof value === "string" && /^[a-z0-9_]{1,64}$/.test(value) ? value : "unknown_error";
}

const failed = (method: string) => (reason: NoAnswer, cause: unknown) =>
  new SlackApiError(`slack-${reason}`, method, undefined, undefined, undefined, { cause });

/** Seconds a 429 says to wait (1 when it does not say), else undefined. */
function retryAfterOf(response: Response): number | undefined {
  if (response.status !== 429) return undefined;
  const header = response.headers.get("retry-after");
  const seconds = header === null ? 1 : Number(header);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
}

function formOf(params: Record<string, unknown>): string {
  const form = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    form.set(key, typeof value === "object" ? JSON.stringify(value) : String(value));
  }
  return form.toString();
}

/**
 * A message's text fields: Markdown as `markdown_text`, or plain text as
 * `text` with `mrkdwn: false`, so no bold or italics are read into it.
 */
function messageText(params: { text?: string; markdownText?: string }): Record<string, unknown> {
  if (params.markdownText !== undefined) {
    return { markdown_text: params.markdownText };
  }
  return { text: params.text ?? "", mrkdwn: false };
}

export class SlackApi {
  readonly #botToken: string | undefined;
  readonly #appToken: string | undefined;
  readonly #base: URL;
  /** A development base: Slack's URLs then come from its host. */
  readonly #development: boolean;
  readonly #fetch: FetchLike;

  constructor(options: SlackApiOptions) {
    this.#botToken = options.botToken?.trim() || undefined;
    this.#appToken = options.appToken?.trim() || undefined;
    if (!this.#botToken && !this.#appToken) {
      throw new TypeError("A Slack token is required");
    }
    const base = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.#base = new URL(`${base}/`);
    this.#development = options.baseUrl !== undefined;
    this.#fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  }

  /** Who the bot token belongs to. */
  authTest(signal?: AbortSignal): Promise<SlackAuth> {
    return this.call<SlackAuth>("auth.test", {}, { token: "bot", signal });
  }

  /** A fresh Socket Mode URL, for the app-level token. */
  async openConnection(signal?: AbortSignal): Promise<string> {
    const result = await this.call<{ url?: unknown }>(
      "apps.connections.open",
      {},
      { token: "app", signal },
    );
    return this.socketUrl(result.url);
  }

  userInfo(
    userId: string,
    signal?: AbortSignal,
  ): Promise<{
    user?: {
      name?: string;
      real_name?: string;
      profile?: { display_name?: string; real_name?: string };
    };
  }> {
    return this.call("users.info", { user: userId }, { token: "bot", signal });
  }

  /** The bot's app (`bots.info`, under `users:read`). */
  botInfo(botId: string, signal?: AbortSignal): Promise<{ bot?: { app_id?: string } }> {
    return this.call("bots.info", { bot: botId }, { token: "bot", signal });
  }

  /** The workspace member with this email (`users:read.email`). */
  userByEmail(email: string, signal?: AbortSignal): Promise<{ user?: { id?: string } }> {
    return this.call("users.lookupByEmail", { email }, { token: "bot", signal });
  }

  /** The bot's direct message with a member, opened if it was not. */
  openDirectMessage(userId: string, signal?: AbortSignal): Promise<{ channel?: { id?: string } }> {
    return this.call("conversations.open", { users: userId }, { token: "bot", signal });
  }

  /**
   * Post a message: `markdownText`, which Slack renders as Markdown as it
   * does a stream's, or plain `text` (with `blocks`, the notification
   * text). Never both.
   */
  postMessage(params: {
    channel: string;
    text?: string;
    markdownText?: string;
    blocks?: SlackBlock[];
    /** Answer in this thread (an agent session). */
    threadTs?: string;
    signal?: AbortSignal;
  }): Promise<{ ts?: string; channel?: string }> {
    return this.call(
      "chat.postMessage",
      {
        channel: params.channel,
        ...messageText(params),
        ...(params.threadTs ? { thread_ts: params.threadTs } : {}),
        // No mention or link expansion, no previews.
        link_names: false,
        unfurl_links: false,
        unfurl_media: false,
        ...(params.blocks ? { blocks: params.blocks } : {}),
      },
      { token: "bot", signal: params.signal },
    );
  }

  /** Replace a message's text, as `postMessage` takes it. */
  updateMessage(params: {
    channel: string;
    ts: string;
    text?: string;
    markdownText?: string;
    blocks?: SlackBlock[];
    signal?: AbortSignal;
  }): Promise<unknown> {
    return this.call(
      "chat.update",
      {
        channel: params.channel,
        ts: params.ts,
        ...(params.markdownText !== undefined
          ? { markdown_text: params.markdownText }
          : { text: params.text ?? "" }),
        link_names: false,
        ...(params.blocks ? { blocks: params.blocks } : {}),
      },
      { token: "bot", signal: params.signal },
    );
  }

  /**
   * An agent session's status (`agents.sessions.setStatus`): `processing`
   * shows Slack's "Working…" and, with `agent_session_stopped` subscribed, its
   * stop button; `active` ends it. A thread-based session in a DM is named by
   * its thread.
   */
  setSessionStatus(params: {
    channel: string;
    threadTs: string;
    status: "active" | "processing" | "suspended" | "closed";
    signal?: AbortSignal;
  }): Promise<unknown> {
    return this.call(
      "agents.sessions.setStatus",
      {
        channel_id: params.channel,
        thread_ts: params.threadTs,
        status: params.status,
      },
      { token: "bot", signal: params.signal },
    );
  }

  /** Start a native streamed reply in a thread (`chat.startStream`); its `ts` names it. */
  startStream(params: {
    channel: string;
    threadTs: string;
    markdownText: string;
    signal?: AbortSignal;
  }): Promise<{ ts?: string }> {
    return this.call(
      "chat.startStream",
      {
        channel: params.channel,
        thread_ts: params.threadTs,
        markdown_text: params.markdownText,
      },
      { token: "bot", signal: params.signal },
    );
  }

  appendStream(params: {
    channel: string;
    ts: string;
    markdownText: string;
    signal?: AbortSignal;
  }): Promise<unknown> {
    return this.call(
      "chat.appendStream",
      {
        channel: params.channel,
        ts: params.ts,
        markdown_text: params.markdownText,
      },
      { token: "bot", signal: params.signal },
    );
  }

  /** Finalize a stream; `sessionStatus` is where the session is left (Slack's default: `active`). */
  stopStream(params: {
    channel: string;
    ts: string;
    markdownText?: string;
    sessionStatus?: "active" | "processing";
    signal?: AbortSignal;
  }): Promise<unknown> {
    return this.call(
      "chat.stopStream",
      {
        channel: params.channel,
        ts: params.ts,
        ...(params.markdownText ? { markdown_text: params.markdownText } : {}),
        ...(params.sessionStatus ? { session_status: params.sessionStatus } : {}),
      },
      { token: "bot", signal: params.signal },
    );
  }

  /** A line only `user` sees, in `channel`. */
  postEphemeral(params: {
    channel: string;
    user: string;
    text: string;
    signal?: AbortSignal;
  }): Promise<unknown> {
    return this.call(
      "chat.postEphemeral",
      {
        channel: params.channel,
        user: params.user,
        text: params.text,
        link_names: false,
      },
      { token: "bot", signal: params.signal },
    );
  }

  /**
   * One page of a thread's messages, oldest first, its first message on the
   * first page; needs the history scope of the conversation's kind
   * (`im:history` in a DM). `nextCursor` reads the next page.
   */
  async replies(params: {
    channel: string;
    ts: string;
    cursor?: string;
    limit?: number;
    signal?: AbortSignal;
  }): Promise<{ messages: SlackThreadMessage[]; nextCursor?: string }> {
    const result = await this.call<{
      messages?: unknown;
      response_metadata?: { next_cursor?: unknown };
    }>(
      "conversations.replies",
      {
        channel: params.channel,
        ts: params.ts,
        limit: params.limit ?? 200,
        ...(params.cursor ? { cursor: params.cursor } : {}),
      },
      { token: "bot", signal: params.signal },
    );
    const messages = Array.isArray(result.messages)
      ? result.messages.filter(
          (message): message is SlackThreadMessage => !!message && typeof message === "object",
        )
      : [];
    const next = result.response_metadata?.next_cursor;
    return typeof next === "string" && next ? { messages, nextCursor: next } : { messages };
  }

  async fileInfo(fileId: string, signal?: AbortSignal): Promise<SlackFile> {
    const result = await this.call<{ file?: SlackFile }>(
      "files.info",
      { file: fileId },
      { token: "bot", signal },
    );
    if (!result.file || typeof result.file !== "object") {
      throw new SlackApiError("slack-invalid-response", "files.info");
    }
    return result.file;
  }

  /** A private file's bytes; needs the `files:read` scope. */
  async downloadFile(url: string, signal?: AbortSignal): Promise<Uint8Array> {
    const target = this.#fileUrl(url, "/files-pri/");
    if (!this.#botToken) throw new TypeError("A Slack bot token is required");
    const asking = { failed: failed("file"), ...(signal ? { signal } : {}) };
    const response = await request(
      target,
      {
        method: "GET",
        headers: { authorization: `Bearer ${this.#botToken}` },
        // Without `files:read` Slack redirects to the workspace's sign-in
        // page; following it would hand back HTML as the file.
        redirect: "manual",
      },
      { ...asking, fetch: this.#fetch, timeoutMs: FILE_TIMEOUT_MS },
    );
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => undefined);
      throw new SlackApiError("slack-file-access", "file", undefined, response.status);
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new SlackApiError(`slack-http-${response.status}`, "file", undefined, response.status);
    }
    return downloadFile(response, asking);
  }

  /**
   * A file into `channel`, by Slack's current upload flow: ask for an upload
   * URL, post the bytes there, then share the file. Slack shows an image as
   * a picture by itself.
   */
  async uploadFile(params: {
    channel: string;
    threadTs?: string;
    filename: string;
    mediaType: string;
    bytes: Uint8Array;
    /** Asked before the uploaded file is shared in the channel; false: it is not. */
    proceed?: () => boolean;
    signal?: AbortSignal;
  }): Promise<string | undefined> {
    const signal = linkedSignal(params.signal, FILE_TIMEOUT_MS);
    const ticket = await this.call<{ upload_url?: unknown; file_id?: unknown }>(
      "files.getUploadURLExternal",
      { filename: params.filename, length: params.bytes.byteLength },
      { token: "bot", signal },
    );
    if (typeof ticket.file_id !== "string" || !ticket.file_id) {
      throw new SlackApiError("slack-invalid-response", "files.getUploadURLExternal");
    }
    const uploadUrl = this.#fileUrl(ticket.upload_url, "/upload/");
    const body = new Uint8Array(params.bytes.byteLength);
    body.set(params.bytes);
    const uploaded = await request(
      uploadUrl,
      {
        method: "POST",
        headers: {
          "content-type": params.mediaType || "application/octet-stream",
        },
        body,
      },
      {
        fetch: this.#fetch,
        failed: failed("upload"),
        timeoutMs: FILE_TIMEOUT_MS,
        ...(params.signal ? { signal: params.signal } : {}),
      },
    );
    await uploaded.body?.cancel().catch(() => undefined);
    if (uploaded.status !== 200) {
      throw new SlackApiError(
        `slack-http-${uploaded.status}`,
        "upload",
        undefined,
        uploaded.status,
        retryAfterOf(uploaded),
      );
    }
    // Uploaded, not yet shared: the chat may have stopped being the bot's.
    if (params.proceed && !params.proceed()) return;
    await this.call(
      "files.completeUploadExternal",
      {
        files: [{ id: ticket.file_id, title: params.filename }],
        channel_id: params.channel,
        ...(params.threadTs ? { thread_ts: params.threadTs } : {}),
      },
      { token: "bot", signal, timeoutMs: FILE_TIMEOUT_MS },
    );
    return ticket.file_id;
  }

  /** The Socket Mode URL Slack gave, when it is Slack's (or the development host's). */
  socketUrl(value: unknown): string {
    const url = this.#parse(value, "apps.connections.open");
    const ok = this.#development
      ? (url.protocol === "ws:" || url.protocol === "wss:") && url.hostname === this.#base.hostname
      : url.protocol === "wss:" &&
        (url.hostname === "slack.com" || url.hostname.endsWith(".slack.com"));
    if (!ok || url.username || url.password) {
      throw new SlackApiError("slack-unsafe-url", "apps.connections.open");
    }
    return url.href;
  }

  /**
   * A file or upload URL the bot token may go to: Slack's file host under
   * `prefix`, or the development host. Slack's older `slack.com/files-pri/`
   * links are the same files on the file host.
   */
  #fileUrl(value: unknown, prefix: "/files-pri/" | "/upload/"): URL {
    const url = this.#parse(value, prefix === "/upload/" ? "upload" : "file");
    if (url.username || url.password) {
      throw new SlackApiError("slack-unsafe-url", "file");
    }
    if (this.#development) {
      if (url.origin !== this.#base.origin) {
        throw new SlackApiError("slack-unsafe-url", "file");
      }
      return url;
    }
    if (
      prefix === "/files-pri/" &&
      url.hostname === "slack.com" &&
      url.pathname.startsWith(prefix)
    ) {
      url.hostname = FILE_HOST;
    }
    if (
      url.protocol !== "https:" ||
      url.hostname !== FILE_HOST ||
      (url.port !== "" && url.port !== "443") ||
      !url.pathname.startsWith(prefix)
    ) {
      throw new SlackApiError("slack-unsafe-url", "file");
    }
    url.hash = "";
    return url;
  }

  #parse(value: unknown, method: string): URL {
    try {
      if (typeof value !== "string" || !value) throw new TypeError("no URL");
      return new URL(value);
    } catch (cause) {
      throw new SlackApiError("slack-invalid-response", method, undefined, undefined, undefined, {
        cause,
      });
    }
  }

  private async call<T>(
    method: string,
    params: Record<string, unknown>,
    options: { token: "bot" | "app"; signal?: AbortSignal; timeoutMs?: number },
  ): Promise<T> {
    const token = options.token === "app" ? this.#appToken : this.#botToken;
    if (!token) throw new TypeError(`A Slack ${options.token} token is required`);
    const response = await request(
      new URL(method, this.#base),
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/x-www-form-urlencoded;charset=utf-8",
        },
        body: formOf(params),
      },
      {
        fetch: this.#fetch,
        failed: failed(method),
        timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        ...(options.signal ? { signal: options.signal } : {}),
      },
    );
    const retryAfter = retryAfterOf(response);
    let body: { ok?: unknown; error?: unknown };
    try {
      body = (await response.json()) as typeof body;
    } catch (cause) {
      throw new SlackApiError(
        response.ok ? "slack-invalid-response" : `slack-http-${response.status}`,
        method,
        undefined,
        response.status,
        retryAfter,
        { cause },
      );
    }
    if (response.ok && body?.ok === true) return body as T;
    const providerError = errorName(body?.error);
    throw new SlackApiError(
      AUTH_ERRORS.has(providerError) ? "slack-auth" : `slack-${providerError}`,
      method,
      providerError,
      response.status,
      retryAfter,
    );
  }
}
