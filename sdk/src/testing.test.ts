import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PLACEHOLDER_KEY,
  type PluginManifest,
  type PluginWebSocketConstructor,
} from "./athena-plugin";
import { createTestApi } from "./testing";

const KEY = "secret-key-of-the-test";
const VENDOR = "https://api.vendor.test";

const manifest: PluginManifest = {
  manifestVersion: 1,
  id: "test.fixture",
  version: "1.0.0",
  engines: { athenaPluginApi: "^1.0.0" },
  meta: { name: { en: "Fixture" } },
  main: "index.js",
  settings: {
    server: { type: "url", label: { en: "Server" } },
    apiKey: { type: "secret", label: { en: "Key" }, sendTo: VENDOR },
  },
  contributes: {
    providers: [{ id: "one", name: { en: "One" }, supports: ["chat"] }],
  },
};
const header = {
  key: "apiKey",
  in: "header",
  name: "authorization",
  prefix: "Bearer ",
} as const;

function setup(answer: (url: string, init: RequestInit) => Response) {
  const sent: { url: string; headers: Headers }[] = [];
  const made = createTestApi({
    manifest,
    settings: { server: "http://127.0.0.1:1234" },
    secrets: { apiKey: KEY },
    fetch: async (url, init = {}) => {
      sent.push({ url: String(url), headers: new Headers(init.headers) });
      return answer(String(url), init);
    },
  });
  return { ...made, sent };
}

test("a key goes where the manifest sends it and nowhere else", async () => {
  const { api, account, sent } = setup(() => new Response("ok"));
  await api.fetch(`${VENDOR}/v1`, { account, secret: header });
  assert.equal(sent[0]!.headers.get("authorization"), `Bearer ${KEY}`);
  await assert.rejects(
    api.fetch("https://other.test/v1", { account, secret: header }),
    /secret_origin_mismatch/,
  );
  await assert.rejects(
    api.fetch(`${VENDOR}/v1`, { account, secret: { ...header, key: "other" } }),
    /undeclared_secret/,
  );
  assert.equal(sent.length, 1);
});

test("a key field stands for the address its key is sent to", async () => {
  const { api, account, sent } = setup(() => new Response("ok"));
  const to = (path: string) => ({ account, field: "apiKey", path });
  await api.fetch(to("/v1?q=a/../b"), { secret: header });
  assert.equal(sent[0]!.url, `${VENDOR}/v1?q=a/../b`);
  assert.equal(sent[0]!.headers.get("authorization"), `Bearer ${KEY}`);
  for (const path of ["//other.test/", "https://other.test/", "\\\\other.test"])
    await assert.rejects(api.fetch(to(path)), /instance_origin_mismatch/, path);
  for (const path of ["/../v1", "/a/%2E%2e/v1", "..\\v1"])
    await assert.rejects(api.fetch(to(path)), /invalid_path/, path);
  assert.equal(sent.length, 1);
});

test("a private address comes from the settings only", async () => {
  const { api, sent } = setup(() => new Response("ok"));
  for (const url of ["http://127.0.0.1:1234/", "https://10.0.0.1/"])
    await assert.rejects(api.fetch(url), /private_address_forbidden/, url);
  await assert.rejects(api.fetch("http://vendor.test/"), /http_requires_private_address/);
  await api.fetch({ field: "server", path: "/v1/models" });
  assert.deepEqual(
    sent.map(({ url }) => url),
    ["http://127.0.0.1:1234/v1/models"],
  );
});

test("a redirect is refused, and a key the vendor repeats goes", async () => {
  const { api, account } = setup((url) =>
    url.endsWith("/moved")
      ? new Response(null, {
          status: 302,
          headers: { location: `https://other.test/?key=${KEY}` },
        })
      : new Response(`no such key: ${KEY}`, { status: 401 }),
  );
  await assert.rejects(api.fetch(`${VENDOR}/moved`, { account, secret: header }), {
    message: "redirect_forbidden:https://other.test/?key=***",
  });
  const refused = await api.fetch(`${VENDOR}/v1`, { account, secret: header });
  assert.equal(refused.status, 401);
  assert.equal(await refused.text(), "no such key: ***");
});

test("only what the manifest declares can be registered", () => {
  const { api, providers } = setup(() => new Response());
  const provider = {
    id: "one",
    supports: ["chat" as const],
    listModels: async () => [],
    call: async () => new Response(),
  };
  assert.throws(() => api.providers.register({ ...provider, id: "two" }), /provider_not_declared/);
  assert.throws(
    () => api.providers.register({ ...provider, supports: ["speech"] }),
    /provider_supports_mismatch/,
  );
  const undo = api.providers.register(provider);
  assert.equal(providers.get("one"), provider);
  undo();
  assert.equal(providers.size, 0);
});

test("a socket opens at the address that was allowed, with the key", async () => {
  const opened: { url: string; headers: unknown; protocols: unknown }[] = [];
  const { api, account } = createTestApi({
    manifest,
    settings: { server: "http://127.0.0.1:1234" },
    secrets: { apiKey: KEY },
    fetch: async () => new Response(),
    webSocket: class {
      constructor(url: URL, protocols: string[], options: { headers: unknown }) {
        opened.push({ url: url.href, protocols, headers: options.headers });
      }
    } as unknown as PluginWebSocketConstructor,
  });
  const Socket = await api.webSocket(VENDOR.replace("https:", "wss:"), {
    account,
    secret: header,
  });
  new Socket(`${VENDOR}/live`, `key.${PLACEHOLDER_KEY}`);
  assert.deepEqual(opened, [
    {
      url: "wss://api.vendor.test/live",
      protocols: [`key.${KEY}`],
      headers: { authorization: `Bearer ${KEY}` },
    },
  ]);
  assert.throws(() => new Socket("wss://other.test/"), /origin_mismatch/);
  await assert.rejects(
    api.webSocket("wss://127.0.0.1:1234/", { account }),
    /private_address_forbidden/,
  );
  new (await api.webSocket({ account, field: "server" }))("ws://127.0.0.1:1234/live");
  assert.equal(opened.length, 2);
  await assert.rejects(api.fetch(VENDOR.replace("https:", "wss:")));
});

test("a plugin registers what its manifest declares", async () => {
  const tool: PluginManifest = {
    ...manifest,
    settings: { check: { type: "status", action: "usage" } },
    contributes: {
      toolSummary: "Rates.",
      tools: [
        {
          name: "get_rate",
          title: { en: "Rate" },
          description: "A rate.",
          effect: "read",
          inputSchema: { type: "object" },
        },
      ],
    },
  };
  const { api, account, tools, actions } = createTestApi({
    manifest: tool,
    fetch: async () => new Response(),
  });
  assert.equal(api.host.supports("tool"), true);
  assert.equal(api.host.supports("im"), false);
  api.tools.register("get_rate", async () => ({ text: "1" }));
  assert.throws(() => api.tools.register("other", async () => ({ text: "" })), /tool_not_declared/);
  api.settings.onAction("usage", async () => ({ state: "ok", text: "Fine" }));
  assert.throws(
    () => api.settings.onAction("other", async () => ({ state: "ok", text: "" })),
    /action_not_declared/,
  );
  const signal = new AbortController().signal;
  assert.deepEqual(await tools.get("get_rate")!({}, { account, signal, language: "en" }), {
    text: "1",
  });
  assert.deepEqual([...actions.keys()], ["usage"]);
  assert.throws(
    () =>
      api.providers.register({
        id: "x",
        supports: [],
        call: async () => new Response(),
      }),
    /provider_not_declared/,
  );
});

test("a provider must do the speech it says it does, and no other", () => {
  const supports = ["hearLive", "speak"] as const;
  const { api } = createTestApi({
    manifest: {
      ...manifest,
      contributes: {
        providers: [{ id: "one", name: { en: "One" }, supports }],
      },
    },
    fetch: async () => new Response(),
  });
  const provider = {
    id: "one",
    supports,
    call: async () => new Response(),
    hearLive: async () => new ReadableStream(),
    speak: async () => new ReadableStream(),
    voices: async () => [],
  };
  const refused = (changes: object) =>
    assert.throws(
      () => api.providers.register({ ...provider, ...changes }),
      /provider_speech_mismatch/,
    );
  refused({ hearLive: undefined });
  refused({ hearFile: async () => ({ text: "" }) });
  // Nobody could choose a voice.
  refused({ voices: undefined });
  api.providers.register(provider);
});

test("a key is given to the plugin only where the manifest says so", async () => {
  const sendTo = "https://asr.example.com";
  const { account } = createTestApi({
    manifest: {
      ...manifest,
      settings: {
        apiKey: { type: "secret", sendTo },
        signingKey: { type: "secret", sendTo, givenToPlugin: true },
      },
    },
    secrets: { apiKey: "one", signingKey: "two" },
    fetch: async () => new Response(),
  });
  assert.equal(await account.secrets.get("signingKey"), "two");
  await assert.rejects(account.secrets.get("apiKey"), /secret_not_given/);
  await assert.rejects(account.secrets.get("other"), /undeclared_secret/);
});

test("what Athena refuses is refused in a test", async () => {
  const { api, account } = setup(() => new Response());
  for (const secret of [
    { ...header, prefix: "p".repeat(33) },
    { ...header, prefix: "line\n" },
    { ...header, in: "query" } as never,
  ])
    for (const use of [api.fetch, api.webSocket])
      await assert.rejects(use(`${VENDOR}/v1`, { account, secret }), /invalid_secret_placement/);
  await assert.rejects(account.settings.set({ gone: "x" }), /undeclared_setting/);
  await account.settings.set({ server: "http://127.0.0.1:1" });
  assert.deepEqual(await account.settings.get(), {
    server: "http://127.0.0.1:1",
  });
});

test("a name is registered once", () => {
  const tool = {
    name: "one",
    title: { en: "One" },
    description: "One.",
    effect: "local" as const,
    inputSchema: { type: "object" },
  };
  const { api, tools } = createTestApi({
    manifest: {
      ...manifest,
      contributes: { toolSummary: "One.", tools: [tool] },
    },
    fetch: async () => new Response(),
  });
  const run = async () => ({ text: "" });
  const undo = api.tools.register("one", run);
  assert.throws(() => api.tools.register("one", run), /tool_already_registered/);
  undo();
  api.tools.register("one", run);
  assert.equal(tools.size, 1);
});

test("there is no key while the settings name no address for it", async () => {
  const settings: Record<string, unknown> = {};
  const { account } = createTestApi({
    manifest: {
      ...manifest,
      settings: {
        server: { type: "url" },
        key: { type: "secret", sendTo: "server", givenToPlugin: true },
      },
    },
    settings,
    secrets: { key: KEY },
    fetch: async () => new Response(),
  });
  assert.equal(await account.secrets.get("key"), undefined);
  settings.server = VENDOR;
  assert.equal(await account.secrets.get("key"), KEY);
});
