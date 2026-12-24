/**
 * An in-process stand-in for Discord: a `node:http` server for the REST
 * routes the channel calls, and a `ws` server on the same port speaking the
 * Gateway (HELLO, READY, RESUMED, HEARTBEAT_ACK, dispatches). Tests drive the
 * real runtime against it and read what it was sent.
 */
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { WebSocket, WebSocketServer } from "ws";

export const BOT_ID = "100000000000000001";
export const APP_ID = "100000000000000002";
/** A made-up token of Discord's shape. */
export const TOKEN = `${"A".repeat(24)}.abcdef.${"B".repeat(27)}`;

export interface RecordedRequest {
  method: string;
  path: string;
  headers: IncomingMessage["headers"];
  raw: Buffer;
  json?: unknown;
}

export interface GatewayPacket {
  op: number;
  d?: unknown;
  s?: number | null;
  t?: string | null;
}

export type Reply = { status: number; body?: unknown };

export class FakeConnection {
  readonly received: GatewayPacket[] = [];
  #seq = 0;

  constructor(
    readonly socket: WebSocket,
    /** The path and query the client dialled. */
    readonly url: string,
  ) {}

  send(packet: GatewayPacket): void {
    this.socket.send(JSON.stringify(packet));
  }

  dispatch(t: string, d: unknown): void {
    this.#seq += 1;
    this.send({ op: 0, t, s: this.#seq, d });
  }

  get seq(): number {
    return this.#seq;
  }

  set seq(value: number) {
    this.#seq = value;
  }
}

export class FakeDiscord {
  readonly requests: RecordedRequest[] = [];
  readonly connections: FakeConnection[] = [];
  /** Answers by `METHOD /path`; unmatched routes answer the defaults. */
  readonly replies = new Map<string, Reply[]>();
  heartbeatInterval = 40;
  ackHeartbeats = true;
  #server: Server;
  #wss: WebSocketServer;
  #port = 0;
  #messageId = 500_000;

  constructor() {
    this.#server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const raw = Buffer.concat(chunks);
        const path = (req.url ?? "/").replace(/^\/api\/v10/, "");
        const record: RecordedRequest = {
          method: req.method ?? "GET",
          path,
          headers: req.headers,
          raw,
        };
        if (String(req.headers["content-type"] ?? "").includes("json") && raw.length) {
          record.json = JSON.parse(raw.toString("utf8"));
        }
        this.requests.push(record);
        const reply = this.#reply(record);
        res.statusCode = reply.status;
        if (reply.body instanceof Uint8Array) {
          res.setHeader("content-type", "application/octet-stream");
          res.end(reply.body);
        } else if (reply.body !== undefined) {
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify(reply.body));
        } else {
          res.end();
        }
      });
    });
    this.#wss = new WebSocketServer({ server: this.#server });
    this.#wss.on("connection", (socket, request) => {
      const connection = new FakeConnection(socket, request.url ?? "");
      this.connections.push(connection);
      socket.on("message", (raw) => {
        const packet = JSON.parse(String(raw)) as GatewayPacket;
        connection.received.push(packet);
        if (packet.op === 1 && this.ackHeartbeats) connection.send({ op: 11 });
        if (packet.op === 2) {
          connection.dispatch("READY", {
            session_id: `session-${this.connections.length}`,
            resume_gateway_url: `${this.wsUrl}/resume`,
            user: { id: BOT_ID, username: "phi-bot", bot: true },
          });
        }
        if (packet.op === 6) {
          connection.seq = Number((packet.d as { seq?: number }).seq ?? 0);
          connection.dispatch("RESUMED", {});
        }
      });
      connection.send({
        op: 10,
        d: { heartbeat_interval: this.heartbeatInterval },
      });
    });
  }

  /** On `port`, or any free port; a fixed one lets a live service be pointed at it. */
  async listen(port = 0): Promise<this> {
    await new Promise<void>((resolve) => this.#server.listen(port, "127.0.0.1", resolve));
    this.#port = (this.#server.address() as AddressInfo).port;
    return this;
  }

  get base(): string {
    return `http://127.0.0.1:${this.#port}/api/v10`;
  }

  get origin(): string {
    return `http://127.0.0.1:${this.#port}`;
  }

  get wsUrl(): string {
    return `ws://127.0.0.1:${this.#port}/gateway`;
  }

  /** Queue an answer for the next call of `key` (`POST /channels/1/messages`). */
  reply(key: string, reply: Reply): void {
    const list = this.replies.get(key) ?? [];
    list.push(reply);
    this.replies.set(key, list);
  }

  requestsTo(method: string, pathPrefix: string): RecordedRequest[] {
    return this.requests.filter(
      (request) => request.method === method && request.path.startsWith(pathPrefix),
    );
  }

  #reply(record: RecordedRequest): Reply {
    const queued = this.replies.get(`${record.method} ${record.path}`)?.shift();
    if (queued) return queued;
    const { method, path } = record;
    if (
      !path.startsWith("/attachments/") &&
      !path.startsWith("/interactions/") &&
      record.headers.authorization !== `Bot ${TOKEN}`
    )
      return { status: 401, body: { message: "401: Unauthorized", code: 0 } };
    if (method === "GET" && path === "/users/@me") {
      return {
        status: 200,
        body: {
          id: BOT_ID,
          username: "phi-bot",
          global_name: "Phi Bot",
          bot: true,
        },
      };
    }
    if (method === "GET" && path === "/oauth2/applications/@me") {
      return { status: 200, body: { id: APP_ID, name: "Phi" } };
    }
    if (method === "GET" && path === "/gateway/bot") {
      return { status: 200, body: { url: this.wsUrl } };
    }
    if (method === "GET" && path.startsWith("/attachments/")) {
      return {
        status: 200,
        body: new TextEncoder().encode(`bytes of ${path}`),
      };
    }
    if (/^\/channels\/\d+\/messages(\/\d+)?$/.test(path)) {
      const id = path.split("/")[4] ?? String((this.#messageId += 1));
      return { status: 200, body: { id, channel_id: path.split("/")[2] } };
    }
    if (/^\/channels\/\d+\/typing$/.test(path)) return { status: 204 };
    if (/^\/interactions\/\d+\/[^/]+\/callback$/.test(path)) return { status: 204 };
    return { status: 404, body: { message: "Unknown", code: 0 } };
  }

  async close(): Promise<void> {
    for (const client of this.#wss.clients) client.terminate();
    await new Promise<void>((resolve) => this.#wss.close(() => resolve()));
    this.#server.closeAllConnections();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }
}

/** Wait until `check` holds, polling; fails the test after `timeoutMs`. */
export async function until<T>(
  check: () => T | undefined | false,
  what: string,
  timeoutMs = 2_000,
): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
