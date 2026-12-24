import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { eventsIn, harness, sse, streamed, KEY } from "../../../test-support/harness";
import { createXiaomiMimoProvider } from "./provider";

const badBody = readFileSync(new URL("./__fixtures__/bad-key.body", import.meta.url), "utf8");

function setup(
  answer: (request: any) => Response | Promise<Response>,
  settings = { baseUrl: "https://api.xiaomimimo.com/v1" },
) {
  const h = harness({
    secrets: { apiKey: KEY },
    keyOrigin: new URL(settings.baseUrl).origin,
    settings,
    answer,
  });
  return { ...h, provider: createXiaomiMimoProvider(h.api) };
}

function chatResponse() {
  return streamed(
    sse(
      {
        id: "c",
        choices: [
          {
            index: 0,
            delta: { role: "assistant", content: "ok" },
            finish_reason: null,
          },
        ],
      },
      {
        id: "c",
        choices: [{ index: 0, delta: {}, finish_reason: "repetition_truncation" }],
      },
      "[DONE]",
    ),
  );
}

test("Xiaomi MiMo uses the configured URL and bearer authentication", async () => {
  const h = setup((request) => {
    assert.equal(request.url, "https://api.xiaomimimo.com/v1/chat/completions");
    assert.equal(request.headers.get("authorization"), `Bearer ${KEY}`);
    return chatResponse();
  });
  const response = await h.provider.call!({
    kind: "responses",
    model: "fixture-model",
    body: { input: "hi", stream: true },
    headers: new Headers(),
    signal: new AbortController().signal,
    account: h.account,
  });
  assert.equal((await eventsIn(response)).at(-1).type, "response.completed");
});

test("Xiaomi MiMo checks a bad key and accepts the recorded 401", async () => {
  const h = setup(() => new Response(badBody, { status: 401 }));
  await assert.rejects(
    h.provider.validateSettings!({ settings: h.settings, fetch: h.api.fetch }, h.account),
    (error: any) => error.code === "key_rejected" && error.detail === "Invalid API Key",
  );
});

test("Xiaomi MiMo lists models through its configured base URL", async () => {
  const h = setup((request) => {
    if (request.url === "https://models.dev/api.json")
      return Response.json({
        xiaomi: {
          models: {
            "fixture-model": {
              id: "fixture-model",
              modalities: { input: ["text", "image"], output: ["text"] },
            },
          },
        },
      });
    assert.equal(request.url, "https://api.xiaomimimo.com/v1/models");
    return Response.json({ data: [{ id: "fixture-model" }] });
  });
  const models = await h.provider.listModels!(h.account, { asked: true });
  assert.deepEqual(
    models.map((model) => model.id),
    ["fixture-model"],
  );
  assert.deepEqual(models[0]?.kinds, ["responses", "chat"]);
  assert.equal(models[0]?.capabilities.vision, true);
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
