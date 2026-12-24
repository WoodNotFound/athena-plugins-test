import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkKey } from "../../../shared/check-key";
import { harness, streamed, sse, eventsIn, KEY } from "../../../test-support/harness";
import { encodeState } from "../../../shared/ai-sdk/provider-state";
import { createDeepSeekProvider } from "./provider";

const badKeyBody = readFileSync(new URL("./__fixtures__/bad-key.body", import.meta.url), "utf8");
const badKeyStatus = Number.parseInt(
  readFileSync(new URL("./__fixtures__/bad-key.status", import.meta.url), "utf8"),
  10,
);

function setup(answer: (request: any) => Response | Promise<Response>) {
  const h = harness({
    secrets: { apiKey: KEY },
    keyOrigin: "https://api.deepseek.com",
    answer,
  });
  return { ...h, provider: createDeepSeekProvider(h.api) };
}

test("DeepSeek uses the chat endpoint and Bearer authentication", async () => {
  const h = setup((request) => {
    assert.equal(request.url, "https://api.deepseek.com/chat/completions");
    assert.equal(request.headers.get("authorization"), `Bearer ${KEY}`);
    return streamed(
      sse(
        {
          id: "c",
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                content: "hello",
                reasoning_content: "think",
              },
              finish_reason: null,
            },
          ],
        },
        {
          id: "c",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        },
        "[DONE]",
      ),
    );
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

test("DeepSeek checks a bad key on GET /models", async () => {
  const bad = harness({
    secrets: { apiKey: "bad" },
    keyOrigin: "https://api.deepseek.com",
    answer: (request) => {
      assert.equal(request.url, "https://api.deepseek.com/models");
      return new Response(badKeyBody, {
        status: badKeyStatus,
        headers: { "content-type": "application/json" },
      });
    },
  });
  await assert.rejects(
    checkKey(() =>
      bad.api.fetch("https://api.deepseek.com/models", {
        account: bad.account,
        secret: {
          key: "apiKey",
          in: "header",
          name: "authorization",
          prefix: "Bearer ",
        },
      }),
    ),
    (error: any) => error.code === "key_rejected",
  );
});

test("DeepSeek parses the vendor model list", async () => {
  const h = setup((request) => {
    if (request.url === "https://models.dev/api.json")
      return Response.json({ deepseek: { models: {} } });
    if (request.url === "https://openrouter.ai/api/v1/models?output_modalities=all")
      return Response.json({ data: [] });
    assert.equal(request.url, "https://api.deepseek.com/models");
    return Response.json({ data: [{ id: "fixture-a" }, { id: "fixture-b" }] });
  });
  const models = await h.provider.listModels!(h.account, { asked: true });
  assert.deepEqual(
    models.map((model) => model.id),
    ["fixture-a", "fixture-b"],
  );
  assert.deepEqual(models[0]?.kinds, ["responses", "chat"]);
});

test("DeepSeek keeps reasoning_content from earlier tool rounds", async () => {
  const bodies: any[] = [];
  const h = setup((request) => {
    bodies.push(request.json());
    return streamed(
      sse(
        {
          id: "c",
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                content: "done",
                reasoning_content: "third",
              },
              finish_reason: null,
            },
          ],
        },
        { id: "c", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
        "[DONE]",
      ),
    );
  });
  const body = {
    input: [
      { role: "user", content: "first" },
      {
        type: "function_call",
        call_id: "call_1",
        name: "lookup",
        arguments: "{}",
        status: "completed",
      },
      { type: "function_call_output", call_id: "call_1", output: "result" },
      {
        type: "reasoning",
        summary: [],
        encrypted_content: encodeState({
          reasoning: [{ text: "first thought" }],
        }),
      },
      { role: "assistant", content: "answer", id: "msg_1" },
      {
        type: "reasoning",
        summary: [],
        encrypted_content: encodeState({
          reasoning: [{ text: "second thought" }],
        }),
      },
      { role: "assistant", content: "second answer", id: "msg_2" },
      { role: "user", content: "again" },
    ],
    stream: true,
  };
  await h.provider.call!({
    kind: "responses",
    model: "fixture-model",
    body,
    headers: new Headers(),
    signal: new AbortController().signal,
    account: h.account,
  });
  const messages = bodies[0].messages as any[];
  assert.ok(
    messages.some((message) => message.reasoning_content === "first thoughtsecond thought"),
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
