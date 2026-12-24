import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  AthenaPluginApi,
  PluginAccount,
  PluginManifest,
  PluginProvider,
  PluginProviderCall,
} from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { createTestApi } from "@phi-ai/athena-plugin-sdk/testing";

type Factory = (api: AthenaPluginApi) => PluginProvider;

export function accountWith(settings: Record<string, unknown> = {}): PluginAccount {
  return {
    settings: { get: async () => settings },
    get secrets() {
      throw new Error("The plugin must not read the key");
    },
  } as unknown as PluginAccount;
}

/** An API whose requests a test sees the way the plugin makes them. */
export function apiWith(fetch: AthenaPluginApi["fetch"]): AthenaPluginApi {
  const { api } = createTestApi({
    manifest: {
      manifestVersion: 1,
      id: "test.fixture",
      version: "1.0.0",
      engines: { athenaPluginApi: "^1.0.0" },
      meta: { name: { en: "Fixture" } },
      main: "index.js",
      contributes: { providers: [] },
    },
    fetch: (url, init) => fetch(String(url), init),
  });
  return { ...api, fetch };
}

export function nativeTests(
  manifest: PluginManifest,
  factory: Factory,
  base: string,
  keyHeader: string,
  account: PluginAccount,
) {
  const model = "chosen-deployment";
  /** The plugin behind Athena's own rules, with a key saved. */
  const hosted = async (key: string, fetch: typeof globalThis.fetch) => {
    const test = createTestApi({
      manifest,
      settings: await account.settings.get(),
      secrets: { apiKey: key },
      fetch,
    });
    test.account.secrets.get = async () => {
      throw new Error("The plugin must not read the key");
    };
    return { subject: factory(test.api), account: test.account };
  };
  const input = (kind: PluginProviderCall["kind"], body: unknown): PluginProviderCall => ({
    kind,
    body,
    model,
    account,
    signal: new AbortController().signal,
    headers: new Headers({
      authorization: "Bearer caller",
      "api-key": "caller",
      "x-gateway-authorization": "caller",
    }),
  });
  const cases = [
    [
      "responses",
      "/responses",
      {
        model: "caller-model",
        input: [
          {
            role: "user",
            content: [
              { type: "input_image", image_url: "data:image/png;base64,AA==" },
              { type: "input_text", text: "Describe" },
            ],
          },
        ],
        tools: [{ type: "function", name: "lookup", parameters: { type: "object" } }],
        tool_choice: "required",
        text: {
          format: {
            type: "json_schema",
            name: "answer",
            schema: { type: "object" },
            strict: true,
          },
        },
        stream: false,
      },
      '{ "status": "completed", "output": [] }',
    ],
    [
      "responses",
      "/responses",
      {
        input: [
          {
            type: "function_call",
            call_id: "c1",
            name: "lookup",
            arguments: "{}",
          },
          { type: "function_call_output", call_id: "c1", output: "result" },
        ],
        stream: true,
      },
      'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed"}}\n\n',
    ],
    [
      "chat",
      "/chat/completions",
      { messages: [{ role: "user", content: "hello" }] },
      '{"choices":[{"message":{"content":"hello"},"finish_reason":"stop"}]}',
    ],
    [
      "embeddings",
      "/embeddings",
      { input: ["hello"], dimensions: 12 },
      '{"data":[{"embedding":[0.1]}]}',
    ],
    [
      "images",
      "/images/generations",
      { prompt: "tree", n: 2, size: "1024x1024" },
      '{"data":[{"b64_json":"AA=="}]}',
    ],
  ] as const;
  for (const [kind, path, body, reply] of cases) {
    test(`${kind} ${path} forwards the native request and exact response bytes`, async () => {
      const call = input(kind, body);
      const expectedKey =
        keyHeader === "authorization" ? "Bearer invalid-key-for-check" : "invalid-key-for-check";
      let calls = 0;
      const { subject, account: saved } = await hosted(
        "invalid-key-for-check",
        async (url, init) => {
          calls++;
          assert.equal(String(url), base + path);
          assert.equal(init?.method, "POST");
          assert.equal(init?.signal, call.signal);
          const headers = new Headers(init?.headers as HeadersInit);
          assert.equal(headers.get(keyHeader), expectedKey);
          for (const header of ["authorization", "api-key", "x-gateway-authorization"])
            if (header !== keyHeader) assert.equal(headers.has(header), false);
          assert.deepEqual(JSON.parse(String(init?.body)), {
            ...body,
            model,
            ...(kind === "embeddings" ? { dimensions: 1024 } : {}),
          });
          return new Response(reply, {
            headers: { "content-type": "application/json" },
          });
        },
      );
      const original = globalThis.fetch;
      globalThis.fetch = async () => {
        throw new Error("unexpected global fetch");
      };
      try {
        const response = await subject.call({ ...call, account: saved });
        assert.equal(await response.text(), reply);
        assert.equal(calls, 1);
      } finally {
        globalThis.fetch = original;
      }
    });
  }

  test("a completed tool call is carried into the next streamed Responses turn", async () => {
    const tool = {
      type: "function",
      name: "lookup",
      parameters: { type: "object" },
    };
    const message = { role: "user", content: "Find something" };
    const item = {
      type: "function_call",
      id: "fc_1",
      call_id: "call_1",
      name: "lookup",
      arguments: "{}",
      status: "completed",
    };
    const output = {
      type: "function_call_output",
      call_id: "call_1",
      output: "found",
    };
    const first = {
      input: [message],
      tools: [tool],
      tool_choice: "required",
      stream: false,
    };
    const second = {
      input: [message, item, output],
      tools: [tool],
      stream: true,
    };
    const sse =
      'event: response.incomplete\ndata: {"type":"response.incomplete","response":{"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"}}}\n\n';
    const upstream = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(sse));
          controller.close();
        },
      }),
      {
        headers: {
          "content-type": "text/event-stream",
          "x-request-id": "fixture",
        },
      },
    );
    let round = 0;
    const subject = factory(
      apiWith(async (_url, init) => {
        round++;
        assert.deepEqual(JSON.parse(String(init?.body)), {
          ...(round === 1 ? first : second),
          model,
        });
        return round === 1 ? Response.json({ status: "completed", output: [item] }) : upstream;
      }),
    );
    const reply = await subject.call(input("responses", first));
    const receivedItem = (await reply.json()).output[0];
    const streamed = await subject.call(
      input("responses", { ...second, input: [message, receivedItem, output] }),
    );
    assert.equal(streamed, upstream, "the returned stream is the vendor stream");
    assert.equal(streamed.headers.get("content-type"), "text/event-stream");
    assert.equal(streamed.headers.get("x-request-id"), "fixture");
    assert.equal(await streamed.text(), sse);
    assert.equal(round, 2);
  });

  test("image edit uses the existing multipart form, including image bytes", async () => {
    const subject = factory(
      apiWith(async (url, init) => {
        assert.equal(
          typeof url === "string" ? url : new URL(url.path!, base).href,
          base + "/images/edits",
        );
        assert.equal(init?.method, "POST");
        assert.equal(init?.secret?.name, keyHeader);
        assert.equal(init?.secret?.key, "apiKey");
        const form = await new Response(init?.body, {
          headers: init?.headers,
        }).formData();
        assert.equal(form.get("model"), model);
        assert.equal(form.get("prompt"), "edit");
        assert.equal(form.get("size"), "1024x1024");
        const image = form.get("image[]") as File;
        assert.deepEqual(new Uint8Array(await image.arrayBuffer()), new Uint8Array([1, 2, 3]));
        return Response.json({ data: [] });
      }),
    );
    const reply = await subject.call(
      input("images.edit", {
        prompt: "edit",
        images: [{ mimeType: "image/png", base64: "AQID" }],
        size: "1024x1024",
      }),
    );
    assert.deepEqual(await reply.json(), { data: [] });
  });

  test("a native vendor error retains status, body and no fallback", async () => {
    const raw =
      '{"error":{"message":"This deployment does not support Responses","code":"unsupported"}}';
    let count = 0;
    const subject = factory(
      apiWith(async () => {
        count++;
        return new Response(raw, { status: 400 });
      }),
    );
    const reply = await subject.call({
      ...input("responses", { input: "hi" }),
      account: accountWith(await account.settings.get()),
    });
    assert.equal(reply.status, 400);
    assert.equal(await reply.text(), raw);
    assert.equal(count, 1);
  });

  test("an echoed key is removed from an error before callers receive it", async () => {
    const key = "example-secret-12345678";
    const raw =
      '{"error":{"message":"Invalid example-secret-12345678","code":"vendor_error","echo":"example-secret-12345678"}}';
    const { subject, account: saved } = await hosted(
      key,
      async () =>
        new Response(raw, {
          status: 429,
          headers: { "retry-after": "3", "content-type": "application/json" },
        }),
    );
    const reply = await subject.call({
      ...input("responses", { input: "hi" }),
      account: saved,
    });
    assert.equal(reply.status, 429);
    assert.equal(reply.headers.get("retry-after"), "3");
    const body = await reply.text();
    assert.ok(!body.includes(key));
    assert.equal(JSON.parse(body).error.code, "vendor_error");
    assert.match(JSON.parse(body).error.message, /Invalid/);
  });

  test("the host-cleaned diagnostic passes through without a credential read", async () => {
    const raw =
      '{"error":{"message":"Incorrect API key provided: ***. Verify your credentials.","code":"invalid_api_key"}}';
    const subject = factory(
      apiWith(
        async () =>
          new Response(raw, {
            status: 401,
            headers: { "content-type": "application/json" },
          }),
      ),
    );
    const reply = await subject.call(input("responses", { input: "hi" }));
    assert.equal(reply.status, 401);
    const body = await reply.json();
    assert.match(body.error.message, /Verify your credentials/);
    assert.ok(!body.error.message.includes("invalid-"));
    assert.equal(body.error.code, "invalid_api_key");
  });

  test("cross-origin redirect is refused by the host with a single request", async () => {
    let count = 0;
    const { subject, account: saved } = await hosted(
      "invalid-key-for-check",
      async (_url, init) => {
        count++;
        assert.equal(init?.redirect, "manual");
        return new Response(null, {
          status: 302,
          headers: { location: "https://elsewhere.example/path" },
        });
      },
    );
    await assert.rejects(
      subject.call({
        ...input("responses", { input: "hi" }),
        account: saved,
      }),
      /redirect_forbidden/,
    );
    assert.equal(count, 1);
  });
}
