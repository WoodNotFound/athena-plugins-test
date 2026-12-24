import assert from "node:assert/strict";
import test from "node:test";

import { decodeState, encodeState, type ProviderState } from "./provider-state";

const state: ProviderState = {
  reasoning: [
    { text: "想一想 🐼", metadata: { anthropic: { signature: "sig/+==" } } },
    { text: "" },
  ],
  toolCalls: { call_1: { google: { thoughtSignature: "s1" } } },
  texts: {
    item_1: [{ length: 3, metadata: { google: { thoughtSignature: "s2" } } }],
  },
};

test("a state comes back exactly as it was written", () => {
  const encoded = encodeState(state);
  assert.match(encoded, /^athena\.v1\.[A-Za-z0-9_-]+$/);
  assert.deepEqual(decodeState(encoded), state);
  assert.deepEqual(decodeState(encodeState({})), {});
});

test("anything else is refused instead of half read", () => {
  const raw = (value: unknown) =>
    `athena.v1.${Buffer.from(JSON.stringify(value)).toString("base64url")}`;
  for (const value of [
    "",
    "gAAAAAB-another-vendor",
    "athena.v2.e30",
    "athena.v1.",
    "athena.v1.not json",
    encodeState(state).slice(0, -5),
    raw(null),
    raw([]),
    raw({ reasoning: {} }),
    raw({ reasoning: [{ metadata: {} }] }),
    raw({ reasoning: [{ text: "a", metadata: { google: "s" } }] }),
    raw({ toolCalls: [] }),
    raw({ toolCalls: { call_1: "s" } }),
    raw({ texts: { item_1: [{ length: -1 }] } }),
    raw({ texts: { item_1: [{ length: 1.5 }] } }),
    raw({ texts: { item_1: { length: 1 } } }),
  ])
    assert.equal(decodeState(value), undefined, value);
});
