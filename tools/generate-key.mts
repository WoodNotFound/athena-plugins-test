/**
 * Makes one of the two keys the packages and the list are signed with:
 *
 *   node tools/generate-key.mts primary --out ~/athena-plugin-primary.pem
 *
 * The private key goes to the file alone; the public one is printed.
 */
import { generateKeyPairSync } from "node:crypto";
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: "string" } },
});
const [name] = positionals;
if (positionals.length !== 1 || (name !== "primary" && name !== "backup") || !values.out) {
  console.error("Usage: node generate-key.mts <primary|backup> --out <file>");
  process.exit(2);
}

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
try {
  writeFileSync(
    values.out,
    privateKey.export({ type: "pkcs8", format: "pem" }),
    // Never over a file that is there: it may be the only copy of a key.
    { flag: "wx", mode: 0o600 },
  );
} catch (error) {
  const { code } = error as NodeJS.ErrnoException;
  console.error(
    code === "EEXIST"
      ? `${values.out} already exists; nothing was written.`
      : `Could not write ${values.out}: ${code}`,
  );
  process.exit(1);
}
const text = publicKey.export({ type: "spki", format: "der" });
console.log(`${name} public key: ${text.toString("base64")}`);
