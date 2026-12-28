import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginField, PluginManifest } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { breakingChanges } from "./compatibility.mts";

const label = { en: "Label" };
const manifest = (
  settings: Record<string, PluginField>,
  providers: PluginManifest["contributes"]["providers"] = [],
): PluginManifest => ({
  manifestVersion: 1,
  id: "ai.phi.fixture",
  version: "1.0.0",
  engines: { athenaPluginApi: "^1.0.0" },
  meta: { name: label },
  main: "provider.js",
  settings,
  contributes: { providers },
});
const secret = (sendTo: string, required?: boolean): PluginField => ({
  type: "secret",
  label,
  sendTo,
  ...(required !== undefined && { required }),
});
const text: PluginField = { type: "text", label };
const url = (value?: string): PluginField => ({
  type: "url",
  label,
  ...(value && { default: value }),
});
const region = (...options: [string, string][]): PluginField => ({
  type: "select",
  label,
  options: options.map(([value, origin]) => ({ value, origin })),
});
const A = "https://a.test";
const B = "https://b.test";

for (const [name, before, after, expected] of [
  ["nothing", { a: text }, { a: text }, []],
  ["another label", { a: text }, { a: { ...text, label: { en: "Other" } } }, []],
  ["a new optional field", {}, { a: text }, []],
  ["a field that is gone", { a: text }, {}, [/field a is gone/]],
  ["a new name", { a: text }, { b: text }, [/field a is gone/]],
  ["another type", { a: text }, { a: url() }, [/a is a url, not a text/]],
  ["a key sent elsewhere", { a: secret(A) }, { a: secret(B) }, [/a is sent to https:\/\/b\.test/]],
  ["another default address", { a: url(A) }, { a: url(B) }, [/a has another default address/]],
  ["a first default address", { a: url() }, { a: url(A) }, []],
  [
    "an option that is gone",
    { a: region(["x", A], ["y", B]) },
    { a: region(["x", A]) },
    [/lost its option y/],
  ],
  [
    "an option with another address",
    { a: region(["x", A]) },
    { a: region(["x", B]) },
    [/option x of field a has another address/],
  ],
  [
    "a narrower range",
    { a: { type: "number", label, max: 10 } },
    { a: { type: "number", label, min: 1, max: 9 } },
    [/a takes fewer numbers/],
  ],
  [
    "a wider range",
    { a: { type: "number", label, min: 1, max: 9 } },
    { a: { type: "number", label, max: 10 } },
    [],
  ],
  [
    "a model that must do more",
    { a: { type: "modelChoice", label, needs: ["text"] } },
    { a: { type: "modelChoice", label, needs: ["text", "vision"] } },
    [/a now needs a model with vision/],
  ],
  ["a new option", { a: region(["x", A]) }, { a: region(["x", A], ["y", B]) }, []],
  ["a new required field", {}, { a: secret(A, true) }, [/a is new and required/]],
  [
    "an optional field that becomes required",
    { a: secret(A) },
    { a: secret(A, true) },
    [/a is now required/],
  ],
  ["a required field that becomes optional", { a: secret(A, true) }, { a: secret(A) }, []],
] as [string, Record<string, PluginField>, Record<string, PluginField>, RegExp[]][])
  test(`${name}: ${expected.length ? "breaking" : "not breaking"}`, () => {
    const inSettings = breakingChanges(manifest(before), manifest(after));
    const provider = (fields: Record<string, PluginField>) => [
      {
        id: "one",
        name: label,
        supports: ["chat" as const],
        instances: { fields },
      },
    ];
    const inConnections = breakingChanges(
      manifest({}, provider(before)),
      manifest({}, provider(after)),
    );
    for (const found of [
      inSettings,
      // The same rules, with the provider's id before the field's name.
      inConnections.map((change) => change.replaceAll("one.", "")),
    ]) {
      assert.equal(found.length, expected.length, found.join("\n"));
      expected.forEach((words, at) => assert.match(found[at]!, words));
    }
  });

test("a provider that goes, or starts or stops having connections", () => {
  const one = { id: "one", name: label, supports: ["chat" as const] };
  const connected = { ...one, instances: { fields: {} } };
  const both = { ...one, supports: ["chat" as const, "speech" as const] };
  assert.deepEqual(breakingChanges(manifest({}, [both]), manifest({}, [one])), [
    "provider one no longer does speech",
  ]);
  assert.deepEqual(breakingChanges(manifest({}, [one]), manifest({}, [both])), []);
  assert.deepEqual(breakingChanges(manifest({}, [one]), manifest({})), ["provider one is gone"]);
  assert.deepEqual(breakingChanges(manifest({}, [one]), manifest({}, [connected])), [
    "provider one now needs connections",
  ]);
  assert.deepEqual(breakingChanges(manifest({}, [connected]), manifest({}, [one])), [
    "provider one no longer has connections",
  ]);
  assert.deepEqual(breakingChanges(manifest({}), manifest({}, [one])), []);
});

test("what a bot is filled in with counts, and that accounts are watched", () => {
  const bot = (fields: Record<string, PluginField>): PluginManifest => ({
    ...manifest({}),
    contributes: {
      imChannels: [{ hosts: ["a.test"], fields, pairing: { hint: label } }],
    },
  });
  assert.deepEqual(breakingChanges(bot({ a: text }), bot({})), ["field bot.a is gone"]);
  const source = (watches: boolean): PluginManifest => ({
    ...manifest({}),
    contributes: { sources: [{ service: "mail", watches }] },
  });
  assert.deepEqual(breakingChanges(source(false), source(true)), ["the accounts are now watched"]);
  assert.deepEqual(breakingChanges(source(true), source(false)), []);
});
