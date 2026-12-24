/**
 * A fake Feishu in this process, for this folder's tests and the plugin's
 * integration tests: an HTTP server for the OpenAPI and
 * `/callback/ws/endpoint`, and a WebSocket server on the same port that
 * speaks the binary frame protocol.
 */
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { WebSocketServer, type WebSocket } from "ws";

import { decodeFrame, encodeFrame, FRAME_CONTROL, FRAME_DATA, headerOf, type Frame } from "./frame";

export const APP_ID = "cli_a1b2c3d4e5f60708";
export const APP_SECRET = "made-up-app-secret";
export const SERVICE_ID = 33;

export interface Recorded {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: IncomingMessage["headers"];
  body: Buffer;
}

export class FakeFeishu {
  readonly requests: Recorded[] = [];
  readonly received: Frame[] = [];
  readonly sockets: WebSocket[] = [];
  connections = 0;
  tokens = 0;
  messages = 0;
  /** Answer uploads as Feishu does when the app lacks `im:resource`. */
  uploadsDenied = false;
  /** Tokens Feishu still accepts. */
  readonly valid = new Set<string>();
  tokenExpire = 7200;
  endpointCode = 0;
  /** Answer the next N message sends with a rate limit. */
  rateLimited = 0;
  #server: Server;
  #wss: WebSocketServer;
  base = "";

  constructor() {
    this.#server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const url = new URL(request.url ?? "/", "http://fake");
        const record: Recorded = {
          method: request.method ?? "GET",
          path: url.pathname,
          query: url.searchParams,
          headers: request.headers,
          body: Buffer.concat(chunks),
        };
        this.requests.push(record);
        const [status, body, headers] = this.#route(record);
        if (Buffer.isBuffer(body)) {
          response.writeHead(status, {
            "content-type": "application/octet-stream",
            ...headers,
          });
          response.end(body);
        } else {
          response.writeHead(status, {
            "content-type": "application/json; charset=utf-8",
            ...headers,
          });
          response.end(JSON.stringify(body));
        }
      });
    });
    this.#wss = new WebSocketServer({ server: this.#server });
    this.#wss.on("connection", (socket) => {
      this.connections += 1;
      this.sockets.push(socket);
      socket.on("message", (data: Buffer) => {
        const frame = decodeFrame(new Uint8Array(data));
        this.received.push(frame);
        if (frame.method === FRAME_CONTROL && headerOf(frame, "type") === "ping") {
          socket.send(
            encodeFrame({
              ...frame,
              headers: [{ key: "type", value: "pong" }],
              payload: new TextEncoder().encode(JSON.stringify({ PingInterval: 0.05 })),
            }),
          );
        }
      });
    });
  }

  /** On `port`, or any free port; a fixed one lets a live service be pointed at it. */
  async listen(port = 0): Promise<void> {
    await new Promise<void>((resolve) => this.#server.listen(port, "127.0.0.1", resolve));
    this.base = `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  async close(): Promise<void> {
    for (const socket of this.#wss.clients) socket.terminate();
    this.#wss.close();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  reset(): void {
    this.requests.length = 0;
    this.received.length = 0;
    for (const socket of this.sockets) socket.terminate();
    this.sockets.length = 0;
    this.connections = 0;
    this.tokens = 0;
    this.messages = 0;
    this.valid.clear();
    this.tokenExpire = 7200;
    this.endpointCode = 0;
    this.rateLimited = 0;
    this.uploadsDenied = false;
  }

  /** Send a frame to the newest connection. */
  push(frame: Frame): void {
    this.sockets.at(-1)!.send(encodeFrame(frame));
  }

  acks(): Frame[] {
    return this.received.filter((frame) => frame.method === FRAME_DATA);
  }

  pings(): Frame[] {
    return this.received.filter(
      (frame) => frame.method === FRAME_CONTROL && headerOf(frame, "type") === "ping",
    );
  }

  calls(path: string, method?: string): Recorded[] {
    return this.requests.filter(
      (record) => record.path === path && (!method || record.method === method),
    );
  }

  #route(record: Recorded): [number, unknown, Record<string, string>?] {
    if (record.path === "/open-apis/auth/v3/tenant_access_token/internal") {
      const body = JSON.parse(record.body.toString()) as {
        app_id: string;
        app_secret: string;
      };
      if (body.app_id !== APP_ID || body.app_secret !== APP_SECRET) {
        return [400, { code: 10014, msg: "app secret invalid" }];
      }
      this.tokens += 1;
      const token = `t-${this.tokens}`;
      this.valid.add(token);
      return [
        200,
        {
          code: 0,
          msg: "ok",
          tenant_access_token: token,
          expire: this.tokenExpire,
        },
      ];
    }
    if (record.path === "/callback/ws/endpoint") {
      const body = JSON.parse(record.body.toString()) as {
        AppID: string;
        AppSecret: string;
      };
      if (this.endpointCode !== 0 || body.AppSecret !== APP_SECRET) {
        return [200, { code: this.endpointCode || 514, msg: "refused" }];
      }
      const ws = this.base.replace("http://", "ws://");
      return [
        200,
        {
          code: 0,
          data: {
            URL: `${ws}/ws?device_id=dev-1&service_id=${SERVICE_ID}`,
            ClientConfig: {
              PingInterval: 0.05,
              ReconnectCount: -1,
              ReconnectInterval: 1,
            },
          },
        },
      ];
    }
    const token = /^Bearer (.+)$/.exec(String(record.headers.authorization ?? ""))?.[1];
    if (!token || !this.valid.has(token)) {
      return [400, { code: 99991663, msg: "invalid access token" }];
    }
    if (record.path === "/open-apis/bot/v3/info") {
      return [
        200,
        {
          code: 0,
          bot: { open_id: "ou_bot", app_name: "Desk Bot", activate_status: 2 },
        },
      ];
    }
    if (record.path === "/open-apis/im/v1/messages" && record.method === "POST") {
      if (this.rateLimited > 0) {
        this.rateLimited -= 1;
        return [429, { code: 99991400, msg: "too many" }, { "x-ogw-ratelimit-reset": "0.05" }];
      }
      this.messages += 1;
      return [200, { code: 0, data: { message_id: `om_${this.messages}` } }];
    }
    if (record.path.startsWith("/open-apis/im/v1/messages/") && record.method === "PATCH") {
      return [200, { code: 0, data: {} }];
    }
    const resource = /^\/open-apis\/im\/v1\/messages\/([^/]+)\/resources\/([^/]+)$/.exec(
      record.path,
    );
    if (resource) {
      return [200, Buffer.from(`bytes:${resource[1]}:${resource[2]}:${record.query.get("type")}`)];
    }
    if (
      this.uploadsDenied &&
      (record.path === "/open-apis/im/v1/images" || record.path === "/open-apis/im/v1/files")
    ) {
      // What Feishu answers an app without `im:resource`.
      return [
        400,
        {
          code: 99991672,
          msg: "Access denied. One of the following scopes is required: [im:resource]",
        },
      ];
    }
    if (record.path === "/open-apis/im/v1/images")
      return [200, { code: 0, data: { image_key: "img_1" } }];
    if (record.path === "/open-apis/im/v1/files")
      return [200, { code: 0, data: { file_key: "file_1" } }];
    return [404, { code: 404, msg: "not found" }];
  }
}

let nextSeq = 100n;
export function eventFrame(
  envelope: unknown,
  options: {
    messageId?: string;
    sum?: number;
    seq?: number;
    payload?: Uint8Array;
  } = {},
): Frame {
  nextSeq += 1n;
  return {
    seqId: nextSeq,
    logId: 2n ** 40n + nextSeq,
    service: SERVICE_ID,
    method: FRAME_DATA,
    headers: [
      { key: "type", value: "event" },
      { key: "message_id", value: options.messageId ?? `m-${nextSeq}` },
      { key: "sum", value: String(options.sum ?? 1) },
      { key: "seq", value: String(options.seq ?? 0) },
      { key: "trace_id", value: "trace" },
    ],
    payload: options.payload ?? new TextEncoder().encode(JSON.stringify(envelope)),
  };
}

let nextEvent = 0;
export function messageEvent(
  message: Record<string, unknown>,
  sender: Record<string, unknown> = {},
) {
  nextEvent += 1;
  return {
    schema: "2.0",
    header: {
      event_id: `ev-${nextEvent}`,
      event_type: "im.message.receive_v1",
    },
    event: {
      sender: {
        sender_id: { open_id: "ou_owner" },
        sender_type: "user",
        ...sender,
      },
      message: {
        message_id: "om_in",
        chat_id: "oc_p2p",
        chat_type: "p2p",
        message_type: "text",
        content: JSON.stringify({ text: "hello" }),
        ...message,
      },
    },
  };
}
