/** What a published package is called, and where it is. */
import { readFile } from "node:fs/promises";
import path from "node:path";

/** `repository.json`: the only place that says where all this is published. */
export interface Repository {
  /** `owner/name` on GitHub. */
  name: string;
  /** Its GitHub Pages, which have the list. */
  site: string;
}

export async function readRepository(root: string): Promise<Repository> {
  const { name, site } = JSON.parse(
    await readFile(path.join(root, "repository.json"), "utf8"),
  ) as Partial<Repository>;
  if (!name || !/^[\w.-]+\/[\w.-]+$/.test(name))
    throw new Error("repository.json needs a name, as owner/name");
  if (!site || !/^https:\/\/.+\/$/.test(site))
    throw new Error("repository.json needs a site, from https:// to a last /");
  return { name, site };
}

export const listUrl = ({ site }: Repository) => `${site}v1/index.json`;

export const tagOf = (id: string, version: string) => `${id}-v${version}`;
export const fileOf = (id: string, version: string) => `${id}-${version}.athenapkg`;
export const downloadUrl = ({ name }: Repository, id: string, version: string) =>
  `https://github.com/${name}/releases/download/${tagOf(id, version)}/${fileOf(id, version)}`;

/** Undefined for a release that is no plugin's, such as the SDK's. */
export function readTag(tag: string): { id: string; version: string } | undefined {
  const [, id, version] = /^([a-z0-9]+(?:\.[a-z0-9-]+?)+)-v(\d+\.\d+\.\d+.*)$/.exec(tag) ?? [];
  return id && version ? { id, version } : undefined;
}
