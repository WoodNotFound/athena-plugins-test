/** What a plugin's socket is opened with: Athena and `createTestApi` share it. */
import type { PluginFetchInit } from "./athena-plugin";

/**
 * Give this to a vendor's package as its key: no plugin code needs the real one.
 * Athena writes that in its place.
 */
export const PLACEHOLDER_KEY = "athena-placeholder-key";

/** The same address as `fetch` knows it: every check is made on that one. */
export function httpAddress(address: string | URL): URL {
  const url = new URL(address);
  // The scheme of a special address can only become another special one.
  if (url.protocol === "wss:") url.protocol = "https:";
  else if (url.protocol === "ws:") url.protocol = "http:";
  return url;
}

export interface SocketRequest {
  url: URL;
  protocols: string[];
  headers: Record<string, string>;
}

/**
 * The address, subprotocols and headers with the key in them. Throws when the
 * address is not at `origin`, the one that was checked and that the key is for.
 */
export function socketRequest(
  given: {
    url: string | URL;
    protocols?: string | string[];
    headers?: Record<string, string | undefined>;
  },
  allowed: {
    origin: string;
    secret?: PluginFetchInit["secret"];
    /** Nothing when an optional one is not saved. */
    key?: string;
  },
): SocketRequest {
  const { origin, secret, key } = allowed;
  const url = httpAddress(given.url);
  if (url.username || url.password) throw new Error("url_credentials_forbidden");
  if (url.origin !== origin) throw new Error("instance_origin_mismatch");
  url.hash = "";
  const headers = new Headers();
  for (const [name, value] of Object.entries(given.headers ?? {}))
    if (value !== undefined && name.toLowerCase() !== "host") headers.set(name, value);
  const holds = (text: string) => text.includes(PLACEHOLDER_KEY);
  // Without a key nothing may leave that says it is one.
  for (const [name, value] of entries(headers))
    if (holds(value))
      if (key === undefined) headers.delete(name);
      else
        setHeader(
          headers,
          name,
          value.replaceAll(PLACEHOLDER_KEY, () => key),
        );
  // A copy, since the loop changes what it goes through.
  for (const [name, value] of Array.from(url.searchParams))
    if (holds(value))
      if (key === undefined) url.searchParams.delete(name);
      else
        url.searchParams.set(
          name,
          value.replaceAll(PLACEHOLDER_KEY, () => key),
        );
  let protocols = [given.protocols ?? []].flat();
  if (key === undefined) protocols = protocols.filter((name) => !holds(name));
  else protocols = protocols.map((name) => name.replaceAll(PLACEHOLDER_KEY, () => key));
  if (secret && key !== undefined)
    switch (secret.in) {
      case "header":
        if (secret.name.toLowerCase() === "host") throw new Error("invalid_secret_placement");
        setHeader(headers, secret.name, (secret.prefix ?? "") + key);
        break;
      case "query":
        url.searchParams.set(secret.name, key);
        break;
      default:
        throw new Error("invalid_secret_placement");
    }
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return { url, protocols, headers: Object.fromEntries(entries(headers)) };
}

function entries(headers: Headers): [string, string][] {
  const all: [string, string][] = [];
  headers.forEach((value, name) => all.push([name, value]));
  return all;
}

function setHeader(headers: Headers, name: string, value: string): void {
  try {
    headers.set(name, value);
  } catch {
    // The original message repeats the value.
    throw new Error("invalid_secret");
  }
}
