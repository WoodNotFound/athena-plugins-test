import assert from "node:assert/strict";
import { test } from "node:test";
import { SpeechError } from "@phi-ai/athena-plugin-sdk/model-provider";
import { answered } from "./failures";

const failing = (work: Promise<Response>, codes?: Record<string, never>) =>
  answered(work, codes).then(
    () => assert.fail("it did not fail"),
    (error: SpeechError) => error,
  );
const says = (status: number, body: unknown = {}) =>
  Promise.resolve(Response.json(body, { status }));

test("a refusal is sorted by its status", async () => {
  for (const [status, code] of [
    [401, "key_rejected"],
    [403, "key_rejected"],
    [402, "quota"],
    [429, "quota"],
    [400, "refused"],
    [404, "refused"],
    [413, "unsupported"],
    [500, "unreachable"],
    [503, "unreachable"],
  ] as const)
    assert.equal((await failing(says(status))).code, code, String(status));
});

test("the vendor's own code goes before the status, and only codes are kept", async () => {
  const error = await failing(
    says(401, {
      detail: { code: "quota_exceeded", message: "You said: good morning" },
    }),
    { quota_exceeded: "quota" } as never,
  );
  assert.equal(error.code, "quota");
  // A vendor may repeat what it was given, and this goes into the log.
  assert.equal(error.detail, "401 quota_exceeded");
  const plain = await failing(says(400, { error: "good morning to you" }));
  assert.equal(plain.detail, "400");
});

test("no answer is worth another try; what Athena itself refused stays as it was", async () => {
  const lost = await failing(Promise.reject(new TypeError("fetch failed")));
  assert.equal(lost.code, "unreachable");
  const own = new Error("connection_changed");
  assert.equal(await failing(Promise.reject(own)), own);
  const stopped = new DOMException("stopped", "AbortError");
  assert.equal(await failing(Promise.reject(stopped)), stopped);
});

test("a good answer comes back as it is", async () => {
  assert.equal((await answered(says(200))).status, 200);
});
