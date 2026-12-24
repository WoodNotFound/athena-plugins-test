import assert from "node:assert/strict";
import test from "node:test";
import * as wire from "@phi-ai/athena-plugin-sdk/decisions-wire";
import { mapDecisionResponse } from "./decision-response";

test("a refusal that is not about the request keeps no part of a key", async () => {
  const answer = await mapDecisionResponse(
    Response.json(
      { error: { message: "No such key: sk-ab12****wxyz", code: "no_key" } },
      { status: 401, headers: { "retry-after": "3" } },
    ),
    {},
    wire,
  );
  assert.equal(answer.status, 401);
  assert.equal(answer.headers.get("retry-after"), "3");
  const { error } = (await answer.json()) as any;
  assert.equal(error.code, "no_key");
  assert.doesNotMatch(error.message, /ab12|wxyz/);
});
