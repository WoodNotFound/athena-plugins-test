import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_PACKAGE_BYTES } from "./package-format";
import { parseStoreIndex, type StoreIndex } from "./store-index";

const sha = "a".repeat(64);
const version = (number = "1.0.0", extra = {}) => ({
  version: number,
  athenaPluginApi: "^1.0.0",
  meta: {
    name: { en: "Fixture", ja: "例" },
    summary: { en: "For tests." },
    category: "vendor",
  },
  offers: ["chat"],
  package: {
    url: `https://example.test/fixture-${number}.athenapkg`,
    size: 1000,
    sha256: sha,
  },
  files: { "README.md": sha, "README.zh_CN.md": sha, "icon.svg": sha },
  ...extra,
});
const plugin = (extra = {}) => ({
  id: "ai.phi.fixture",
  publisher: "phi",
  kind: "model",
  versions: [version()],
  ...extra,
});
const list = (extra = {}) => ({
  schemaVersion: 1,
  serial: 7,
  publishedAt: "2026-12-24T00:00:00Z",
  plugins: [plugin()],
  blocked: [{ id: "ai.phi.old", versions: ["1.0.0"], reason: { en: "Broken." } }],
  ...extra,
});
const read = (extra: object) => parseStoreIndex(list(extra));
const ids = (index: StoreIndex) => index.plugins.map(({ id }) => id);

test("a whole list is read as it was written", () => {
  const community = plugin({
    id: "community.someone.thing",
    publisher: "community",
    author: { name: "Someone", url: "https://example.test/someone" },
  });
  const written = list({ plugins: [plugin(), community] });
  assert.deepEqual(parseStoreIndex(written), written);
});

test("what a version is and does is read, and one that cannot be told is left out", () => {
  const send = { name: "send", title: { en: "Send" }, effect: "write" };
  const versions = (extra: object) =>
    read({ plugins: [plugin({ versions: [version("1.0.0", extra)] })] }).plugins[0]!.versions;
  assert.deepEqual(
    versions({
      actions: [send, { ...send, effect: "unheard-of" }, { name: "bare" }],
      givenToPlugin: ["settings.key"],
    })[0],
    version("1.0.0", {
      actions: [send],
      givenToPlugin: ["settings.key"],
    }),
  );
  for (const extra of [{ givenToPlugin: "settings.key" }, { givenToPlugin: [1] }])
    assert.deepEqual(versions(extra), [], JSON.stringify(extra));
  for (const kind of [undefined, "later"])
    assert.deepEqual(ids(read({ plugins: [plugin({ kind })] })), []);
});

test("a list that cannot be used as a whole is refused", () => {
  for (const extra of [
    { schemaVersion: 2 },
    { schemaVersion: "1" },
    { serial: 0 },
    { serial: 1.5 },
    { serial: "7" },
    { publishedAt: undefined },
    { plugins: {} },
    { blocked: undefined },
    { blocked: {} },
  ])
    assert.throws(() => read(extra), JSON.stringify(extra));
  for (const value of [null, [], "list", undefined]) assert.throws(() => parseStoreIndex(value));
});

test("a plugin that is not understood is left out, the others stay", () => {
  const index = read({
    plugins: [
      null,
      "plugin",
      plugin({ id: "ai.phi.partner", publisher: "partner" }),
      plugin({ id: undefined }),
      plugin({ id: "ai.phi../../x" }),
      // An id says who published a plugin; the two must agree.
      plugin({ id: "community.someone.thing" }),
      plugin({ publisher: "community" }),
      plugin({ id: "community.someone.thing", publisher: "community" }),
      plugin({
        id: "community.someone.thing",
        publisher: "community",
        author: { name: "Someone", url: "javascript:alert(1)" },
      }),
      plugin({ id: "ai.phi.no-versions", versions: undefined }),
      plugin(),
      plugin({ versions: [version("9.0.0")] }),
    ],
  });
  assert.deepEqual(ids(index), ["ai.phi.fixture"]);
  assert.equal(index.plugins[0]!.versions[0]!.version, "1.0.0");
});

test("a version that is not understood is left out, the others stay", () => {
  const bad = [
    null,
    version("1.0"),
    version("2.0.0", { athenaPluginApi: undefined }),
    version("2.0.1", { meta: {} }),
    version("2.0.2", { package: undefined }),
    ...[
      { url: "http://example.test/a.athenapkg" },
      { size: MAX_PACKAGE_BYTES + 1 },
      { size: 0 },
      { size: "1000" },
      { sha256: "A".repeat(64) },
      { sha256: "a".repeat(63) },
    ].map((part, at) => version(`3.0.${at}`, { package: { ...version().package, ...part } })),
  ];
  const index = read({
    plugins: [
      plugin({
        versions: [...bad, version(), version("1.10.0"), version("1.2.0")],
      }),
    ],
  });
  assert.deepEqual(
    index.plugins[0]!.versions.map((item) => item.version),
    ["1.10.0", "1.2.0", "1.0.0"],
  );
});

test("a plugin whose versions are all blocked is still known", () => {
  assert.deepEqual(read({ plugins: [plugin({ versions: [] })] }).plugins, [
    { id: "ai.phi.fixture", publisher: "phi", kind: "model", versions: [] },
  ]);
});

test("only files that can be shown are named", () => {
  const files = {
    "README.md": sha,
    "README.zh_CN.md": sha,
    "icon.png": sha,
    "README.ja.md": "not a hash",
    "../README.md": sha,
    "README.../x.md": sha,
    "index.mjs": sha,
    "icon.html": sha,
  };
  const [only] = read({
    plugins: [plugin({ versions: [version("1.0.0", { files })] })],
  }).plugins;
  assert.deepEqual(Object.keys(only!.versions[0]!.files), [
    "README.md",
    "README.zh_CN.md",
    "icon.png",
  ]);
});

test("a version stays blocked when its reason cannot be read", () => {
  assert.deepEqual(
    read({
      blocked: [
        { id: "ai.phi.a", versions: ["1.0.0", 2], reason: "text" },
        { id: "ai.phi.b" },
        null,
      ],
    }).blocked,
    [{ id: "ai.phi.a", versions: ["1.0.0"], reason: {} }],
  );
});
