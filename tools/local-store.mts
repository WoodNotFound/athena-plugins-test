/**
 * Serves plugins of this checkout to an Athena on this computer, as if they
 * were published, for work on both sides at once:
 *
 *   pnpm local-store                                      every plugin
 *   pnpm local-store --port 8791 plugins/a plugins/b      only these
 *
 * The key is made for one run and never leaves it. What is published is not
 * read, and nothing is written into the repository.
 */
import { generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  publicKeyText,
  sealIndex,
  signPackage,
  type PublicKeys,
} from "@phi-ai/athena-plugin-sdk/package-format";
import { buildIndex, type PublishedPackage } from "./index.mts";
import { packPlugin } from "./pack.mts";
import { pluginFolders } from "./plugins.mts";

export interface LocalStore {
  /** Of the list. */
  url: string;
  keys: PublicKeys;
  close(): Promise<void>;
}

export async function openLocalStore(options: {
  folders: readonly string[];
  /** 0 for any that is free. */
  port: number;
  /** Ends the packing, after the plugin it is at. */
  signal?: AbortSignal;
}): Promise<LocalStore> {
  const files = new Map<string, Uint8Array>();
  const server = createServer((request, response) => {
    const file = files.get(request.url ?? "");
    if (!file) response.statusCode = 404;
    response.end(file);
  });
  // First, since the address is part of the list, which is signed.
  server.listen(options.port, "127.0.0.1");
  await once(server, "listening").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EADDRINUSE") throw error;
    throw new Error(`port ${options.port} is in use: choose another with --port`);
  });
  const close = async () => {
    server.close();
    server.closeAllConnections();
    await once(server, "close");
  };
  try {
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const packages: PublishedPackage[] = [];
    for (const { name, bytes } of await packAll(options.folders, options.signal)) {
      const signed = signPackage(bytes, "primary", privateKey);
      files.set(`/packages/${name}`, signed);
      packages.push({ url: `${origin}/packages/${name}`, bytes: signed });
    }
    const now = new Date();
    const { index, files: shown } = buildIndex({
      packages,
      // These name plugins that may not be here.
      blocked: [],
      order: [],
      serial: Math.floor(now.getTime() / 1000),
      publishedAt: now.toISOString(),
    });
    for (const [name, bytes] of shown) files.set(`/v1/${name}`, bytes);
    const envelope = sealIndex(JSON.stringify(index), "primary", privateKey);
    files.set("/v1/index.json", Buffer.from(envelope));
    return {
      url: `${origin}/v1/index.json`,
      keys: { primary: publicKeyText(publicKey), backup: "" },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

/** The packages, not signed. They are kept in memory alone. */
async function packAll(
  folders: readonly string[],
  signal?: AbortSignal,
): Promise<{ name: string; bytes: Uint8Array }[]> {
  const work = await mkdtemp(path.join(tmpdir(), "local-store-"));
  try {
    const packed: { name: string; bytes: Uint8Array }[] = [];
    for (const folder of folders) {
      signal?.throwIfAborted();
      const { file } = await packPlugin(folder, work, {
        cache: path.join(work, "cache"),
        fetch: (url, init) => fetch(url, { ...init, signal }),
      }).catch((error: Error) => {
        throw new Error(`${folder} cannot be packed: ${error.message}`, { cause: error });
      });
      packed.push({ name: path.basename(file), bytes: await readFile(file) });
    }
    signal?.throwIfAborted();
    return packed;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { port: { type: "string", default: "8791" } },
  });
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    console.error("Usage: pnpm local-store [--port 8791] [<plugin folder>...]");
    process.exit(2);
  }
  const folders = positionals.length ? positionals : pluginFolders(".");
  const stop = new AbortController();
  // Every time: pnpm hands on a Ctrl+C that the terminal sent here already.
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(name, () => stop.abort());
  try {
    const store = await openLocalStore({ folders, port, signal: stop.signal });
    console.log(`${folders.length} plugins. Start Athena's phi-agent with:

PHI_PLUGIN_STORE_URL=${store.url}
PHI_PLUGIN_STORE_KEYS='${JSON.stringify(store.keys)}'

They stop being served with Ctrl+C.`);
    if (!stop.signal.aborted) await once(stop.signal, "abort");
    await store.close();
  } catch (error) {
    if (!stop.signal.aborted) {
      console.error((error as Error).message);
      process.exitCode = 1;
    }
  }
}
