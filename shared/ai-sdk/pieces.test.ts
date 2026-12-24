import assert from "node:assert/strict";
import test from "node:test";

import { addText, addThought, newText, newThought } from "./pieces";

const signed = (thoughtSignature: string) => ({ google: { thoughtSignature } });

test("equal signatures join only on a block's start and its first delta", () => {
  const text = newText();
  addText(text, 0, signed("s"), "start");
  addText(text, 3, signed("s"), "delta");
  addText(text, 4, signed("s"), "delta");
  addText(text, 0, undefined, "end");
  assert.deepEqual(text.pieces, [
    { length: 3, metadata: signed("s") },
    { length: 4, metadata: signed("s") },
  ]);

  const thought = newThought();
  addThought(thought, "", signed("s"), "start");
  addThought(thought, "one", signed("s"), "delta");
  addThought(thought, "two", signed("s"), "delta");
  addThought(thought, "", undefined, "end");
  assert.deepEqual(thought.pieces, [
    { text: "one", metadata: signed("s") },
    { text: "two", metadata: signed("s") },
  ]);
});

test("an item id on every delta names the block and splits nothing", () => {
  // xAI repeats it on each token.
  const xai = { xai: { itemId: "rs_1" } };
  const thought = newThought();
  addThought(thought, "", xai, "start");
  for (const text of ["a", "b", "c"]) addThought(thought, text, xai, "delta");
  const sealed = { xai: { itemId: "rs_1", reasoningEncryptedContent: "e" } };
  addThought(thought, "", sealed, "end");
  assert.deepEqual(thought.pieces, [{ text: "abc", metadata: sealed }]);
});

test("what comes alone holds for the block, and moves nothing", () => {
  const claude = (signature: string) => ({ anthropic: { signature } });
  const thought = newThought();
  addThought(thought, "one", undefined, "delta");
  addThought(thought, "two", undefined, "delta");
  addThought(thought, "", claude("s1"), "delta");
  addThought(thought, "", claude("s2"), "delta");
  assert.deepEqual(thought.pieces, [
    { text: "onetwo", metadata: claude("s1") },
    { text: "", metadata: claude("s2") },
  ]);

  const text = newText();
  addText(text, 3, signed("s"), "delta");
  addText(text, 0, undefined, "delta");
  assert.deepEqual(text.pieces, [{ length: 3, metadata: signed("s") }]);
});
