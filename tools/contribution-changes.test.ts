import assert from "node:assert/strict";
import test from "node:test";
import { ManifestError, parseManifest } from "@phi-ai/athena-plugin-sdk/athena-plugin";

import { contributionChanges } from "./contribution-changes.mts";

type Json = Record<string, unknown>;
const parse = (id: string, contributes: Json, main?: string) => {
  const result = parseManifest(
    {
      manifestVersion: 1,
      id,
      version: "1.0.0",
      engines: { athenaPluginApi: "^1.1.0" },
      meta: { name: { en: "Example" } },
      ...(main && { main }),
      contributes,
    },
    { trusted: true },
  );
  if (result instanceof ManifestError) throw result;
  return result.manifest;
};
const read = {
  name: "find",
  title: { en: "Find" },
  description: "Finds.",
  effect: "read",
  inputSchema: {
    type: "object",
    properties: { q: { type: "string" }, n: { type: "number" } },
    required: ["q"],
  },
};
const tools = (...list: Json[]) =>
  parse("community.someone.tools", { toolSummary: "Finds things.", tools: list }, "index.js");
const channel = {
  hosts: ["api.example.com"],
  fields: { token: { type: "secret", required: true } },
  pairing: { hint: { en: "Send this" } },
};
const bot = (changes: Json = {}) =>
  parse("ai.phi.bot", { imChannels: [{ id: "chat", ...channel, ...changes }] }, "index.js");
const source = (service: string) => parse("ai.phi.mail", { sources: [{ service, watches: true }] });

test("what a person allowed a tool to do may not grow quietly", () => {
  const before = tools(read);
  const changes = (...after: Json[]) => contributionChanges(before, tools(...after));
  assert.deepEqual(changes(read), []);
  assert.deepEqual(changes({ ...read, description: "Finds more." }), []);
  assert.deepEqual(changes(read, { ...read, name: "look" }), []);
  assert.deepEqual(changes({ ...read, effect: "local" }), []);
  assert.deepEqual(changes({ ...read, name: "search" }), ["tool find is gone"]);
  assert.deepEqual(changes({ ...read, effect: "write" }), ["tool find now changes things"]);
  assert.deepEqual(changes(read, { ...read, name: "send", effect: "write" }), [
    "tool send is new and changes things",
  ]);
  assert.deepEqual(changes({ ...read, investigation: true }), [
    "tool find may now be used in investigations",
  ]);
  assert.deepEqual(changes(read, { ...read, name: "look", investigation: true }), [
    "tool look may now be used in investigations",
  ]);
  assert.deepEqual(
    changes({
      ...read,
      inputSchema: { ...read.inputSchema, required: ["q", "n"] },
    }),
    ["tool find now needs n"],
  );
  assert.deepEqual(contributionChanges(tools({ ...read, effect: "write" }), before), []);
});

test("a channel may not reach more quietly", () => {
  assert.deepEqual(contributionChanges(bot(), bot()), []);
  assert.deepEqual(
    contributionChanges(bot(), bot({ hosts: ["api.example.com", "other.example.com"] })),
    ["the channel now connects to other.example.com"],
  );
});

test("a plugin stays what it is", () => {
  assert.throws(() => contributionChanges(bot(), bot({ id: "other" })), /never changes/);
  assert.throws(() => contributionChanges(source("gmail"), source("outlook")), /never changes/);
  assert.throws(() => contributionChanges(tools(read), bot()), /never changes/);
});

test("a key may not begin to be given to a plugin quietly", () => {
  const speech = (givenToPlugin?: boolean) =>
    parse(
      "community.someone.speech",
      {
        providers: [
          {
            id: "asr",
            name: { en: "ASR" },
            supports: ["hearLive"],
            instances: {
              fields: {
                key: {
                  type: "secret",
                  sendTo: "https://asr.example.com",
                  ...(givenToPlugin && { givenToPlugin }),
                },
              },
            },
          },
        ],
      },
      "index.js",
    );
  assert.deepEqual(contributionChanges(speech(), speech(true)), [
    "the plugin is now given the key providers.asr.key",
  ]);
  assert.deepEqual(contributionChanges(speech(true), speech(true)), []);
  assert.deepEqual(contributionChanges(speech(true), speech()), []);
});
