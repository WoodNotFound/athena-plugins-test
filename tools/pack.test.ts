import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { globSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";
import { checkPackage } from "@phi-ai/athena-plugin-sdk/package-format";
import { PLUGIN_LANGUAGES } from "@phi-ai/athena-plugin-sdk/store-index";
import { packPlugin } from "./pack.mts";

const root = fileURLToPath(new URL("../plugins/", import.meta.url));
const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const text = (bytes?: Uint8Array) => new TextDecoder().decode(bytes);

const manifest = {
  manifestVersion: 1,
  id: "test.pack.fixture",
  version: "1.2.3",
  engines: { athenaPluginApi: "^1.0.0" },
  meta: { name: { en: "Fixture" } },
  main: "provider.js",
  contributes: { providers: [] },
};
const code = "export const plugin = { manifest: {}, activate() {} };";

async function workspace(t: TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "pack-plugin-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** A plugin's folder; a file with the value undefined is left out. */
async function fixture(
  t: TestContext,
  files: Record<string, string | Uint8Array | undefined> = {},
) {
  const dir = await workspace(t);
  const source = path.join(dir, "source");
  for (const [name, content] of Object.entries({
    "athena-plugin.json": JSON.stringify(manifest),
    "src/index.ts": code,
    "README.md": "# Fixture\n",
    ...files,
  })) {
    if (content === undefined) continue;
    await mkdir(path.dirname(path.join(source, name)), { recursive: true });
    await writeFile(path.join(source, name), content);
  }
  const out = path.join(dir, "out");
  const cache = path.join(dir, "cache");
  return {
    dir,
    source,
    out,
    cache,
    pack: (ask?: typeof fetch) => packPlugin(source, out, { cache, fetch: ask ?? noNetwork }),
  };
}

const noNetwork = (async () => {
  throw new Error("nothing should be downloaded");
}) as typeof fetch;

/** Each entry's name, time, mode and the system that wrote it. */
function entries(zip: Buffer) {
  const found: { name: string; time: number; mode: number }[] = [];
  let at = zip.readUInt32LE(zip.length - 6);
  while (zip.readUInt32LE(at) === 0x02014b50) {
    const length = zip.readUInt16LE(at + 28);
    found.push({
      name: zip.toString("utf8", at + 46, at + 46 + length),
      time: zip.readUInt32LE(at + 12),
      mode: zip.readUInt32LE(at + 38) >>> 16,
    });
    at += 46 + length + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return found;
}

test("a package has sorted files at its root, one time and two modes", async (t) => {
  const f = await fixture(t, {
    "images/a.png": "a",
    "icon.svg": "<svg/>",
    "README.ja.md": "# 例\n",
    "src/other.txt": "not shipped",
  });
  const packed = await f.pack();
  assert.equal(packed.file, path.join(f.out, "test.pack.fixture-1.2.3.athenapkg"));
  assert.equal(packed.id, manifest.id);
  assert.equal(packed.version, "1.2.3");
  const zip = await readFile(packed.file);
  assert.equal(packed.size, zip.length);
  assert.equal(packed.sha256, sha256(zip));
  assert.deepEqual(
    entries(zip),
    [
      "LICENSES.txt",
      "README.ja.md",
      "README.md",
      "athena-plugin.json",
      "icon.svg",
      "images/a.png",
      "index.mjs",
    ].map((name) => ({ name, time: 0x00210000, mode: 0o100644 })),
  );
  assert.equal(JSON.parse(text(unzipSync(zip)["athena-plugin.json"])).main, "index.mjs");
  assert.deepEqual(checkPackage(zip, { primary: "", backup: "" }), {
    state: "unsigned",
  });
});

test("the same sources give the same bytes, wherever and whenever", async (t) => {
  const first = await fixture(t);
  const second = await fixture(t);
  await utimes(path.join(second.source, "README.md"), 1, 1);
  const before = process.env.TZ;
  t.after(() => {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  });
  process.env.TZ = "Asia/Shanghai";
  const { sha256: a } = await first.pack();
  process.env.TZ = "America/Los_Angeles";
  assert.equal((await second.pack()).sha256, a);
  assert.equal((await first.pack()).sha256, a);
});

test("every plugin of the repository is packed twice to the same small file", async (t) => {
  const out = await workspace(t);
  const sources = globSync(["*/athena-plugin.json", "plugins/*/athena-plugin.json"], {
    cwd: root,
  }).map((file) => path.join(root, path.dirname(file)));
  assert.ok(sources.length >= 25, `${sources.length} plugins`);
  const pack = (source: string, to: string) =>
    packPlugin(source, path.join(out, to), {
      cache: path.join(out, "cache"),
      fetch: noNetwork,
    });
  await Promise.all(
    sources.map(async (source) => {
      const [a, b] = await Promise.all([pack(source, "a"), pack(source, "b")]);
      assert.equal(a.sha256, b.sha256, source);
      assert.ok(a.size < 1024 * 1024, `${a.id} has ${a.size} bytes`);
      const files = unzipSync(await readFile(a.file));
      assert.match(text(files["LICENSES.txt"]), /Apache License/);
      // Where it was packed is nobody's business.
      assert.ok(!text(files["index.mjs"]).includes(root), `${a.id} has a path`);
    }),
  );
});

test("the licenses are those of the packages that are in the code", async (t) => {
  const dependency = (name: string, files: object) =>
    Object.fromEntries(
      Object.entries({
        "package.json": JSON.stringify({
          name,
          version: "4.5.6",
          license: "MIT",
        }),
        "index.js": `export const value = ${JSON.stringify(name)};`,
        ...files,
      }).map(([file, content]) => [`node_modules/${name}/${file}`, content]),
    );
  const files = {
    "src/index.ts": `import { value } from "@scope/used";\n${code}\nconsole.log(value);`,
    ...dependency("@scope/used", {
      LICENSE: "Used's own words\r\n",
      NOTICE: "Its notice",
    }),
    ...dependency("unused", { LICENSE: "Unused" }),
  };
  const f = await fixture(t, files);
  const { file } = await f.pack();
  const licenses = text(unzipSync(await readFile(file))["LICENSES.txt"]);
  assert.match(licenses, /@scope\/used 4\.5\.6/);
  assert.match(licenses, /License: MIT\n\nUsed's own words\n\nIts notice\n/);
  assert.ok(!licenses.includes("Unused"));
  // The code's own license is there whole, and that of most icons.
  assert.match(licenses, /9\. Accepting Warranty or Additional Liability/);
  assert.match(licenses, /Copyright \(c\) 2023 LobeHub/);

  const without = await fixture(t, {
    ...files,
    "node_modules/@scope/used/LICENSE": undefined,
  });
  await assert.rejects(without.pack(), /@scope\/used 4\.5\.6 has no license/);
  assert.deepEqual(await readdir(without.out).catch(() => []), []);
});

test("a plugin with an English introduction, or with all nine, is packed", async (t) => {
  const others = PLUGIN_LANGUAGES.filter((language) => language !== "en");
  assert.equal(others.length, 8);
  const all = Object.fromEntries(others.map((language) => [`README.${language}.md`, language]));
  const { file } = await (await fixture(t, all)).pack();
  const packed = Object.keys(unzipSync(await readFile(file)));
  for (const name of Object.keys(all)) assert.ok(packed.includes(name), name);
});

test("an introduction nobody would see is refused", async (t) => {
  for (const name of [
    "README.zh-CN.md",
    "README.en.md",
    "README.pt.md",
    "Readme.ja.md",
    "README.txt",
  ])
    await assert.rejects(
      (await fixture(t, { [name]: "text" })).pack(),
      new RegExp(`${name.replaceAll(".", "\\.")} is not read`),
      name,
    );
  await assert.rejects(
    (await fixture(t, { "README.md": undefined })).pack(),
    /README\.md is missing/,
  );
});

test("a manifest Athena would refuse is not packed", async (t) => {
  await assert.rejects(
    (
      await fixture(t, {
        "athena-plugin.json": JSON.stringify({ ...manifest, version: "1" }),
      })
    ).pack(),
    /strict semver/,
  );
});

test("a plugin without code has no index.mjs", async (t) => {
  const { main: _, ...bare } = manifest;
  const f = await fixture(t, {
    "athena-plugin.json": JSON.stringify({
      ...bare,
      id: "ai.phi.fixture",
      contributes: { sources: [{ service: "mail" }] },
    }),
    "src/index.ts": undefined,
    "icon.svg": "<svg/>",
  });
  const files = unzipSync(await readFile((await f.pack()).file));
  assert.deepEqual(Object.keys(files), [
    "LICENSES.txt",
    "README.md",
    "athena-plugin.json",
    "icon.svg",
  ]);
  assert.equal("main" in JSON.parse(text(files["athena-plugin.json"])), false);
});

test("an icon in a folder and the page's files go along", async (t) => {
  const f = await fixture(t, {
    "athena-plugin.json": JSON.stringify({
      ...manifest,
      meta: { ...manifest.meta, icon: "art/logo.svg" },
      ui: { entry: "ui/index.html" },
    }),
    "art/logo.svg": "<svg/>",
    "art/draft.svg": "<svg/>",
    "ui/index.html": "<p>",
    "ui/page.js": "1",
  });
  const names = Object.keys(unzipSync(await readFile((await f.pack()).file)));
  assert.ok(names.includes("art/logo.svg"));
  assert.ok(names.includes("ui/page.js"));
  assert.ok(!names.includes("art/draft.svg"));
});

test("a file over 5 MB is not taken from the sources", async (t) => {
  const large = new Uint8Array(5 * 1024 * 1024 + 1);
  await assert.rejects(
    (await fixture(t, { "images/large.png": large })).pack(),
    /images\/large\.png is over 5 MB.*assets\.json/,
  );
});

const helper = Buffer.from("a large program");
const asset = {
  path: "bin/helper",
  url: "https://downloads.example.test/helper",
  size: helper.length,
  sha256: sha256(helper),
  executable: true,
};
const withAssets = (t: TestContext, ...files: object[]) =>
  fixture(t, { "assets.json": JSON.stringify({ files }) });

test("a large file is downloaded once, checked and packed", async (t) => {
  const f = await withAssets(t, asset, {
    ...asset,
    path: "data/list.bin",
    executable: undefined,
  });
  const asked: string[] = [];
  const { file } = await f.pack((async (url: string) => {
    asked.push(url);
    return new Response(helper);
  }) as typeof fetch);
  assert.deepEqual(asked, [asset.url]);
  const zip = await readFile(file);
  assert.deepEqual(Buffer.from(unzipSync(zip)["bin/helper"]!), helper);
  const modes = Object.fromEntries(entries(zip).map(({ name, mode }) => [name, mode]));
  assert.equal(modes["bin/helper"], 0o100755);
  assert.equal(modes["data/list.bin"], 0o100644);
  assert.equal(modes["assets.json"], 0o100644);
  // From the cache now, unless what is there was changed.
  await f.pack();
  await writeFile(path.join(f.cache, asset.sha256), "something else");
  await assert.rejects(f.pack(), /nothing should be downloaded/);
});

test("a large file that is not what assets.json says stops the packing", async (t) => {
  for (const [answer, message] of [
    [() => new Response("a large progRam"), /SHA-256/],
    [() => new Response("short"), /size/],
    [() => new Response("a large program and more"), /size/],
    [() => new Response("no", { status: 404 }), /404/],
  ] as const) {
    const f = await withAssets(t, asset);
    await assert.rejects(f.pack((async () => answer()) as typeof fetch), message);
    assert.deepEqual(await readdir(f.out).catch(() => []), []);
    assert.deepEqual(await readdir(f.cache).catch(() => []), []);
  }
});

test("a list of large files that could do harm is refused before any download", async (t) => {
  for (const [change, message] of [
    [{ url: "http://downloads.example.test/helper" }, /https/],
    [{ url: "file:///etc/passwd" }, /https/],
    [{ path: "../helper" }, /not a path in the package/],
    [{ path: "bin/../../helper" }, /not a path in the package/],
    [{ path: "/bin/helper" }, /not a path in the package/],
    [{ path: "bin\\helper" }, /not a path in the package/],
    [{ path: "" }, /not a path in the package/],
    [{ path: "Index.mjs" }, /there already/],
    [{ path: "athena-plugin.json" }, /there already/],
    [{ size: 0 }, /size/],
    [{ size: 65 * 1024 * 1024 }, /size/],
    [{ sha256: "abc" }, /sha256/],
    [{ executable: "yes" }, /executable/],
  ] as const)
    await assert.rejects(
      (await withAssets(t, { ...asset, ...change })).pack(),
      message,
      JSON.stringify(change),
    );
});
