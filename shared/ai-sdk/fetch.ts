import { DownloadError, readResponseWithSizeLimit } from "@ai-sdk/provider-utils";
import {
  PLACEHOLDER_KEY,
  type AthenaPluginApi,
  type PluginAccount,
} from "@phi-ai/athena-plugin-sdk/athena-plugin";

import { refusalInPlaceOfStream } from "./errors";

/**
 * What the SDK is given as its key. The host writes the real one, and no
 * request leaves with this in a header. Never give an SDK nothing: without a
 * key it looks for one in the environment.
 */
export { PLACEHOLDER_KEY };

export interface VendorSecret {
  /** The secret field in the manifest. */
  key: string;
  /** The header it goes in. */
  name: string;
  prefix?: string;
  optional?: boolean;
}

/** What a vendor plugin builds its SDK with. It is good for one call. */
export interface SdkContext {
  settings: Record<string, unknown>;
  /** Without a trailing slash. */
  baseUrl: string;
  /**
   * For the SDK. Adds the key only to `baseUrl`'s origin. `aside` is for what a
   * plugin asks for itself while it answers: nobody expects a stream of it.
   */
  fetch(secret: VendorSecret, options?: { aside?: boolean }): typeof fetch;
  /** A file the vendor points to. Never sends the key. */
  download(url: string): Promise<{ bytes: Uint8Array; contentType: string }>;
}

/** Where the key goes: a fixed address, or a url field and what follows it. */
export type VendorAddress =
  | ((settings: Record<string, unknown>) => string)
  | { field: string; path?: string };

export interface VendorLink {
  context: SdkContext;
  /** The same, for a model that streams: see `refusalInPlaceOfStream`. */
  streaming: SdkContext;
  /**
   * What a request ended with when there was no answer, by the error itself and
   * by its cause: the SDKs wrap the one or the other in an error of their own.
   */
  failures: WeakMap<object, unknown>;
}

const MAX_DOWNLOAD = 20 * 1024 * 1024;

/**
 * Headers that can carry a key or a login. An SDK may add one of its own, from
 * the environment for example, and a request must have the host's alone.
 */
const CREDENTIALS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "api-key",
  "x-api-key",
  "x-goog-api-key",
  "x-amz-security-token",
  "x-vercel-oidc-token",
]);

/** The way from one account to the vendor. All its requests end with `signal`. */
export function linkTo(options: {
  account: PluginAccount;
  settings: Record<string, unknown>;
  address: VendorAddress;
  /** `api.fetch`, or what stands in for it while settings are checked. */
  send: AthenaPluginApi["fetch"];
  signal?: AbortSignal;
  /** The connection that `settings` and the keys belong to, if it is one. */
  instanceId?: string;
}): VendorLink {
  const { account, settings, address, send, signal, instanceId } = options;
  const baseUrl = baseUrlOf(address, settings);
  const { origin } = new URL(baseUrl);
  const failures: VendorLink["failures"] = new WeakMap();

  /** The vendor's own address, the way the host lets it be reached. */
  const targetOf = (url: URL) =>
    typeof address === "function"
      ? url.href
      : {
          account,
          instanceId,
          field: address.field,
          path: url.pathname + url.search,
        };

  const downloadFrom = async (url: URL, own?: AbortSignal | null) => {
    const isVendor = url.origin === origin;
    if (!isVendor && url.protocol !== "https:") throw new Error("download_address_forbidden");
    const response = await send(isVendor ? targetOf(url) : url.href, {
      signal: both(signal, own),
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      throw new Error(`download_http_${response.status}`);
    }
    try {
      const bytes = await readResponseWithSizeLimit({
        response,
        url: url.href,
        maxBytes: MAX_DOWNLOAD,
      });
      return { bytes, contentType: response.headers.get("content-type") ?? "" };
    } catch (error) {
      // Its message has the whole address, which may be a signed one.
      if (DownloadError.isInstance(error)) throw new Error("download_too_large");
      throw error;
    }
  };

  const ask = async (
    secret: VendorSecret,
    streams: boolean,
    input: Parameters<typeof fetch>[0],
    init: RequestInit = {},
  ): Promise<Response> => {
    if (typeof input !== "string" && !(input instanceof URL))
      throw new Error("unsupported_request");
    const url = new URL(input);
    const method = init.method?.toUpperCase() ?? "GET";
    if (url.origin !== origin) {
      if (method !== "GET") throw new Error("vendor_address_forbidden");
      const { bytes, contentType } = await downloadFrom(url, init.signal);
      return new Response(new Uint8Array(bytes), {
        headers: { "content-type": contentType },
      });
    }
    const headers = new Headers();
    new Headers(init.headers).forEach((value, name) => {
      if (!CREDENTIALS.has(name) && !value.includes(PLACEHOLDER_KEY)) headers.set(name, value);
    });
    headers.delete(secret.name);
    const { key, name, prefix, optional } = secret;
    const response = await send(targetOf(url), {
      account,
      secret: { key, in: "header", name, prefix, optional },
      method,
      headers,
      body: init.body,
      signal: both(signal, init.signal),
    });
    return streams ? refusalInPlaceOfStream(response) : response;
  };

  const recorded = async <T>(request: Promise<T>): Promise<T> => {
    try {
      return await request;
    } catch (error) {
      if (isObject(error)) {
        failures.set(error, error);
        const { cause } = error as { cause?: unknown };
        if (isObject(cause)) failures.set(cause, error);
      }
      throw error;
    }
  };

  const contextFor = (streams: boolean): SdkContext => ({
    settings,
    baseUrl,
    fetch: (secret, options) => (input, init) =>
      recorded(ask(secret, streams && !options?.aside, input, init)),
    download: async (url) => recorded(downloadFrom(new URL(url))),
  });

  return {
    context: contextFor(false),
    streaming: contextFor(true),
    failures,
  };
}

function baseUrlOf(address: VendorAddress, settings: Record<string, unknown>): string {
  if (typeof address === "function") return address(settings).replace(/\/+$/, "");
  const value = settings[address.field];
  if (typeof value !== "string" || !URL.canParse(value))
    throw new Error("instance_url_unavailable");
  const url = new URL(value);
  const base = url.origin + url.pathname.replace(/\/+$/, "");
  const path = address.path?.replace(/^\/*|\/+$/g, "");
  // People also paste the address with the path already on it.
  return !path || base.endsWith(`/${path}`) ? base : `${base}/${path}`;
}

function both(
  one: AbortSignal | undefined,
  other: AbortSignal | null | undefined,
): AbortSignal | undefined {
  return one && other ? AbortSignal.any([one, other]) : (one ?? other ?? undefined);
}

const isObject = (value: unknown): value is object => value !== null && typeof value === "object";
