import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { harness, KEY } from "../../../test-support/harness";
import { createJinaProvider } from "./provider";

const fixture = (name: string) =>
  readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8");

function setup(answer: (request: any) => Response | Promise<Response>) {
  const h = harness({
    secrets: { apiKey: KEY },
    keyOrigin: "https://api.jina.ai",
    answer,
  });
  return { ...h, provider: createJinaProvider(h.api) };
}

test("Jina sends embedding requests with the prefixed model id and bearer authentication", async () => {
  const h = setup((request) => {
    assert.equal(request.url, "https://api.jina.ai/v1/embeddings");
    assert.equal(request.headers.get("authorization"), `Bearer ${KEY}`);
    const body = request.json();
    assert.equal(body.model, "jina-ai/jina-embeddings-v5-text-small");
    assert.deepEqual(body.input, ["hello"]);
    return Response.json({
      object: "list",
      data: [{ object: "embedding", index: 0, embedding: Array(1024).fill(0) }],
      usage: { prompt_tokens: 1, total_tokens: 1 },
    });
  });
  const response = await h.provider.call!({
    kind: "embeddings",
    model: "jina-ai/jina-embeddings-v5-text-small",
    body: { input: ["hello"] },
    headers: new Headers(),
    signal: new AbortController().signal,
    account: h.account,
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).data[0].embedding.length, 1024);
});

test("Jina checks a bad key with POST /embeddings", async () => {
  const h = setup((request) => {
    assert.equal(request.url, "https://api.jina.ai/v1/embeddings");
    assert.equal(request.method, "POST");
    return new Response(fixture("bad-key.body"), { status: 401 });
  });
  await assert.rejects(
    h.provider.validateSettings!({ settings: {}, fetch: h.api.fetch }, h.account),
    (error: any) => error.code === "key_rejected",
  );
});

test("Jina lists only vector models and never offers thinking or quick models", async () => {
  const h = setup(
    (_request) =>
      new Response(fixture("models.body"), {
        headers: { "content-type": "application/json" },
      }),
  );
  const models = await h.provider.listModels!(h.account, { asked: true });
  assert.ok(models.length > 0);
  assert.ok(models.every((model) => model.kinds?.every((kind) => kind === "embeddings")));
  assert.ok(
    models.every((model) => !model.kinds?.includes("responses") && !model.kinds?.includes("chat")),
  );
});

/** What the plugin lists when the vendor answers `body`. */
function listed(body: unknown) {
  const h = setup((request) =>
    request.url === "https://models.dev/api.json"
      ? Response.json({})
      : request.url.startsWith("https://openrouter.ai/")
        ? Response.json({ data: [] })
        : Response.json(body),
  );
  return h.provider.listModels!(h.account, { asked: true });
}

test("malformed vendor model list is refused", async () => {
  for (const body of [{ unexpected: [] }, {}, { data: {} }, null])
    await assert.rejects(listed(body), /invalid_model_list/, JSON.stringify(body));
});

test("an empty vendor model list is empty", async () => {
  assert.deepEqual(await listed({ data: [] }), []);
});
