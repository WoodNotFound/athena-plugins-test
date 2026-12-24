import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { decodeFrame, encodeFrame, FRAME_DATA, headerOf, type Frame } from "./frame";

describe("pbbp2 frames", () => {
  it("round-trips every field, 64-bit ids included", () => {
    const frame: Frame = {
      seqId: 2n ** 63n + 5n,
      logId: 2n ** 64n - 1n,
      service: 33,
      method: FRAME_DATA,
      headers: [
        { key: "type", value: "event" },
        { key: "message_id", value: "msg-1" },
        { key: "trace", value: "中文" },
      ],
      payloadEncoding: "json",
      payloadType: "event",
      payload: new TextEncoder().encode('{"a":1}'),
      logIdNew: "log-new",
    };
    assert.deepEqual(decodeFrame(encodeFrame(frame)), frame);
  });

  it("keeps an empty payload apart from no payload", () => {
    const base: Frame = {
      seqId: 0n,
      logId: 0n,
      service: 0,
      method: 0,
      headers: [],
    };
    const empty = decodeFrame(encodeFrame({ ...base, payload: new Uint8Array() }));
    assert.equal(empty.payload?.byteLength, 0);
    const none = decodeFrame(encodeFrame(base));
    assert.equal(none.payload, undefined);
    assert.deepEqual(none, base);
  });

  it("writes the four required numbers even when zero, as the SDK does", () => {
    const bytes = encodeFrame({
      seqId: 0n,
      logId: 0n,
      service: 0,
      method: 0,
      headers: [],
    });
    assert.deepEqual([...bytes], [8, 0, 16, 0, 24, 0, 32, 0]);
  });

  it("sign-extends a negative int32 and reads it back", () => {
    const frame: Frame = {
      seqId: 1n,
      logId: 2n,
      service: -1,
      method: 0,
      headers: [],
    };
    const bytes = encodeFrame(frame);
    // tag 24 then ten varint bytes for -1
    assert.equal(bytes.length, 2 + 2 + 11 + 2);
    assert.equal(decodeFrame(bytes).service, -1);
  });

  it("skips fields it does not know", () => {
    const known = encodeFrame({
      seqId: 7n,
      logId: 0n,
      service: 1,
      method: 1,
      headers: [{ key: "type", value: "ping" }],
    });
    // field 15 varint 300, field 14 bytes "xy", field 13 fixed32, field 12 fixed64
    const extra = [120, 0xac, 0x02, 114, 2, 120, 121, 109, 1, 2, 3, 4, 97, 1, 2, 3, 4, 5, 6, 7, 8];
    const frame = decodeFrame(Uint8Array.from([...known, ...extra]));
    assert.equal(frame.seqId, 7n);
    assert.equal(headerOf(frame, "type"), "ping");
  });

  it("refuses a truncated frame", () => {
    const bytes = encodeFrame({
      seqId: 1n,
      logId: 1n,
      service: 1,
      method: 1,
      headers: [],
      payload: new Uint8Array(10),
    });
    assert.throws(() => decodeFrame(bytes.slice(0, bytes.length - 3)), RangeError);
  });
});
