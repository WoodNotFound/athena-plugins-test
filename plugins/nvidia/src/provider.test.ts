import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { eventsIn, harness, sse, streamed, KEY } from "../../../test-support/harness";
import { createNvidiaProvider } from "./provider";

const modelsBody = readFileSync(new URL("./__fixtures__/models.body", import.meta.url), "utf8");

function setup(answer: (request: any) => Response | Promise<Response>) {
  const h = harness({
    secrets: { apiKey: KEY },
    keyOrigin: "https://integrate.api.nvidia.com",
    answer,
  });
  return { ...h, provider: createNvidiaProvider(h.api) };
}

function answer(request: any) {
  assert.equal(request.url, "https://integrate.api.nvidia.com/v1/chat/completions");
  assert.equal(request.headers.get("authorization"), `Bearer ${KEY}`);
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
      { id: "c", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      "[DONE]",
    ),
  );
}

test("NVIDIA sends chat requests with bearer authentication", async () => {
  const h = setup(answer);
  for (const stream of [true, false]) {
    const response = await h.provider.call!({
      kind: "responses",
      model: "fixture-model",
      body: { input: "hi", stream },
      headers: new Headers(),
      signal: new AbortController().signal,
      account: h.account,
    });
    if (stream) assert.equal((await eventsIn(response)).at(-1).type, "response.completed");
    else assert.equal((await response.json()).status, "completed");
  }
});

test("NVIDIA forwards tool and JSON object requests", async () => {
  const requests: any[] = [];
  const h = setup((request) => {
    requests.push(request.json());
    return answer(request);
  });
  const tool = {
    type: "function",
    name: "lookup",
    description: "look up",
    parameters: { type: "object" },
    strict: true,
  };
  await h.provider.call!({
    kind: "responses",
    model: "fixture-model",
    body: {
      input: [{ role: "user", content: [{ type: "input_text", text: "look" }] }],
      tools: [tool],
      tool_choice: "required",
      text: { format: { type: "json_object" } },
      stream: true,
    },
    headers: new Headers(),
    signal: new AbortController().signal,
    account: h.account,
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].tool_choice, "required");
  assert.equal(requests[0].response_format.type, "json_object");
});

test("NVIDIA checks an empty chat request and parses its model list", async () => {
  const h = setup((request) => {
    if (request.url.endsWith("/chat/completions")) {
      assert.deepEqual(request.json(), { model: "moonshotai/kimi-k3.1-pro" });
      return new Response("missing messages", { status: 400 });
    }
    if (request.url === "https://models.dev/api.json")
      return Response.json({
        nvidia: {
          models: {
            "moonshotai/kimi-k3.1-pro": {
              id: "moonshotai/kimi-k3.1-pro",
              modalities: { input: ["text", "image"], output: ["text"] },
            },
          },
        },
      });
    if (request.url === "https://openrouter.ai/api/v1/models?output_modalities=all")
      return Response.json({ data: [] });
    return new Response(modelsBody, {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  await h.provider.validateSettings!({ settings: {}, fetch: h.api.fetch }, h.account);
  const models = await h.provider.listModels!(h.account, { asked: true });
  assert.equal(
    models.find((model) => model.id === "moonshotai/kimi-k3.1-pro")?.capabilities.vision,
    false,
  );
  assert.ok(
    models.every((model) =>
      model.kinds?.every((kind) => ["responses", "chat", "embeddings"].includes(kind)),
    ),
  );
});

test("NVIDIA retries a retired probe model at most three times", async () => {
  const models: string[] = [];
  const h = setup((request) => {
    models.push(request.json().model);
    return new Response("retired", { status: models.length < 2 ? 404 : 400 });
  });
  await h.provider.validateSettings!({ settings: {}, fetch: h.api.fetch }, h.account);
  assert.deepEqual(models, [
    "moonshotai/kimi-k3.1-pro",
    "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
  ]);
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
