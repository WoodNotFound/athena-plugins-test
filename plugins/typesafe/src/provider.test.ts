import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  AthenaPluginApi,
  PluginAccount,
  PluginProviderCall,
} from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { createTypeSafeJevProvider } from "./provider";

const account = Object.freeze({
  get secrets(): never {
    throw new Error("Plugin must not read credentials");
  },
}) as PluginAccount;
const model = "jev-1.14.0";
const request = (
  body: unknown,
  overrides: Partial<PluginProviderCall> = {},
): PluginProviderCall => ({
  kind: "decisions",
  model,
  body,
  account,
  headers: new Headers({ authorization: "Bearer caller-fixture" }),
  signal: new AbortController().signal,
  ...overrides,
});

function provider(fetch: AthenaPluginApi["fetch"]) {
  return createTypeSafeJevProvider({
    fetch,
  } as AthenaPluginApi);
}

test("images or box add TypeSafe-Danger-Zone-Images: true", async () => {
  const headers: Headers[] = [];
  const subject = provider(async (_url, init) => {
    headers.push(new Headers(init?.headers));
    return Response.json({ answers: {} });
  });
  await subject.call(request({ state: "", questions: {}, assets: { image: { type: "image" } } }));
  await subject.call(request({ state: "", questions: { locate: { type: "box" } } }));
  await subject.call(request({ state: "", questions: {} }));
  assert.deepEqual(
    headers.map((header) => header.get("TypeSafe-Danger-Zone-Images")),
    ["true", "true", null],
  );
});

test("bare model ids", async () => {
  const signal = new AbortController().signal;
  const body = {
    model: "ignored",
    state: "state",
    questions: { yes: { type: "noul" } },
  };
  const subject = provider(async (_url, init) => {
    assert.equal(init?.method, "POST");
    assert.equal(init?.signal, signal);
    assert.deepEqual(JSON.parse(init?.body as string), { ...body, model });
    return Response.json({
      model,
      answers: { yes: { type: "noul", noul: 0.7 } },
      usage: { cost: 0 },
    });
  });
  assert.deepEqual(await (await subject.call(request(body, { signal }))).json(), {
    model,
    answers: { yes: { type: "noul", noul: 0.7 } },
    usage: { cost: 0 },
  });
});

test("1.13 not offered", async () => {
  const subject = provider(async () => assert.fail("Unexpected fetch"));
  assert.deepEqual(subject.supports, ["decisions"]);
  const models = await subject.listModels!(account);
  assert.deepEqual(
    models.map(({ id }) => id),
    ["jev-1.14.0", "jev-1.16.0"],
  );
  assert.ok(models.every(({ capabilities }) => capabilities.box && capabilities.vision));
  await assert.rejects(
    subject.call(request({ state: "", questions: {} }, { model: "jev-1.13.0" })),
    /Unsupported/,
  );
});

test("422 maps to DecisionWireError", async () => {
  const subject = provider(async () =>
    Response.json(
      { detail: [{ msg: "invalid" }] },
      {
        status: 422,
        headers: { "x-request-id": "fixture-request", "retry-after": "3" },
      },
    ),
  );
  const response = await subject.call(request({ state: "", questions: {} }));
  assert.equal(response.status, 422);
  assert.deepEqual(await response.json(), {
    status: 422,
    code: "invalid_request",
    message: "invalid",
    requestId: "fixture-request",
    retryAfter: "3",
  });
});

test("the key never reaches plugin code", async () => {
  const subject = provider(async (_url, init) => {
    assert.equal(init?.account, account);
    assert.deepEqual(init?.secret, {
      key: "apiKey",
      in: "header",
      name: "authorization",
      prefix: "Bearer ",
    });
    assert.equal(new Headers(init?.headers).has("authorization"), false);
    return Response.json({ answers: {} });
  });
  await subject.call(request({ state: "", questions: {} }));
});

test("the request goes only to api.typesafe.ai", async (t) => {
  const globalFetch = t.mock.method(globalThis, "fetch", async () =>
    assert.fail("Global fetch called"),
  );
  const targets: unknown[] = [];
  const subject = provider(async (url) => {
    targets.push(url);
    return Response.json({ answers: {} });
  });
  await subject.call(request({ state: "", questions: {} }));
  assert.deepEqual(targets, ["https://api.typesafe.ai/v1/systemone"]);
  assert.equal(globalFetch.mock.callCount(), 0);
});

test("invalid answers are omitted from the wire response", async () => {
  const subject = provider(async () =>
    Response.json({
      answers: {
        invalid: { type: "noul", noul: 2 },
        valid: { type: "noul", noul: 0.3 },
      },
    }),
  );
  const response = await subject.call(
    request({
      state: "",
      questions: { valid: { type: "noul" }, invalid: { type: "noul" } },
    }),
  );
  assert.deepEqual(await response.json(), {
    answers: { valid: { type: "noul", noul: 0.3 } },
  });
});

test("non-JSON 200 remains a response for decisions-client to classify", async () => {
  const subject = provider(async () => new Response("not JSON", { status: 200 }));
  const response = await subject.call(request({ state: "", questions: {} }));
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "not JSON");
});

test("200 without an answers map remains a response for decisions-client to classify", async () => {
  const raw = { unexpected: true };
  const subject = provider(async () => Response.json(raw));
  const response = await subject.call(request({ state: "", questions: {} }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), raw);
});

for (const status of [429, 402, 500]) {
  test(`HTTP ${status} preserves upstream error body and retry-after`, async () => {
    const body = JSON.stringify({
      error: { code: "QUOTA", message: "fixture" },
    });
    const subject = provider(
      async () =>
        new Response(body, {
          status,
          headers: { "retry-after": "12", "content-type": "application/json" },
        }),
    );
    const response = await subject.call(request({ state: "", questions: {} }));
    assert.equal(response.status, status);
    assert.equal(response.headers.get("retry-after"), "12");
    assert.equal(await response.text(), body);
  });
}

test("error bodies are capped at 64 KiB and the remaining stream is cancelled", async () => {
  let cancelled = false;
  const chunk = new Uint8Array(32 * 1024).fill(65);
  let chunks = 0;
  const subject = provider(
    async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            if (chunks++ < 4) controller.enqueue(chunk);
            else controller.close();
          },
          cancel() {
            cancelled = true;
          },
        }),
        { status: 500 },
      ),
  );
  const response = await subject.call(request({ state: "", questions: {} }));
  assert.ok((await response.arrayBuffer()).byteLength <= 64 * 1024);
  assert.equal(cancelled, true);
});

test("malformed request bodies throw a typed invalid_request before fetching", async () => {
  const subject = provider(async () => assert.fail("Unexpected fetch"));
  for (const body of [null, [], {}, { questions: null }, { questions: [] }, { questions: "bad" }]) {
    await assert.rejects(subject.call(request(body)), {
      name: "DecisionRequestError",
      code: "invalid_request",
    });
  }
});

test("recommend returns the stable decision model", async () => {
  const subject = provider(async () => assert.fail("Unexpected fetch"));
  assert.deepEqual(await subject.recommend!(account), { decision: model });
});

test("400 carries a bounded provider message without credential text", async () => {
  const subject = provider(async () =>
    Response.json(
      {
        detail: {
          error_type: "api_usage_error",
          message: "Invalid image dimensions.",
        },
      },
      { status: 400 },
    ),
  );
  const response = await subject.call(request({ state: "", questions: {} }));
  assert.deepEqual(await response.json(), {
    status: 400,
    code: "http_error",
    message: "Invalid image dimensions.",
  });
  const sensitive = provider(async () =>
    Response.json(
      {
        detail: {
          message: "Invalid request Bearer fixture-secret-token " + "x".repeat(400),
        },
      },
      { status: 400 },
    ),
  );
  const report = await (await sensitive.call(request({ state: "", questions: {} }))).json();
  assert.ok(report.message.length <= 300);
  assert.ok(!report.message.includes("fixture-secret-token"));
});
