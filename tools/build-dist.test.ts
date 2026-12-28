import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { stepBundle, STEPS } from "./build-dist.mts";

for (const step of STEPS)
  test(`${step} is one file that needs nothing beside it`, async (t) => {
    const text = await stepBundle(step);
    assert.equal(await stepBundle(step), text);
    const imports = [...text.matchAll(/^import .*?from "([^"]+)";$/gm)].map(([, name]) =>
      name!.replace(/^node:/, ""),
    );
    assert.ok(imports.length);
    assert.deepEqual(
      imports.filter((name) => !builtinModules.includes(name)),
      [],
    );
    // The license of what is in it asks to be there too.
    assert.match(text, /^\/\/ fflate \d[^]*?^\/\/ Permission is hereby granted/m);

    const folder = await mkdtemp(path.join(tmpdir(), "step-"));
    t.after(() => rm(folder, { recursive: true, force: true }));
    const file = path.join(folder, `${step}.mjs`);
    await writeFile(file, text);
    const { PLUGIN_SIGNING_KEY: _, ...env } = process.env;
    // Only its own main part runs, not one of what it imports. One that did
    // nothing would end well, and a release with it.
    for (const args of [[], [folder]])
      await assert.rejects(promisify(execFile)(process.execPath, [file, ...args], { env }), {
        code: 2,
        stderr:
          step === "sign" ? /^Usage: PLUGIN_SIGNING_KEY=[^\n]*\n$/ : /^Usage: publish [^\n]*\n$/,
      });
  });
