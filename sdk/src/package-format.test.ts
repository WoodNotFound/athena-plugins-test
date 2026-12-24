import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { crc32 } from "node:zlib";

import {
  checkPackage,
  IndexError,
  MAX_INDEX_BYTES,
  openIndex,
  publicKeyText,
  sealIndex,
  signPackage,
  withoutSignature,
  type KeyName,
} from "./package-format";

const pair = () => generateKeyPairSync("ed25519");
const primary = pair();
const backup = pair();
const stranger = pair();
const keys = {
  primary: publicKeyText(primary.publicKey),
  backup: publicKeyText(backup.publicKey),
};

/** A ZIP of stored files, written out by hand. */
function zipOf(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const fixed = Buffer.alloc(26);
    fixed.writeUInt16LE(20, 0);
    fixed.writeUInt16LE(0x21, 8);
    fixed.writeUInt32LE(crc32(data), 10);
    fixed.writeUInt32LE(data.length, 14);
    fixed.writeUInt32LE(data.length, 18);
    fixed.writeUInt16LE(name.length, 22);
    const local = Buffer.concat([Buffer.from("PK\x03\x04"), fixed, Buffer.from(name), data]);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    central.push(
      Buffer.concat([Buffer.from("PK\x01\x02\x14\x00"), fixed, tail, Buffer.from(name)]),
    );
    locals.push(local);
    offset += local.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", "latin1");
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const files = { "athena-plugin.json": "{}", "index.mjs": "export {};" };
const zip = zipOf(files);
const signed = Buffer.from(signPackage(zip, "primary", primary.privateKey));
const state = (bytes: Uint8Array) => checkPackage(bytes, keys);
const invalid = { state: "invalid" };

/** The same archive with other bytes for its comment. */
function withComment(comment: string | Buffer, base = zip): Buffer {
  const bytes = Buffer.concat([base, Buffer.from(comment)]);
  bytes.writeUInt16LE(Buffer.from(comment).length, base.length - 2);
  return bytes;
}
const ownComment = () => JSON.parse(signed.subarray(zip.length).toString());

test("a package is signed over all of it but its comment, always the same", () => {
  assert.deepEqual(state(zip), { state: "unsigned" });
  assert.deepEqual(state(signed), { state: "signed", key: "primary" });
  assert.deepEqual(Buffer.from(signPackage(zip, "primary", primary.privateKey)), signed);
  assert.deepEqual(state(signPackage(zip, "backup", backup.privateKey)), {
    state: "signed",
    key: "backup",
  });
  const comment = ownComment();
  assert.deepEqual(Object.keys(comment), ["format", "key", "signature"]);
  assert.equal(comment.format, 1);
  assert.equal(comment.key, "primary");
  assert.equal(
    comment.signature,
    sign(null, Buffer.concat([Buffer.from("athenapkg-v1\0"), zip]), primary.privateKey).toString(
      "base64",
    ),
  );
});

test("the signature is found in a view of a larger buffer too", () => {
  const larger = Buffer.concat([Buffer.alloc(7, 1), signed, Buffer.alloc(9)]);
  const view = new Uint8Array(larger.buffer, larger.byteOffset + 7, signed.length);
  assert.deepEqual(state(view), { state: "signed", key: "primary" });
});

test("a package without its comment is an unsigned one", () => {
  const bare = Buffer.from(signed.subarray(0, zip.length));
  bare.writeUInt16LE(0, bare.length - 2);
  assert.deepEqual(state(bare), { state: "unsigned" });
  assert.deepEqual(Buffer.from(withoutSignature(signed)), zip);
  assert.deepEqual(Buffer.from(withoutSignature(zip)), zip);
  assert.throws(() => withoutSignature(Buffer.from("not an archive")));
});

test("no byte of a signed package can change", () => {
  for (let at = 0; at < signed.length; at++) {
    const changed = Buffer.from(signed);
    changed[at]! ^= 1;
    assert.deepEqual(state(changed), invalid, `byte ${at}`);
  }
});

test("a signature does not fit another package", () => {
  const comment = signed.subarray(zip.length);
  for (const other of [
    zipOf({ "athena-plugin.json": "{}", "other.mjs": "export {};" }),
    zipOf({ ...files, "more.txt": "" }),
    // The two files with each other's content.
    zipOf({ "athena-plugin.json": "export {};", "index.mjs": "{}" }),
  ])
    assert.deepEqual(state(withComment(comment, other)), invalid);
});

test("only the two known keys count, each under its own name", () => {
  const by = (key: KeyName, privateKey: KeyObject) => state(signPackage(zip, key, privateKey));
  assert.deepEqual(by("primary", stranger.privateKey), invalid);
  assert.deepEqual(by("primary", backup.privateKey), invalid);
  assert.deepEqual(by("backup", primary.privateKey), invalid);
});

test("a list's signature does not make a package", () => {
  // Someone gets a list signed whose text is the archive.
  const { signature } = JSON.parse(
    sealIndex(zip.toString("latin1"), "primary", primary.privateKey),
  );
  for (const taken of [signature, sign(null, zip, primary.privateKey).toString("base64")])
    assert.deepEqual(
      state(withComment(JSON.stringify({ ...ownComment(), signature: taken }))),
      invalid,
    );
});

test("a comment that is not ours is refused, not ignored", () => {
  const own = ownComment();
  const text = JSON.stringify(own);
  for (const comment of [
    "made with zip",
    "{}",
    "null",
    "[]",
    JSON.stringify({ ...own, format: 2 }),
    JSON.stringify({ ...own, format: "1" }),
    JSON.stringify({ ...own, key: "third" }),
    JSON.stringify({ ...own, key: "constructor" }),
    JSON.stringify({ ...own, key: undefined }),
    JSON.stringify({ ...own, signature: 1 }),
    JSON.stringify({ ...own, signature: "" }),
    // The same signature written another way.
    JSON.stringify({ ...own, signature: own.signature.replace(/=+$/, "") }),
    JSON.stringify({ ...own, more: 1 }),
    ` ${text}`,
    `${text}\n`,
    text.replace('"primary"', '"\\u0070rimary"'),
    Buffer.concat([Buffer.from(text), Buffer.from([0xff])]),
  ])
    assert.deepEqual(state(withComment(comment)), invalid, String(comment));
  assert.deepEqual(state(withComment(text)), {
    state: "signed",
    key: "primary",
  });
});

test("nothing may stand before, after or inside the archive's end", () => {
  const before = Buffer.concat([Buffer.from("#!/bin/sh\n"), signed]);
  assert.deepEqual(state(before), invalid);
  assert.deepEqual(state(Buffer.concat([Buffer.from("x"), zip])), invalid);
  assert.deepEqual(state(Buffer.concat([signed, Buffer.from("x")])), invalid);
  assert.deepEqual(state(Buffer.concat([zip, Buffer.from("x")])), invalid);
  assert.deepEqual(state(withComment("PK\x05\x06")), invalid);
  // A whole second end in the comment: which of them holds is not clear.
  assert.deepEqual(state(withComment(zipOf({}))), invalid);
  assert.deepEqual(state(withComment(zip)), invalid);
  for (const bytes of ["", "PK\x05\x06", "not an archive"])
    assert.deepEqual(state(Buffer.from(bytes)), invalid);
  assert.deepEqual(state(signed.subarray(0, -1)), invalid);
});

test("only a clean archive can be signed, with the right kind of key", () => {
  const key = primary.privateKey;
  assert.throws(() => signPackage(signed, "primary", key), /comment/);
  assert.throws(() => signPackage(withComment("x"), "primary", key), /comment/);
  assert.throws(() => signPackage(Buffer.from("not an archive"), "primary", key), /not a package/);
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  assert.throws(() => signPackage(zip, "primary", rsa), /Ed25519/);
  assert.throws(() => sealIndex("{}", "primary", rsa), /Ed25519/);
});

test("a signed package is still a ZIP to other programs", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "package-format-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "renamed by hand.athenapkg");
  writeFileSync(file, signed);
  execFileSync("unzip", ["-t", file], { stdio: "pipe" });
  if (process.platform === "darwin") {
    execFileSync("ditto", ["-x", "-k", file, path.join(dir, "out")]);
    assert.equal(readFileSync(path.join(dir, "out", "index.mjs"), "utf8"), files["index.mjs"]);
  }
});

const index = JSON.stringify({ schemaVersion: 1, serial: 4, name: "列表" });
const refused = (envelope: string, code: IndexError["code"]) =>
  assert.throws(
    () => openIndex(envelope, keys),
    (error) => error instanceof IndexError && error.name === "IndexError" && error.code === code,
    envelope.slice(0, 80),
  );

test("a list opens with the key it names", () => {
  for (const [key, { privateKey }] of [
    ["primary", primary],
    ["backup", backup],
  ] as const)
    assert.deepEqual(openIndex(sealIndex(index, key, privateKey), keys), {
      key,
      index: JSON.parse(index),
    });
});

test("a list that was changed or signed by another does not open", () => {
  const envelope = sealIndex(index, "primary", primary.privateKey);
  refused(envelope.replace("4", "5"), "bad_signature");
  refused(envelope.replace('"primary"', '"backup"'), "bad_signature");
  refused(sealIndex(index, "primary", stranger.privateKey), "bad_signature");
  // A package's signature is over other bytes.
  refused(JSON.stringify({ ...ownComment(), index: zip.toString("latin1") }), "bad_signature");
});

test("a list's content is read only once its signature is right", () => {
  const envelope = JSON.parse(sealIndex("not json", "primary", primary.privateKey));
  refused(JSON.stringify(envelope), "malformed");
  refused(JSON.stringify({ ...envelope, index: "still not json" }), "bad_signature");
});

test("what is no list at all is malformed", () => {
  const { key, signature } = JSON.parse(sealIndex(index, "primary", primary.privateKey));
  for (const envelope of [
    "",
    "<html>",
    "null",
    "[]",
    "{}",
    JSON.stringify({ key, signature }),
    JSON.stringify({ key: "third", signature, index }),
    JSON.stringify({ key: "toString", signature, index }),
    JSON.stringify({ key, signature: 1, index }),
    JSON.stringify({ key, signature, index: JSON.parse(index) }),
  ])
    refused(envelope, "malformed");
});

test("a list over 5 MB is neither opened nor written", () => {
  assert.equal(MAX_INDEX_BYTES, 5 * 1024 * 1024);
  const { privateKey } = primary;
  // Bytes count, not characters.
  const large = JSON.stringify("列".repeat(Math.ceil(MAX_INDEX_BYTES / 3)));
  assert.throws(() => sealIndex(large, "primary", privateKey), {
    code: "too_large",
  });
  refused(large, "too_large");
  const fits = JSON.stringify("x".repeat(MAX_INDEX_BYTES - 1000));
  assert.equal(openIndex(sealIndex(fits, "primary", privateKey), keys).index, JSON.parse(fits));
});
