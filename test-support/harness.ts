import { after } from "node:test";
import type {
  PluginField,
  PluginWebSocketConstructor,
} from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { createTestApi } from "@phi-ai/athena-plugin-sdk/testing";

export const KEY = "sk-Fx9Qr7Lm2Vz-test-key";

export interface VendorRequest {
  url: string;
  method: string;
  headers: Headers;
  /** The body as text; `bytes` has it as it was sent. */
  body: string;
  bytes: Uint8Array;
  json(): any;
  signal?: AbortSignal;
}

const realFetch = globalThis.fetch;

/**
 * What a test of a plugin built on `createAiSdkProvider` stands on: Athena's
 * side of the plugin interface, with a vendor that stands in for the real one.
 * Until the test ends the global `fetch` throws, so an SDK that was not given
 * ours is found.
 */
export function harness(
  options: {
    settings?: Record<string, unknown>;
    /** The secrets the person saved, by field. */
    secrets?: Record<string, string>;
    /** The only origin the secrets may go to, by the manifest. */
    keyOrigin?: string;
    /** What the vendor answers. Without it requests really go out. */
    answer?: (request: VendorRequest) => Response | Promise<Response>;
    /** The sockets of `vendorSockets`, for a vendor that is reached by one. */
    webSocket?: PluginWebSocketConstructor;
  } = {},
) {
  globalThis.fetch = () => {
    throw new Error("the global fetch was used");
  };
  after(() => {
    globalThis.fetch = realFetch;
  });
  const settings = options.settings ?? {};
  const secrets = options.secrets ?? {};
  const { answer, keyOrigin = "https://api.vendor.test" } = options;
  const requests: VendorRequest[] = [];
  const label = { en: "Fixture" };
  const url = Object.keys(settings).find((name) => {
    const value = settings[name];
    return typeof value === "string" && URL.canParse(value) && new URL(value).origin === keyOrigin;
  });
  const fields: Record<string, PluginField> = {
    ...Object.fromEntries(
      Object.entries(settings).map(([name, value]) => [
        name,
        {
          type: typeof value === "string" && URL.canParse(value) ? "url" : "text",
          label,
        },
      ]),
    ),
    ...Object.fromEntries(
      ["apiKey", ...Object.keys(secrets)].map((name) => [
        name,
        { type: "secret", label, sendTo: url ?? keyOrigin },
      ]),
    ),
  };
  const { api, account, logs } = createTestApi({
    manifest: {
      manifestVersion: 1,
      id: "test.fixture",
      version: "1.0.0",
      engines: { athenaPluginApi: "^1.0.0" },
      meta: { name: label },
      main: "index.js",
      settings: fields,
      contributes: { providers: [] },
    },
    settings,
    secrets,
    webSocket: options.webSocket,
    fetch: answer
      ? async (target, init = {}) => {
          init.signal?.throwIfAborted();
          const bytes = new Uint8Array(await new Response(init.body).arrayBuffer());
          const body = new TextDecoder().decode(bytes);
          const request: VendorRequest = {
            url: String(target),
            method: init.method ?? "GET",
            headers: new Headers(init.headers),
            body,
            bytes,
            json: () => JSON.parse(body),
            signal: init.signal ?? undefined,
          };
          requests.push(request);
          return answer(request);
        }
      : realFetch,
  });
  account.secrets.get = async () => {
    throw new Error("the plugin must not read the saved key");
  };
  return {
    api,
    account,
    requests,
    logs: logs as ((typeof logs)[number] & { details: any })[],
    secrets,
    settings,
  };
}

/** Server-sent events, as most vendors write them. */
export const sse = (...events: (object | string)[]): string =>
  events
    .map((event) =>
      typeof event === "string"
        ? `data: ${event}\n\n`
        : ("type" in event ? `event: ${String(event.type)}\n` : "") +
          `data: ${JSON.stringify(event)}\n\n`,
    )
    .join("");

export const streamed = (body: BodyInit, headers: Record<string, string> = {}): Response =>
  new Response(body, {
    headers: { "content-type": "text/event-stream", ...headers },
  });

/** The `data` of every event of a streamed answer. */
export async function eventsIn(response: Response): Promise<any[]> {
  const text = await response.text();
  return text
    .split("\n\n")
    .map((block) => /^data: (.*)$/m.exec(block)?.[1])
    .filter((data) => data !== undefined && data !== "[DONE]")
    .map((data) => JSON.parse(data!));
}
