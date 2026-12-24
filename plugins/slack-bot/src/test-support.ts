/**
 * A fake Slack in this process, for this folder's tests and the plugin's
 * integration tests: a `node:http` server for the Web API, private files and
 * uploads, and a `ws` server for Socket Mode.
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { WebSocketServer, type WebSocket } from "ws";

export const BOT_TOKEN = "xoxb-1111-2222-abcdef";
export const APP_TOKEN = "xapp-1-A0001-3333333333-abcdefabcdefabcdef";
export const SECRETS = { botToken: BOT_TOKEN, appToken: APP_TOKEN };

export interface Call {
  method: string;
  params: Record<string, string>;
  auth: string | undefined;
}

export type Reply =
  | Record<string, unknown>
  | { status: number; headers?: Record<string, string>; body: unknown };

export async function bodyOf(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

export class FakeSlack {
  readonly calls: Call[] = [];
  readonly acks: string[] = [];
  readonly sockets: WebSocket[] = [];
  readonly uploads = new Map<string, { type: string | undefined; bytes: Buffer }>();
  readonly fileAuth: Array<string | undefined> = [];
  readonly files = new Map<string, Buffer>();
  /** A method's next replies, used once each, before its default. */
  readonly queued = new Map<string, Reply[]>();
  autoPong = true;
  #server: Server;
  #wss: WebSocketServer;
  #origin = "";
  #uploadCount = 0;

  constructor() {
    this.#server = createServer((req, res) => void this.#route(req, res));
    this.#wss = new WebSocketServer({ noServer: true, autoPong: false });
    this.#server.on("upgrade", (req, socket, head) => {
      this.#wss.handleUpgrade(req, socket, head, (ws) => {
        this.sockets.push(ws);
        // Per socket: one opened while `autoPong` is off never answers.
        const answers = this.autoPong;
        ws.on("ping", (data) => answers && ws.pong(data));
        ws.on("message", (data) => {
          const frame = JSON.parse(data.toString()) as { envelope_id?: string };
          if (frame.envelope_id) this.acks.push(frame.envelope_id);
        });
        ws.send(
          JSON.stringify({
            type: "hello",
            num_connections: 1,
            connection_info: { app_id: "A0001" },
          }),
        );
      });
    });
  }

  get origin(): string {
    return this.#origin;
  }

  get apiBase(): string {
    return `${this.#origin}/api`;
  }

  /** On `port`, or any free port; a fixed one lets a live service be pointed at it. */
  async listen(port = 0): Promise<void> {
    this.#server.listen(port, "127.0.0.1");
    await once(this.#server, "listening");
    this.#origin = `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  async close(): Promise<void> {
    for (const ws of this.#wss.clients) ws.terminate();
    this.#wss.close();
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
  }

  queue(method: string, ...replies: Reply[]): void {
    this.queued.set(method, [...(this.queued.get(method) ?? []), ...replies]);
  }

  callsOf(method: string): Call[] {
    return this.calls.filter((call) => call.method === method);
  }

  /** The socket Slack would push on now: the last one opened. */
  push(frame: Record<string, unknown>): void {
    const ws = this.sockets.at(-1);
    assert.ok(ws, "no Socket Mode connection");
    ws.send(JSON.stringify(frame));
  }

  #defaultReply(method: string, params: Record<string, string>): Reply {
    switch (method) {
      case "auth.test":
        return {
          ok: true,
          user_id: "UBOT",
          user: "athena",
          bot_id: "B0001",
          team_id: "T0001",
          team: "Acme",
        };
      case "apps.connections.open":
        return {
          ok: true,
          url: `${this.#origin.replace("http:", "ws:")}/link/?ticket=${this.calls.length}`,
        };
      case "bots.info":
        return { ok: true, bot: { app_id: "A0001" } };
      case "users.info":
        return {
          ok: true,
          user: { name: "athena", profile: { display_name: "Athena Desk" } },
        };
      case "chat.postMessage":
        return {
          ok: true,
          channel: params.channel,
          ts: `17000000${this.calls.length}.000100`,
        };
      case "files.getUploadURLExternal":
        this.#uploadCount += 1;
        return {
          ok: true,
          file_id: `F${this.#uploadCount}`,
          upload_url: `${this.#origin}/upload/v1/F${this.#uploadCount}`,
        };
      case "files.completeUploadExternal":
        return { ok: true, files: [{ id: "F1" }] };
      default:
        return { ok: true };
    }
  }

  async #route(req: IncomingMessage, res: import("node:http").ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", this.#origin);
    const body = await bodyOf(req);
    if (url.pathname.startsWith("/files-pri/")) {
      this.fileAuth.push(req.headers.authorization);
      const bytes = this.files.get(url.pathname);
      if (!bytes || req.headers.authorization !== `Bearer ${BOT_TOKEN}`) {
        res.writeHead(302, { location: "https://acme.slack.com/?redir=x" }).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/octet-stream" }).end(bytes);
      return;
    }
    if (url.pathname.startsWith("/upload/")) {
      this.uploads.set(url.pathname, {
        type: req.headers["content-type"],
        bytes: body,
      });
      res.writeHead(200, { "content-type": "text/plain" }).end("OK - 1");
      return;
    }
    const method = url.pathname.replace(/^\/api\//, "");
    const params = Object.fromEntries(new URLSearchParams(body.toString()));
    this.calls.push({ method, params, auth: req.headers.authorization });
    const known = [BOT_TOKEN, APP_TOKEN].some(
      (token) => req.headers.authorization === `Bearer ${token}`,
    );
    const reply = known
      ? (this.queued.get(method)?.shift() ?? this.#defaultReply(method, params))
      : { ok: false, error: "invalid_auth" };
    if ("status" in reply && typeof reply.status === "number") {
      res
        .writeHead(reply.status, {
          "content-type": "application/json",
          ...(reply.headers as object),
        })
        .end(JSON.stringify(reply.body));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(reply));
  }
}
