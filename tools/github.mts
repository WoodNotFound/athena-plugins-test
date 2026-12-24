import type { Repository } from "./names.mts";

export interface Releases {
  /** The tags of every release that has a package. */
  tags(): Promise<string[]>;
  read(
    tag: string,
  ): Promise<{ name: string; sha256: string; bytes(): Promise<Uint8Array> } | undefined>;
  /** Makes the release with its one file, whole or not at all. */
  create(tag: string, name: string, bytes: Uint8Array): Promise<string>;
}

interface Release {
  id: number;
  tag_name: string;
  draft: boolean;
  upload_url: string;
  assets: {
    name: string;
    state: string;
    digest: string | null;
    browser_download_url: string;
  }[];
}

/** The releases of the repository. `GITHUB_TOKEN` is needed to make one. */
export function githubReleases(
  repository: Repository,
  ask: typeof fetch = fetch,
  token: string | undefined = process.env.GITHUB_TOKEN,
  commit: string | undefined = process.env.GITHUB_SHA,
): Releases {
  const api = `https://api.github.com/repos/${repository.name}/releases`;
  const send = async (url: string, init: RequestInit = {}) => {
    const response = await ask(url, {
      ...init,
      headers: {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        ...(token && { authorization: `Bearer ${token}` }),
        ...init.headers,
      },
    });
    if (!response.ok)
      throw new Error(
        `GitHub answered ${response.status} to ${init.method ?? "GET"} ${new URL(url).pathname}`,
      );
    return response;
  };
  const all = async (): Promise<Release[]> => {
    const found: Release[] = [];
    for (let page = 1; ; page++) {
      const response = await send(`${api}?per_page=100&page=${page}`);
      const items = (await response.json()) as Release[];
      found.push(...items);
      if (items.length < 100) return found;
    }
  };
  let listed: Promise<Release[]> | undefined;
  const packageOf = (release: Release) =>
    release.assets.find(({ name, state }) => name.endsWith(".athenapkg") && state === "uploaded");
  return {
    async tags() {
      const releases = await (listed = all());
      return releases
        .filter((release) => !release.draft && packageOf(release))
        .map((release) => release.tag_name);
    },
    async read(tag) {
      const release = (await (listed ??= all())).find(
        (item) => !item.draft && item.tag_name === tag,
      );
      const asset = release && packageOf(release);
      if (!asset) return undefined;
      const digest = asset.digest?.replace(/^sha256:/, "");
      if (!digest) throw new Error(`GitHub has no digest for ${asset.name}`);
      return {
        name: asset.name,
        sha256: digest,
        bytes: async () => {
          // A public address: the token has no business there.
          const response = await ask(asset.browser_download_url);
          if (!response.ok) throw new Error(`${asset.name} answered ${response.status}`);
          return new Uint8Array(await response.arrayBuffer());
        },
      };
    },
    async create(tag, name, bytes) {
      // Left by a run that broke off; people never saw it.
      for (const left of await all())
        if (left.draft && left.tag_name === tag)
          await send(`${api}/${left.id}`, { method: "DELETE" });
      const json = { "content-type": "application/json" };
      const draft = (await (
        await send(api, {
          method: "POST",
          headers: json,
          body: JSON.stringify({
            tag_name: tag,
            name: tag,
            draft: true,
            ...(commit && { target_commitish: commit }),
          }),
        })
      ).json()) as Release;
      const upload = new URL(draft.upload_url.replace(/\{.*$/, ""));
      upload.searchParams.set("name", name);
      await send(upload.href, {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: new Blob([new Uint8Array(bytes)]),
      });
      await send(`${api}/${draft.id}`, {
        method: "PATCH",
        headers: json,
        body: JSON.stringify({ draft: false, make_latest: "false" }),
      });
      listed = undefined;
      return tag;
    },
  };
}
