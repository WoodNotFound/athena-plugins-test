/**
 * The frame Feishu's long connection carries, `pbbp2.Frame`, read and written
 * by hand: the official SDK (`@larksuiteoapi/node-sdk`) ships protobufjs for
 * this one nine-field message, and the bot needs nothing else from it.
 *
 * Field numbers and wire types follow the SDK's generated `pbbp2` codec:
 * 1 SeqID uint64, 2 LogID uint64, 3 service int32, 4 method int32,
 * 5 headers (repeated Header { 1 key, 2 value }), 6 payload_encoding,
 * 7 payload_type, 8 payload bytes, 9 LogIDNew. The ids are 64-bit and are
 * echoed back in an ack, so they are kept as `bigint`, never as a number.
 */

/** `method` of a control frame (ping, pong). */
export const FRAME_CONTROL = 0;
/** `method` of a data frame (an event, a card callback). */
export const FRAME_DATA = 1;

export interface FrameHeader {
  key: string;
  value: string;
}

export interface Frame {
  seqId: bigint;
  logId: bigint;
  service: number;
  method: number;
  headers: FrameHeader[];
  payloadEncoding?: string;
  payloadType?: string;
  payload?: Uint8Array;
  logIdNew?: string;
}

const WIRE_VARINT = 0;
const WIRE_FIXED64 = 1;
const WIRE_BYTES = 2;
const WIRE_FIXED32 = 5;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

class Writer {
  readonly #parts: number[] = [];

  varint(value: bigint): void {
    let rest = BigInt.asUintN(64, value);
    while (rest >= 0x80n) {
      this.#parts.push(Number(rest & 0x7fn) | 0x80);
      rest >>= 7n;
    }
    this.#parts.push(Number(rest));
  }

  tag(field: number, wire: number): void {
    this.varint(BigInt((field << 3) | wire));
  }

  bytes(field: number, value: Uint8Array): void {
    this.tag(field, WIRE_BYTES);
    this.varint(BigInt(value.byteLength));
    for (const byte of value) this.#parts.push(byte);
  }

  string(field: number, value: string): void {
    this.bytes(field, encoder.encode(value));
  }

  finish(): Uint8Array {
    return Uint8Array.from(this.#parts);
  }
}

class Reader {
  #offset = 0;

  constructor(private readonly buffer: Uint8Array) {}

  get done(): boolean {
    return this.#offset >= this.buffer.byteLength;
  }

  varint(): bigint {
    let result = 0n;
    let shift = 0n;
    for (;;) {
      if (this.#offset >= this.buffer.byteLength || shift > 63n) {
        throw new RangeError("feishu-frame: a varint runs past the frame");
      }
      const byte = this.buffer[this.#offset++]!;
      result |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return BigInt.asUintN(64, result);
      shift += 7n;
    }
  }

  bytes(): Uint8Array {
    const length = Number(this.varint());
    const end = this.#offset + length;
    if (end > this.buffer.byteLength) {
      throw new RangeError("feishu-frame: a field runs past the frame");
    }
    const value = this.buffer.slice(this.#offset, end);
    this.#offset = end;
    return value;
  }

  skip(wire: number): void {
    if (wire === WIRE_VARINT) this.varint();
    else if (wire === WIRE_BYTES) this.bytes();
    else if (wire === WIRE_FIXED64) this.#advance(8);
    else if (wire === WIRE_FIXED32) this.#advance(4);
    else throw new RangeError(`feishu-frame: unknown wire type ${wire}`);
  }

  #advance(count: number): void {
    if (this.#offset + count > this.buffer.byteLength) {
      throw new RangeError("feishu-frame: a field runs past the frame");
    }
    this.#offset += count;
  }
}

function encodeHeader(header: FrameHeader): Uint8Array {
  const writer = new Writer();
  writer.string(1, header.key);
  writer.string(2, header.value);
  return writer.finish();
}

function decodeHeader(bytes: Uint8Array): FrameHeader {
  const reader = new Reader(bytes);
  const header: FrameHeader = { key: "", value: "" };
  while (!reader.done) {
    const tag = Number(reader.varint());
    const field = tag >>> 3;
    const wire = tag & 7;
    if (field === 1 && wire === WIRE_BYTES) header.key = decoder.decode(reader.bytes());
    else if (field === 2 && wire === WIRE_BYTES) header.value = decoder.decode(reader.bytes());
    else reader.skip(wire);
  }
  return header;
}

export function encodeFrame(frame: Frame): Uint8Array {
  const writer = new Writer();
  // The four numbers are proto2 `required`: always written, zero included.
  writer.tag(1, WIRE_VARINT);
  writer.varint(frame.seqId);
  writer.tag(2, WIRE_VARINT);
  writer.varint(frame.logId);
  writer.tag(3, WIRE_VARINT);
  // int32 is sign-extended to 64 bits on the wire.
  writer.varint(BigInt(frame.service | 0));
  writer.tag(4, WIRE_VARINT);
  writer.varint(BigInt(frame.method | 0));
  for (const header of frame.headers) writer.bytes(5, encodeHeader(header));
  if (frame.payloadEncoding !== undefined) writer.string(6, frame.payloadEncoding);
  if (frame.payloadType !== undefined) writer.string(7, frame.payloadType);
  if (frame.payload !== undefined) writer.bytes(8, frame.payload);
  if (frame.logIdNew !== undefined) writer.string(9, frame.logIdNew);
  return writer.finish();
}

export function decodeFrame(bytes: Uint8Array): Frame {
  const reader = new Reader(bytes);
  const frame: Frame = {
    seqId: 0n,
    logId: 0n,
    service: 0,
    method: 0,
    headers: [],
  };
  while (!reader.done) {
    const tag = Number(reader.varint());
    const field = tag >>> 3;
    const wire = tag & 7;
    // A field with an unexpected wire type is skipped, as protobuf does.
    const expected = field >= 1 && field <= 4 ? WIRE_VARINT : WIRE_BYTES;
    switch (wire === expected ? field : 0) {
      case 1:
        frame.seqId = reader.varint();
        break;
      case 2:
        frame.logId = reader.varint();
        break;
      case 3:
        frame.service = Number(BigInt.asIntN(32, reader.varint()));
        break;
      case 4:
        frame.method = Number(BigInt.asIntN(32, reader.varint()));
        break;
      case 5:
        frame.headers.push(decodeHeader(reader.bytes()));
        break;
      case 6:
        frame.payloadEncoding = decoder.decode(reader.bytes());
        break;
      case 7:
        frame.payloadType = decoder.decode(reader.bytes());
        break;
      case 8:
        frame.payload = reader.bytes();
        break;
      case 9:
        frame.logIdNew = decoder.decode(reader.bytes());
        break;
      default:
        reader.skip(wire);
    }
  }
  return frame;
}

/** A header's value, or undefined. */
export function headerOf(frame: Frame, key: string): string | undefined {
  return frame.headers.find((header) => header.key === key)?.value;
}
