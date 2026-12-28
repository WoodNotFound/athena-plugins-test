import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { ENTRY, packedManifest } from "./plugins.mts";

export interface BundledPlugin {
  id: string;
  version: string;
  /** Every file the code was made from, by its real path. */
  inputs: string[];
}

/**
 * Writes a loadable plugin folder: athena-plugin.json (main: "index.mjs"),
 * index.mjs, the introductions, the notices, the icon, images/ and the folder of
 * its page. A plugin whose manifest has no `main` has no code, and gets no
 * index.mjs.
 */
export async function bundlePlugin(
  source: string,
  target: string,
  options: {
    /** Whether to run the code once, to see that it loads. */
    load?: boolean;
  } = {},
): Promise<BundledPlugin> {
  const text = await readFile(path.join(source, "athena-plugin.json"), "utf8");
  const manifest = JSON.parse(text);
  await rm(target, { recursive: true, force: true });
  await mkdir(target, { recursive: true });
  const hasCode = manifest.main !== undefined;
  const inputs = hasCode ? await bundleCode(source, target) : [];
  // So a package that cannot load is never made.
  if (hasCode && options.load !== false)
    await import(`${pathToFileURL(path.resolve(target, ENTRY)).href}?built=${Date.now()}`);
  await copyFiles(source, target, manifest);
  await writeFile(path.join(target, "athena-plugin.json"), packedManifest(text));
  return { id: manifest.id, version: manifest.version, inputs };
}

async function bundleCode(source: string, target: string): Promise<string[]> {
  const entry = path.join(target, ENTRY);
  const root = path.resolve(source);
  const { metafile } = await build({
    stdin: {
      // A source exports an object with its manifest; the host asks a package
      // for `activate` alone and reads the manifest from the file.
      contents: `
        import * as source from "./src/index";
        const plugins = Object.values(source).filter(
          (value) => value && typeof value === "object" &&
            "manifest" in value && typeof value.activate === "function",
        );
        if (plugins.length !== 1)
          throw new Error("src/index.ts must export one plugin, not " + plugins.length);
        export const activate = (api) => plugins[0].activate(api);
      `,
      resolveDir: root,
      loader: "js",
    },
    // The names of the files are written into the code, from here on.
    absWorkingDir: root,
    outfile: path.resolve(entry),
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node24",
    // CommonJS code of a dependency loads Node's modules with it.
    banner: {
      js: 'import { createRequire } from "node:module";\nconst require = createRequire(import.meta.url);',
    },
    legalComments: "none",
    logLevel: "silent",
    metafile: true,
  });
  return Object.keys(metafile.inputs)
    .filter((file) => file !== "<stdin>")
    .map((file) => path.resolve(root, file));
}

/** What a package has besides its code and manifest. */
async function copyFiles(
  source: string,
  target: string,
  manifest: { meta?: { icon?: string }; ui?: { entry?: string } },
): Promise<void> {
  const names = (await readdir(source, { withFileTypes: true }))
    .filter((file) =>
      file.isDirectory()
        ? file.name === "images"
        : /^README(\.[^.]+)?\.md$/.test(file.name) ||
          /^icon\.(svg|png)$/.test(file.name) ||
          file.name === "THIRD_PARTY_NOTICES.md",
    )
    .map((file) => file.name);
  if (manifest.meta?.icon) names.push(inside(source, manifest.meta.icon));
  if (manifest.ui?.entry) {
    // The page is served with everything beside it.
    const folder = path.dirname(inside(source, manifest.ui.entry));
    if (folder === ".") throw new Error("ui.entry must be in a folder of its own");
    names.push(folder);
  }
  for (const name of new Set(names))
    await cp(path.join(source, name), path.join(target, name), {
      recursive: true,
    });
}

function inside(root: string, name: string): string {
  const relative = path.relative(root, path.resolve(root, name));
  if (!relative || relative.startsWith("..") || path.isAbsolute(name))
    throw new Error(`${name} is not in the plugin's folder`);
  return relative;
}
