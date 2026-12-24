import assert from "node:assert/strict";
import { test } from "node:test";
import { endpointMissing } from "./format-probe";

test("error classification reads at most 64 KiB of an upstream body", async () => {
  let chunks = 0;
  const response = new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        chunks++;
        if (chunks > 128) controller.close();
        else controller.enqueue(new Uint8Array(1024).fill(65));
      },
    }),
    { status: 404 },
  );
  assert.equal(await endpointMissing(response), true);
  assert.ok(chunks < 80, "classification should stop near the 64 KiB limit");
  await response.body?.cancel();
});

test("a model error in a string or plain text preserves the Responses endpoint", async () => {
  for (const body of [JSON.stringify({ error: "model not found" }), "model not found"]) {
    assert.equal(await endpointMissing(new Response(body, { status: 404 })), false);
  }
});
