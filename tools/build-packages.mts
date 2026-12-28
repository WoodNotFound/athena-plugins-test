/**
 * Makes the packages that others use our SDK, shared code and tools from:
 *
 *   pnpm build:packages               all three, into packages/
 *   pnpm build:packages sdk shared    only these
 *
 * In this repository the three run from their sources. A package has the same
 * entries as compiled code with its types, and a package.json that says so.
 */
import { execFile } from "node:child_process";
import { existsSync, globSync } from "node:fs";
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs, promisify } from "node:util";
import { build } from "esbuild";

export const PACKAGES = ["sdk", "shared", "tools"] as const;
export type PackageName = (typeof PACKAGES)[number];

const ROOT = path.resolve(import.meta.dirname, "..");
/** Where the code of each is; what is below it is below `dist/` in the package. */
const CODE: Record<PackageName, string> = { sdk: "sdk/src", shared: "shared", tools: "tools" };
/** What a package has besides its code, when its folder has it. */
const TEXTS = ["README.md", "LICENSE", "THIRD_PARTY_NOTICES.md"];
const TSC = createRequire(import.meta.url).resolve("typescript/bin/tsc");

const run = promisify(execFile);

interface PackageJson {
  version: string;
  exports: Record<string, string>;
  bin?: Record<string, string>;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

/** Builds one package and packs it as `athena-plugin-<name>-<version>.tgz` into `out`. Returns the file. */
export async function buildPackage(name: PackageName, out: string): Promise<string> {
  const folder = path.join(ROOT, name);
  const source: PackageJson = JSON.parse(await readFile(path.join(folder, "package.json"), "utf8"));
  const work = await mkdtemp(path.join(tmpdir(), "build-package-"));
  try {
    const stage = path.join(work, "package");
    const dist = path.join(stage, "dist");
    const entries = entriesOf(folder, source.exports);
    const files = [...entries.map(([, file]) => file), ...Object.values(source.bin ?? {})];
    await compile(
      name,
      files.map((file) => path.join(folder, file)),
      dist,
      source,
    );
    if (entries.length) await writeTypes(name, dist, path.join(work, "types"));
    // The tools look for them beside their code.
    if (existsSync(path.join(folder, "licenses")))
      await cp(path.join(folder, "licenses"), path.join(dist, "licenses"), { recursive: true });
    const texts = TEXTS.filter((file) => existsSync(path.join(folder, file)));
    for (const file of texts) await copyFile(path.join(folder, file), path.join(stage, file));

    const manifest = compiledManifest(name, source, entries, ["dist", ...texts]);
    const { packageManager } = JSON.parse(await readFile(path.join(ROOT, "package.json"), "utf8"));
    await writeFile(
      path.join(stage, "package.json"),
      // Packed by this repository's pnpm, which takes the field out again.
      `${JSON.stringify({ ...manifest, packageManager }, null, 2)}\n`,
    );

    const file = `athena-plugin-${name}-${source.version}.tgz`;
    await run("pnpm", ["pack", "--ignore-workspace", "--out", path.join(work, file)], {
      cwd: stage,
    });
    await mkdir(out, { recursive: true });
    await copyFile(path.join(work, file), path.join(out, file));
    return path.join(out, file);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/** The entries and their files. `./*` stands for every file that is no test. */
function entriesOf(folder: string, exports: PackageJson["exports"]): [string, string][] {
  return Object.entries(exports)
    .filter(([entry]) => entry !== "./package.json")
    .flatMap(([entry, file]): [string, string][] =>
      entry === "./*"
        ? globSync(file.replace("*", "**/*"), {
            cwd: folder,
            exclude: ["**/node_modules/**", "**/*.test.ts"],
          })
            .sort()
            .map((found) => [`./${found.replace(/\.ts$/, "")}`, `./${found}`])
        : [[entry, file]],
    );
}

/** The package.json of a package, whose entries are the compiled ones. */
function compiledManifest(
  name: PackageName,
  source: PackageJson,
  entries: readonly [string, string][],
  files: string[],
): object {
  const built = (file: string) => {
    const code = path.relative(path.join(ROOT, CODE[name]), path.join(ROOT, name, file));
    return `dist/${code.replace(/\.m?ts$/, "")}`;
  };
  const exports = entries.map(([entry, file]) => [
    entry,
    { types: `./${built(file)}.d.ts`, default: `./${built(file)}.js` },
  ]);
  const commands = Object.entries(source.bin ?? {}).map(([command, file]) => [
    command,
    `${built(file)}.js`,
  ]);
  const manifest: Record<string, unknown> = {
    ...source,
    files,
    exports: { ...Object.fromEntries(exports), "./package.json": "./package.json" },
    ...(source.bin && { bin: Object.fromEntries(commands) }),
  };
  for (const field of ["private", "scripts", "devDependencies"]) delete manifest[field];
  return manifest;
}

async function compile(
  name: PackageName,
  entryPoints: string[],
  outdir: string,
  { dependencies, peerDependencies }: PackageJson,
): Promise<void> {
  const { metafile } = await build({
    entryPoints,
    absWorkingDir: ROOT,
    outbase: path.join(ROOT, CODE[name]),
    outdir,
    bundle: true,
    // What two entries use is there once, so both have the same classes.
    splitting: true,
    format: "esm",
    platform: "node",
    target: "node24",
    external: Object.keys({ ...dependencies, ...peerDependencies }),
    metafile: true,
    logLevel: "silent",
  });
  const others = Object.keys(metafile.inputs).filter((file) => file.includes("node_modules/"));
  if (others.length)
    throw new Error(`${name} needs what its dependencies do not name: ${others.join(", ")}`);
}

async function writeTypes(name: PackageName, dist: string, outDir: string): Promise<void> {
  const project = ["-p", path.join(ROOT, name), "--outDir", outDir];
  // From the root, since the shared code reads the sources of the SDK.
  const options = [
    "--rootDir",
    ROOT,
    "--noEmit",
    "false",
    "--declaration",
    "--emitDeclarationOnly",
  ];
  await run(process.execPath, [TSC, ...project, ...options]).catch(({ stdout, message }) => {
    throw new Error(`${name} has no types: ${stdout || message}`);
  });
  await cp(path.join(outDir, CODE[name]), dist, { recursive: true });
}

if (import.meta.main) {
  const { positionals } = parseArgs({ allowPositionals: true });
  const isPackage = (name: string): name is PackageName =>
    (PACKAGES as readonly string[]).includes(name);
  if (!positionals.every(isPackage)) {
    console.error(`Usage: pnpm build:packages [${PACKAGES.join("|")}]...`);
    process.exit(2);
  }
  const names = positionals.length ? positionals : PACKAGES;
  const out = path.join(ROOT, "packages");
  for (const file of await Promise.all(names.map((name) => buildPackage(name, out))))
    console.log(path.relative(process.cwd(), file));
}
