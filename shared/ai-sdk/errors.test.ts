import assert from "node:assert/strict";
import { test } from "node:test";

import { APICallError, InvalidPromptError } from "@ai-sdk/provider";

import { refusal, refusalInPlaceOfStream, safeError, vendorAnswer } from "./errors";

const apiError = (
  statusCode: number | undefined,
  responseBody?: string,
  responseHeaders?: Record<string, string>,
) =>
  new APICallError({
    message: "SECRET message",
    url: "https://api.vendor.test/v1/chat?key=SECRET",
    requestBodyValues: { messages: ["SECRET conversation"] },
    statusCode,
    responseBody,
    responseHeaders,
  });

/** The form of the errors of @ai-sdk/gateway 4.0.179. */
class GatewayError extends Error {
  constructor(
    name: string,
    readonly type: string,
    readonly statusCode: number,
    cause?: unknown,
  ) {
    super("SECRET wrapped message", { cause });
    this.name = name;
  }
}

const read = async (response: Response | undefined) => {
  assert.ok(response);
  const text = await response.text();
  assert.doesNotMatch(text, /SECRET/);
  return { status: response.status, headers: response.headers, text };
};

test("the vendor's refusal comes back as it was", async () => {
  for (const status of [400, 401, 429, 500]) {
    const body = `{ "error": {"message": "No ${status}", "code": "x"} }`;
    const answer = await read(
      vendorAnswer(
        apiError(status, body, {
          "retry-after": "7",
          "x-request-id": "req_1",
          "set-cookie": "a=b",
          "content-type": "application/json; charset=utf-8",
          "content-length": "3",
        }),
      ),
    );
    assert.equal(answer.status, status);
    assert.equal(answer.text, body);
    assert.deepEqual(Object.fromEntries(answer.headers), {
      "content-type": "application/json",
      "retry-after": "7",
      "x-request-id": "req_1",
    });
  }
});

test("a shortened key in a refusal goes", async () => {
  const body = JSON.stringify({
    error: { message: "Bad API key: sk-ab12****wxyz", code: "invalid_api_key" },
  });
  const { text } = await read(vendorAnswer(apiError(401, body)));
  assert.deepEqual(JSON.parse(text), {
    error: { message: "Bad API [REDACTED]", code: "invalid_api_key" },
  });
});

test("Vercel's wrapping is taken off", async () => {
  const body = '{"error":{"message":"Slow down","type":"rate_limit"}}';
  const limited = await read(
    vendorAnswer(
      new GatewayError(
        "GatewayRateLimitError",
        "rate_limit_exceeded",
        500,
        apiError(429, body, { "retry-after": "12" }),
      ),
    ),
  );
  assert.equal(limited.status, 429);
  assert.equal(limited.text, body);
  assert.equal(limited.headers.get("retry-after"), "12");
  const refused = await read(
    vendorAnswer(
      new GatewayError(
        "GatewayAuthenticationError",
        "authentication_error",
        401,
        apiError(401, '{"error":"no"}'),
      ),
    ),
  );
  assert.equal(refused.status, 401);
  // Without the vendor's answer inside, its own status is all there is.
  const bare = await read(
    vendorAnswer(new GatewayError("GatewayAuthenticationError", "authentication_error", 401)),
  );
  assert.equal(bare.status, 401);
  assert.deepEqual(JSON.parse(bare.text), {
    error: {
      code: "authentication_error",
      message:
        "the provider refused the request (GatewayAuthenticationError, status 401, authentication_error)",
    },
  });
});

test("an answer the SDK could not read is a bad gateway, without the answer", async () => {
  const answer = await read(vendorAnswer(apiError(200, "SECRET answer")));
  assert.equal(answer.status, 502);
  assert.match(answer.text, /answer could not be read .*status 200/);
  const told = '{"base_resp":{"status_code":1004,"status_msg":"login fail"}}';
  const failure = await read(vendorAnswer(apiError(200, told)));
  assert.equal(failure.status, 502);
  assert.equal(failure.text, told);
});

test("an error in the middle of an answer keeps the vendor's words", async () => {
  const error = { message: "Overloaded ***", code: 503 };
  const answer = await read(vendorAnswer(error));
  assert.equal(answer.status, 503);
  assert.deepEqual(JSON.parse(answer.text), {
    error: { message: "Overloaded ***", code: 503 },
  });
  assert.equal((await read(vendorAnswer({ type: "overloaded_error" }))).status, 502);
});

test("no answer is no response", () => {
  assert.equal(vendorAnswer(new TypeError("fetch failed")), undefined);
  assert.equal(vendorAnswer(apiError(undefined)), undefined);
  assert.equal(vendorAnswer("SECRET"), undefined);
});

test("the host's own error is thrown on, before any status around it", async () => {
  const host = new TypeError("fetch failed", {
    cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }),
  });
  const link = {
    failures: new WeakMap<object, unknown>([[host, host]]),
  };
  const wrapped = new GatewayError("GatewayTimeoutError", "timeout", 408, host);
  await assert.rejects(refusal(wrapped, link), (thrown) => thrown === host);
});

test("an SDK's own error is thrown by its name alone", () => {
  const thrown = (error: unknown) => {
    const safe = safeError(error, new WeakMap()) as Error;
    assert.equal(safe.cause, undefined);
    assert.doesNotMatch(JSON.stringify(safe) + safe.stack, /SECRET/);
    return safe.message;
  };
  assert.equal(
    thrown(
      new InvalidPromptError({
        prompt: ["SECRET"],
        message: "SECRET",
      } as never),
    ),
    "the AI SDK could not make the request (AI_InvalidPromptError)",
  );
  assert.equal(
    thrown(apiError(undefined)),
    "the AI SDK could not make the request (AI_APICallError)",
  );
  assert.equal(thrown("SECRET"), "the AI SDK could not make the request (unknown)");
  assert.equal(thrown(new Error("output_limit_unknown")), "output_limit_unknown");
  assert.equal(
    thrown(new TypeError("SECRET is not a function")),
    "the AI SDK could not make the request (TypeError)",
  );
});

test("a stream that is not one is refused", async () => {
  const seen = async (body: string, type: string, status = 200) => {
    const response = await refusalInPlaceOfStream(
      new Response(body, {
        status,
        headers: { "content-type": type, "x-request-id": "req_1" },
      }),
    );
    return { status: response.status, text: await response.text() };
  };
  const failure = '{"error":{"message":"No credit"}}';
  assert.deepEqual(await seen(failure, "application/json"), {
    status: 502,
    text: failure,
  });
  assert.deepEqual(await seen('{"code":429,"msg":"slow"}', "application/json"), {
    status: 429,
    text: '{"code":429,"msg":"slow"}',
  });
  // Already a refusal, a stream, and a stream under the wrong label.
  for (const [text, type, status] of [
    [failure, "application/json", 401],
    ["data: {}\n\n", "text/event-stream", 200],
    ["data: {}\n\n", "application/json", 200],
  ] as const)
    assert.deepEqual(await seen(text, type, status), { status, text });
  const whole = await seen('{"choices":["SECRET"]}', "application/json");
  assert.equal(whole.status, 502);
  assert.match(whole.text, /streaming_unsupported/);
  assert.doesNotMatch(whole.text, /SECRET/);
});
