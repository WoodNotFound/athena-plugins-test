import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkFiles } from "./check-files.mts";

test("console and what looks like a key are found, and nothing else", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "check-files-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const log = 'console.debug("x");';
  // Put together here, or this file would be found itself.
  const key = (start: string, length: number) => start + "aB3".repeat(length);
  const files: Record<string, [string, RegExp?]> = {
    "shared/a.ts": [log, /console/],
    "sdk/src/b.ts": ["console\n  .warn(1)", /console/],
    "plugins/one/src/c.ts": [log, /console/],
    "plugins/one/src/c.test.ts": [log],
    "test-support/d.ts": [log],
    "tools/e.mts": [log],
    "README.md": [log],
    "node_modules/f/index.js": [log],
    "docs/g.md": [`sk-${"x".repeat(8)} and sk-test`],
    "docs/h.md": [key("sk-", 12), /OpenAI/],
    "docs/i.json": [key("ghp_", 12), /GitHub/],
    "docs/j.txt": [`-----BEGIN PRIVATE ${"KEY"}-----\n${key("", 10)}`, /private key/],
    "tools/k.test.ts": [key("AIza", 12).slice(0, 39), /Google/],
  };
  for (const [name, [text]] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await writeFile(path.join(root, name), text);
  }
  const found = await checkFiles(root);
  assert.deepEqual(
    found.map(({ plugin }) => plugin).sort(),
    Object.keys(files)
      .filter((name) => files[name]![1])
      .sort(),
  );
  for (const { plugin, problem } of found) assert.match(problem, files[plugin]![1]!);
});
