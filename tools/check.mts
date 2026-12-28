/**
 * What a pull request has to pass besides the types and the tests:
 *
 *   pnpm check
 *
 * Every plugin is packed and compared with what is published, so a change of
 * `shared/` or `sdk/` names every plugin that needs a new version.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  pluginBinding,
  providersOf,
  type PluginManifest,
} from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { withoutSignature } from "@phi-ai/athena-plugin-sdk/package-format";
import { compareVersions, isMajorChange } from "@phi-ai/athena-plugin-sdk/version";
import { checkFiles, type Problem } from "./check-files.mts";
import { breakingChanges } from "./compatibility.mts";
import { iconProblems } from "./icon.mts";
import { githubReleases, type Releases } from "./github.mts";
import { parseBlocked, readPackage, sha256 } from "./index.mts";
import { readRepository, readTag, tagOf } from "./names.mts";
import { readKeys, whoSigned } from "./online.mts";
import { packPlugin } from "./pack.mts";
import { download } from "./release.mts";
import { pluginFolders, readManifest, readmeProblems } from "./plugins.mts";

export interface PublishedPlugin {
  id: string;
  version: string;
  manifest: PluginManifest;
  /** Of the package without its signature: what packing the sources gives. */
  sha256: string;
  /** Signed with a key that Athena no longer has. */
  retired?: boolean;
}

/** What a pull request is compared with, from the releases and not the list. */
export interface Published {
  /** The versions there are, by the id of the plugin. */
  versions: ReadonlyMap<string, readonly string[]>;
  /** Of every plugin here: the newest one, and the one with its version. */
  plugins: PublishedPlugin[];
}

/**
 * The list leaves out old, blocked and unusable versions, and may be the one of
 * a thief. A version that is only there would pass here and fail on `main`.
 */
export async function readPublished(
  root: string,
  releases: Releases,
  cache: string,
): Promise<Published> {
  const versions = new Map<string, string[]>();
  for (const tag of await releases.tags()) {
    const name = readTag(tag);
    if (name) versions.set(name.id, [...(versions.get(name.id) ?? []), name.version]);
  }
  // Before the first release there are no keys either.
  if (!versions.size) return { versions, plugins: [] };
  const keys = await readKeys(root);
  const plugins: PublishedPlugin[] = [];
  for (const folder of pluginFolders(root)) {
    // A manifest that cannot be read is reported by `checkPlugins`.
    const source = await manifestIn(folder).catch(() => undefined);
    const all = [...(source ? (versions.get(source.id) ?? []) : [])].sort((a, b) =>
      compareVersions(b, a),
    );
    for (const version of all)
      if (version === all[0] || version === source!.version) {
        const tag = tagOf(source!.id, version);
        const release = await releases.read(tag);
        if (!release) throw new Error(`release ${tag} has no package`);
        const bytes = await download(release, tag, cache);
        const signer = whoSigned(bytes, keys);
        if (!signer) throw new Error(`release ${tag} is not signed by us`);
        const { id, manifest } = readPackage({ url: tag, bytes });
        plugins.push({
          id,
          version: manifest.version,
          manifest,
          sha256: sha256(withoutSignature(bytes)),
          ...(signer === "retired" && { retired: true }),
        });
      }
  }
  return { versions, plugins };
}

const manifestIn = async (folder: string) =>
  readManifest(await readFile(path.join(folder, "athena-plugin.json"), "utf8"));

/** blocked.json and order.json, which stop the release when they are wrong. */
export async function checkLists(
  root: string,
  versions: Published["versions"],
): Promise<Problem[]> {
  const problems: Problem[] = [];
  const read = async (file: string, look: (value: unknown) => string[]) => {
    try {
      const value = JSON.parse(await readFile(path.join(root, file), "utf8"));
      for (const problem of look(value)) problems.push({ plugin: file, problem });
    } catch (error) {
      problems.push({ plugin: file, problem: (error as Error).message });
    }
  };
  await read("blocked.json", (value) =>
    parseBlocked(value).flatMap((blocked) =>
      blocked.versions
        .filter((version) => !blocked.unpublished && !versions.get(blocked.id)?.includes(version))
        .map((version) => `${blocked.id} ${version} was never published`),
    ),
  );
  const here = new Set(versions.keys());
  for (const folder of pluginFolders(root))
    await manifestIn(folder).then(
      ({ id }) => here.add(id),
      () => undefined,
    );
  await read("order.json", (value) =>
    Array.isArray(value)
      ? value.filter((id) => !here.has(id)).map((id) => `there is no ${String(id)}`)
      : ["it must be a list of ids"],
  );
  return problems;
}

export async function checkPlugins(
  root: string,
  published: readonly PublishedPlugin[],
  options: { cache?: string } = {},
): Promise<Problem[]> {
  const problems: Problem[] = [];
  const owners = new Map<string, string>();
  const out = await mkdtemp(path.join(tmpdir(), "check-plugins-"));
  try {
    for (const folder of pluginFolders(root)) {
      const plugin = path.relative(root, folder).split(path.sep).join("/");
      const report = (found: readonly string[]) =>
        problems.push(...found.map((problem) => ({ plugin, problem })));
      let manifest: PluginManifest;
      try {
        manifest = await manifestIn(folder);
      } catch (error) {
        report([(error as Error).message]);
        continue;
      }
      const other = owners.get(manifest.id);
      if (other) report([`${other} has the id ${manifest.id} too`]);
      owners.set(manifest.id, plugin);
      const binding = pluginBinding(manifest);
      const same = binding && owners.get(binding);
      if (same) report([`${same} is for ${binding} too`]);
      if (binding) owners.set(binding, plugin);
      const wrong = [
        ...idProblems(plugin, manifest.id),
        ...textProblems(manifest),
        ...(await readmeProblems(folder)),
        ...iconProblems(folder),
      ];
      report(wrong);
      // It would be refused for the same reasons.
      if (wrong.length) continue;
      try {
        const packed = await packPlugin(folder, out, {
          cache: options.cache ?? path.join(out, "cache"),
        });
        report(versionProblems(manifest, packed.sha256, published));
      } catch (error) {
        report([`it cannot be packed: ${(error as Error).message}`]);
      }
    }
  } finally {
    await rm(out, { recursive: true, force: true });
  }
  return problems;
}

function idProblems(plugin: string, id: string): string[] {
  const [place, ...names] = plugin.split("/");
  const problems = names
    .filter((name) => !/^[a-z0-9][a-z0-9-]*$/.test(name))
    .map((name) => `the folder ${name} may have only a-z, 0-9 and -`);
  if (place === "community") {
    const expected = `community.${names.join(".")}`;
    if (id !== expected) problems.push(`its id must be ${expected}`);
  } else if (!id.startsWith("ai.phi.")) problems.push("its id must start with ai.phi.");
  return problems;
}

function textProblems(manifest: PluginManifest): string[] {
  const { meta } = manifest;
  const problems: string[] = [];
  if (!meta.name.en?.trim()) problems.push("meta.name has no English text");
  if (!meta.summary?.en?.trim()) problems.push("meta.summary has no English text");
  // Another file would be shown without the checks of the icon.
  if (meta.icon && !/^icon\.(?:svg|png)$/.test(meta.icon))
    problems.push("meta.icon must be icon.svg or icon.png");
  for (const { id, name } of providersOf(manifest))
    if (!name.en?.trim()) problems.push(`the name of provider ${id} has no English text`);
  return problems;
}

function versionProblems(
  manifest: PluginManifest,
  sha256: string,
  published: readonly PublishedPlugin[],
): string[] {
  const { id, version } = manifest;
  const versions = published
    .filter((item) => item.id === id)
    .sort((a, b) => compareVersions(b.version, a.version));
  const [latest] = versions;
  if (!latest) return [];
  const same = versions.find((item) => item.version === version);
  if (same && same.sha256 !== sha256)
    return [`it changed, but ${version} is published: raise the version above ${latest.version}`];
  if (same?.retired)
    return [
      `${version} is signed with a key that was replaced: raise the version above ${latest.version}`,
    ];
  // Two that differ in what follows a + are the same one to Athena.
  if (version !== latest.version && compareVersions(version, latest.version) <= 0)
    return [`${version} is not above ${latest.version}, which is published`];
  let changes: string[];
  try {
    changes = breakingChanges(latest.manifest, manifest);
  } catch (error) {
    // No version may do that.
    return [(error as Error).message];
  }
  if (isMajorChange(latest.version, version)) return [];
  return changes.map((change) => `${change}: this needs a new major version`);
}

export async function main(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: { root: { type: "string", default: "." } },
  });
  const root = path.resolve(values.root);
  const published = await readPublished(
    root,
    githubReleases(await readRepository(root)),
    path.join(root, ".cache", "releases"),
  );
  const problems = [
    ...(await checkFiles(root)),
    ...(await checkLists(root, published.versions)),
    ...(await checkPlugins(root, published.plugins, {
      cache: path.join(root, ".cache", "assets"),
    })),
  ];
  for (const { plugin, problem } of problems) console.error(`${plugin}: ${problem}`);
  if (problems.length) process.exit(1);
  console.log("Every plugin can be published.");
}
