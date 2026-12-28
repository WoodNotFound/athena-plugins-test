import {
  SpeechError,
  type Heard,
  type HearLiveCall,
} from "@phi-ai/athena-plugin-sdk/model-provider";
import { record } from "../record";
import { failureOf } from "./failures";

type Message = string | Uint8Array;

/** What a vendor says and wants to be told, for one stretch of speech. */
export interface LiveWire {
  audio(chunk: Uint8Array): Message;
  /** Asks for the final text, when all of the sound (`bytes`) was sent. */
  end(bytes: number): readonly Message[];
  /**
   * `ready` lets the sound go. A text is the whole text of the stretch so far.
   * Throws a `SpeechError` when the vendor says that something is wrong.
   */
  read(message: Record<string, unknown>): { type: "ready" } | Heard | undefined;
}

/** Sound a slow connection may owe the vendor before more is read. */
const MOST_WAITING = 256 * 1024;

/**
 * Hears one stretch over a socket that was just opened. The socket ends with
 * the final text, an error, or when the caller stops.
 */
export function hearOverSocket(
  socket: WebSocket,
  {
    audio,
    signal,
    hello,
  }: Pick<HearLiveCall, "audio" | "signal"> & {
    /** Sent as soon as the socket is open. */
    hello?: string;
  },
  wire: LiveWire,
): Promise<ReadableStream<Heard>> {
  socket.binaryType = "arraybuffer";
  const sound = audio.getReader();
  return new Promise((resolve, reject) => {
    let out!: ReadableStreamDefaultController<Heard>;
    let ready = false;
    let over = false;
    let last: string | undefined;

    const stop = () => {
      over = true;
      signal.removeEventListener("abort", aborted);
      void sound.cancel().catch(() => undefined);
      socket.close();
    };
    const fail = (error: unknown) => {
      if (over) return;
      stop();
      if (ready) out.error(error);
      else reject(error);
    };
    const aborted = () => fail(signal.reason);
    const finish = (text: string) => {
      if (over) return;
      stop();
      out.enqueue({ type: "final", text });
      out.close();
    };
    const heard = new ReadableStream<Heard>({
      start: (controller) => void (out = controller),
      cancel: () => {
        if (!over) stop();
      },
    });

    async function send() {
      let bytes = 0;
      for (;;) {
        const { done, value } = await sound.read();
        if (over) return;
        if (done) break;
        bytes += value.byteLength;
        socket.send(wire.audio(value));
        while (!over && socket.bufferedAmount > MOST_WAITING)
          await new Promise((next) => setTimeout(next, 20));
      }
      if (bytes === 0) return finish("");
      for (const message of wire.end(bytes)) socket.send(message);
    }

    socket.addEventListener("open", () => {
      if (hello !== undefined && !over) socket.send(hello);
    });
    socket.addEventListener("message", ({ data }) => {
      if (over) return;
      try {
        const event = wire.read(messageOf(data));
        if (!event) return;
        if (event.type === "ready") {
          if (ready) return;
          ready = true;
          resolve(heard);
          send().catch(fail);
        } else if (event.type === "final") finish(event.text);
        else if (event.text !== last) {
          last = event.text;
          out.enqueue(event);
        }
      } catch (error) {
        fail(error);
      }
    });
    socket.addEventListener("error", (event) => {
      const { message } = event as ErrorEvent;
      const status = /^Unexpected server response: (\d{3})$/.exec(message)?.[1];
      fail(new SpeechError(status ? failureOf(Number(status)) : "unreachable", status));
    });
    socket.addEventListener("close", ({ code }) =>
      fail(new SpeechError("unreachable", `closed ${code}`)),
    );
    if (signal.aborted) aborted();
    else signal.addEventListener("abort", aborted);
  });
}

function messageOf(data: unknown): Record<string, unknown> {
  const text = typeof data === "string" ? data : new TextDecoder().decode(data as Buffer);
  try {
    return record(JSON.parse(text));
  } catch {
    return {};
  }
}
