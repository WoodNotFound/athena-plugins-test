import assert from "node:assert/strict";
import test from "node:test";

import { holdsImage, lastSaid, TOOL_IMAGE_LABEL, TOOL_IMAGES_LABEL } from "./request-images";

const words = { type: "input_text", text: "look" };
const picture = { type: "input_image", image_url: "data:image/png;base64,AA" };
const says = (...content: unknown[]) => ({ role: "user", content });
const answer = { type: "message", role: "assistant", content: "ok" };
const call = { type: "function_call", call_id: "c1", name: "shot" };
const result = { type: "function_call_output", call_id: "c1", output: "done" };
const label = { type: "input_text", text: `${TOOL_IMAGE_LABEL} c1:` };

test("what the person said last, in a Responses request", () => {
  for (const [name, items, expected] of [
    ["nothing", [], []],
    ["one message", [says(words, picture)], [0]],
    ["a newer message", [says(words, picture), answer, says(words)], [2]],
    // The words, each picture and its context may come apart.
    [
      "one message sent as several",
      [says(words), answer, says(words), says(picture), says(words)],
      [2, 3, 4],
    ],
    ["a message of several parts is whole", [says(words, picture), "go"], [1]],
    ["parts without their message", [words, picture, "go"], [0, 1, 2]],
    ["the model works on it", [says(words, picture), { type: "reasoning" }, call, result], [0]],
    [
      "a system message is nobody's",
      [says(words), { role: "developer", content: "hurry" }, says(picture)],
      [0, 2],
    ],
    // A tool's pictures come as user messages that begin with a label.
    [
      "a tool's pictures",
      [
        says(words, picture),
        call,
        result,
        says(label, picture),
        says({ type: "input_text", text: `${TOOL_IMAGES_LABEL} c1` }, picture),
        says(
          {
            type: "input_text",
            text: "[note about this run — not the user's words] Previews",
          },
          picture,
        ),
      ],
      [0],
    ],
    [
      "a tool's picture beside the person's words",
      [says(words), call, result, "wait", says(label, picture), "stop"],
      [3, 5],
    ],
    // A history may end so after a task was started.
    [
      "a picture without words after a result",
      [says(words), call, result, says(picture), says(words)],
      [3, 4],
    ],
    ["words after a result", [says(words, picture), answer, call, result, says(words)], [4]],
    [
      "words after a tool's pictures, then more",
      [says(words, picture), call, result, says(label, picture), "next", "retry"],
      [4, 5],
    ],
    ["only a tool's picture", [{ ...result, output: [picture] }], []],
  ] as const) {
    assert.deepEqual([...lastSaid(items)], expected, name);
  }
});

test("what the person said last, in a Chat Completions request", () => {
  const image = { type: "image_url", image_url: { url: "https://a/b.png" } };
  const text = { type: "text", text: "look" };
  const calls = { role: "assistant", tool_calls: [{ id: "c1" }] };
  const tool = { role: "tool", tool_call_id: "c1", content: "done" };
  const asked = [{ role: "system", content: "be kind" }, says(text, image)];
  assert.deepEqual([...lastSaid([...asked, calls, tool])], [1]);
  assert.deepEqual(
    [...lastSaid([...asked, calls, tool, says({ ...text, text: label.text }, image)])],
    [1],
  );
  assert.deepEqual([...lastSaid([...asked, calls, tool, says(image)])], [4]);
  assert.deepEqual([...lastSaid([...asked, calls, tool, says(text)])], [4]);
});

test("a picture is found wherever a request can hold one", () => {
  assert.equal(holdsImage(picture), true);
  assert.equal(holdsImage([says(words, picture)]), true);
  assert.equal(holdsImage({ ...result, output: [words, picture] }), true);
  assert.equal(holdsImage(says({ type: "image_url", image_url: { url: "x" } })), true);
  for (const none of [undefined, "input_image", says(words), result])
    assert.equal(holdsImage(none), false);
});
