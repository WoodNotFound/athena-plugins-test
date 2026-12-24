/**
 * How a plugin package and the list of plugins are signed. Athena checks what
 * the publishing tools here write, so both use this file.
 *
 * A package is a ZIP whose comment holds the signature:
 * `{"format":1,"key":"primary","signature":"<base64>"}`. The signature covers
 * the prefix `athenapkg-v1`, a zero byte, and the whole ZIP as it is without a
 * comment. The list is `{"key","signature","index"}`, where `index` is the
 * list's own JSON as text, and the signature covers the bytes of that text.
 * With the prefix neither signature can stand in for the other.
 */
import { createPublicKey, sign, verify, type KeyObject } from "node:crypto";

/** `backup` is for the day `primary` is lost. */
export type KeyName = "primary" | "backup";
/** Ed25519 public keys: SPKI in base64. An empty one matches no signature. */
export type PublicKeys = Readonly<Record<KeyName, string>>;
export type PackageSignature =
  | { state: "signed"; key: KeyName }
  /** The archive has no comment. */
  | { state: "unsigned" }
  /** A wrong signature, a comment that is not ours, or no sound archive. */
  | { state: "invalid" };

export const MAX_PACKAGE_BYTES = 64 * 1024 * 1024;
export const MAX_PACKAGE_FILES = 10_000;
export const MAX_INDEX_BYTES = 5 * 1024 * 1024;

const PREFIX = Buffer.from("athenapkg-v1\0");
const END = Buffer.from("PK\x05\x06");
const END_BYTES = 22;

export class IndexError extends Error {
  override readonly name = "IndexError";
  constructor(readonly code: "too_large" | "malformed" | "bad_signature") {
    super(code);
  }
}

export function checkPackage(zip: Uint8Array, keys: PublicKeys): PackageSignature {
  const parts = splitPackage(zip);
  if (!parts) return { state: "invalid" };
  if (!parts.comment.length) return { state: "unsigned" };
  const found = readComment(parts.comment);
  return found && isSignedBy(keys[found.key], parts.signed, found.signature)
    ? { state: "signed", key: found.key }
    : { state: "invalid" };
}

/** The package with its signature. The same package gives the same bytes. */
export function signPackage(zip: Uint8Array, key: KeyName, privateKey: KeyObject): Uint8Array {
  const parts = splitPackage(zip);
  if (!parts) throw new Error("not a package: the ZIP has no clean end");
  if (parts.comment.length) throw new Error("the ZIP already has a comment");
  const comment = commentOf(key, signWith(privateKey, parts.signed));
  const signed = Buffer.concat([zip, comment]);
  signed.writeUInt16LE(comment.length, zip.length - 2);
  return signed;
}

/** The package as it was before it was signed. */
export function withoutSignature(zip: Uint8Array): Uint8Array {
  const parts = splitPackage(zip);
  if (!parts) throw new Error("not a package: the ZIP has no clean end");
  return parts.signed.subarray(PREFIX.length);
}

/** Throws an IndexError for a list that is not to be used. */
export function openIndex(envelope: string, keys: PublicKeys): { key: KeyName; index: unknown } {
  if (Buffer.byteLength(envelope) > MAX_INDEX_BYTES) throw new IndexError("too_large");
  const { key, signature, index } = (parseJson(envelope) ?? {}) as Record<string, unknown>;
  if (!isKeyName(key) || typeof signature !== "string" || typeof index !== "string")
    throw new IndexError("malformed");
  if (!isSignedBy(keys[key], Buffer.from(index), Buffer.from(signature, "base64")))
    throw new IndexError("bad_signature");
  const content = parseJson(index);
  if (content === undefined) throw new IndexError("malformed");
  return { key, index: content };
}

export function sealIndex(index: string, key: KeyName, privateKey: KeyObject): string {
  const signature = signWith(privateKey, Buffer.from(index));
  const envelope = JSON.stringify({
    key,
    signature: signature.toString("base64"),
    index,
  });
  if (Buffer.byteLength(envelope) > MAX_INDEX_BYTES) throw new IndexError("too_large");
  return envelope;
}

/** A public key as `PublicKeys` has it. */
export function publicKeyText(key: KeyObject): string {
  return key.export({ type: "spki", format: "der" }).toString("base64");
}

/**
 * The comment, and the bytes a signature covers. Undefined when the archive
 * does not run from the first byte to the last, or could be read in two ways.
 */
function splitPackage(zip: Uint8Array): { comment: Buffer; signed: Buffer } | undefined {
  const bytes = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = bytes.lastIndexOf(END);
  const comment = end + END_BYTES;
  if (end < 0 || comment > bytes.length) return undefined;
  const start = bytes.readUInt32LE(end + 16);
  const length = bytes.readUInt32LE(end + 12);
  if (
    comment + bytes.readUInt16LE(end + 20) !== bytes.length ||
    // Something stands before the archive, or this end is not its own.
    start + length !== end
  )
    return undefined;
  const signed = Buffer.concat([PREFIX, bytes.subarray(0, comment)]);
  signed.writeUInt16LE(0, signed.length - 2);
  return { comment: bytes.subarray(comment), signed };
}

const commentOf = (key: KeyName, signature: Buffer): Buffer =>
  Buffer.from(JSON.stringify({ format: 1, key, signature: signature.toString("base64") }));

/** Only a comment written exactly as `commentOf` writes it is read. */
function readComment(comment: Buffer): { key: KeyName; signature: Buffer } | undefined {
  const { key, signature } = (parseJson(comment.toString()) ?? {}) as Record<string, unknown>;
  if (!isKeyName(key) || typeof signature !== "string") return undefined;
  const bytes = Buffer.from(signature, "base64");
  return commentOf(key, bytes).equals(comment) ? { key, signature: bytes } : undefined;
}

const isKeyName = (value: unknown): value is KeyName => value === "primary" || value === "backup";

function isSignedBy(key: string, data: Buffer, signature: Buffer): boolean {
  return (
    key !== "" &&
    verify(
      null,
      data,
      createPublicKey({
        key: Buffer.from(key, "base64"),
        type: "spki",
        format: "der",
      }),
      signature,
    )
  );
}

function signWith(privateKey: KeyObject, data: Buffer): Buffer {
  if (privateKey.asymmetricKeyType !== "ed25519")
    throw new Error("an Ed25519 private key is needed");
  return sign(null, data, privateKey);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
