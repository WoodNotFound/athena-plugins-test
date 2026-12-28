import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  appendFile,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { createTestApi } from "@phi-ai/athena-plugin-sdk/testing";
import { unzipSync } from "fflate";
import { buildPackage, PACKAGES, type PackageName } from "./build-packages.mts";
import { manifestOf, testKeys, writePlugin } from "./fixtures";
import { packPlugin } from "./pack.mts";
import { readManifest } from "./plugins.mts";

// What somebody can do who has the three packages and npm, but not this
// repository. Everything here is in a folder of its own, far from node_modules.

const root = path.resolve(import.meta.dirname, "..");
const run = promisify(execFile);

/** Without what this run was started with, such as the settings of a workflow. */
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => !/^(?:npm_|pnpm_|GITHUB_|PLUGIN_|NODE_)/i.test(name),
  ),
);

let work: string;
const packages = {} as Record<PackageName, string>;
/** Has the three packages and what the plugins in it need themselves. */
let everything: string;
/** Has the tools alone. Its plugin `bot` has an SDK of its own, which is marked. */
let toolsOnly: string;
let bot: string;
/** The only package that this repository does not have itself. It needs no other. */
const JSON_SCHEMA_TYPES = { "@types/json-schema": "7.0.15" };
const MARK = "this is the SDK of the plugin";

const write = async (folder: string, name: string, content: string | object) => {
  const file = path.join(folder, name);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, typeof content === "string" ? content : JSON.stringify(content));
};

const ours = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));

test("the shared code names its dependencies in the versions the plugins here use", async () => {
  const shared = JSON.parse(await readFile(path.join(root, "shared/package.json"), "utf8"));
  const names = Object.keys(shared.dependencies);
  assert.ok(names.length > 0);
  assert.deepEqual(
    shared.dependencies,
    Object.fromEntries(names.map((name) => [name, ours.dependencies[name]])),
  );
});

/**
 * Installs from files and from npm with this repository's pnpm: another one may
 * take a version that was published a minute ago. What its lockfile has comes in
 * the same version, so nothing new on npm changes what is tried here.
 */
async function install(folder: string, dependencies: Record<string, string>): Promise<void> {
  const { packageManager } = ours;
  await write(folder, "package.json", {
    private: true,
    type: "module",
    packageManager,
    dependencies,
  });
  await write(folder, "pnpm-workspace.yaml", "minimumReleaseAge: 1440\n");
  await cp(path.join(root, "pnpm-lock.yaml"), path.join(folder, "pnpm-lock.yaml"));
  // The lockfile is not of this package.json, which CI would refuse.
  await run("pnpm", ["install", "--ignore-scripts", "--no-frozen-lockfile"], { cwd: folder, env });
}

/** The packages from npm in a lockfile, each as `name@version`. */
async function lockedIn(folder: string): Promise<Set<string>> {
  const text = await readFile(path.join(folder, "pnpm-lock.yaml"), "utf8");
  const names = text.matchAll(/^ {2}'?(@?[^\s'@]+@\d[^\s'(]*)'?:/gm);
  return new Set([...names].map(([, name]) => name!));
}

const command = (folder: string) => path.join(folder, "node_modules/.bin/athena-plugin");

/** A copy of a template as its author has it, under an id of theirs. */
async function copyTemplate(name: string, target: string): Promise<void> {
  await cp(path.join(root, "templates", name), target, {
    recursive: true,
    filter: (file) => !file.endsWith(".test.ts"),
  });
  const manifest = JSON.parse(await readFile(path.join(target, "athena-plugin.json"), "utf8"));
  await write(target, "athena-plugin.json", { ...manifest, id: `community.me.${name}` });
}

/** The SDK once more, as a later version whose `im-helpers` can be told apart. */
async function markedSdk(): Promise<string> {
  const folder = path.join(work, "marked");
  await mkdir(folder);
  await run("tar", ["-xzf", packages.sdk, "-C", folder]);
  const sdk = path.join(folder, "package");
  const manifest = JSON.parse(await readFile(path.join(sdk, "package.json"), "utf8"));
  await write(sdk, "package.json", { ...manifest, version: "1.1.1" });
  await appendFile(
    path.join(sdk, manifest.exports["./im-helpers"].default),
    `\nglobalThis.sdkMark = ${JSON.stringify(MARK)};\n`,
  );
  const file = path.join(work, "marked.tgz");
  await run("tar", ["-czf", file, "-C", folder, "package"]);
  return file;
}

/** A data source, which has no code and is always one of ours. */
const source = { "src/index.ts": undefined };
const sourceManifest = manifestOf("ai.phi.mail", "1.0.0", {
  main: undefined,
  engines: { athenaPluginApi: "^1.1.0" },
  contributes: { sources: [{ service: "gmail" }] },
});

const MODEL_PLUGIN = `
  import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
  import type { AthenaPlugin } from "@phi-ai/athena-plugin-sdk/athena-plugin";
  import { createAiSdkProvider } from "@phi-ai/athena-plugin-shared/ai-sdk/provider";
  import { bearer } from "@phi-ai/athena-plugin-shared/bearer";
  import { bundledManifest } from "@phi-ai/athena-plugin-shared/manifest";
  import manifest from "../athena-plugin.json";

  export const plugin: AthenaPlugin = {
    manifest: bundledManifest(manifest),
    activate(api) {
      api.providers.register(
        createAiSdkProvider(api, {
          id: "example",
          address: () => "https://api.example.com/v1",
          language: (id, context) =>
            createOpenAICompatible({
              name: "example",
              baseURL: context.baseUrl,
              fetch: context.fetch(bearer),
            })(id),
          rules: {
            toolChoice: "any",
            structuredOutput: "schema",
            sampling: true,
            images: true,
            files: false,
            strictTools: false,
          },
          listModels: async () => [],
          check: async () => {},
        }),
      );
    },
  };
`;
const modelManifest = manifestOf("community.me.model", "1.0.0", {
  settings: {
    apiKey: { type: "secret", label: { en: "Key" }, sendTo: "https://api.example.com" },
  },
  contributes: {
    providers: [{ id: "example", name: { en: "Example" }, supports: ["responses", "chat"] }],
  },
});

/** The files of a package, by their names in it. */
async function filesOf(file: string): Promise<string[]> {
  const { stdout } = await run("tar", ["-tzf", file]);
  return stdout
    .trim()
    .split("\n")
    .map((name) => name.replace(/^package\//, ""));
}

async function readIn(file: string, name: string): Promise<string> {
  return (await run("tar", ["-xzOf", file, `package/${name}`])).stdout;
}

/** Unpacks a plugin's package and starts it, as Athena would. */
async function start(file: string) {
  const folder = await mkdtemp(path.join(work, "installed-"));
  for (const [name, bytes] of Object.entries(unzipSync(await readFile(file)))) {
    await mkdir(path.dirname(path.join(folder, name)), { recursive: true });
    await writeFile(path.join(folder, name), bytes);
  }
  const manifest = readManifest(await readFile(path.join(folder, "athena-plugin.json"), "utf8"));
  const started = createTestApi({ manifest, fetch: () => assert.fail("starting asks nobody") });
  if (manifest.main) {
    const { activate } = await import(pathToFileURL(path.join(folder, manifest.main)).href);
    await activate(started.api);
  }
  return { folder, manifest, started };
}

describe("the three packages", { concurrency: true }, () => {
  before(async () => {
    work = await realpath(await mkdtemp(path.join(tmpdir(), "three-packages-")));
    await Promise.all(
      PACKAGES.map(async (name) => {
        packages[name] = await buildPackage(name, path.join(work, "packages"));
      }),
    );
    everything = path.join(work, "everything");
    toolsOnly = path.join(work, "tools-only");
    const tools = { "@phi-ai/athena-plugin-tools": `file:${packages.tools}` };
    bot = path.join(toolsOnly, "plugins/bot");
    await Promise.all([
      copyTemplate("tool", path.join(everything, "plugins/tool")),
      copyTemplate("im-bot", path.join(everything, "plugins/im-bot")),
      writePlugin(everything, "plugins/model", modelManifest, { "src/index.ts": MODEL_PLUGIN }),
      writePlugin(everything, "plugins/mail", sourceManifest, source),
      copyTemplate("im-bot", bot),
      writePlugin(toolsOnly, "plugins/mail", sourceManifest, source),
    ]);
    const { dependencies, devDependencies } = ours;
    const { ws } = dependencies;
    await Promise.all([
      install(everything, {
        ...tools,
        "@phi-ai/athena-plugin-sdk": `file:${packages.sdk}`,
        "@phi-ai/athena-plugin-shared": `file:${packages.shared}`,
        "@ai-sdk/openai-compatible": dependencies["@ai-sdk/openai-compatible"],
        ws,
        // For the test of the types alone. The second is for those of @ai-sdk/provider.
        "@types/node": devDependencies["@types/node"],
        ...JSON_SCHEMA_TYPES,
      }),
      install(toolsOnly, tools),
      markedSdk().then((sdk) => install(bot, { "@phi-ai/athena-plugin-sdk": `file:${sdk}`, ws })),
    ]);
  });
  after(() => rm(work, { recursive: true, force: true }));

  test("the folders are installed with this repository's pnpm, its 24 hours and its versions", async () => {
    const here = await lockedIn(root);
    for (const folder of [everything, toolsOnly, bot]) {
      const pnpm = async (...args: string[]) =>
        (await run("pnpm", args, { cwd: folder, env })).stdout.trim();
      assert.equal(`pnpm@${await pnpm("--version")}`, ours.packageManager);
      assert.equal(await pnpm("config", "get", "minimumReleaseAge"), "1440");
      const installed = await lockedIn(folder);
      assert.ok(installed.size > 0);
      assert.deepEqual(
        [...installed.difference(here)],
        folder === everything
          ? Object.entries(JSON_SCHEMA_TYPES).map((entry) => entry.join("@"))
          : [],
      );
    }
  });

  test("each template and a model plugin and a data source are checked and packed with the three packages alone", async () => {
    const pack = async (name: string) => {
      const out = path.join(work, "packed", name);
      await run(command(everything), ["package", `plugins/${name}`, "--out", out], {
        cwd: everything,
        env,
      });
      const [file, ...others] = await readdir(out);
      assert.deepEqual(others, []);
      return start(path.join(out, file!));
    };
    const [tool, bot, model, mail] = await Promise.all(
      ["tool", "im-bot", "model", "mail"].map(pack),
    );
    assert.deepEqual([...tool!.started.tools.keys()], ["look_up_word"]);
    assert.deepEqual([...bot!.started.channels.keys()], ["community.me.im-bot"]);
    assert.deepEqual([...model!.started.providers.keys()], ["example"]);
    assert.equal(mail!.manifest.id, "ai.phi.mail");
    assert.equal((await readdir(mail!.folder)).includes("index.mjs"), false);
    // The tools bring the license that this package does not have itself.
    assert.match(
      await readFile(path.join(model!.folder, "LICENSES.txt"), "utf8"),
      /^@ai-sdk\/provider-utils \d/m,
    );
  });

  test("the same sources give the same package from the repository and from the packed tools", async () => {
    const here = await packPlugin(path.join(root, "templates/tool"), path.join(work, "here"), {
      cache: path.join(work, "cache"),
    });
    const copy = path.join(everything, "same/tool");
    await cp(path.join(root, "templates/tool"), copy, { recursive: true });
    const out = path.join(work, "there");
    await run(command(everything), ["package", copy, "--out", out], { cwd: everything, env });
    const there = await readFile(path.join(out, path.basename(here.file)));
    assert.deepEqual(there, await readFile(here.file));
  });

  test("the types of every entry resolve", async () => {
    const entries: string[] = [];
    for (const name of ["sdk", "shared"] as const) {
      const manifest = JSON.parse(await readIn(packages[name], "package.json"));
      for (const entry of Object.keys(manifest.exports))
        if (entry !== "./package.json") entries.push(manifest.name + entry.slice(1));
    }
    assert.ok(entries.includes("@phi-ai/athena-plugin-sdk/im-helpers"));
    assert.ok(entries.includes("@phi-ai/athena-plugin-shared/ai-sdk/provider"));
    const code = [
      ...entries.map((entry, at) => `import * as entry${at} from "${entry}";`),
      `export const all = [${entries.map((_, at) => `entry${at}`).join(", ")}];`,
      'import type { AthenaPlugin } from "@phi-ai/athena-plugin-sdk/athena-plugin";',
      // Only `any` takes the number 1 for a plugin.
      "// @ts-expect-error",
      "export const plugin: AthenaPlugin = 1;",
    ];
    await write(everything, "types/entries.ts", code.join("\n"));
    await write(everything, "types/tsconfig.json", {
      compilerOptions: {
        target: "ESNext",
        module: "ESNext",
        moduleResolution: "bundler",
        lib: ["ESNext", "DOM"],
        types: ["node"],
        strict: true,
        noUncheckedIndexedAccess: true,
        resolveJsonModule: true,
        noEmit: true,
      },
      // The plugin too: its SDK and the one of the shared code are the same.
      files: ["entries.ts", "../plugins/model/src/index.ts"],
    });
    const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
    await run(process.execPath, [tsc, "-p", path.join(everything, "types")], { env }).catch(
      ({ stdout }) => assert.fail(stdout),
    );
  });

  test("every command runs from another folder with --root", async () => {
    const repository = path.join(work, "repository");
    const elsewhere = path.join(work, "elsewhere");
    const { privateKeys, publicKeys } = testKeys();
    await writePlugin(repository, "plugins/one", manifestOf("ai.phi.one"));
    await write(repository, "repository.json", {
      name: "someone/plugins",
      site: "https://example.com/plugins/",
    });
    await write(repository, "blocked.json", "[]");
    await write(repository, "order.json", "[]");
    await write(repository, "keys.json", publicKeys);
    // Stands in for GitHub and the site, where nothing is published yet.
    const asked = path.join(elsewhere, "asked.txt");
    await write(
      elsewhere,
      "nothing-online.mjs",
      `import { appendFileSync } from "node:fs";
      globalThis.fetch = async (url) => {
        const { host } = new URL(url);
        appendFileSync(${JSON.stringify(asked)}, host + "\\n");
        return host === "api.github.com" ? Response.json([]) : new Response("", { status: 404 });
      };`,
    );
    const pem = privateKeys.primary.export({ type: "pkcs8", format: "pem" }) as string;
    const athena = async (args: string[], more: Record<string, string> = {}) => {
      await writeFile(asked, "");
      const { stdout, stderr } = await run(command(everything), [...args, "--root", repository], {
        cwd: elsewhere,
        env: { ...env, NODE_OPTIONS: "--import ./nothing-online.mjs", ...more },
      });
      assert.equal(stderr, "");
      return { said: stdout.trim(), asked: (await readFile(asked, "utf8")).trim() };
    };
    const [github, site] = ["api.github.com", "example.com"];
    assert.deepEqual(await athena(["check"]), {
      said: "Every plugin can be published.",
      asked: github,
    });
    const packed = await athena(["package", "--all"]);
    assert.match(packed.said, /^\S*ai\.phi\.one-1\.0\.0\.athenapkg {2}\d+ bytes {2}[0-9a-f]{64}$/);
    assert.equal(packed.asked, "");
    assert.deepEqual(await readdir(path.join(repository, "dist")), ["ai.phi.one-1.0.0.athenapkg"]);
    assert.deepEqual(await athena(["release", "build", "work"]), {
      said: "ai.phi.one-v1.0.0",
      asked: github,
    });
    assert.deepEqual(await readdir(path.join(elsewhere, "work")), ["published", "unsigned"]);
    const signed = await athena(["sign", "work"], { PLUGIN_SIGNING_KEY: pem });
    assert.match(signed.said, /^List \d+ with 1 plugins\.$/);
    assert.equal(signed.asked, site);
    assert.deepEqual(await athena(["publish", "ready", "work"]), { said: "", asked: site });

    const refused = (args: string[]) =>
      run(command(everything), args, { cwd: elsewhere, env }).then(
        () => assert.fail("it did not fail"),
        ({ code, stdout, stderr }) => ({ code, stdout, usage: stderr.split(" ").slice(0, 3) }),
      );
    for (const args of [[], ["other"], ["toString"]])
      assert.deepEqual(await refused(args), {
        code: 2,
        stdout: "",
        usage: ["Usage:", "athena-plugin", "<check|package|release|sign|publish>"],
      });
  });

  test("the tools have their own SDK, and a plugin has the one it depends on", async () => {
    await assert.rejects(readdir(path.join(toolsOnly, "node_modules/@phi-ai/athena-plugin-sdk")), {
      code: "ENOENT",
    });
    const out = path.join(work, "own-sdk");
    const pack = (name: string) =>
      run(command(toolsOnly), ["package", `plugins/${name}`, "--out", out], {
        cwd: toolsOnly,
        env,
      });
    await Promise.all([pack("bot"), pack("mail")]);
    const files = unzipSync(await readFile(path.join(out, "community.me.im-bot-1.0.0.athenapkg")));
    const text = (name: string) => new TextDecoder().decode(files[name]);
    assert.ok(text("index.mjs").includes(MARK));
    assert.match(text("LICENSES.txt"), /^@phi-ai\/athena-plugin-sdk 1\.1\.1$/m);
    assert.match(text("LICENSES.txt"), /Copyright \(c\) 2026 xmanrui/);
    await readFile(path.join(out, "ai.phi.mail-1.0.0.athenapkg"));
  });

  for (const name of PACKAGES)
    test(`the package ${name} has no source and no test`, async () => {
      const files = await filesOf(packages[name]);
      assert.deepEqual(
        files.filter(
          (file) => /\.test\.|fixtures|\.mts$|tsconfig/.test(file) || /(?<!\.d)\.ts$/.test(file),
        ),
        [],
      );
      for (const file of ["LICENSE", "README.md", "package.json"]) assert.ok(files.includes(file));
      const text = await readIn(packages[name], "package.json");
      const manifest = JSON.parse(text);
      assert.equal(path.basename(packages[name]), `athena-plugin-${name}-${manifest.version}.tgz`);
      assert.doesNotMatch(text, /workspace:|catalog:/);
      for (const field of ["private", "scripts", "devDependencies", "packageManager"])
        assert.equal(field in manifest, false, field);
      // Whatever it says it has is there.
      const named = [...Object.values(manifest.exports), ...Object.values(manifest.bin ?? {})]
        .flatMap((entry) => (typeof entry === "string" ? [entry] : Object.values(entry as object)))
        .map((file: string) => path.posix.normalize(file));
      assert.deepEqual(
        named.filter((file) => !files.includes(file)),
        [],
      );
    });
});
