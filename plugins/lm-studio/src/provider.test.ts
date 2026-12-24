import assert from "node:assert/strict";
import { test } from "node:test";
import {
  eventsIn,
  harness,
  KEY,
  sse,
  streamed,
  type VendorRequest,
} from "../../../test-support/harness";
import { createLmStudioProvider } from "./provider";

const base = "http://127.0.0.1:1234";
const model = "fixture-model";
const tool = (name: string) => ({
  type: "function",
  name,
  parameters: { type: "object", properties: {} },
});

function setup(
  answer: (request: VendorRequest) => Response | Promise<Response>,
  key: string = KEY,
  baseUrl = base,
) {
  const h = harness({
    settings: { baseUrl },
    secrets: key ? { apiKey: key } : {},
    keyOrigin: new URL(baseUrl).origin,
    answer,
  });
  return { ...h, provider: createLmStudioProvider(h.api) };
}

const chunk = (delta: object, finish_reason: string | null = null) => ({
  id: "chat-id",
  choices: [{ index: 0, delta, finish_reason }],
});

const reply = (text = "hello") =>
  streamed(sse(chunk({ role: "assistant", content: text }), chunk({}, "stop"), "[DONE]"));

function call(
  h: ReturnType<typeof setup>,
  body: unknown,
  kind: "responses" | "chat" | "embeddings" = "responses",
) {
  return h.provider.call!({
    kind,
    model,
    body,
    headers: new Headers(),
    signal: new AbortController().signal,
    account: h.account,
  });
}

const list = (h: ReturnType<typeof setup>) => h.provider.listModels!(h.account, { asked: true });

test("LM Studio answers at every way to write its address, with the key only when there is one", async () => {
  for (const address of [base, base + "/", base + "/v1", base + "/v1/"]) {
    for (const key of [KEY, ""]) {
      const h = setup(() => reply(), key, address);
      const response = await call(h, { input: "hi", stream: true });
      assert.equal(response.status, 200);
      assert.equal((await eventsIn(response)).at(-1).type, "response.completed");
      assert.equal(h.requests[0]?.url, base + "/v1/chat/completions");
      assert.equal(h.requests[0]?.json().model, model);
      assert.equal(h.requests[0]?.headers.get("authorization"), key ? "Bearer " + key : null);
    }
  }
});

test("LM Studio gets only the request forms it takes", async () => {
  const h = setup(() => reply("{}"));
  const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB";
  const response = await call(h, {
    input: [
      {
        role: "user",
        content: [
          { type: "input_text", text: "look" },
          { type: "input_image", image_url: image },
        ],
      },
    ],
    tools: [tool("lookup"), tool("other")],
    tool_choice: { type: "function", name: "lookup" },
    reasoning: { effort: "high" },
    text: { format: { type: "json_object" } },
    stream: false,
  });
  assert.equal(response.status, 200);
  const sent = h.requests[0]!.json();
  assert.equal(sent.messages[0].content[1].image_url.url, image);
  assert.equal(sent.tool_choice, "required");
  assert.deepEqual(
    sent.tools.map((t: { function: { name: string } }) => t.function.name),
    ["lookup"],
  );
  assert.equal("reasoning_effort" in sent, false);
  assert.equal(sent.response_format.type, "json_schema");
  assert.deepEqual(sent.response_format.json_schema.schema, { type: "object" });
});

test("LM Studio keeps every tool, and a schema, as they were asked for", async () => {
  const schema = { type: "object", properties: { ok: { type: "boolean" } } };
  for (const choice of ["auto", "none", "required"]) {
    const h = setup(() => reply('{"ok":true}'));
    await call(h, {
      input: "hi",
      tools: [tool("lookup"), tool("other")],
      tool_choice: choice,
      text: { format: { type: "json_schema", name: "verdict", schema } },
      stream: false,
    });
    const sent = h.requests[0]!.json();
    if (choice !== "none") {
      assert.equal(sent.tool_choice, choice);
      assert.equal(sent.tools.length, 2);
    }
    assert.deepEqual(sent.response_format.json_schema.schema, schema);
  }
});

test("A structured answer LM Studio takes for thinking is given as the answer", async () => {
  const text = { format: { type: "json_schema", name: "verdict", schema: {} } };
  const thought = (reasoning_content: string) => chunk({ reasoning_content });
  const answered = async (chunks: object[], asked: object = { text }, finish = "stop") => {
    const h = setup(() => streamed(sse(...chunks, chunk({}, finish), "[DONE]")));
    const response = await call(h, { input: "hi", stream: false, ...asked });
    return (await response.json()).output.map(
      (item: { type: string; content?: { text: string }[] }) =>
        item.type === "message" ? item.content![0]!.text : item.type,
    );
  };
  const answer = [thought('{"ok"'), thought(":true}")];
  assert.deepEqual(await answered(answer), ['{"ok":true}']);
  assert.deepEqual(await answered([...answer, chunk({ content: "\n" })]), ['{"ok":true}']);
  // What was thinking stays thinking.
  assert.deepEqual(await answered([thought("hm"), chunk({ content: '{"ok":true}' })]), [
    "reasoning",
    '{"ok":true}',
  ]);
  for (const [chunks, asked, finish] of [
    [[thought("only a thought")]],
    [answer, {}],
    [answer, { text }, "length"],
  ] as [object[], object?, string?][])
    assert.equal((await answered(chunks, asked, finish))[0], "reasoning");
  assert.deepEqual(
    await answered(
      [
        ...answer,
        chunk({
          tool_calls: [
            {
              index: 0,
              id: "call",
              type: "function",
              function: { name: "lookup", arguments: "{}" },
            },
          ],
        }),
      ],
      { text, tools: [tool("lookup")] },
      "tool_calls",
    ),
    ["reasoning", "function_call"],
  );
});

test("LM Studio gives embeddings, and is not asked for a size it cannot set", async () => {
  const vector = Array.from({ length: 1024 }, (_, i) => i / 1024);
  const h = setup(() =>
    Response.json({
      object: "list",
      data: [{ object: "embedding", index: 0, embedding: vector }],
      model,
      usage: { prompt_tokens: 2, total_tokens: 2 },
    }),
  );
  const response = await call(h, { input: "embed" }, "embeddings");
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data[0].embedding, vector);
  assert.equal(h.requests[0]?.url, base + "/v1/embeddings");
  assert.equal("dimensions" in h.requests[0]!.json(), false);
});

test("LM Studio's own list says what each model can do", async () => {
  const h = setup(
    () =>
      Response.json({
        models: [
          {
            type: "llm",
            key: "sees",
            loaded_instances: [{ id: "sees", config: { context_length: 4096 } }],
            max_context_length: 262144,
            capabilities: { vision: true, trained_for_tool_use: true },
          },
          {
            type: "llm",
            key: "reads",
            loaded_instances: [],
            max_context_length: 131072,
            capabilities: { vision: false, trained_for_tool_use: false },
          },
          { type: "embedding", key: "embeds", max_context_length: 2048 },
          { type: "decision", key: "decides", max_context_length: null },
          { type: "llm" },
        ],
      }),
    KEY,
    base + "/v1/",
  );
  const models = await list(h);
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0]?.url, base + "/api/v1/models");
  assert.equal(h.requests[0]?.headers.get("authorization"), "Bearer " + KEY);
  assert.deepEqual(
    models.map(({ id, kinds }) => [id, kinds]),
    [
      ["sees", ["responses", "chat"]],
      ["reads", ["responses", "chat"]],
      ["embeds", ["embeddings"]],
    ],
  );
  const [sees, reads, embeds] = models.map((m) => m.capabilities);
  assert.equal(sees?.vision, true);
  assert.equal(sees?.tools, true);
  assert.equal(sees?.contextWindow, 4096);
  assert.equal(reads?.vision, false);
  assert.equal(reads?.tools, undefined);
  assert.equal(reads?.contextWindow, undefined);
  assert.equal(embeds?.embeddingDimensions, undefined);
});

test("An older LM Studio is asked for the lists it has", async () => {
  const older = {
    data: [
      {
        id: "sees",
        type: "vlm",
        state: "loaded",
        max_context_length: 32768,
        loaded_context_length: 4096,
      },
      {
        id: "unloaded",
        type: "llm",
        state: "not-loaded",
        max_context_length: 32768,
      },
      { id: "reads", type: "llm" },
      { id: "embeds", type: "embeddings" },
    ],
  };
  // It may say 200 to a path it does not know.
  for (const unknown of [
    () => Response.json({ error: "Unexpected endpoint" }, { status: 404 }),
    () => Response.json({ error: "Unexpected endpoint" }),
  ]) {
    const v0 = setup(({ url }) =>
      url === base + "/api/v0/models" ? Response.json(older) : unknown(),
    );
    const models = await list(v0);
    assert.deepEqual(
      models.map((m) => [m.id, m.kinds, m.capabilities.vision]),
      [
        ["sees", ["responses", "chat"], true],
        ["unloaded", ["responses", "chat"], false],
        ["reads", ["responses", "chat"], false],
        ["embeds", ["embeddings"], undefined],
      ],
    );
    assert.equal(models[0]?.capabilities.contextWindow, 4096);
    assert.equal(models[1]?.capabilities.contextWindow, undefined);

    const plain = setup(({ url }) =>
      url === base + "/v1/models" ? Response.json({ data: [{ id: "any" }] }) : unknown(),
    );
    assert.deepEqual(
      (await list(plain)).map((m) => [m.id, m.kinds]),
      [["any", ["responses", "chat", "embeddings"]]],
    );
    await assert.rejects(list(setup(unknown)), /invalid_model_list/);
  }
});

test("A list LM Studio refuses is not looked for elsewhere", async () => {
  const h = setup(() => Response.json({}, { status: 401 }));
  await assert.rejects(list(h), /models_http_401/);
  assert.equal(h.requests.length, 1);
});

test("LM Studio's address and key are checked before they are saved", async () => {
  const check = (h: ReturnType<typeof setup>) =>
    h.provider.validateSettings!({ settings: h.settings, fetch: h.api.fetch }, h.account);
  const fine = setup(() => Response.json({ data: [] }), "");
  await check(fine);
  assert.equal(fine.requests[0]?.url, base + "/v1/models");
  assert.equal(fine.requests[0]?.headers.has("authorization"), false);
  await assert.rejects(check(setup(() => Response.json({}, { status: 401 }))), {
    code: "key_rejected",
  });
  await assert.rejects(
    check(
      setup(() => {
        throw new TypeError("fetch failed", {
          cause: { code: "ECONNREFUSED" },
        });
      }, ""),
    ),
    { code: "address_unreachable" },
  );
});

test("LM Studio's refusal reaches the caller without the key", async () => {
  const h = setup(() => Response.json({ error: { message: "no: " + KEY } }, { status: 422 }));
  const response = await call(h, { input: "hi", stream: false });
  assert.equal(response.status, 422);
  assert.equal((await response.json()).error.message, "no: ***");
  assert.equal(JSON.stringify(h.logs).includes(KEY), false);
});
