/**
 * The steps that may write to the repository and its site. Like sign.mts they
 * run from one committed file, `tools/dist/publish.mjs`, with nothing installed:
 *
 *   publish upload <work>    uploads the packages in `signed/`
 *   publish ready <work>     stops unless `site/` may replace what is online
 *                            … then `site/` becomes the site …
 *   publish confirm <work>   waits until people get the new list
 *
 * Each can be run again. Until the site changes, people have the list from
 * before.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { githubReleases, type Releases } from "./github.mts";
import { packagesIn, readPackage, sha256 } from "./index.mts";
import { readRepository, tagOf, type Repository } from "./names.mts";
import { mayReplace, onlineList, readKeys, type OurKeys } from "./online.mts";

/** Uploads `signed/`. What is there from a run that broke off is used again. */
export async function uploadPackages(options: {
  work: string;
  releases: Releases;
}): Promise<string[]> {
  const { work, releases } = options;
  const uploaded: string[] = [];
  for (const { file, bytes } of await packagesIn(work, "signed")) {
    const { id, manifest } = readPackage({ url: file, bytes });
    const tag = tagOf(id, manifest.version);
    const expected = sha256(bytes);
    const isThere = async () => {
      const release = await releases.read(tag);
      if (!release) return false;
      if (release.name !== file || release.sha256 !== expected)
        throw new Error(`release ${tag} is there with another package`);
      return true;
    };
    if (await isThere()) continue;
    await releases.create(tag, file, bytes);
    if (!(await isThere())) throw new Error(`release ${tag} did not appear`);
    uploaded.push(tag);
  }
  return uploaded;
}

const newList = (work: string) => readFile(path.join(work, "site", "v1", "index.json"), "utf8");

/**
 * An old run that is started again has an old list, which would free the
 * versions that were blocked since.
 */
export async function readyToDeploy(options: {
  work: string;
  repository: Repository;
  keys: OurKeys;
  fetch?: typeof fetch;
}): Promise<void> {
  const { work, repository, keys } = options;
  mayReplace(await onlineList(repository, options.fetch), await newList(work), keys);
}

/** A release is done when people get its list. */
export async function confirmRelease(options: {
  work: string;
  repository: Repository;
  fetch?: typeof fetch;
  tries?: number;
  pause?: number;
}): Promise<void> {
  const { work, repository, tries = 60, pause = 15_000 } = options;
  const expected = await newList(work);
  for (let left = tries; left > 0; left--) {
    const online = await onlineList(repository, options.fetch).catch(() => undefined);
    if (online === expected) return;
    if (left > 1) await sleep(pause);
  }
  throw new Error("the new list is not online yet");
}

export async function main(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { root: { type: "string", default: "." } },
  });
  const [command, work] = positionals;
  const repository = () => readRepository(values.root);
  if (work && command === "upload")
    console.log(
      (
        await uploadPackages({
          work,
          releases: githubReleases(await repository()),
        })
      ).join("\n") || "Every package is there already.",
    );
  else if (work && command === "ready")
    await readyToDeploy({
      work,
      repository: await repository(),
      keys: await readKeys(values.root),
    });
  else if (work && command === "confirm")
    await confirmRelease({ work, repository: await repository() });
  else {
    console.error("Usage: publish <upload|ready|confirm> <work folder>");
    process.exit(2);
  }
}
