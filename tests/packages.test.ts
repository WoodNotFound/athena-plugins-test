import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  ManifestError,
  parseManifest,
  type AthenaPlugin,
} from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { createTestApi } from "@phi-ai/athena-plugin-sdk/testing";
import { unzipSync } from "fflate";
import { iconProblems } from "../tools/icon.mts";
import { packPlugin } from "../tools/pack.mts";
import { pluginFolders, readManifest } from "../tools/plugins.mts";

const root = fileURLToPath(new URL("../", import.meta.url));
const chinese = /\p{Script=Han}/u;
const folders = pluginFolders(root);
const ours = folders.filter((folder) => path.relative(root, folder).startsWith("plugins"));
const manifestIn = async (folder: string) =>
  readManifest(await readFile(path.join(folder, "athena-plugin.json"), "utf8"));

const work = await mkdtemp(path.join(tmpdir(), "packages-"));
after(() => rm(work, { recursive: true, force: true }));

for (const folder of folders)
  test(`${path.relative(root, folder)} starts from its package`, async () => {
    const { file, id } = await packPlugin(folder, path.join(work, "packages"), {
      cache: path.join(root, ".cache", "assets"),
    });
    const target = path.join(work, "installed", id);
    const files = Object.entries(unzipSync(await readFile(file)));
    for (const [name, bytes] of files) {
      await mkdir(path.dirname(path.join(target, name)), { recursive: true });
      await writeFile(path.join(target, name), bytes);
    }
    const parsed = parseManifest(
      JSON.parse(await readFile(path.join(target, "athena-plugin.json"), "utf8")),
      { mode: "install", trusted: true },
    );
    if (parsed instanceof ManifestError) throw parsed;
    const { manifest } = parsed;
    // Athena has the code of a data source, by the service it names.
    if (manifest.contributes.sources) {
      assert.equal(manifest.main, undefined);
      const code = files.map(([name]) => name).filter((name) => /\.[cm]?js$/.test(name));
      assert.deepEqual(code, [], "a data source brings code");
      return;
    }
    const { activate } = (await import(
      pathToFileURL(path.join(target, manifest.main)).href
    )) as Pick<AthenaPlugin, "activate">;
    const { api, providers, tools, channels } = createTestApi({
      manifest,
      fetch: async () => {
        throw new Error("a plugin asks nobody while it starts");
      },
    });
    await activate(api);
    assert.deepEqual(
      [...providers.values()].map(({ id, supports }) => ({ id, supports })),
      (manifest.contributes.providers ?? []).map(({ id, supports }) => ({
        id,
        supports,
      })),
    );
    assert.deepEqual(
      [...tools.keys()],
      (manifest.contributes.tools ?? []).map(({ name }) => name),
    );
    assert.deepEqual(
      [...channels.keys()],
      (manifest.contributes.imChannels ?? []).map(({ id }) => id ?? manifest.id),
    );
  });

for (const folder of ours)
  test(`${path.basename(folder)} is described in English and Chinese`, async () => {
    const { meta, contributes } = await manifestIn(folder);
    for (const text of [
      meta.name,
      meta.summary,
      ...(contributes.providers ?? []).map((provider) => provider.name),
      ...(contributes.tools ?? []).map((tool) => tool.title),
      ...(contributes.imChannels ?? []).flatMap(({ fields, pairing, problems, appLink, setup }) => [
        ...Object.values(fields).flatMap((field) =>
          field.type === "steps"
            ? [...field.items, ...(field.link ? [field.link.label] : [])]
            : [field.label],
        ),
        pairing.hint,
        ...Object.values(problems ?? {}),
        ...(appLink ? [appLink.label] : []),
        ...(setup ? [setup.hint] : []),
      ]),
    ]) {
      assert.ok(text?.en?.trim(), "an en text is missing");
      assert.ok(text.zh_CN?.trim(), `a zh_CN text is missing for ${text.en}`);
    }
    // A name may stay as it is; a sentence copied from English may not.
    assert.match(meta.summary!.zh_CN!, chinese, "summary is not in Chinese");
    // The IM bots are under one heading, there being no kinds of them.
    if (!contributes.imChannels) {
      assert.ok(meta.category, "meta.category is missing");
      assert.ok(
        contributes.sources ||
          contributes.tools?.length ||
          contributes.providers?.some((provider) => provider.offers?.length),
        "it has no tool, and no provider has offers",
      );
    }
    for (const name of ["README.md", "README.zh_CN.md"]) {
      const text = (await readFile(path.join(folder, name), "utf8"))
        .split("\n")
        .filter((line) => line.trim() && !line.startsWith("#"));
      assert.ok(text.length > 0, `${name} has no text below its headings`);
      if (name === "README.zh_CN.md")
        assert.match(text.join("\n"), chinese, `${name} is not in Chinese`);
    }
  });

for (const folder of ours)
  test(`${path.basename(folder)} has an icon that can be shown anywhere`, () => {
    assert.deepEqual(iconProblems(folder), []);
  });

test("order.json has every plugin of ours once", async () => {
  const order: string[] = JSON.parse(await readFile(path.join(root, "order.json"), "utf8"));
  const ids = await Promise.all(ours.map(async (folder) => (await manifestIn(folder)).id));
  assert.deepEqual([...order].sort(), ids.sort());
});
