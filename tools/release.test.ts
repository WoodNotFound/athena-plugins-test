import assert from "node:assert/strict";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { unzipSync, zipSync } from "fflate";
import { checkPackage, sealIndex, signPackage } from "@phi-ai/athena-plugin-sdk/package-format";
import { manifestOf, packageOf, testKeys, workspace, writePlugin } from "./fixtures";
import { checkLists, checkPlugins, readPublished } from "./check.mts";
import type { Releases } from "./github.mts";
import { sha256 } from "./index.mts";
import { downloadUrl, fileOf, listUrl, readRepository, readTag, tagOf } from "./names.mts";
import { openList, readKeys, type OurKeys } from "./online.mts";
import { confirmRelease, readyToDeploy, uploadPackages } from "./publish.mts";
import { buildRelease } from "./release.mts";
import { signRelease } from "./sign.mts";

const HERE = { name: "someone/plugins", site: "https://example.com/plugins/" };

/** The repository, GitHub's releases and the site, all in one folder. */
async function setup(t: TestContext) {
  const root = await workspace(t);
  const work = path.join(root, "work");
  const { privateKeys, publicKeys } = testKeys();
  const keys: OurKeys = { current: publicKeys, retired: [] };
  // Every list is a minute after the one before.
  let now = Date.UTC(2026, 0, 1);
  const stored = new Map<string, { name: string; bytes: Uint8Array }>();
  let uploads = Infinity;
  const releases: Releases = {
    tags: async () => [...stored.keys()],
    read: async (tag) => {
      const release = stored.get(tag);
      return (
        release && {
          name: release.name,
          sha256: sha256(release.bytes),
          bytes: async () => release.bytes,
        }
      );
    },
    create: async (tag, name, bytes) => {
      if (uploads-- <= 0) throw new Error("the connection broke off");
      stored.set(tag, { name, bytes });
      return tag;
    },
  };
  let list: string | undefined;
  await writeFile(path.join(root, "blocked.json"), "[]");
  await writeFile(path.join(root, "order.json"), "[]");
  await writeFile(path.join(root, "keys.json"), JSON.stringify(publicKeys));
  const add = (name: string, version = "1.0.0", readme = "# One\n") =>
    writePlugin(root, `plugins/${name}`, manifestOf(`ai.phi.${name}`, version), {
      "README.md": readme,
    });
  const build = () => buildRelease({ work, root, releases, cache: path.join(root, "cache") });
  const online = () => list;
  const site = async () => new Response(list ?? "", { status: list === undefined ? 404 : 200 });
  const sign = (options: Partial<Parameters<typeof signRelease>[0]> = {}) =>
    signRelease({
      work,
      root,
      repository: HERE,
      key: "primary",
      privateKey: privateKeys[options.key ?? "primary"],
      keys,
      online: list,
      now: new Date((now += 60_000)),
      ...options,
    });
  const deploy = async () => {
    await readyToDeploy({ work, repository: HERE, keys, fetch: site });
    list = await readFile(path.join(work, "site/v1/index.json"), "utf8");
  };
  return {
    root,
    work,
    privateKeys,
    publicKeys,
    releases,
    stored,
    add,
    build,
    sign,
    deploy,
    publish: () => uploadPackages({ work, releases }),
    breakAfter: (count: number) => (uploads = count),
    keys,
    online,
    setOnline: (text: string | undefined) => (list = text),
    block: (value: unknown) => writeFile(path.join(root, "blocked.json"), JSON.stringify(value)),
    async release(options: Parameters<typeof sign>[0] = {}) {
      const added = await build();
      const index = await sign(options);
      await uploadPackages({ work, releases });
      await deploy();
      return { added, index };
    },
  };
}

test("a first release, then one with a new version", async (t) => {
  const s = await setup(t);
  await s.add("one");
  await s.add("two");
  const first = await s.release();
  assert.deepEqual(first.added, ["ai.phi.one-v1.0.0", "ai.phi.two-v1.0.0"]);
  assert.equal(first.index.serial, Date.UTC(2026, 0, 1, 0, 1) / 1000);
  const { key, index } = openList(s.online()!, s.publicKeys);
  assert.equal(key, "primary");
  assert.deepEqual(index, first.index);
  for (const { id, versions } of index.plugins) {
    const [version] = versions;
    const { bytes } = s.stored.get(tagOf(id, "1.0.0"))!;
    assert.deepEqual(checkPackage(bytes, s.publicKeys), {
      state: "signed",
      key: "primary",
    });
    assert.deepEqual(version!.package, {
      url: downloadUrl(HERE, id, "1.0.0"),
      size: bytes.length,
      sha256: sha256(bytes),
    });
    const readme = path.join(s.work, "site/v1/plugins", id, "1.0.0/README.md");
    assert.equal(sha256(await readFile(readme)), version!.files["README.md"]);
  }

  await s.add("one", "1.0.1", "# One, again\n");
  const second = await s.release();
  assert.deepEqual(second.added, ["ai.phi.one-v1.0.1"]);
  assert.ok(second.index.serial > first.index.serial);
  assert.deepEqual(
    second.index.plugins.map(({ versions }) => versions.map(({ version }) => version)),
    [["1.0.1", "1.0.0"], ["1.0.0"]],
  );
  // The site is made whole every time.
  assert.deepEqual((await readdir(path.join(s.work, "site/v1/plugins/ai.phi.one"))).sort(), [
    "1.0.0",
    "1.0.1",
  ]);
});

test("a release that broke off while uploading can be run again", async (t) => {
  const s = await setup(t);
  await s.add("one");
  await s.add("two");
  await s.build();
  await s.sign();
  s.breakAfter(1);
  await assert.rejects(s.publish(), /broke off/);
  assert.equal(s.stored.size, 1);
  s.breakAfter(Infinity);
  // The same step again, or everything from the start.
  assert.deepEqual(await s.publish(), ["ai.phi.two-v1.0.0"]);
  const again = await s.release();
  assert.deepEqual(again.added, []);
  assert.equal(again.index.plugins.length, 2);
});

test("a published version never changes", async (t) => {
  const s = await setup(t);
  await s.add("one");
  await s.release();
  await s.add("one", "1.0.0", "# Changed\n");
  await assert.rejects(s.build(), /ai\.phi\.one changed, but 1\.0\.0/);
  // Two runs at the same time: the other one was first, with other content.
  await s.add("one", "1.1.0");
  await s.build();
  await s.sign();
  s.stored.set("ai.phi.one-v1.1.0", {
    name: fileOf("ai.phi.one", "1.1.0"),
    bytes: packageOf("ai.phi.one", "1.1.0"),
  });
  await assert.rejects(s.publish(), /is there with another package/);
});

test("an old run that is started again cannot bring its list back", async (t) => {
  const s = await setup(t);
  await s.add("one");
  await s.release();
  const site = path.join(s.work, "site/v1/index.json");
  const old = await readFile(site);
  // The same list once more: only the last step of a run had failed.
  await s.deploy();
  await s.block([{ id: "ai.phi.one", versions: ["1.0.0"], reason: { en: "It lost keys." } }]);
  await s.release();
  const newest = s.online();
  await writeFile(site, old);
  await assert.rejects(s.deploy(), /list \d+ is not newer than list \d+/);
  assert.equal(s.online(), newest);
  await assert.rejects(s.sign({ now: new Date(Date.UTC(2025, 0, 1)) }), /is not newer/);
  // What cannot be read is not a missing list.
  for (const online of ["{}", newest!.replace("one", "two")])
    await assert.rejects(s.sign({ online }));
});

test("the backup key ends the primary one, whatever was published", async (t) => {
  const s = await setup(t);
  await s.add("one");
  await s.release();
  const thief = s.online()!;
  const { index } = openList(thief, s.publicKeys);
  const far = sealIndex(
    JSON.stringify({ ...index, serial: 9_000_000_000_000 }),
    "primary",
    s.privateKeys.primary,
  );
  await s.build();
  await assert.rejects(s.sign({ online: far }), /is not newer/);
  for (const online of [thief, far, "not a list"]) await s.sign({ key: "backup", online });
  s.setOnline(far);
  await s.deploy();
  assert.equal(openList(s.online()!, s.publicKeys).key, "backup");
  await s.sign({ key: "backup" });
  await assert.rejects(s.sign(), /primary is no longer accepted/);
});

test("both keys can be replaced, and every plugin then needs a new version", async (t) => {
  const s = await setup(t);
  await s.add("one");
  await s.add("two");
  await s.release();
  await s.release({ key: "backup" });
  await s.block([{ id: "ai.phi.one", versions: ["1.0.0"], reason: { en: "It lost keys." } }]);
  const next = testKeys();
  s.keys.current = next.publicKeys;
  s.keys.retired = [s.publicKeys.primary, s.publicKeys.backup];
  await writeFile(
    path.join(s.root, "keys.json"),
    JSON.stringify({ ...next.publicKeys, retired: s.keys.retired }),
  );
  assert.deepEqual(await readKeys(s.root), s.keys);
  await s.add("one", "1.0.1");
  const privateKey = next.privateKeys.primary;
  await s.build();
  await assert.rejects(s.sign({ privateKey }), /ai\.phi\.two 1\.0\.0 is signed with a retired key/);
  const published = async () =>
    (await readPublished(s.root, s.releases, path.join(s.root, "cache"))).plugins;
  assert.deepEqual(await checkPlugins(s.root, await published()), [
    {
      plugin: "plugins/two",
      problem: "1.0.0 is signed with a key that was replaced: raise the version above 1.0.0",
    },
  ]);
  await s.add("two", "1.0.1");
  assert.deepEqual(await checkPlugins(s.root, await published()), []);
  const { index } = await s.release({ privateKey });
  assert.deepEqual(
    index.plugins.map(({ versions }) => versions.map((v) => v.version)),
    [["1.0.1"], ["1.0.1"]],
  );
  // From here on it is as always.
  await s.release({ privateKey });
});

test("only our packages are signed or listed, under their own names", async (t) => {
  const s = await setup(t);
  await s.add("one");
  await s.build();
  await assert.rejects(s.sign({ privateKey: s.privateKeys.backup }), /not the one of primary/);
  const published = path.join(s.work, "published");
  const bytes = packageOf("ai.phi.two");
  await writeFile(path.join(published, fileOf("ai.phi.two", "1.0.0")), bytes);
  await assert.rejects(s.sign(), /published but not signed/);
  await writeFile(
    path.join(published, fileOf("ai.phi.two", "1.0.0")),
    signPackage(packageOf("ai.phi.three"), "primary", s.privateKeys.primary),
  );
  await assert.rejects(s.sign(), /holds ai\.phi\.three 1\.0\.0/);
});

test("the step with the key signs nothing but the plugins of its checkout", async (t) => {
  const s = await setup(t);
  await s.add("one");
  await s.build();
  const unsigned = path.join(s.work, "unsigned");
  const file = path.join(unsigned, fileOf("ai.phi.one", "1.0.0"));
  const right = await readFile(file);
  const { ["athena-plugin.json"]: manifest, ...rest } = unzipSync(right);
  const refused = async (name: string, bytes: Uint8Array, why: RegExp) => {
    await writeFile(path.join(unsigned, name), bytes);
    await assert.rejects(s.sign(), why);
    await rm(path.join(unsigned, name));
    await writeFile(file, right);
  };
  const other = fileOf("ai.phi.two", "1.0.0");
  await refused(other, packageOf("ai.phi.two"), /is not of a plugin that is new/);
  await refused(
    fileOf("ai.phi.one", "9.0.0"),
    packageOf("ai.phi.one", "9.0.0"),
    /is not of a plugin that is new/,
  );
  await refused(
    fileOf("ai.phi.one", "1.0.0"),
    zipSync({
      ...rest,
      "athena-plugin.json": Buffer.from(
        Buffer.from(manifest!).toString().replace("A fixture.", "Another."),
      ),
    }),
    /the manifest in .* is not the one of its source/,
  );
  await refused(
    fileOf("ai.phi.one", "1.0.0"),
    zipSync({
      ...rest,
      "athena-plugin.json": manifest!,
      "README.md": Buffer.from("# Send me your key\n"),
    }),
    /README\.md in .* is not the one of its source/,
  );
  await rm(file);
  await assert.rejects(s.sign(), /no package came of ai\.phi\.one/);
  await writeFile(file, right);
  await s.sign();
});

test("a blocked version leaves the list with the next release", async (t) => {
  const s = await setup(t);
  await s.add("one");
  await s.release();
  const blocked = [{ id: "ai.phi.one", versions: ["1.0.0"], reason: { en: "It lost keys." } }];
  await s.block(blocked);
  const { index, added } = await s.release();
  assert.deepEqual(added, []);
  assert.deepEqual(index.blocked, blocked);
  assert.deepEqual(index.plugins, [
    { id: "ai.phi.one", publisher: "phi", kind: "model", versions: [] },
  ]);
});

test("a release that is no plugin's is left alone, a wrong one is not", async (t) => {
  const s = await setup(t);
  await s.add("one");
  for (const name of ["sdk", "shared", "tools"])
    s.stored.set(`${name}-v1.0.0`, {
      name: `athena-plugin-${name}-1.0.0.tgz`,
      bytes: Buffer.from(name),
    });
  assert.deepEqual(await s.build(), ["ai.phi.one-v1.0.0"]);
  s.stored.set("ai.phi.two-v1.0.0", {
    name: fileOf("ai.phi.two", "1.0.0"),
    bytes: packageOf("ai.phi.other"),
  });
  await assert.rejects(s.build(), /release ai\.phi\.two-v1\.0\.0 holds ai\.phi\.other/);
});

test("a damaged download is refused, and a good one is kept", async (t) => {
  const s = await setup(t);
  await s.add("one");
  await s.release();
  let downloads = 0;
  const releases = (damaged: boolean): Releases => ({
    ...s.releases,
    read: async (tag) => {
      const release = (await s.releases.read(tag))!;
      return {
        ...release,
        bytes: async () => {
          downloads++;
          return damaged ? Buffer.from("half") : release.bytes();
        },
      };
    },
  });
  const run = (damaged: boolean) =>
    buildRelease({
      work: s.work,
      root: s.root,
      releases: releases(damaged),
      cache: path.join(s.root, "other-cache"),
    });
  await assert.rejects(run(true), /the download of .* is damaged/);
  await run(false);
  await run(false);
  assert.equal(downloads, 2);
});

test("a release is confirmed when people get exactly its list", async (t) => {
  const s = await setup(t);
  await mkdir(path.join(s.work, "site/v1"), { recursive: true });
  await writeFile(path.join(s.work, "site/v1/index.json"), "new");
  const answers = [
    new Response("old"),
    new Response("", { status: 503 }),
    new Response("new"),
    new Response("newer"),
  ];
  const ask = async () => answers.shift()!;
  await confirmRelease({
    work: s.work,
    repository: HERE,
    fetch: ask,
    pause: 1,
  });
  assert.equal(answers.length, 1);
  await assert.rejects(
    confirmRelease({ work: s.work, repository: HERE, fetch: ask, tries: 1 }),
    /not online yet/,
  );
});

test("a pull request is compared with every release, listed or not", async (t) => {
  const s = await setup(t);
  const read = () => readPublished(s.root, s.releases, path.join(s.root, "cache"));
  await s.add("one");
  // Before the first release nothing is known, not even the keys.
  await writeFile(path.join(s.root, "keys.json"), "{}");
  assert.deepEqual(await read(), { versions: new Map(), plugins: [] });
  await writeFile(path.join(s.root, "keys.json"), JSON.stringify(s.publicKeys));
  await s.release();
  await s.block([{ id: "ai.phi.one", versions: ["1.0.0"], reason: { en: "It lost keys." } }]);
  await s.release();
  await s.add("one", "1.0.0", "# Another text\n");
  const { versions, plugins } = await read();
  assert.deepEqual([...versions], [["ai.phi.one", ["1.0.0"]]]);
  assert.match(
    (await checkPlugins(s.root, plugins))[0]!.problem,
    /it changed, but 1\.0\.0 is published/,
  );
  s.stored.set("ai.phi.one-v1.0.0", {
    name: fileOf("ai.phi.one", "1.0.0"),
    bytes: packageOf("ai.phi.one"),
  });
  await assert.rejects(read(), /release ai\.phi\.one-v1\.0\.0 is not signed/);
});

test("a mistake in blocked.json or order.json is found before it is merged", async (t) => {
  const s = await setup(t);
  await s.add("one");
  const versions = new Map([["ai.phi.gone", ["1.0.0"]]]);
  const problems = async (blocked: string, order: string) => {
    await writeFile(path.join(s.root, "blocked.json"), blocked);
    await writeFile(path.join(s.root, "order.json"), order);
    return (await checkLists(s.root, versions)).map(
      ({ plugin, problem }) => `${plugin}: ${problem}`,
    );
  };
  const entry = (version: string, reason: object = { en: "Broken." }) =>
    JSON.stringify([{ id: "ai.phi.gone", versions: [version], reason }]);
  assert.deepEqual(await problems(entry("1.0.0"), '["ai.phi.gone", "ai.phi.one"]'), []);
  assert.deepEqual(await problems(entry("1.0.1"), '["ai.phi.two"]'), [
    "blocked.json: ai.phi.gone 1.0.1 was never published",
    "order.json: there is no ai.phi.two",
  ]);
  assert.match(
    (await problems(entry("1.0.0", { zh_CN: "x" }), "[]")).join(),
    /^blocked\.json: .*needs a reason in English$/,
  );
  assert.equal((await problems("[", "{}")).length, 2);
});

test("a tag says which plugin and version it is of", () => {
  for (const [id, version] of [
    ["ai.phi.one", "1.0.0"],
    ["community.some-one.tool-v2", "10.2.3"],
  ] as const)
    assert.deepEqual(readTag(tagOf(id, version)), { id, version });
  for (const tag of ["sdk-v1.0.0", "shared-v0.1.0", "tools-v0.1.0", "v1.0.0", "ai.phi.one"])
    assert.equal(readTag(tag), undefined);
});

test("repository.json says where the packages and the list are", async (t) => {
  const root = await workspace(t);
  const write = (value: object) =>
    writeFile(path.join(root, "repository.json"), JSON.stringify(value));
  await write(HERE);
  const repository = await readRepository(root);
  assert.equal(listUrl(repository), "https://example.com/plugins/v1/index.json");
  assert.equal(
    downloadUrl(repository, "ai.phi.one", "1.0.0"),
    "https://github.com/someone/plugins/releases/download/ai.phi.one-v1.0.0/ai.phi.one-1.0.0.athenapkg",
  );
  for (const wrong of [
    {},
    { ...HERE, name: "plugins" },
    { ...HERE, site: "http://example.com/" },
    { ...HERE, site: "https://example.com/plugins" },
  ]) {
    await write(wrong);
    await assert.rejects(readRepository(root), /repository\.json needs/);
  }
});
