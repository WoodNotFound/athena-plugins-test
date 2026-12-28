import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { checkPackage, openIndex } from "@phi-ai/athena-plugin-sdk/package-format";
import { parseStoreIndex } from "@phi-ai/athena-plugin-sdk/store-index";
import { ICON, manifestOf, workspace, writePlugin } from "./fixtures";
import { sha256 } from "./index.mts";
import { openLocalStore } from "./local-store.mts";

/** A plugin with code and one without. */
async function plugins(t: TestContext) {
  const root = await workspace(t);
  await writePlugin(root, "one", manifestOf("ai.phi.one", "1.2.0"));
  await writePlugin(
    root,
    "mail",
    manifestOf("ai.phi.mail", "1.0.0", {
      main: undefined,
      engines: { athenaPluginApi: "^1.1.0" },
      contributes: { sources: [{ service: "gmail" }] },
    }),
    { "src/index.ts": undefined },
  );
  return { root, folders: ["one", "mail"].map((name) => path.join(root, name)) };
}

const bytesOf = async (url: string | URL) => {
  const response = await fetch(url);
  assert.equal(response.status, 200, String(url));
  return new Uint8Array(await response.arrayBuffer());
};

test("Athena's own reader takes the local list and its packages", async (t) => {
  const { folders } = await plugins(t);
  const store = await openLocalStore({ folders, port: 0 });
  t.after(() => store.close());
  assert.match(store.url, /^http:\/\/127\.0\.0\.1:\d+\/v1\/index\.json$/);
  const envelope = await (await fetch(store.url)).text();
  const { key, index } = openIndex(envelope, store.keys);
  assert.equal(key, "primary");
  const list = parseStoreIndex(index);
  assert.deepEqual(list, index);
  assert.deepEqual(
    list.plugins.map(({ id, versions }) => [id, versions.map(({ version }) => version)]),
    [
      ["ai.phi.mail", ["1.0.0"]],
      ["ai.phi.one", ["1.2.0"]],
    ],
  );
  for (const { id, versions } of list.plugins) {
    const { version, package: listed, files } = versions[0]!;
    assert.equal(new URL(listed.url).origin, new URL(store.url).origin);
    const bytes = await bytesOf(listed.url);
    assert.equal(bytes.length, listed.size);
    assert.equal(sha256(bytes), listed.sha256);
    assert.deepEqual(checkPackage(bytes, store.keys), { state: "signed", key: "primary" });
    // What is shown before installing is beside the list.
    const shown = new URL(`plugins/${id}/${version}/`, store.url);
    assert.deepEqual(Object.keys(files), ["README.md", "icon.svg"]);
    for (const [name, hash] of Object.entries(files))
      assert.equal(sha256(await bytesOf(new URL(name, shown))), hash);
    assert.equal(Buffer.from(await bytesOf(new URL("icon.svg", shown))).toString(), ICON);
  }
  assert.equal((await fetch(new URL("other", store.url))).status, 404);
});

test("a plugin that cannot be packed is named, and that is the end", async (t) => {
  const { root, folders } = await plugins(t);
  await writePlugin(root, "bad", manifestOf("ai.phi.bad"), {
    "src/index.ts": 'import "./missing";',
  });
  await assert.rejects(
    openLocalStore({ folders: [...folders, path.join(root, "bad")], port: 0 }),
    /bad cannot be packed: [^]*Could not resolve "\.\/missing"/,
  );
});

test("a port that is in use is said to be", async (t) => {
  const store = await openLocalStore({ folders: [], port: 0 });
  t.after(() => store.close());
  const port = Number(new URL(store.url).port);
  await assert.rejects(openLocalStore({ folders: [], port }), /port \d+ is in use: .* --port/);
});

/** The command as a person runs it, with a temporary folder of its own. */
async function start(t: TestContext, root: string, folders: readonly string[]) {
  const temporary = path.join(root, "temporary");
  await mkdir(temporary);
  const command = spawn(
    process.execPath,
    ["--import", "tsx", "tools/local-store.mts", "--port", "0", ...folders],
    {
      cwd: path.resolve(import.meta.dirname, ".."),
      env: { ...process.env, TMPDIR: temporary },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  t.after(() => command.kill("SIGKILL"));
  const printed = { out: "", errors: "" };
  command.stdout.setEncoding("utf8").on("data", (text) => (printed.out += text));
  command.stderr.setEncoding("utf8").on("data", (text) => (printed.errors += text));
  return {
    command,
    printed,
    end: once(command, "close"),
    /** But for what tsx and Node keep there themselves. */
    left: async () =>
      (await readdir(temporary)).filter((name) => !/^(?:tsx-|node-compile-cache)/.test(name)),
  };
}

test("the command prints what Athena needs, and leaves nothing behind", async (t) => {
  const { root, folders } = await plugins(t);
  const { command, printed, end, left } = await start(t, root, folders);
  while (!printed.out.includes("Ctrl+C"))
    await Promise.race([
      once(command.stdout, "data"),
      end.then(() => assert.fail(`it ended: ${printed.errors}`)),
    ]);
  const [, url] = /^PHI_PLUGIN_STORE_URL=(\S+)$/m.exec(printed.out)!;
  const [, keys] = /^PHI_PLUGIN_STORE_KEYS='(.+)'$/m.exec(printed.out)!;
  openIndex(await (await fetch(url!)).text(), JSON.parse(keys!));
  assert.doesNotMatch(printed.out, /PRIVATE/);
  command.kill("SIGINT");
  assert.deepEqual(await end, [0, null]);
  assert.equal(printed.errors, "");
  assert.deepEqual(await left(), []);
});

for (const [what, signal] of [
  ["Ctrl+C", "SIGINT"],
  ["another program", "SIGTERM"],
  ["a terminal that is closed", "SIGHUP"],
])
  test(`stopped by ${what} while it packs, it leaves nothing behind either`, async (t) => {
    const { root, folders } = await plugins(t);
    // Its code runs once when it is packed. The command is told by the terminal
    // and again by pnpm.
    const stop = `process.kill(process.pid, "${signal}");`;
    await writePlugin(root, "stops", manifestOf("ai.phi.stops"), {
      "src/index.ts": `${stop} await new Promise((next) => setTimeout(next, 50)); ${stop}
      export const plugin = { manifest: {}, activate() {} };`,
    });
    const { printed, end, left } = await start(t, root, [path.join(root, "stops"), ...folders]);
    assert.deepEqual(await end, [0, null]);
    assert.deepEqual(printed, { out: "", errors: "" });
    assert.deepEqual(await left(), []);
  });
