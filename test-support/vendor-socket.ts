import type { PluginWebSocketConstructor } from "@phi-ai/athena-plugin-sdk/athena-plugin";

/** One socket a plugin opened, with the vendor's side in the test's hands. */
export class VendorSocket extends EventTarget {
  readonly sent: (string | Uint8Array)[] = [];
  readonly headers: Headers;
  readyState = 0;
  bufferedAmount = 0;
  binaryType = "blob";

  constructor(
    readonly url: string,
    readonly protocols: readonly string[],
    headers: Record<string, string>,
  ) {
    super();
    this.headers = new Headers(headers);
  }
  /** The messages sent as text, read as JSON. */
  get said(): any[] {
    return this.sent.filter((one) => typeof one === "string").map((one) => JSON.parse(one));
  }
  send(data: string | Uint8Array) {
    if (this.readyState !== 1) throw new Error("the socket is not open");
    this.sent.push(data);
  }
  close() {
    this.closed();
  }
  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
  }
  /** `binary`: some vendors put their JSON in binary messages. */
  says(message: unknown, binary = false) {
    const text = JSON.stringify(message);
    this.dispatchEvent(
      new MessageEvent("message", {
        data: binary ? new TextEncoder().encode(text).buffer : text,
      }),
    );
  }
  /** Not let in: what the `ws` package makes of an answer that is not 101. */
  refused(status: number) {
    const message = `Unexpected server response: ${status}`;
    this.dispatchEvent(Object.assign(new Event("error"), { message }));
    this.closed(1006);
  }
  closed(code = 1000) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(Object.assign(new Event("close"), { code }));
  }
}

/** The `webSocket` of `createTestApi`, and the sockets opened with it. */
export function vendorSockets(met: (socket: VendorSocket) => void = () => {}) {
  const sockets: VendorSocket[] = [];
  const webSocket = function (
    url: string | URL,
    protocols: string[],
    options: { headers: Record<string, string> },
  ) {
    const socket = new VendorSocket(String(url), protocols, options.headers);
    sockets.push(socket);
    queueMicrotask(() => met(socket));
    return socket;
  } as unknown as PluginWebSocketConstructor;
  return { sockets, webSocket };
}

/** Sound that was all recorded already, or that is given bit by bit. */
export const soundOf = (...chunks: Uint8Array[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });

export async function allOf<T>(stream: ReadableStream<T>): Promise<T[]> {
  const all: T[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return all;
    all.push(value);
  }
}
