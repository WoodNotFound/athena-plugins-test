import assert from "node:assert/strict";
import { test } from "node:test";
import { parseStoreIndex } from "@phi-ai/athena-plugin-sdk/store-index";
import { packageOf } from "./fixtures";
import { buildIndex, parseBlocked, sha256 } from "./index.mts";

const url = (id: string, version: string) => `https://downloads.test/${id}-${version}.athenapkg`;
const published = (id: string, version = "1.0.0", ...more: any[]) => ({
  url: url(id, version),
  bytes: packageOf(id, version, ...more),
});
const build = (
  packages: ReturnType<typeof published>[],
  rest: Partial<Parameters<typeof buildIndex>[0]> = {},
) =>
  buildIndex({
    packages,
    blocked: [],
    order: [],
    serial: 7,
    publishedAt: "2026-01-01T00:00:00.000Z",
    ...rest,
  });
const versionsOf = ({ index }: ReturnType<typeof build>, id = "ai.phi.a"): string[] =>
  index.plugins.find((plugin) => plugin.id === id)!.versions.map(({ version }) => version);

test("a package becomes an entry, with what is shown beside the list", () => {
  const item = published(
    "ai.phi.a",
    "1.2.0",
    {
      "README.ja.md": "# ja",
      "images/logo.svg": "<svg/>",
      "docs/README.md": "not shown",
    },
    {
      meta: {
        name: { en: "A" },
        summary: { en: "Does A." },
        category: "vendor",
        icon: "images/logo.svg",
      },
    },
  );
  const { index, files } = build([item]);
  const shown = {
    "README.ja.md": "# ja",
    "README.md": "# ai.phi.a\n",
    "icon.svg": "<svg/>",
  };
  const hash = (text: string) => sha256(Buffer.from(text));
  assert.deepEqual(index, {
    schemaVersion: 1,
    serial: 7,
    publishedAt: "2026-01-01T00:00:00.000Z",
    plugins: [
      {
        id: "ai.phi.a",
        publisher: "phi",
        kind: "model",
        versions: [
          {
            version: "1.2.0",
            athenaPluginApi: "^1.0.0",
            meta: {
              name: { en: "A" },
              summary: { en: "Does A." },
              category: "vendor",
            },
            package: {
              url: item.url,
              size: item.bytes.length,
              sha256: sha256(item.bytes),
            },
            files: Object.fromEntries(
              Object.entries(shown).map(([name, text]) => [name, hash(text)]),
            ),
          },
        ],
      },
    ],
    blocked: [],
  });
  assert.deepEqual(
    [...files].map(([name, bytes]) => [name, Buffer.from(bytes).toString()]),
    Object.entries(shown).map(([name, text]) => [`plugins/ai.phi.a/1.2.0/${name}`, text]),
  );
  assert.deepEqual(parseStoreIndex(JSON.parse(JSON.stringify(index))), index);
});

test("the list says what a plugin is for, and which keys it is given", () => {
  const listed = (more: object) =>
    build([published("ai.phi.a", "1.0.0", {}, more)]).index.plugins[0]!;
  const label = { en: "Key" };
  const source = {
    main: undefined,
    contributes: { sources: [{ service: "gmail", watches: true }] },
  };
  const gmail = listed(source);
  assert.deepEqual(
    [gmail.kind, gmail.service, gmail.versions[0]!.watches],
    ["source", "gmail", true],
  );
  const bot = listed({
    contributes: {
      imChannels: [
        {
          id: "chat",
          hosts: ["chat.test"],
          fields: { token: { type: "secret", label } },
          pairing: { hint: label },
        },
      ],
    },
  });
  assert.deepEqual(
    [bot.kind, bot.channel, bot.versions[0]!.givenToPlugin],
    ["im", "chat", ["imChannels.chat.token"]],
  );
  const tool = { name: "send", title: { en: "Send" }, effect: "write" };
  const tools = listed({
    settings: {
      signing: {
        type: "secret",
        label,
        sendTo: "https://a.test",
        givenToPlugin: true,
      },
      other: { type: "secret", label, sendTo: "https://a.test" },
    },
    contributes: {
      toolSummary: "Sends things.",
      tools: [{ ...tool, description: "Sends.", inputSchema: { type: "object" } }],
    },
  });
  assert.deepEqual(
    [tools.kind, tools.versions[0]!.actions, tools.versions[0]!.givenToPlugin],
    ["tool", [tool], ["settings.signing"]],
  );
  // Also when every version is blocked, a chat page has to know what it was.
  const blocked = build([published("ai.phi.a", "1.0.0", {}, source)], {
    blocked: [{ id: "ai.phi.a", versions: ["1.0.0"], reason: { en: "Bad." } }],
  });
  assert.deepEqual(
    [blocked.index.plugins[0]!.service, blocked.index.plugins[0]!.versions],
    ["gmail", []],
  );
  assert.throws(
    () => build([published("ai.phi.a", "1.0.0", {}, source), published("ai.phi.a", "2.0.0")]),
    /not for the same thing/,
  );
});

test("the order of the file comes first, then the ids", () => {
  const { index } = build(
    ["ai.phi.a", "ai.phi.b", "community.me.tool", "ai.phi.z"].map((id) => published(id)),
    { order: ["ai.phi.z", "ai.phi.b"] },
  );
  assert.deepEqual(
    index.plugins.map(({ id }) => id),
    ["ai.phi.z", "ai.phi.b", "ai.phi.a", "community.me.tool"],
  );
  assert.deepEqual(index.plugins[3], {
    ...index.plugins[3],
    publisher: "community",
    author: { name: "me", url: "https://github.com/me" },
  });
  assert.throws(
    () => build([published("ai.phi.a")], { order: ["ai.phi.b"] }),
    /order\.json: there is no ai\.phi\.b/,
  );
});

test("the three newest stay, and the newest this interface can run", () => {
  const later = { engines: { athenaPluginApi: "^2.0.0" } };
  const list = (...versions: [string, object?][]) =>
    build(versions.map(([version, more]) => published("ai.phi.a", version, {}, more)));
  const old = list(["1.0.0"], ["1.10.0"], ["1.2.0"], ["1.9.0"]);
  assert.deepEqual(versionsOf(old), ["1.10.0", "1.9.0", "1.2.0"]);
  assert.equal(
    [...old.files.keys()].some((name) => /1\.0\.0/.test(name)),
    false,
  );
  assert.deepEqual(
    versionsOf(list(["1.0.0"], ["1.1.0"], ["2.0.0", later], ["2.1.0", later], ["2.2.0", later])),
    ["2.2.0", "2.1.0", "2.0.0", "1.1.0"],
  );
});

test("a blocked version is not offered, and its plugin stays known", () => {
  const packages = ["1.0.0", "1.1.0"].map((v) => published("ai.phi.a", v));
  const block = (...versions: string[]) =>
    build(packages, {
      blocked: [{ id: "ai.phi.a", versions, reason: { en: "Broken." } }],
    });
  const one = block("1.1.0");
  assert.deepEqual(versionsOf(one), ["1.0.0"]);
  assert.deepEqual(one.index.blocked, [
    { id: "ai.phi.a", versions: ["1.1.0"], reason: { en: "Broken." } },
  ]);
  const all = block("1.0.0", "1.1.0");
  assert.deepEqual(versionsOf(all), []);
  assert.equal(all.files.size, 0);
  assert.throws(() => block("1.1.1"), /ai\.phi\.a 1\.1\.1 was never published/);
  // Signed with a stolen key, and only on people's computers.
  const reason = { en: "Not ours." };
  const stolen = parseBlocked([{ id: "ai.phi.a", versions: ["1.1.1"], reason, unpublished: true }]);
  assert.deepEqual(build(packages, { blocked: stolen }).index.blocked, [
    { id: "ai.phi.a", versions: ["1.1.1"], reason },
  ]);
});

test("what cannot be right is refused", () => {
  assert.throws(
    () => build([published("ai.phi.a"), published("ai.phi.a")]),
    /ai\.phi\.a 1\.0\.0 is there twice/,
  );
  assert.throws(
    () => build([published("com.example.a")]),
    /belongs to nobody who may publish here/,
  );
  // A list entry that Athena would leave out.
  assert.throws(
    () => build([{ ...published("ai.phi.a"), url: "http://plain.test/a" }]),
    /Athena would not read the whole list/,
  );
});

test("blocked.json is held to its form", () => {
  const good = { id: "ai.phi.a", versions: ["1.0.0"], reason: { en: "Why" } };
  assert.deepEqual(parseBlocked([good]), [good]);
  for (const [value, words] of [
    [{}, /must be a list/],
    [[null], /an id is missing/],
    [[{ ...good, versions: [] }], /needs a list of versions/],
    [[{ ...good, versions: ["1.x"] }], /needs a list of versions/],
    [[{ ...good, reason: { ja: "x" } }], /needs a reason in English/],
  ] as const)
    assert.throws(() => parseBlocked(value), words);
});
