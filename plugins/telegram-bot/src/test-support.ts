import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export const TOKEN = "123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

/** A Telegram Bot API on loopback: queued updates, recorded calls. */
export class FakeTelegram {
  readonly calls: Array<{ method: string; body: Record<string, unknown> }> = [];
  readonly files = new Map<string, Uint8Array>();
  #queue: unknown[][] = [];
  #waiting: Array<() => void> = [];
  #updateId = 100;
  #messageId = 1;
  #server: Server | undefined;
  base = "";
  /** Telegram no longer knows the token. */
  revoked = false;
  /** How often updates were asked for, and from which one. */
  readonly polls: unknown[] = [];

  async start(): Promise<void> {
    this.#server = createServer((req, res) => void this.#serve(req, res));
    await new Promise<void>((resolve) => this.#server!.listen(0, "127.0.0.1", resolve));
    this.base = `http://127.0.0.1:${(this.#server!.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    for (const wake of this.#waiting.splice(0)) wake();
    this.#server?.closeAllConnections();
    await new Promise((resolve) => this.#server?.close(resolve));
  }

  push(message: Record<string, unknown>, from = 42): void {
    this.#queue.push([
      {
        update_id: this.#updateId++,
        message: {
          message_id: this.#updateId,
          date: 0,
          chat: { id: from, type: "private" },
          from: { id: from, is_bot: false, username: "me" },
          ...message,
        },
      },
    ]);
    for (const wake of this.#waiting.splice(0)) wake();
  }

  /** The person taps a button of a message the bot sent. */
  press(messageId: number, data: string, from = 42): void {
    this.#queue.push([
      {
        update_id: this.#updateId++,
        callback_query: {
          id: String(this.#updateId),
          from: { id: from, is_bot: false },
          data,
          message: {
            message_id: messageId,
            date: 0,
            chat: { id: from, type: "private" },
          },
        },
      },
    ]);
    for (const wake of this.#waiting.splice(0)) wake();
  }

  /** Ends every request that waits, as a network that goes away does. */
  drop(): void {
    this.#server?.closeAllConnections();
  }

  sent(method: string) {
    return this.calls.filter((call) => call.method === method);
  }

  async #serve(req: IncomingMessage, res: ServerResponse) {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks);
    const url = new URL(req.url ?? "/", this.base);
    const reply = (result: unknown, status = 200) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(
        JSON.stringify(status === 200 ? { ok: true, result } : { ok: false, error_code: status }),
      );
    };
    const fileMatch = /^\/file\/bot[^/]+\/(.+)$/.exec(url.pathname);
    if (fileMatch) {
      const bytes = this.files.get(decodeURIComponent(fileMatch[1]!));
      if (!bytes) return reply(null, 404);
      res.writeHead(200);
      res.end(Buffer.from(bytes));
      return;
    }
    const match = /^\/bot([^/]+)\/(\w+)$/.exec(url.pathname);
    if (!match) return reply(null, 404);
    if (match[1] !== TOKEN || this.revoked) return reply(null, 401);
    const method = match[2]!;
    let body: Record<string, unknown> = {};
    const type = req.headers["content-type"] ?? "";
    if (type.startsWith("multipart/")) {
      const form = await new Response(raw, {
        headers: { "content-type": type },
      }).formData();
      form.forEach((value, key) => {
        body[key] =
          typeof value === "string"
            ? value
            : { name: value.name, type: value.type, size: value.size };
      });
    } else if (raw.length > 0) {
      body = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
    }
    if (method === "getUpdates") this.polls.push(body.offset);
    else this.calls.push({ method, body });
    switch (method) {
      case "getMe":
        return reply({
          id: 777,
          is_bot: true,
          first_name: "Desk",
          username: "desk_bot",
        });
      case "getUpdates": {
        if (body.offset === -1) return reply([]);
        if (this.#queue.length === 0) {
          await new Promise<void>((resolve) => {
            this.#waiting.push(resolve);
            setTimeout(resolve, 200).unref();
          });
        }
        // Nobody gets what a poll that was given up would take.
        if (res.destroyed) return;
        return reply(this.#queue.shift() ?? []);
      }
      case "getFile":
        return reply({ file_path: `files/${String(body.file_id)}` });
      case "sendMessage":
      case "sendPhoto":
      case "sendDocument":
        return reply({
          message_id: this.#messageId++,
          date: 0,
          chat: { id: 42, type: "private" },
        });
      default:
        return reply(true);
    }
  }
}
