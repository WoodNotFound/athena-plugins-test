/**
 * Makes `tools/dist/sign.mjs` and `tools/dist/publish.mjs`, or says whether
 * they still are what their sources give:
 *
 *   pnpm build:dist
 *   pnpm build:dist --check
 *
 * The files are committed, so what runs beside the private key, or may write to
 * the repository, was reviewed and is not downloaded there.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import { packageLicenses } from "./licenses.mts";

export const STEPS = ["sign", "publish"] as const;
const DIST = path.join(import.meta.dirname, "dist");

export async function stepBundle(step: (typeof STEPS)[number]): Promise<string> {
  const root = path.resolve(import.meta.dirname, "..");
  const { outputFiles, metafile } = await build({
    stdin: {
      contents: `import { main } from "./${step}.mts";\nawait main(process.argv.slice(2));\n`,
      resolveDir: import.meta.dirname,
    },
    absWorkingDir: root,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node24",
    metafile: true,
    logLevel: "silent",
    write: false,
  });
  const licenses = await packageLicenses(
    Object.keys(metafile.inputs).map((file) => path.resolve(root, file)),
  );
  const notice = [
    `Made from tools/${step}.mts by \`pnpm build:dist\`. It contains:`,
    ...licenses.flatMap(({ title, text }) => ["", title, "", text]),
  ].join("\n");
  const comment = notice
    .split("\n")
    .map((line) => `// ${line}`.trimEnd())
    .join("\n");
  return `${comment}\n${outputFiles[0]!.text}`;
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { check: { type: "boolean" } } });
  for (const step of STEPS) {
    const file = path.join(DIST, `${step}.mjs`);
    const text = await stepBundle(step);
    if (!values.check) {
      await mkdir(DIST, { recursive: true });
      await writeFile(file, text);
    } else if ((await readFile(file, "utf8").catch(() => "")) !== text) {
      console.error(`tools/dist/${step}.mjs is out of date: run pnpm build:dist`);
      process.exitCode = 1;
    }
  }
}
