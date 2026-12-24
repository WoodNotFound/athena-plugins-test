import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { publicKeyText } from "@phi-ai/athena-plugin-sdk/package-format";

const script = fileURLToPath(new URL("./generate-key.mts", import.meta.url));
const run = (...args: string[]) =>
  spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });

test("the private key goes to a file only its owner can read, and is not shown", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "generate-key-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, "primary.pem");
  const made = run("primary", "--out", out);
  assert.equal(made.status, 0, made.stderr);
  assert.equal(statSync(out).mode & 0o777, 0o600);
  const pem = readFileSync(out, "utf8");
  const key = createPrivateKey(pem);
  assert.equal(key.asymmetricKeyType, "ed25519");
  assert.equal(made.stdout, `primary public key: ${publicKeyText(createPublicKey(key))}\n`);
  for (const line of pem.trim().split("\n").slice(1, -1))
    assert.ok(!(made.stdout + made.stderr).includes(line));

  const again = run("primary", "--out", out);
  assert.equal(again.status, 1);
  assert.match(again.stderr, /already exists/);
  assert.equal(readFileSync(out, "utf8"), pem);
});

test("it needs a known name and a file", () => {
  for (const args of [[], ["primary"], ["third", "--out", "/dev/null"]])
    assert.equal(run(...args).status, 2);
});
