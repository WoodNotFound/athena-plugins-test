import assert from "node:assert/strict";
import { test } from "node:test";
import { createTestApi } from "@phi-ai/athena-plugin-sdk/testing";
import { plugin } from "./index";

const KEY = "test-key-Fx9Qr7Lm2Vz";

/** Runs a tool as Athena does, with `answer` in the place of the real service. */
async function run(
  name: string,
  input: Record<string, unknown>,
  answer: (request: Request) => Response,
) {
  const { api, tools, account } = createTestApi({
    manifest: plugin.manifest,
    secrets: { apiKey: KEY },
    fetch: async (url, init) => answer(new Request(url, init)),
  });
  await plugin.activate(api);
  return tools.get(name)!(input, {
    account,
    signal: new AbortController().signal,
    language: "en",
  });
}

test("a word is looked up with the person's key", async () => {
  const result = await run("look_up_word", { word: "tide & time" }, (request) => {
    assert.equal(request.url, "https://api.example.com/v1/words/tide%20%26%20time");
    assert.equal(request.headers.get("authorization"), `Bearer ${KEY}`);
    return Response.json({ meaning: "The rise and fall of the sea." });
  });
  assert.deepEqual(result, { text: "The rise and fall of the sea." });
});

test("a failure is thrown, in words the model can pass on", async () => {
  await assert.rejects(
    run("look_up_word", { word: "tide" }, () => new Response("", { status: 401 })),
    /API key/,
  );
  await assert.rejects(
    run("look_up_word", { word: "tide" }, () => new Response("", { status: 503 })),
    /503/,
  );
});
