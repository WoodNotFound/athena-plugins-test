/**
 * Feishu's (and Lark's) OpenAPI, as much of it as a one-to-one bot needs:
 * the tenant token, the bot's own identity, the long connection's endpoint,
 * sending and patching messages, uploading and downloading files.
 *
 * Endpoints and field names follow dsh-im's `src/channels/feishu/` (MIT,
 * xmanrui/dsh-im at 0694642) and the official `@larksuiteoapi/node-sdk`
 * 1.73.0, which this package does not depend on. This is the only file that
 * knows Feishu's HTTP wire. Nothing here logs the app secret, a token or a
 * message's text.
 */

import { blobOf } from "@phi-ai/athena-plugin-sdk/im-helpers";
import {
  downloadFile,
  request,
  waitedOut,
  type FetchLike,
  type NoAnswer,
} from "../../../shared/im/http";

export type FeishuDomain = "feishu" | "lark";

const DOMAIN_BASE: Record<FeishuDomain, string> = {
  feishu: "https://open.feishu.cn",
  lark: "https://open.larksuite.com",
};

const DEFAULT_TIMEOUT_MS = 15_000;
const TRANSFER_TIMEOUT_MS = 120_000;
/** A tenant token is replaced this long before Feishu says it expires. */
const TOKEN_MARGIN_MS = 5 * 60_000;

/** The tenant token was not accepted: fetch a new one and try once more. */
const TOKEN_INVALID_CODES = new Set([99991661, 99991663]);
/** Feishu's own rate-limit code (HTTP 429 means the same). */
const RATE_LIMIT_CODE = 99991400;

/** Feishu refuses a message image over 10 MB and a file over 30 MB. */
export const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const FILE_MAX_BYTES = 30 * 1024 * 1024;

/** The setting's value as a domain; anything but `lark` is Feishu's. */
export function feishuDomain(value: string | undefined): FeishuDomain {
  return value?.trim().toLowerCase() === "lark" ? "lark" : "feishu";
}

/** Where a bot's API is: the development base when one is given, else its domain's. */
export function feishuBaseUrl(domain: FeishuDomain, apiBase?: string): string {
  return (apiBase ?? DOMAIN_BASE[domain]).replace(/\/+$/, "");
}

/** An app id's shape (`cli_` and a hex id) and a secret's, roughly. */
export function looksLikeFeishuApp(appId: string, appSecret: string): boolean {
  return /^cli_[A-Za-z0-9]{6,64}$/.test(appId) && /^[A-Za-z0-9_-]{16,128}$/.test(appSecret);
}

/**
 * A Feishu call that failed. `code` is program-built (`feishu-<n>`,
 * `feishu-http-<status>`, `feishu-transport`, `feishu-timeout`,
 * `feishu-invalid-response`); Feishu's `msg` is kept off it so it never
 * reaches storage.
 */
export class FeishuApiError extends Error {
  constructor(
    readonly code: string,
    readonly operation: string,
    readonly providerCode?: number,
    readonly httpStatus?: number,
    options?: { cause?: unknown },
  ) {
    super(`Feishu ${operation} failed (${code})`, options);
    this.name = "FeishuApiError";
  }
}

export interface FeishuApiOptions {
  appId: string;
  appSecret: string;
  baseUrl: string;
  fetch?: FetchLike;
}

export interface FeishuBotInfo {
  open_id?: string;
  app_name?: string;
  activate_status?: number;
}

/** What `/callback/ws/endpoint` hands out: where to connect and how often to ping. */
export interface FeishuWsEndpoint {
  url: string;
  pingIntervalMs?: number;
}

/** `ClientConfig.PingInterval` and the pong's payload say seconds. */
export function pingIntervalOf(config: unknown): number | undefined {
  const seconds = Number((config as { PingInterval?: unknown } | null)?.PingInterval);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined;
}

/** `pdf`, `doc`, `xls`, `ppt` or `stream`, the upload's `file_type`, by the file. */
export function uploadFileType(filename: string, mediaType: string): string {
  const extension = /\.([A-Za-z0-9]+)$/.exec(filename)?.[1]?.toLowerCase() ?? "";
  const type = mediaType.toLowerCase();
  if (extension === "pdf" || type === "application/pdf") return "pdf";
  if (
    extension === "doc" ||
    extension === "docx" ||
    type.includes("wordprocessingml") ||
    type === "application/msword"
  ) {
    return "doc";
  }
  if (
    extension === "xls" ||
    extension === "xlsx" ||
    type.includes("spreadsheetml") ||
    type === "application/vnd.ms-excel"
  ) {
    return "xls";
  }
  if (
    extension === "ppt" ||
    extension === "pptx" ||
    type.includes("presentationml") ||
    type === "application/vnd.ms-powerpoint"
  ) {
    return "ppt";
  }
  // `opus` and `mp4` uploads are for audio and video messages, which need a
  // duration and a cover; as `stream` they arrive as ordinary files.
  return "stream";
}

interface FeishuBody {
  code?: unknown;
  data?: unknown;
  tenant_access_token?: unknown;
  expire?: unknown;
  bot?: unknown;
}

function providerCodeOf(body: FeishuBody | undefined): number | undefined {
  const code = Number(body?.code);
  return Number.isInteger(code) ? code : undefined;
}

const failed = (operation: string) => (reason: NoAnswer, cause: unknown) =>
  new FeishuApiError(`feishu-${reason}`, operation, undefined, undefined, {
    cause,
  });

interface Call {
  method: "GET" | "POST" | "PATCH";
  path: string;
  query?: Record<string, string>;
  json?: unknown;
  /** Built anew for each try. */
  form?: () => FormData;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export class FeishuApi {
  readonly appId: string;
  readonly #appSecret: string;
  readonly baseUrl: string;
  readonly #fetch: FetchLike;
  #token: { value: string; renewAt: number } | undefined;
  #pendingToken: Promise<string> | undefined;

  constructor(options: FeishuApiOptions) {
    this.appId = options.appId.trim();
    this.#appSecret = options.appSecret.trim();
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.#fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  }

  /**
   * The tenant token, reused until five minutes before it expires. A
   * refusal of the app's credentials is `feishu-auth` with Feishu's code.
   */
  tenantToken(signal?: AbortSignal): Promise<string> {
    const cached = this.#token;
    if (cached && Date.now() < cached.renewAt) return Promise.resolve(cached.value);
    // Concurrent callers share one request.
    this.#pendingToken ??= this.#fetchToken(signal).finally(() => {
      this.#pendingToken = undefined;
    });
    return this.#pendingToken;
  }

  /** Forget the cached token (Feishu said it is no longer valid). */
  dropToken(value?: string): void {
    if (!value || this.#token?.value === value) this.#token = undefined;
  }

  async #fetchToken(signal?: AbortSignal): Promise<string> {
    const operation = "tenant_access_token";
    const { response, body } = await this.#post(
      "/open-apis/auth/v3/tenant_access_token/internal",
      { app_id: this.appId, app_secret: this.#appSecret },
      operation,
      signal,
    );
    const code = providerCodeOf(body);
    const token = body?.tenant_access_token;
    if (code !== 0 || typeof token !== "string" || !token) {
      throw new FeishuApiError(
        response.status >= 500 ? `feishu-http-${response.status}` : "feishu-auth",
        operation,
        code,
        response.status,
      );
    }
    const expire = Number(body?.expire);
    const lifetimeMs = Number.isFinite(expire) && expire > 0 ? expire * 1000 : 2 * 3600_000;
    this.#token = {
      value: token,
      renewAt: Date.now() + lifetimeMs - TOKEN_MARGIN_MS,
    };
    return token;
  }

  /** The bot's `open_id` and its app's name; needs the bot capability on. */
  async botInfo(signal?: AbortSignal): Promise<FeishuBotInfo> {
    const body = await this.#call("bot_info", {
      method: "GET",
      path: "/open-apis/bot/v3/info",
      ...(signal ? { signal } : {}),
    });
    return (body.bot ?? {}) as FeishuBotInfo;
  }

  /**
   * Where the long connection is. Asked with the app's credentials, not a
   * token, as the SDK's `WSClient` does.
   */
  async wsEndpoint(signal?: AbortSignal): Promise<FeishuWsEndpoint> {
    const operation = "ws_endpoint";
    const { response, body } = await this.#post(
      "/callback/ws/endpoint",
      { AppID: this.appId, AppSecret: this.#appSecret },
      operation,
      signal,
      { locale: "zh" },
    );
    const code = providerCodeOf(body);
    const data = body?.data as { URL?: unknown; ClientConfig?: unknown } | undefined;
    if (!response.ok || code !== 0 || typeof data?.URL !== "string" || !data.URL) {
      throw new FeishuApiError(
        code !== undefined && code !== 0 ? `feishu-${code}` : `feishu-http-${response.status}`,
        operation,
        code,
        response.status,
      );
    }
    const pingIntervalMs = pingIntervalOf(data.ClientConfig);
    return { url: data.URL, ...(pingIntervalMs ? { pingIntervalMs } : {}) };
  }

  /** A new message in a chat; resolves to its `message_id`. */
  async sendMessage(params: {
    chatId: string;
    msgType: "interactive" | "image" | "file" | "text";
    content: string;
    signal?: AbortSignal;
  }): Promise<string> {
    const data = await this.#data("send_message", {
      method: "POST",
      path: "/open-apis/im/v1/messages",
      query: { receive_id_type: "chat_id" },
      json: {
        receive_id: params.chatId,
        msg_type: params.msgType,
        content: params.content,
      },
      ...(params.signal ? { signal: params.signal } : {}),
    });
    const id = (data as { message_id?: unknown } | undefined)?.message_id;
    if (typeof id !== "string" || !id) {
      throw new FeishuApiError("feishu-invalid-response", "send_message");
    }
    return id;
  }

  /** Replace a card the bot sent (`update_multi` cards only). */
  async patchCard(params: {
    messageId: string;
    content: string;
    signal?: AbortSignal;
  }): Promise<void> {
    await this.#data("patch_message", {
      method: "PATCH",
      path: `/open-apis/im/v1/messages/${encodeURIComponent(params.messageId)}`,
      json: { content: params.content },
      ...(params.signal ? { signal: params.signal } : {}),
    });
  }

  /** A picture for a message; resolves to its `image_key`. */
  async uploadImage(params: {
    bytes: Uint8Array;
    mediaType: string;
    filename: string;
    signal?: AbortSignal;
  }): Promise<string> {
    const data = await this.#data("upload_image", {
      method: "POST",
      path: "/open-apis/im/v1/images",
      form: () => {
        const form = new FormData();
        form.append("image_type", "message");
        form.append("image", blobOf(params.bytes, params.mediaType), params.filename);
        return form;
      },
      timeoutMs: TRANSFER_TIMEOUT_MS,
      ...(params.signal ? { signal: params.signal } : {}),
    });
    const key = (data as { image_key?: unknown } | undefined)?.image_key;
    if (typeof key !== "string" || !key) {
      throw new FeishuApiError("feishu-invalid-response", "upload_image");
    }
    return key;
  }

  /** A file for a message; resolves to its `file_key`. */
  async uploadFile(params: {
    bytes: Uint8Array;
    mediaType: string;
    filename: string;
    signal?: AbortSignal;
  }): Promise<string> {
    const data = await this.#data("upload_file", {
      method: "POST",
      path: "/open-apis/im/v1/files",
      form: () => {
        const form = new FormData();
        form.append("file_type", uploadFileType(params.filename, params.mediaType));
        form.append("file_name", params.filename);
        form.append("file", blobOf(params.bytes, params.mediaType), params.filename);
        return form;
      },
      timeoutMs: TRANSFER_TIMEOUT_MS,
      ...(params.signal ? { signal: params.signal } : {}),
    });
    const key = (data as { file_key?: unknown } | undefined)?.file_key;
    if (typeof key !== "string" || !key) {
      throw new FeishuApiError("feishu-invalid-response", "upload_file");
    }
    return key;
  }

  /**
   * A picture or file someone sent, by the message that carries it. Feishu
   * serves only `image` and `file` here; audio and video are `file`.
   */
  async downloadResource(params: {
    messageId: string;
    key: string;
    type: "image" | "file";
    signal?: AbortSignal;
  }): Promise<Uint8Array> {
    const response = await this.#send(
      "download_resource",
      {
        method: "GET",
        path: `/open-apis/im/v1/messages/${encodeURIComponent(params.messageId)}/resources/${encodeURIComponent(params.key)}`,
        query: { type: params.type },
        timeoutMs: TRANSFER_TIMEOUT_MS,
        ...(params.signal ? { signal: params.signal } : {}),
      },
      true,
    );
    return downloadFile(response, {
      failed: failed("download_resource"),
      ...(params.signal ? { signal: params.signal } : {}),
    });
  }

  async #post(
    path: string,
    json: unknown,
    operation: string,
    signal?: AbortSignal,
    headers: Record<string, string> = {},
  ): Promise<{ response: Response; body: FeishuBody | undefined }> {
    const response = await request(
      `${this.baseUrl}${path}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json; charset=utf-8",
          ...headers,
        },
        body: JSON.stringify(json),
      },
      {
        fetch: this.#fetch,
        failed: failed(operation),
        timeoutMs: DEFAULT_TIMEOUT_MS,
        ...(signal ? { signal } : {}),
      },
    );
    const body = (await response.json().catch(() => undefined)) as FeishuBody | undefined;
    if (!body && response.ok) {
      throw new FeishuApiError("feishu-invalid-response", operation, undefined, response.status);
    }
    return { response, body };
  }

  async #call(operation: string, call: Call): Promise<FeishuBody> {
    const response = await this.#send(operation, call, false);
    return (await response.json()) as FeishuBody;
  }

  async #data(operation: string, call: Call): Promise<unknown> {
    return (await this.#call(operation, call)).data;
  }

  /**
   * One authorized call, tried again once with a new token when Feishu
   * refuses the token, and once after a wait when it is rate-limited.
   * Resolves to a successful response whose body is still unread.
   */
  async #send(operation: string, call: Call, binary: boolean): Promise<Response> {
    let renewed = false;
    let waited = false;
    for (;;) {
      const token = await this.tenantToken(call.signal);
      const url = new URL(`${this.baseUrl}${call.path}`);
      for (const [key, value] of Object.entries(call.query ?? {})) {
        url.searchParams.set(key, value);
      }
      const response = await request(
        url,
        {
          method: call.method,
          headers: {
            authorization: `Bearer ${token}`,
            ...(call.json !== undefined
              ? { "content-type": "application/json; charset=utf-8" }
              : {}),
          },
          ...(call.json !== undefined ? { body: JSON.stringify(call.json) } : {}),
          ...(call.form ? { body: call.form() } : {}),
        },
        {
          fetch: this.#fetch,
          failed: failed(operation),
          timeoutMs: call.timeoutMs ?? DEFAULT_TIMEOUT_MS,
          ...(call.signal ? { signal: call.signal } : {}),
        },
      );
      const json = (response.headers.get("content-type") ?? "").includes("json");
      if (binary && response.ok && !json) return response;
      // Read a copy: on success the caller reads the body itself.
      const body = (await response
        .clone()
        .json()
        .catch(() => undefined)) as FeishuBody | undefined;
      const code = providerCodeOf(body);
      if (response.ok && code === 0) return response;
      if (code !== undefined && TOKEN_INVALID_CODES.has(code) && !renewed) {
        renewed = true;
        this.dropToken(token);
        continue;
      }
      if ((response.status === 429 || code === RATE_LIMIT_CODE) && !waited) {
        waited = true;
        const reset = Number(response.headers.get("x-ogw-ratelimit-reset"));
        const seconds = Number.isFinite(reset) && reset > 0 ? reset : 1;
        if (await waitedOut(seconds, call.signal)) continue;
      }
      if (!body) {
        throw new FeishuApiError(
          response.ok ? "feishu-invalid-response" : `feishu-http-${response.status}`,
          operation,
          undefined,
          response.status,
        );
      }
      throw new FeishuApiError(
        code !== undefined ? `feishu-${code}` : `feishu-http-${response.status}`,
        operation,
        code,
        response.status,
      );
    }
  }
}
