import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { SpeechError } from "@phi-ai/athena-plugin-sdk/model-provider";
import { allOf, soundOf, VendorSocket } from "../../test-support/vendor-socket";
import { hearOverSocket, type LiveWire } from "./live-socket";

const wire = (): LiveWire => ({
  audio: (chunk) => chunk,
  end: (bytes) => [JSON.stringify({ end: bytes })],
  read: (message) => {
    if (message.failed) throw new SpeechError("quota", "over");
    return message.type ? (message as never) : undefined;
  },
});
const socketOf = () => new VendorSocket("wss://vendor.test/live", [], {});
const asked = (
  socket: VendorSocket,
  audio = soundOf(new Uint8Array(4), new Uint8Array(6)),
  signal = new AbortController().signal,
) => hearOverSocket(socket as unknown as WebSocket, { audio, signal, hello: "hello" }, wire());
const code = (expected: string) => (error: unknown) =>
  error instanceof SpeechError && error.code === expected;

test("sound waits until the vendor is ready, and the final text ends it", async () => {
  const socket = socketOf();
  const heard = asked(socket);
  socket.open();
  await setImmediate();
  assert.deepEqual(socket.sent, ["hello"]);
  socket.says({ type: "ready" });
  const words = allOf(await heard);
  await setImmediate();
  assert.deepEqual(socket.sent.slice(1), [
    new Uint8Array(4),
    new Uint8Array(6),
    JSON.stringify({ end: 10 }),
  ]);
  socket.says({ type: "partial", text: "Good" });
  // Said again to keep the connection open: nothing new.
  socket.says({ type: "partial", text: "Good" });
  socket.says({ other: true });
  socket.says({ type: "final", text: "Good day." }, true);
  assert.deepEqual(await words, [
    { type: "partial", text: "Good" },
    { type: "final", text: "Good day." },
  ]);
  assert.equal(socket.readyState, 3);
});

test("silence that never came is no question to a vendor", async () => {
  const socket = socketOf();
  const heard = asked(socket, soundOf());
  socket.open();
  socket.says({ type: "ready" });
  assert.deepEqual(await allOf(await heard), [{ type: "final", text: "" }]);
  assert.deepEqual(socket.sent, ["hello"]);
});

test("a vendor that does not let it in says why by its status", async () => {
  for (const [status, expected] of [
    [401, "key_rejected"],
    [403, "key_rejected"],
    [402, "quota"],
    [429, "quota"],
    [400, "refused"],
    [503, "unreachable"],
  ] as const) {
    const socket = socketOf();
    const heard = asked(socket);
    socket.refused(status);
    await assert.rejects(heard, code(expected), String(status));
  }
});

test("what the vendor finds wrong, and a lost connection, end what is heard", async () => {
  for (const [end, expected] of [
    [(socket: VendorSocket) => socket.says({ failed: true }), "quota"],
    [(socket: VendorSocket) => socket.closed(1011), "unreachable"],
  ] as const) {
    const socket = socketOf();
    const heard = asked(socket);
    socket.open();
    socket.says({ type: "ready" });
    const words = allOf(await heard);
    end(socket);
    await assert.rejects(words, code(expected));
    assert.equal(socket.readyState, 3);
  }
});

test("stopped, it lets go of the socket and the sound", async () => {
  const stops = [
    async (controller: AbortController) => controller.abort(),
    async (_: AbortController, heard: ReadableStream) => heard.cancel(),
  ];
  for (const stop of stops) {
    let released = false;
    const audio = new ReadableStream<Uint8Array>({
      cancel: () => void (released = true),
    });
    const controller = new AbortController();
    const socket = socketOf();
    const heard = asked(socket, audio, controller.signal);
    socket.open();
    socket.says({ type: "ready" });
    await stop(controller, await heard);
    await setImmediate();
    assert.equal(socket.readyState, 3);
    assert.equal(released, true);
  }
  // Stopped before the vendor was ready.
  const controller = new AbortController();
  const socket = socketOf();
  const heard = asked(socket, soundOf(), controller.signal);
  controller.abort();
  await assert.rejects(heard, { name: "AbortError" });
  assert.equal(socket.readyState, 3);
});
