import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bundlePlugin } from "./bundle.mts";

const plugins = fileURLToPath(new URL("../plugins/", import.meta.url));

async function folder(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), "bundle-plugin-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const manifest = {
  manifestVersion: 1,
  id: "test.bundle.fixture",
  version: "1.2.3",
  engines: { athenaPluginApi: "^1.0.0" },
  meta: { name: { en: "Fixture" } },
  main: "provider.js",
  contributes: { providers: [] },
};

async function fixture(t: TestContext, code: string, files = {}) {
  const root = await folder(t);
  const source = path.join(root, "source");
  await mkdir(path.join(source, "src"), { recursive: true });
  for (const [name, text] of Object.entries({
    "athena-plugin.json": JSON.stringify(manifest),
    "src/index.ts": code,
    "README.md": "# Fixture",
    ...files,
  })) {
    await mkdir(path.dirname(path.join(source, name)), { recursive: true });
    await writeFile(path.join(source, name), text as string);
  }
  return { source, target: path.join(root, "target") };
}

for (const name of ["deepseek", "bedrock", "openai-compatible"])
  test(`${name} becomes one file that imports nothing but Node`, async (t) => {
    const target = path.join(await folder(t), "out");
    const built = await bundlePlugin(path.join(plugins, name), target);
    const written = JSON.parse(await readFile(path.join(target, "athena-plugin.json"), "utf8"));
    assert.equal(written.main, "index.mjs");
    assert.equal(built.id, written.id);
    assert.equal(built.version, written.version);
    assert.ok(built.inputs.some((file) => file.endsWith("/src/provider.ts")));
    assert.deepEqual((await readdir(target)).sort(), [
      "README.md",
      "README.zh_CN.md",
      "athena-plugin.json",
      "icon.svg",
      "index.mjs",
    ]);
    const code = await readFile(path.join(target, "index.mjs"), "utf8");
    const imported = [...code.matchAll(/^(?:import|export)\b[^"';]*?["']([^"']+)["']/gm)].map(
      (match) => match[1]!,
    );
    assert.deepEqual(
      imported.filter((specifier) => !isBuiltin(specifier)),
      [],
    );
    assert.deepEqual(
      Object.keys(await import(pathToFileURL(path.join(target, "index.mjs")).href)),
      ["activate"],
    );
  });

test("the entry activates the plugin object, with `this`", async (t) => {
  const { source, target } = await fixture(
    t,
    `export const helper = 1;
     export const plugin = {
       manifest: { id: "x" },
       activate(api: { seen: string }) { api.seen = this.manifest.id; },
     };`,
    { "images/a.png": "a", "src/notes.md": "not shipped", "extra.txt": "no" },
  );
  await bundlePlugin(source, target);
  const { activate } = await import(pathToFileURL(path.join(target, "index.mjs")).href);
  const api = { seen: "" };
  activate(api);
  assert.equal(api.seen, "x");
  assert.deepEqual((await readdir(target, { recursive: true })).sort(), [
    "README.md",
    "athena-plugin.json",
    "images",
    "images/a.png",
    "index.mjs",
  ]);
});

test("a dependency in CommonJS can load a module of Node when it is used", async (t) => {
  const { source, target } = await fixture(
    t,
    `import { later } from "./old.cjs";
     export const plugin = {
       manifest: {},
       activate(api: { sep: string }) { api.sep = later(); },
     };`,
    {
      "src/old.cjs": 'exports.later = () => require("node:path").posix.sep;',
    },
  );
  await bundlePlugin(source, target);
  const { activate } = await import(pathToFileURL(path.join(target, "index.mjs")).href);
  const api = { sep: "" };
  activate(api);
  assert.equal(api.sep, "/");
});

test("the code runs once to see that it loads, unless that is not wanted", async (t) => {
  const { source, target } = await fixture(
    t,
    `throw new Error("it ran");
     export const plugin = { manifest: {}, activate() {} };`,
  );
  await assert.rejects(bundlePlugin(source, target), /it ran/);
  await bundlePlugin(source, target, { load: false });
});

test("a source without exactly one plugin is refused", async (t) => {
  const none = await fixture(t, "export const helper = 1;");
  await assert.rejects(
    bundlePlugin(none.source, none.target),
    /src\/index\.ts must export one plugin/,
  );
  const two = await fixture(
    t,
    `const activate = () => {};
     export const a = { manifest: {}, activate };
     export const b = { manifest: {}, activate };`,
  );
  await assert.rejects(
    bundlePlugin(two.source, two.target),
    /src\/index\.ts must export one plugin/,
  );
});

test("a file already in the target does not stay", async (t) => {
  const { source, target } = await fixture(
    t,
    "export const plugin = { manifest: {}, activate() {} };",
  );
  await mkdir(target);
  await writeFile(path.join(target, "left.txt"), "left");
  await bundlePlugin(source, target);
  assert.ok(!(await readdir(target)).includes("left.txt"));
});
