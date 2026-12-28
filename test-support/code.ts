import assert from "node:assert/strict";
import { globSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The repository's own folder. */
export const root = fileURLToPath(new URL("../", import.meta.url));

/**
 * The folders with the code of a plugin, or with code that gets into one. They
 * are named one by one, so no scratch folder and nothing built is read.
 */
export const PLUGIN_CODE = ["plugins", "community", "shared", "sdk/src", "templates"];

/**
 * The text of every code file in these folders, by its path from the root. Only
 * `community` may have none: any other folder without code has been moved, and a
 * check of nothing would pass. The files without an extension are there too, since
 * the bundler takes them for JavaScript when code imports them.
 */
export function readCode(folders: readonly string[]): Map<string, string> {
  return new Map(
    folders.flatMap((folder) => {
      const options = { cwd: root, exclude: ["**/node_modules/**"] };
      const files = globSync(`${folder}/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}`, options);
      assert.ok(files.length > 0 || folder === "community", `there is no code in ${folder}/`);
      const plain = globSync(`${folder}/**/!(*.*)`, options).filter((file) =>
        statSync(path.join(root, file)).isFile(),
      );
      return [...files, ...plain]
        .sort()
        .map((file): [string, string] => [
          file.split(path.sep).join("/"),
          readFileSync(path.join(root, file), "utf8"),
        ]);
    }),
  );
}
