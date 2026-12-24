import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { splitText } from "./text";

describe("splitText", () => {
  it("keeps a short text whole and an empty one as nothing", () => {
    assert.deepEqual(splitText("hello", 10), ["hello"]);
    assert.deepEqual(splitText("", 10), []);
  });

  it("cuts at a newline in the second half of a chunk", () => {
    const text = "aaaaaa\nbbbbbbbbbb";
    assert.deepEqual(splitText(text, 10), ["aaaaaa\n", "bbbbbbbbbb"]);
  });

  it("cuts hard when the chunk has no break", () => {
    assert.deepEqual(splitText("abcdefghij", 4), ["abcd", "efgh", "ij"]);
  });

  it("never splits a surrogate pair", () => {
    const text = "abc😀def";
    const chunks = splitText(text, 4);
    assert.equal(chunks.join(""), text);
    for (const chunk of chunks) {
      assert.ok(chunk.length <= 4);
      assert.ok(!/^[\udc00-\udfff]/.test(chunk), chunk);
      assert.ok(!/[\ud800-\udbff]$/.test(chunk), chunk);
    }
  });
});
