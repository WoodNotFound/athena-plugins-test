import assert from "node:assert/strict";
import test from "node:test";
import {
  ManifestError,
  parseManifest,
  pluginActions,
  pluginBinding,
  pluginKind,
  providersOf,
  savesValue,
  secretsGivenToPlugin,
  type PluginManifest,
} from "./athena-plugin";

type Json = Record<string, unknown>;
const base = (id: string, rest: Json): Json => ({
  manifestVersion: 1,
  id,
  version: "1.0.0",
  engines: { athenaPluginApi: "^1.1.0" },
  meta: { name: { en: "Example" } },
  ...rest,
});
const rate = {
  name: "get_rate",
  title: { en: "Get exchange rate", zh_CN: "查汇率" },
  description: "Returns today's rate between two currencies.",
  effect: "read",
  inputSchema: {
    type: "object",
    properties: { from: { type: "string" }, to: { type: "string" } },
    required: ["from", "to"],
  },
};
const tools = (changes: Json = {}, contributes: Json = {}, root: Json = {}) =>
  base("community.someone.exchange-rate", {
    main: "tools.js",
    settings: {
      apiKey: {
        type: "secret",
        sendTo: "https://api.example.com",
        required: true,
      },
    },
    contributes: {
      toolSummary: "Look up currency exchange rates.",
      tools: [{ ...rate, ...changes }],
      ...contributes,
    },
    ...root,
  });
const source = (changes: Json = {}, root: Json = {}) =>
  base("ai.phi.gmail", {
    meta: { name: { en: "Gmail" }, category: "mail" },
    contributes: { sources: [{ service: "gmail", watches: true, ...changes }] },
    ...root,
  });
const channel = {
  id: "telegram",
  hosts: ["api.telegram.org"],
  fields: {
    token: {
      type: "secret",
      required: true,
      label: { en: "Bot token", zh_CN: "机器人 token" },
    },
  },
  pairing: { hint: { en: "Open the bot and send this" }, prefix: "/start " },
  problems: { "telegram-401": { en: "The token no longer works." } },
};
const bot = (changes: Json = {}, root: Json = {}) =>
  base("ai.phi.telegram-bot", {
    main: "bot.js",
    contributes: { imChannels: [{ ...channel, ...changes }] },
    ...root,
  });
const settings = {
  guide: {
    type: "steps",
    label: { en: "Create an app" },
    items: [{ en: "Open the console" }, { en: "Copy both values below" }],
    link: {
      label: { en: "Open the console" },
      url: "https://example.com/console",
    },
  },
  intro: {
    type: "copy",
    label: { en: "App description" },
    text: "Athena assistant",
  },
  appId: { type: "text", label: { en: "App ID" }, required: true },
  secret: {
    type: "secret",
    label: { en: "App secret" },
    sendTo: "https://api.example.com",
  },
  state: { type: "status", action: "usage" },
  resync: { type: "button", label: { en: "Sync again" }, action: "resync" },
};

function parsed(json: Json, mode?: "load"): PluginManifest {
  const result = parseManifest(json, { trusted: true, mode });
  if (result instanceof ManifestError) throw new Error(`${result.code}: ${result.message}`);
  return result.manifest;
}
function refused(json: Json, code: string, what = code) {
  // What was refused at install never starts either.
  for (const mode of ["install", "load"] as const) {
    const result = parseManifest(json, { trusted: true, mode });
    assert.ok(result instanceof ManifestError, `${what} (${mode})`);
    assert.equal(result.code, code, `${what}: ${result.message}`);
  }
}

test("a plugin that brings tools", () => {
  const manifest = parsed(tools());
  assert.equal(pluginKind(manifest), "tool");
  assert.deepEqual(providersOf(manifest), []);
  assert.deepEqual(manifest.contributes.tools, [rate]);
  assert.equal(manifest.contributes.toolSummary, "Look up currency exchange rates.");
  assert.deepEqual(pluginActions(manifest), [
    { name: "get_rate", title: rate.title, effect: "read" },
  ]);
  assert.equal(pluginBinding(manifest), undefined);
  assert.deepEqual(pluginActions(parsed(tools({ investigation: true })))[0]?.investigation, true);
});

test("a plugin for a service Athena connects has no code of its own", () => {
  const manifest = parsed(source());
  assert.equal(pluginKind(manifest), "source");
  assert.equal(manifest.main, undefined);
  assert.equal(manifest.meta.category, "mail");
  assert.deepEqual(manifest.contributes.sources, [{ service: "gmail", watches: true }]);
  assert.equal(pluginBinding(manifest), "source:gmail");
  assert.equal(parsed(source({ watches: undefined })).contributes.sources?.[0].watches, false);
  refused(source({}, { main: "source.js" }), "invalid_main");
});

test("a plugin that brings an IM channel", () => {
  const manifest = parsed(bot());
  assert.equal(pluginKind(manifest), "im");
  assert.deepEqual(manifest.contributes.imChannels, [channel]);
  assert.equal(pluginBinding(manifest), "im:telegram");
});

test("only Phi's plugins name a service or a channel", () => {
  const community = { id: "community.someone.chat" };
  refused(source({}, community), "service_not_allowed");
  refused(bot({}, community), "channel_id_not_allowed");
  const { id: _, ...own } = channel;
  const manifest = parsed(bot({}, { ...community, contributes: { imChannels: [own] } }));
  // Its channel is the plugin, so it cannot stand for another's bots.
  assert.equal(pluginBinding(manifest), "im:community.someone.chat");
  refused(
    base("community.someone.tasks", {
      main: "source.js",
      contributes: { sources: [{ id: "tasks" }] },
    }),
    "unsupported_contribution",
  );
});

test("a plugin brings one kind of thing, and code unless Athena has it", () => {
  const both = tools();
  (both.contributes as Json).providers = [];
  assert.ok(parseManifest(both, { trusted: true, mode: "install" }) instanceof ManifestError);
  refused(tools({}, {}, { main: undefined }), "invalid_main");
  refused(bot({}, { main: undefined }), "invalid_main");
  refused(source({}, { contributes: { sources: [] } }), "invalid_contributes");
});

test("a tool says what it does, in a form that can be shown and checked", () => {
  for (const changes of [
    { effect: undefined },
    { effect: "readonly" },
    { name: "GetRate" },
    { name: "a".repeat(33) },
    { name: "1st" },
    { title: { zh_CN: "查汇率" } },
    { title: undefined },
    { description: "" },
    { description: "x".repeat(1001) },
    { investigation: true, effect: "write" },
    { investigation: "yes" },
    { inputSchema: undefined },
    { inputSchema: { type: "string" } },
    { inputSchema: { type: "object", $ref: "https://example.com/schema" } },
    {
      inputSchema: {
        type: "object",
        properties: { a: { items: [{ $ref: "other.json#/x" }] } },
      },
    },
    { inputSchema: { type: "object", description: "x".repeat(16_385) } },
  ])
    refused(tools(changes), "invalid_tool", JSON.stringify(changes));
  for (const contributes of [
    { tools: [rate, rate] },
    { tools: [] },
    {
      tools: Array.from({ length: 33 }, (_, i) => ({ ...rate, name: `t${i}` })),
    },
    { toolSummary: undefined },
    { toolSummary: "Two\nlines" },
    { toolSummary: "x".repeat(201) },
  ])
    refused(tools({}, contributes), "invalid_tool", JSON.stringify(contributes));
  parsed(
    tools({
      inputSchema: {
        type: "object",
        properties: { a: { $ref: "#/$defs/a" }, $ref: { type: "string" } },
        $defs: { a: { type: "string" } },
      },
    }),
  );
});

test("a schema that could not be used is refused before anybody installs it", () => {
  const schema = (rest: Json) => tools({ inputSchema: { type: "object", ...rest } });
  const a = (one: unknown) => ({ properties: { a: one } });
  for (const rest of [
    a({ type: "string", pattern: "(" }),
    { patternProperties: { "[": { type: "string" } } },
    a({ type: "strin" }),
    a({ type: ["string", "nil"] }),
    a({ items: { type: "text" } }),
    a({ $ref: "#/$defs/gone" }),
    a({ $ref: "#gone" }),
    a({ anyOf: [{ type: "string" }, { $ref: "#/$defs/gone" }] }),
    a("string"),
    a({ type: [] }),
    a({ enum: "abc" }),
    a({ enum: [] }),
    a({ anyOf: { type: "string" } }),
    a({ oneOf: [] }),
    a({ $ref: 5 }),
    a({ properties: [{ type: "string" }] }),
    a({ properties: null }),
    a({ required: true }),
    { required: "city" },
    { $defs: [] },
    { dependentSchemas: { a: { $ref: "#" } } },
    { dependencies: { a: { $ref: "#" } } },
    {
      ...a({ $recursiveRef: "#/$defs/s" }),
      $defs: { s: { $recursiveRef: "#/$defs/s" } },
    },
    { ...a({ $ref: "#/$defs/s" }), $defs: { s: { $ref: "#/$defs/s" } } },
    {
      ...a({ $ref: "#/$defs/s" }),
      $defs: {
        s: { anyOf: [{ $ref: "#n" }] },
        n: { $anchor: "n", not: { $ref: "#/$defs/s" } },
      },
    },
    // Model services refuse these at the top, and with it the whole request.
    { anyOf: [{ required: ["a"] }] },
    { oneOf: [{ required: ["a"] }] },
    { allOf: [{ required: ["a"] }] },
    { not: { required: ["a"] } },
    { enum: [{}] },
  ])
    refused(schema(rest), "invalid_tool", JSON.stringify(rest));
  for (const rest of [
    a({ type: ["string", "null"], pattern: "^\\p{L}+$" }),
    a(true),
    a({ anyOf: [{ type: "string" }, { type: "number" }] }),
    a({ $ref: "#" }),
    // A tree: each step goes one level into the value.
    {
      ...a({ $ref: "#/$defs/n" }),
      required: [],
      $defs: { n: { properties: { of: { items: { $ref: "#/$defs/n" } } } } },
    },
    a({ dependencies: { b: ["c"] } }),
    { ...a({ $ref: "#name" }), $defs: { n: { $anchor: "name" } } },
    { ...a({ $ref: "#/$defs/a~1b%20c" }), $defs: { "a/b c": {} } },
    // Only names and values here, whatever they look like.
    a({ default: { type: "x", pattern: "(" }, enum: [{ $ref: "#/gone" }] }),
    { properties: { type: { type: "string" }, pattern: {}, not: {} } },
  ])
    parsed(schema(rest));
});

test("a channel says what it needs, where it connects and how to pair", () => {
  for (const changes of [
    { fields: { name: { type: "text", label: { en: "Name" } } } },
    { hosts: ["https://api.telegram.org"] },
    { hosts: ["api.telegram.org/bot"] },
    { hosts: ["127.0.0.1"] },
    { hosts: [] },
    { hosts: Array.from({ length: 17 }, (_, i) => `h${i}.example.com`) },
    { pairing: undefined },
    { pairing: { hint: { zh_CN: "发送" } } },
    { pairing: { hint: { en: "Send" }, prefix: "/begin " } },
    { problems: { "Bad code": { en: "x" } } },
    { problems: { gone: { ja: "x" } } },
    { appLink: { label: { en: "Open" }, show: "never" } },
    { setup: { hint: "text" } },
    { id: "Telegram" },
  ])
    refused(bot(changes), "invalid_channel", JSON.stringify(changes));
  const more = {
    appLink: { label: { en: "Open" }, show: "always" },
    setup: { hint: { en: "Name it" } },
  };
  assert.deepEqual(parsed(bot(more)).contributes.imChannels?.[0], {
    ...channel,
    ...more,
  });
  const token = channel.fields.token;
  refused(bot({ fields: { token: { ...token, sendTo: "https://x.example" } } }), "invalid_field");
  refused(
    bot({ fields: { token, go: { type: "button", action: "go" } } }),
    "unsupported_field_type",
  );
  parsed(bot({ fields: { token, guide: settings.guide, intro: settings.intro } }));
});

test("settings can explain, copy, ask and place a list", () => {
  const manifest = parsed(tools({}, {}, { settings }));
  assert.deepEqual(manifest.settings, settings);
  assert.deepEqual(
    Object.entries(manifest.settings!)
      .filter(([, field]) => savesValue(field))
      .map(([key]) => key),
    ["appId", "secret"],
  );
  const { guide } = settings;
  for (const field of [
    { ...guide, items: [] },
    { ...guide, items: Array(11).fill({ en: "Step" }) },
    { ...guide, items: [{ zh_CN: "步骤" }] },
    { ...guide, link: { ...guide.link, url: "http://example.com" } },
    { ...guide, link: { ...guide.link, url: "javascript:alert(1)" } },
    { ...guide, link: { url: "https://example.com" } },
    { type: "copy" },
    { type: "copy", text: "x".repeat(4001) },
    { type: "button", label: { en: "Go" } },
    { type: "button", label: { en: "Go" }, action: "a b" },
    { type: "status" },
    { type: "list", of: "models" },
    { type: "copy", text: "x", required: true },
  ])
    refused(tools({}, {}, { settings: { field } }), "invalid_field", JSON.stringify(field));
});

test("a choice that must be made has something to choose, unless it is installed already", () => {
  const manifest = tools(
    {},
    {},
    { settings: { plan: { type: "select", options: [], required: true } } },
  );
  const refusal = parseManifest(manifest);
  assert.ok(refusal instanceof ManifestError);
  assert.equal(refusal.code, "invalid_field");
  assert.ok(!(parseManifest(manifest, { mode: "load" }) instanceof Error));
});

test("a list is placed once, for what the plugin has", () => {
  const list = (of: string) => ({ list: { type: "list", of } });
  parsed(source({}, { settings: list("accounts") }));
  parsed(bot({}, { settings: list("bots") }));
  refused(source({}, { settings: list("bots") }), "invalid_field");
  refused(bot({}, { settings: list("accounts") }), "invalid_field");
  refused(tools({}, {}, { settings: list("accounts") }), "invalid_field");
  refused(bot({}, { settings: { ...list("bots"), again: list("bots").list } }), "invalid_field");
});

test("a new kind's settings must have English, a model plugin's are read as before", () => {
  const settings = { region: { type: "text", label: { ja: "地域" } } };
  refused(tools({}, {}, { settings }), "invalid_field");
  parsed(
    base("community.someone.models", {
      main: "index.js",
      settings,
      contributes: { providers: [] },
    }),
  );
});

test("each kind has its own small headings, and any other is `other`", () => {
  const category = (json: Json, name: string) =>
    parsed({ ...json, meta: { name: { en: "Example" }, category: name } }).meta.category;
  assert.equal(category(tools(), "search"), "search");
  assert.equal(category(tools(), "vendor"), "other");
  assert.equal(category(source(), "files"), "files");
  assert.equal(category(source(), "search"), "other");
  assert.equal(category(bot(), "search"), undefined);
});

test("a plugin is given a key only where its manifest says so", () => {
  const parse = (settings: Json, contributes?: Json) =>
    parseManifest(tools({}, {}, { settings, ...(contributes && { contributes }) }));
  const sendTo = "https://asr.example.com";
  const manifest = (value: ReturnType<typeof parseManifest>) => {
    if (value instanceof ManifestError) throw value;
    return value.manifest;
  };
  assert.deepEqual(
    secretsGivenToPlugin(
      manifest(
        parse({
          first: { type: "secret", sendTo },
          second: {
            type: "secret",
            sendTo,
            givenToPlugin: true,
            label: { en: "Secret key" },
          },
          third: { type: "secret", sendTo, givenToPlugin: false },
        }),
      ),
    ),
    [{ name: "settings.second", label: { en: "Secret key" } }],
  );
  const fields = {
    id: { type: "text" },
    key: { type: "secret", sendTo, givenToPlugin: true },
  };
  assert.deepEqual(
    secretsGivenToPlugin(
      manifest(
        parse(
          {},
          {
            providers: [
              {
                id: "asr",
                name: { en: "ASR" },
                supports: ["hearLive"],
                instances: { fields },
              },
            ],
          },
        ),
      ),
    ),
    [{ name: "providers.asr.key" }],
  );
  // A bot connects by itself: it has always been given its keys.
  const telegram = parseManifest(bot(), { trusted: true });
  assert.deepEqual(secretsGivenToPlugin(manifest(telegram)), [
    {
      name: "imChannels.telegram.token",
      label: { en: "Bot token", zh_CN: "机器人 token" },
    },
  ]);
  for (const field of [
    { type: "secret", sendTo, givenToPlugin: "yes" },
    { type: "text", givenToPlugin: true },
    { type: "secret", givenToPlugin: true },
  ])
    assert.ok(parse({ field }) instanceof ManifestError, JSON.stringify(field));
});
