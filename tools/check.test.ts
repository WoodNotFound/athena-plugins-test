import assert from "node:assert/strict";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { checkPlugins, type PublishedPlugin } from "./check.mts";
import { ICON, manifestOf, workspace, writePlugin, type Files } from "./fixtures";
import { packPlugin } from "./pack.mts";
import { readManifest } from "./plugins.mts";

const ID = "ai.phi.fixture";
const FOLDER = "plugins/fixture";

/** What `checkPlugins` says of one plugin, by itself or after another version. */
async function check(
  t: TestContext,
  now: { manifest?: object; files?: Files; folder?: string },
  before?: { manifest?: object; files?: Files },
): Promise<string[]> {
  const root = await workspace(t);
  const published: PublishedPlugin[] = [];
  if (before) {
    const manifest = before.manifest ?? manifestOf(ID);
    await writePlugin(root, "before", manifest, before.files);
    const { id, version, sha256 } = await packPlugin(
      path.join(root, "before"),
      path.join(root, "out"),
      { cache: path.join(root, "cache") },
    );
    published.push({
      id,
      version,
      sha256,
      manifest: readManifest(JSON.stringify(manifest)),
    });
  }
  const folder = now.folder ?? FOLDER;
  await writePlugin(root, folder, now.manifest ?? manifestOf(ID), now.files);
  const problems = await checkPlugins(root, published);
  assert.ok(problems.every(({ plugin }) => plugin === folder));
  return problems.map(({ problem }) => problem);
}

const only = (problems: string[], words: RegExp) => {
  assert.equal(problems.length, 1, problems.join("\n"));
  assert.match(problems[0]!, words);
};

test("a new plugin passes, and so does one that did not change", async (t) => {
  assert.deepEqual(await check(t, {}), []);
  assert.deepEqual(await check(t, {}, {}), []);
});

test("any change of the package needs a version above every published one", async (t) => {
  const readme = { "README.md": "# Fixture, explained better\n" };
  only(
    await check(t, { files: readme }, {}),
    /1\.0\.0 is published: raise the version above 1\.0\.0/,
  );
  assert.deepEqual(await check(t, { files: readme, manifest: manifestOf(ID, "1.0.1") }, {}), []);
  only(
    await check(t, { manifest: manifestOf(ID, "1.9.0") }, { manifest: manifestOf(ID, "1.10.0") }),
    /1\.9\.0 is not above 1\.10\.0/,
  );
  only(
    await check(t, { manifest: manifestOf(ID, "1.0.0+2") }, {}),
    /1\.0\.0\+2 is not above 1\.0\.0/,
  );
});

test("a breaking change needs a major version", async (t) => {
  const field = { a: { type: "text", label: { en: "A" } } };
  const before = { manifest: manifestOf(ID, "1.0.0", { settings: field }) };
  only(
    await check(t, { manifest: manifestOf(ID, "1.1.0") }, before),
    /field a is gone: this needs a new major version/,
  );
  assert.deepEqual(await check(t, { manifest: manifestOf(ID, "2.0.0") }, before), []);
});

test("no version is for another service, nor are two plugins for one", async (t) => {
  const source = (service: string, id = ID, version = "1.0.0") =>
    manifestOf(id, version, {
      main: undefined,
      contributes: { sources: [{ service }] },
    });
  const files = { "src/index.ts": undefined };
  only(
    await check(
      t,
      { manifest: source("outlook", ID, "2.0.0"), files },
      { manifest: source("gmail"), files },
    ),
    /never changes: source:gmail/,
  );
  const root = await workspace(t);
  await writePlugin(root, "plugins/a", source("gmail", "ai.phi.a"), files);
  await writePlugin(root, "plugins/b", source("gmail", "ai.phi.b"), files);
  assert.deepEqual(await checkPlugins(root, []), [
    { plugin: "plugins/b", problem: "plugins/a is for source:gmail too" },
  ]);
});

test("a change of shared code names every plugin that has it", async (t) => {
  const root = await workspace(t);
  const code = `import { word } from "../../../shared/word";
export const plugin = { manifest: {}, activate() { return word; } };`;
  const shared = (word: string) =>
    writePlugin(
      root,
      "shared",
      {},
      {
        "athena-plugin.json": undefined,
        "src/index.ts": undefined,
        "README.md": undefined,
        "word.ts": `export const word = "${word}";`,
      },
    );
  await shared("one");
  const published: PublishedPlugin[] = [];
  for (const name of ["a", "b", "c"]) {
    const manifest = manifestOf(`ai.phi.${name}`);
    await writePlugin(
      root,
      `plugins/${name}`,
      manifest,
      name === "c" ? {} : { "src/index.ts": code },
    );
    const packed = await packPlugin(path.join(root, "plugins", name), path.join(root, "out"), {
      cache: path.join(root, "cache"),
    });
    published.push({
      ...packed,
      manifest: readManifest(JSON.stringify(manifest)),
    });
  }
  assert.deepEqual(await checkPlugins(root, published), []);
  await shared("two");
  assert.deepEqual(
    (await checkPlugins(root, published)).map(({ plugin }) => plugin),
    ["plugins/a", "plugins/b"],
  );
});

test("the folder says who publishes a plugin, and its id must agree", async (t) => {
  only(
    await check(t, { manifest: manifestOf("com.example.fixture") }),
    /its id must start with ai\.phi\./,
  );
  const folder = "community/someone/tool";
  assert.deepEqual(await check(t, { folder, manifest: manifestOf("community.someone.tool") }), []);
  for (const id of [ID, "community.other.tool"])
    only(
      await check(t, { folder, manifest: manifestOf(id) }),
      /its id must be community\.someone\.tool/,
    );
  assert.match(
    (await check(t, { folder: "plugins/Big_Name" })).join(),
    /folder Big_Name may have only/,
  );
});

test("two plugins cannot have one id", async (t) => {
  const root = await workspace(t);
  await writePlugin(root, "plugins/a", manifestOf(ID));
  await writePlugin(root, "plugins/b", manifestOf(ID));
  assert.deepEqual(await checkPlugins(root, []), [
    { plugin: "plugins/b", problem: `plugins/a has the id ${ID} too` },
  ]);
});

test("the texts, the languages and the icon are checked", async (t) => {
  const manifest = (meta: object) => manifestOf(ID, "1.0.0", { meta });
  const name = { en: "Fixture" };
  const zh = { zh_CN: "插件" };
  only(
    await check(t, { manifest: manifest({ name: zh, summary: name }) }),
    /meta\.name has no English text/,
  );
  for (const meta of [{ name }, { name, summary: zh }])
    only(await check(t, { manifest: manifest(meta) }), /meta\.summary has no English text/);
  only(await check(t, { files: { "README.md": undefined } }), /README\.md is missing/);
  only(
    await check(t, { files: { "README.ja.md": "x".repeat(262_145) } }),
    /README\.ja\.md is over 256 KB/,
  );
  only(await check(t, { files: { "README.zh-CN.md": "x" } }), /README\.zh-CN\.md is not read/);
  assert.deepEqual(await check(t, { files: { "README.zh_CN.md": "x" } }), []);
  only(await check(t, { files: { "icon.svg": undefined } }), /icon\.svg or icon\.png is missing/);
  only(
    await check(t, {
      files: { "icon.svg": ICON.replace("<path", "<script/><path") },
    }),
    /icon\.svg has a script/,
  );
  only(
    await check(t, {
      manifest: manifest({ name, summary: name, icon: "images/other.svg" }),
      files: { "images/other.svg": ICON.replace("<path", "<script/><path") },
    }),
    /meta\.icon must be icon\.svg or icon\.png/,
  );
  only(await check(t, { manifest: { id: ID } }), /athena-plugin\.json/);
});

test("a plugin that does not build is reported, not thrown", async (t) => {
  only(await check(t, { files: { "src/index.ts": 'import "./nowhere";' } }), /it cannot be packed/);
});
