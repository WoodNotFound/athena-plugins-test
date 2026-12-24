import {
  PartialModelCatalogError,
  type ProviderModel,
} from "@phi-ai/athena-plugin-sdk/model-provider";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import type {
  AthenaPluginApi,
  PluginAccount,
  PluginFetchInit,
  PluginInstance,
  PluginProviderCall,
} from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { createTestApi } from "@phi-ai/athena-plugin-sdk/testing";
import { openAICompatiblePlugin } from "./index";
import { createOpenAICompatibleProvider } from "./provider";

const KEY = "sk-Fx9Qr7Lm2Vz-test-key";

const noCatalogs: AthenaPluginApi["catalogs"] = {
  openRouter: async () => undefined,
  modelsDev: async () => undefined,
};

/** A completion, the way a server writes it to a caller that asked to stream. */
async function asAsked(response: Response, init?: PluginFetchInit) {
  if (!response.ok || !init?.body || !JSON.parse(String(init.body)).stream) return response;
  const answer = await response
    .clone()
    .json()
    .catch(() => undefined);
  if (!answer?.choices) return response;
  const choices = answer.choices.map(({ message, ...choice }: any) => ({
    index: 0,
    finish_reason: "stop",
    ...choice,
    delta: message,
  }));
  return new Response(`data: ${JSON.stringify({ ...answer, choices })}\n\ndata: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
}

function fixture() {
  const instance: PluginInstance = {
    id: "connection",
    type: "providers",
    contributionId: "openai-compatible",
    label: "Local",
    enabled: true,
    status: "ok",
    settings: { baseUrl: "http://localhost:11434/v1", format: "auto" },
    data: {},
    revision: 0,
    createdAt: 0,
    updatedAt: 0,
  };
  const instances = [instance];
  const account: PluginAccount = {
    settings: { get: async () => ({}), set: async () => {} },
    // Read only to take the key out of what a server says.
    secrets: {
      get: async (key, instanceId) => {
        assert.deepEqual([key, instanceId], ["apiKey", instance.id]);
        return KEY;
      },
    },
    instances: {
      list: async () => structuredClone(instances),
      get: async (_type, _id, id) =>
        structuredClone(instances.find((item) => item.id === id) ?? null),
      setData: async (_type, _id, id, data, revision) => {
        const current = instances.find((item) => item.id === id)!;
        assert.equal(revision, current.revision);
        current.data = data;
        current.revision++;
      },
    },
  };
  const paths: string[] = [];
  let respond = (
    path: string,
    _init?: PluginFetchInit,
    _instanceId?: string,
  ): Response | Promise<Response> => {
    if (path.endsWith("/api/version")) return new Response("", { status: 404 });
    if (path.endsWith("/models")) return Response.json({ data: [{ id: "model-a" }] });
    if (path.endsWith("/responses")) return new Response("", { status: 404 });
    return Response.json({
      id: "completion",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: "ok" },
          finish_reason: "stop",
        },
      ],
    });
  };
  const fetch = async (path: string, init?: PluginFetchInit, instanceId?: string) => {
    paths.push(path);
    return asAsked(await respond(path, init, instanceId), init);
  };
  const logs: any[] = [];
  const log = (_message: string, details?: unknown) => void logs.push(details);
  const api = {
    log: { debug: log, info: log, warn: log, error: log },
    instances: { onChange: () => () => undefined },
    catalogs: noCatalogs,
    fetch: async (target, init) => {
      assert.ok(typeof target === "object");
      assert.equal(target.field, "baseUrl");
      assert.equal(target.account, account);
      assert.ok(instances.some((item) => item.id === target.instanceId));
      assert.equal(init?.secret?.key, "apiKey");
      assert.equal(init?.secret?.in, "header");
      assert.equal(init?.secret?.name, "authorization");
      assert.equal(init?.secret?.prefix, "Bearer ");
      return fetch(target.path!, init, target.instanceId);
    },
  } as AthenaPluginApi;
  const provider = createOpenAICompatibleProvider(api);
  const call = (patch: Partial<PluginProviderCall> = {}) =>
    provider.call({
      account,
      instanceId: instance.id,
      model: "model-a",
      kind: "responses",
      body: { input: "Hello" },
      headers: new Headers(),
      signal: new AbortController().signal,
      ...patch,
    });
  return {
    provider,
    account,
    instance,
    instances,
    paths,
    logs,
    fetch,
    call,
    setResponse: (fn: typeof respond) => {
      respond = fn;
    },
  };
}

test("auto falls back to chat only on 404/405", async () => {
  for (const status of [404, 405]) {
    const f = fixture();
    f.setResponse((path) =>
      path.endsWith("/responses") || path.endsWith("/api/version")
        ? new Response("", { status })
        : Response.json({
            choices: [{ index: 0, message: { content: "ok" }, finish_reason: "stop" }],
          }),
    );
    const response = await f.call();
    assert.equal(response.status, 200);
    assert.equal((await response.json()).object, "response");
    assert.deepEqual(f.paths.slice(-2), ["/v1/responses", "/v1/chat/completions"]);
  }
});

test("401/429/model errors do not fall back", async () => {
  for (const status of [401, 429, 400, 404, 500]) {
    const f = fixture();
    f.setResponse((path) =>
      path.endsWith("/api/version")
        ? new Response("", { status: 404 })
        : Response.json(
            { error: { code: "model_not_found", message: "Unknown model" } },
            { status },
          ),
    );
    assert.equal((await f.call()).status, status);
    assert.ok(!f.paths.some((path) => path.endsWith("/chat/completions")));
  }
});

test("Ollama < 0.13.3 goes straight to chat", async () => {
  const f = fixture();
  f.setResponse((path) =>
    path.endsWith("/api/version")
      ? Response.json({ version: "0.13.2" })
      : Response.json({
          choices: [{ index: 0, message: { content: "ok" }, finish_reason: "stop" }],
        }),
  );
  assert.equal((await f.call()).status, 200);
  assert.deepEqual(f.paths, ["/api/version", "/v1/chat/completions"]);
});

test("verdict cached 5 min per connection+model", async (t) => {
  t.mock.method(Date, "now", () => 1_000);
  const f = fixture();
  await f.call();
  f.paths.length = 0;
  await f.call();
  assert.deepEqual(f.paths, ["/v1/chat/completions"]);
  await f.call({ model: "model-b" });
  assert.ok(f.paths.includes("/v1/responses"));
  f.paths.length = 0;
  t.mock.method(Date, "now", () => 301_001);
  await f.call();
  assert.ok(f.paths.includes("/v1/responses"));
});

test("the verdict is probed on save and on try, before any conversation", async () => {
  const f = fixture();
  const result = await f.provider.validateInstance!(
    {
      fields: f.instance.settings,
      fetch: (_field, path, init) => f.fetch(path, init),
    },
    f.account,
  );
  assert.ok(f.paths.includes("/v1/responses"));
  f.instance.data = result.data!;
  f.paths.length = 0;
  assert.equal((await f.call()).status, 200);
  assert.deepEqual(f.paths, ["/v1/chat/completions"]);
  f.paths.length = 0;
  assert.equal((await f.provider.test!(f.account, "guard", "model-b", f.instance.id)).ok, true);
  assert.ok(f.paths.includes("/v1/responses"));
});

test("listModels reads GET {base}/models and merges user-added models", async () => {
  const f = fixture();
  f.instance.data = {
    models: [
      { id: "model-a", capabilities: { vision: true } },
      { id: "manual-model", manual: true, capabilities: { tools: true } },
    ],
  };
  const models = await f.provider.listModels!(f.account);
  assert.ok(f.paths.includes("/v1/models"));
  assert.deepEqual(
    models.map((model) => model.id),
    ["model-a", "manual-model"],
  );
  assert.equal(models[0]?.capabilities.vision, true);
  assert.equal(models[1]?.capabilities.tools, true);
  assert.equal(models[1]?.capabilities.vision ?? false, false);
  assert.ok(models.every((model) => model.instanceId === f.instance.id));
  // Hand-added models say so, so model lists always offer them.
  assert.equal(models[1]?.manual, true);
  assert.equal(models[0]?.manual, undefined);
});

test("embedding models other than 1024 dims are marked unusable", async () => {
  const f = fixture();
  f.instance.data = {
    models: [{ id: "model-a", capabilities: { embeddingDimensions: 768 } }],
  };
  assert.equal(
    (await f.provider.listModels!(f.account))[0]?.capabilities.embeddingDimensions,
    undefined,
  );
  f.setResponse((path, init) => {
    assert.equal(path, "/v1/embeddings");
    assert.equal(JSON.parse(String(init?.body)).dimensions, 1024);
    return Response.json({ data: [{ embedding: Array(768).fill(0) }] });
  });
  assert.equal(
    (await f.provider.test!(f.account, "embedding", "model-a", f.instance.id)).ok,
    false,
  );
});

test("explicit formats bypass auto probing and chat goes to Chat Completions once", async () => {
  const f = fixture();
  f.instance.settings.format = "responses";
  assert.equal((await f.call()).status, 404);
  assert.deepEqual(f.paths, ["/v1/responses"]);
  f.paths.length = 0;
  await f.call({
    kind: "chat",
    body: {
      messages: [{ role: "user", content: "A red square" }],
      modalities: ["image", "text"],
    },
  });
  assert.deepEqual(f.paths, ["/v1/chat/completions"]);
});

test("OpenAI-compatible models declare all three image APIs with edits references", async () => {
  const f = fixture();
  f.instance.data = {
    models: [{ id: "manual-model", manual: true, capabilities: {} }],
  };
  const models = await f.provider.listModels!(f.account);
  assert.equal(models.length, 2);
  for (const model of models) {
    assert.deepEqual(model.capabilities.imageApis, ["images", "chat", "responses-tool"]);
    assert.equal(model.capabilities.imageReferences, "edits");
  }
  assert.ok(f.provider.supports.includes("images.edit"));
});

test("a 404 on the empty images probe drops images, a later 400 restores it", async (t) => {
  const f = fixture();
  f.instance.settings.format = "chat";
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const deadlines: number[] = [];
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    deadlines.push(ms);
    return timeout(ms);
  });
  for (const status of [404, 405, 400]) {
    deadlines.length = 0;
    const signals: AbortSignal[] = [];
    f.setResponse((path, init) => {
      assert.ok(init?.signal instanceof AbortSignal);
      signals.push(init.signal);
      if (path === "/v1/models") return Response.json({ data: [{ id: "model-a" }] });
      assert.equal(path, "/v1/images/generations");
      assert.equal(init.method, "POST");
      assert.deepEqual(JSON.parse(String(init.body)), {});
      return new Response("", { status });
    });
    const saved = await f.provider.validateInstance!(
      {
        fields: f.instance.settings,
        previousData: f.instance.data,
        fetch: (_field, path, init) => f.fetch(path, init),
      },
      f.account,
    );
    assert.equal(signals.length, 2);
    assert.notEqual(signals[0], signals[1]);
    assert.deepEqual(deadlines, [3_000, 2_000]);
    assert.equal(saved.data?.imagesEndpoint, status === 400);
    f.instance.data = saved.data!;
    const models = await f.provider.listModels!(f.account);
    assert.deepEqual(
      models[0]?.capabilities.imageApis,
      status === 400 ? ["images", "chat", "responses-tool"] : ["chat", "responses-tool"],
    );
  }
});

test("network errors and timeouts in the images probe allow saving and keep images available", async () => {
  const f = fixture();
  f.instance.settings.format = "chat";
  for (const error of [
    new TypeError("fetch failed"),
    new DOMException("timed out", "TimeoutError"),
  ]) {
    f.instance.data = { imagesEndpoint: false };
    f.setResponse((path) => {
      if (path === "/v1/models") return Response.json({ data: [{ id: "model-a" }] });
      assert.equal(path, "/v1/images/generations");
      throw error;
    });
    const saved = await f.provider.validateInstance!(
      {
        fields: f.instance.settings,
        previousData: f.instance.data,
        fetch: (_field, path, init) => f.fetch(path, init),
      },
      f.account,
    );
    assert.equal(saved.data?.imagesEndpoint, true);
    f.instance.data = saved.data!;
    assert.deepEqual((await f.provider.listModels!(f.account))[0]?.capabilities.imageApis, [
      "images",
      "chat",
      "responses-tool",
    ]);
  }
});

test("images goes to /images/generations and images.edit to /images/edits as multipart, one request each", async (t) => {
  const requests: {
    path: string | undefined;
    method: string | undefined;
    body: unknown;
  }[] = [];
  let serverError: unknown;
  const server = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = new Response(Buffer.concat(chunks), {
        headers: { "content-type": req.headers["content-type"] ?? "" },
      });
      requests.push({
        path: req.url,
        method: req.method,
        body: req.url === "/v1/images/edits" ? await body.formData() : await body.json(),
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [] }));
    } catch (error) {
      serverError = error;
      res.writeHead(500);
      res.end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    return new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const { api, account } = createTestApi({
    manifest: openAICompatiblePlugin.manifest,
    instances: [
      {
        id: "connection",
        contributionId: "openai-compatible",
        settings: { baseUrl: `http://127.0.0.1:${address.port}/v1` },
      },
    ],
    catalogs: {},
    fetch,
  });
  const provider = createOpenAICompatibleProvider(api);
  const call = (kind: PluginProviderCall["kind"], body: unknown) =>
    provider.call({
      kind,
      body,
      model: "model-a",
      instanceId: "connection",
      account,
      headers: new Headers(),
      signal: AbortSignal.timeout(5_000),
    });
  const generation = await call("images", {
    model: "ignored",
    prompt: "square",
  });
  assert.equal(generation.status, 200);
  await generation.text();
  const reference = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const edit = await call("images.edit", {
    model: "ignored",
    prompt: "edit",
    images: [
      { mimeType: "image/png", base64: reference.toString("base64") },
      { mimeType: "image/png", base64: reference.toString("base64") },
    ],
    size: "1024x1024",
    n: 2,
  });
  assert.equal(edit.status, 200, String(serverError ?? ""));
  await edit.text();
  assert.deepEqual(
    requests.map(({ path, method }) => [path, method]),
    [
      ["/v1/images/generations", "POST"],
      ["/v1/images/edits", "POST"],
    ],
  );
  assert.deepEqual(requests[0]?.body, { model: "model-a", prompt: "square" });
  const form = requests[1]?.body;
  assert.ok(form instanceof FormData);
  assert.equal(form.get("model"), "model-a");
  assert.equal(form.get("prompt"), "edit");
  assert.equal(form.get("size"), "1024x1024");
  assert.equal(form.get("n"), "2");
  assert.equal(form.has("quality"), false);
  assert.deepEqual([...form.keys()].sort(), ["image[]", "image[]", "model", "n", "prompt", "size"]);
  for (const image of form.getAll("image[]")) {
    assert.ok(image instanceof Blob);
    assert.equal(image.type, "image/png");
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), reference);
  }
});

test("an image_generation tool request goes to /responses even when the connection format is chat", async () => {
  for (const format of ["chat", "auto", "responses"]) {
    const f = fixture();
    f.instance.settings.format = format;
    const body = { input: "A square", tools: [{ type: "image_generation" }] };
    f.setResponse((_path, init) => {
      assert.deepEqual(JSON.parse(String(init?.body)), {
        ...body,
        model: "model-a",
      });
      return new Response("", { status: 404 });
    });
    assert.equal((await f.call({ kind: "responses", body })).status, 404);
    assert.deepEqual(f.paths, ["/v1/responses"]);
  }
});

test("the OpenAI-compatible test() reports image as unsupported", async () => {
  const f = fixture();
  const report = await f.provider.test!(f.account, "image", "model-a", f.instance.id);
  assert.equal(report.ok, false);
  assert.equal(report.detail, "Unsupported request kind");
  assert.deepEqual(f.paths, []);
});

test("chat fallback converts SSE instead of buffering it as JSON", async () => {
  const f = fixture();
  f.instance.settings.format = "chat";
  f.setResponse((_path, init) => {
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, "model-a");
    assert.equal(body.stream, true);
    assert.deepEqual(body.messages, [{ role: "user", content: "Hello" }]);
    return new Response(
      'data: {"id":"completion","choices":[{"delta":{"content":"hello"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      { headers: { "content-type": "text/event-stream" } },
    );
  });
  const result = await f.call({ body: { input: "Hello", stream: true } });
  assert.match(result.headers.get("content-type")!, /^text\/event-stream/);
  assert.match(await result.text(), /response\.completed/);
});

/** Reading the source failed, but every connection still has its models. */
async function staleModels(f: ReturnType<typeof fixture>) {
  let models: ProviderModel[] = [];
  await assert.rejects(f.provider.listModels!(f.account), (error: unknown) => {
    assert.ok(error instanceof PartialModelCatalogError);
    assert.equal(error.stale, true);
    models = error.models;
    return true;
  });
  return models;
}

test("stored models answer without asking the server, except for a connection with none", async () => {
  const f = fixture();
  f.instance.data = { models: [{ id: "kept", capabilities: {} }] };
  const asked: string[] = [];
  f.setResponse((_path, _init, id) => {
    asked.push(id);
    return Response.json({ data: [{ id: "new" }] });
  });
  const list = async () =>
    (await f.provider.listModels!(f.account, { stored: true })).map((model) => [
      model.instanceId,
      model.id,
    ]);
  assert.deepEqual(await list(), [["connection", "kept"]]);
  assert.deepEqual(asked, []);
  f.instances.push({ ...structuredClone(f.instance), id: "second", data: {} });
  assert.deepEqual(await list(), [
    ["connection", "kept"],
    ["second", "new"],
  ]);
  assert.deepEqual(asked, ["second"]);
  // How the last read went is kept with the connection.
  f.instance.data = { ...f.instance.data, validated: false };
  await assert.rejects(
    f.provider.listModels!(f.account, { stored: true }),
    (error: unknown) =>
      error instanceof PartialModelCatalogError && error.stale && error.models.length === 2,
  );
});

test("manual models survive an unavailable catalog and an instance edit", async () => {
  const f = fixture();
  f.instance.settings.format = "chat";
  f.instance.data = {
    models: [{ id: "manual-model", manual: true, capabilities: { tools: true } }],
  };
  f.setResponse(() => new Response("", { status: 503 }));
  assert.equal((await staleModels(f))[0]?.id, "manual-model");
  const edit = await f.provider.validateInstance!(
    {
      fields: f.instance.settings,
      previousData: f.instance.data,
      fetch: (_field, path, init) => f.fetch(path, init),
    },
    f.account,
  );
  assert.deepEqual(edit.data?.models, f.instance.data.models);
  assert.equal(edit.data?.validated, false);
});

test("rejects wrong-dimensional embedding results at the call boundary", async () => {
  const f = fixture();
  f.setResponse(() => Response.json({ data: [{ embedding: Array(768).fill(0) }] }));
  assert.equal((await f.call({ kind: "embeddings", body: { input: "example" } })).status, 422);
  f.setResponse(() => Response.json({ data: [{ embedding: Array(1024).fill(0) }] }));
  assert.equal((await f.call({ kind: "embeddings", body: { input: "example" } })).status, 200);
});

test("try verifies vision with an image and records the observed capability", async () => {
  const f = fixture();
  f.instance.settings.format = "chat";
  let imageRequests = 0;
  f.setResponse((_path, init) => {
    const body = JSON.parse(String(init?.body));
    if (Array.isArray(body.messages?.[0]?.content)) {
      assert.ok(
        body.messages[0].content.some((part: { type: string }) => part.type === "image_url"),
      );
      imageRequests++;
      return Response.json({ choices: [{ message: { content: "red" } }] });
    }
    return Response.json({ choices: [{ message: { content: "OK" } }] });
  });
  assert.equal((await f.provider.test!(f.account, "vision", "model-a", f.instance.id)).ok, true);
  assert.equal(imageRequests, 1);
  assert.equal(
    (f.instance.data.models as { capabilities: { vision: boolean } }[])[0]?.capabilities.vision,
    true,
  );
});

test("listModels isolates failed connections and starts discovery in parallel", async () => {
  const f = fixture();
  f.instance.data = { models: [{ id: "cached", capabilities: {} }] };
  f.instances.push({ ...structuredClone(f.instance), id: "second", data: {} });
  let concurrent = false;
  let startSecond!: () => void;
  const secondStarted = new Promise<void>((resolve) => {
    startSecond = resolve;
  });
  f.setResponse(async (_path, _init, id) => {
    if (id === "connection") {
      await Promise.race([
        secondStarted,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("serialized discovery")), 100),
        ),
      ]);
      concurrent = true;
      throw new Error("address_class_changed");
    }
    startSecond();
    return Response.json({ data: [{ id: "available" }] });
  });
  const models = await staleModels(f);
  assert.equal(concurrent, true);
  assert.equal(f.instance.data.validated, false);
  assert.deepEqual(
    models.map((model) => [model.instanceId, model.id]),
    [
      ["connection", "cached"],
      ["second", "available"],
    ],
  );
});

test("catalog discovery never generates and save probes at most one model", async () => {
  const f = fixture();
  f.setResponse((path) =>
    path.endsWith("/models")
      ? Response.json({
          data: Array.from({ length: 30 }, (_, i) => ({ id: "model-" + i })),
        })
      : new Response("", { status: 404 }),
  );
  await f.provider.listModels!(f.account);
  assert.deepEqual(f.paths, ["/v1/models"]);
  f.paths.length = 0;
  const saved = await f.provider.validateInstance!(
    {
      fields: f.instance.settings,
      fetch: (_field, path, init) => f.fetch(path, init),
    },
    f.account,
  );
  assert.equal(f.paths.filter((path) => path.endsWith("/responses")).length, 1);
  f.instance.data = saved.data!;
  f.paths.length = 0;
  await f.provider.listModels!(f.account);
  assert.deepEqual(f.paths, ["/v1/models"]);
});

test("failed format probes are cached and background verdicts leave revision unchanged", async (t) => {
  t.mock.method(Date, "now", () => 1000);
  const f = fixture();
  f.setResponse((path) => new Response("", { status: path.endsWith("/api/version") ? 404 : 401 }));
  const tryModel = () => f.provider.test!(f.account, "thinking", "model-a", f.instance.id);
  assert.equal((await tryModel()).ok, false);
  assert.equal((await tryModel()).ok, false);
  assert.equal(f.paths.filter((path) => path.endsWith("/responses")).length, 1);
  t.mock.method(Date, "now", () => 301001);
  assert.equal((await tryModel()).ok, false);
  assert.equal(f.paths.filter((path) => path.endsWith("/responses")).length, 2);
  f.setResponse((path) =>
    path.endsWith("/api/version")
      ? new Response("", { status: 404 })
      : Response.json({ output: [] }),
  );
  t.mock.method(Date, "now", () => 601002);
  const revision = f.instance.revision;
  await f.call();
  assert.equal(f.instance.revision, revision);
});

test("catalog refresh removes absent discovered models but retains manual models", async () => {
  const f = fixture();
  f.instance.data = {
    models: [
      { id: "gone", capabilities: {} },
      { id: "manual", manual: true, capabilities: {} },
    ],
  };
  assert.deepEqual((await f.provider.listModels!(f.account)).map((model) => model.id).sort(), [
    "manual",
    "model-a",
  ]);
});

test("an origin edit clears old catalog and verified capabilities", async () => {
  const f = fixture();
  const saved = await f.provider.validateInstance!(
    {
      fields: {
        ...f.instance.settings,
        baseUrl: "http://localhost:9999/v1",
        format: "chat",
      },
      previousData: {
        baseUrl: f.instance.settings.baseUrl,
        models: [
          { id: "gone", capabilities: { vision: true } },
          {
            id: "manual",
            manual: true,
            capabilities: {
              vision: true,
              tools: true,
              appendOnlyTools: true,
              embeddingDimensions: 1024,
            },
          },
        ],
      },
      fetch: (_field, path, init) => f.fetch(path, init),
    },
    f.account,
  );
  assert.deepEqual(saved.data?.models, [
    { id: "manual", manual: true, capabilities: {} },
    { id: "model-a", capabilities: {} },
  ]);
});

test("HTML endpoint errors mentioning model still fall back", async () => {
  const f = fixture();
  f.setResponse((path) =>
    path.endsWith("/responses")
      ? new Response("<html>model service endpoint missing</html>", {
          status: 404,
        })
      : path.endsWith("/api/version")
        ? new Response("", { status: 404 })
        : Response.json({ choices: [{ message: { content: "ok" } }] }),
  );
  assert.equal((await f.call()).status, 200);
  assert.ok(f.paths.includes("/v1/chat/completions"));
});

test("chat conversion errors return typed 422 and chat format advertises conservative capabilities", async () => {
  const f = fixture();
  f.instance.settings.format = "chat";
  f.instance.data = {
    models: [
      {
        id: "model-a",
        capabilities: { appendOnlyTools: true, webSearch: true },
      },
    ],
  };
  const model = (await f.provider.listModels!(f.account))[0]!;
  assert.deepEqual(model.capabilities.formats, ["chat"]);
  assert.equal(model.capabilities.appendOnlyTools, false);
  assert.equal(model.capabilities.webSearch, false);
  f.paths.length = 0;
  for (const [body, code] of [
    [{ input: "Hello", additional_tools: [] }, "append_only_tools"],
    [{ input: "Hello", tools: [{ type: "web_search" }] }, "web_search"],
  ] as const) {
    const response = await f.call({ body });
    assert.equal(response.status, 422);
    assert.equal((await response.json()).error.code, code);
  }
  assert.deepEqual(f.paths, []);
});

/** What the server is sent for a Responses request over Chat Completions. */
async function sentOverChat(body: Record<string, unknown>) {
  const f = fixture();
  f.instance.settings.format = "chat";
  let sent: any;
  f.setResponse((_path, init) => {
    sent = JSON.parse(String(init?.body));
    return Response.json({ choices: [{ message: { content: "ok" } }] });
  });
  assert.equal((await f.call({ body })).status, 200);
  // It is sent, so the log must not say it was left out.
  assert.ok(!JSON.stringify(f.logs).includes("parallel_tool_calls"));
  return sent;
}

test("a chat request carries what the Responses request says", async () => {
  const image = "https://pictures.test/a.png";
  const schema = { type: "object", properties: {} };
  const sent = await sentOverChat({
    instructions: "Be brief.",
    input: [
      {
        role: "user",
        content: [
          { type: "input_text", text: "One" },
          { type: "input_text", text: "Two" },
        ],
      },
      {
        type: "reasoning",
        summary: [{ type: "summary_text", text: "I should look." }],
      },
      { type: "function_call", call_id: "c1", name: "look", arguments: "{}" },
      {
        type: "function_call_output",
        call_id: "c1",
        output: [
          { type: "input_text", text: "Seen" },
          { type: "input_image", image_url: image },
        ],
      },
    ],
    tools: [{ type: "function", name: "look", parameters: schema, strict: false }],
    tool_choice: "auto",
    parallel_tool_calls: false,
    max_output_tokens: 42,
    reasoning: { effort: "low" },
    text: {
      format: { type: "json_schema", name: "reply", schema, strict: false },
    },
    prompt_cache_key: "not for Chat",
  });
  assert.deepEqual(sent, {
    model: "model-a",
    stream: true,
    stream_options: { include_usage: true },
    // Texts alone go as one string: many servers take no list of them.
    messages: [
      { role: "system", content: "Be brief." },
      { role: "user", content: "One\n\nTwo" },
      {
        role: "assistant",
        content: null,
        reasoning_content: "I should look.",
        tool_calls: [
          {
            id: "c1",
            type: "function",
            function: { name: "look", arguments: "{}" },
          },
        ],
      },
      { role: "tool", tool_call_id: "c1", content: "Seen" },
      {
        role: "user",
        content: [
          { type: "text", text: "Returned by tool call c1:" },
          { type: "image_url", image_url: { url: image } },
        ],
      },
    ],
    tools: [
      {
        type: "function",
        function: { name: "look", parameters: schema, strict: false },
      },
    ],
    tool_choice: "auto",
    parallel_tool_calls: false,
    max_completion_tokens: 42,
    reasoning_effort: "low",
    response_format: {
      type: "json_schema",
      json_schema: { name: "reply", schema, strict: false },
    },
  });
});

test("a refusal over chat keeps its status and words", async () => {
  const f = fixture();
  f.instance.settings.format = "chat";
  f.setResponse(() =>
    Response.json(
      { error: { message: "Incorrect API key provided: ***" } },
      { status: 429, headers: { "retry-after": "7" } },
    ),
  );
  for (const stream of [false, true]) {
    const response = await f.call({ body: { input: "Hello", stream } });
    assert.equal(response.status, 429);
    assert.equal(response.headers.get("retry-after"), "7");
    const { error } = await response.json();
    assert.equal(error.message, "Incorrect API [REDACTED]");
  }
});

test("a server that cannot be reached over chat fails as the host says", async () => {
  const f = fixture();
  f.instance.settings.format = "chat";
  const failure = new TypeError("address_unavailable");
  f.setResponse(() => Promise.reject(failure));
  await assert.rejects(f.call(), (error) => error === failure);
});

test("Ollama chat conversion uses max_tokens", async () => {
  const f = fixture();
  f.setResponse((path, init) => {
    if (path.endsWith("/api/version")) return Response.json({ version: "0.13.2" });
    const body = JSON.parse(String(init?.body));
    assert.equal(body.max_tokens, 42);
    assert.equal(body.max_completion_tokens, undefined);
    return Response.json({ choices: [{ message: { content: "ok" } }] });
  });
  assert.equal((await f.call({ body: { input: "Hello", max_output_tokens: 42 } })).status, 200);
});

test("saving with rejected credentials returns a typed form error", async () => {
  for (const status of [401, 403]) {
    const f = fixture();
    f.setResponse(() => new Response("", { status }));
    await assert.rejects(
      f.provider.validateInstance!(
        {
          fields: f.instance.settings,
          fetch: (_field, path, init) => f.fetch(path, init),
        },
        f.account,
      ),
      { code: "invalid_credentials" },
    );
  }
});

test("non-JSON successful embeddings return typed 422", async () => {
  const f = fixture();
  f.setResponse(() => new Response("invalid"));
  const response = await f.call({ kind: "embeddings" });
  assert.equal(response.status, 422);
  assert.equal((await response.json()).error.code, "unsupported_provider_capability");
});

test("listModels has a per-connection deadline even if the transport ignores abort", async () => {
  const f = fixture();
  f.instance.data = { models: [{ id: "cached", capabilities: {} }] };
  f.setResponse(
    () =>
      new Promise<Response>((resolve) =>
        setTimeout(() => resolve(Response.json({ data: [{ id: "late" }] })), 3500),
      ),
  );
  const models = await staleModels(f);
  assert.equal(models[0]?.id, "cached");
});

test("valid base64 embeddings are accepted and malformed dimensions rejected", async () => {
  const f = fixture();
  f.setResponse(() =>
    Response.json({
      data: [{ embedding: Buffer.alloc(4096).toString("base64") }],
    }),
  );
  assert.equal(
    (await f.call({ kind: "embeddings", body: { encoding_format: "base64" } })).status,
    200,
  );
  f.setResponse(() =>
    Response.json({
      data: [{ embedding: Buffer.alloc(4092).toString("base64") }],
    }),
  );
  assert.equal(
    (await f.call({ kind: "embeddings", body: { encoding_format: "base64" } })).status,
    422,
  );
});

test("saving legacy instance data with no recorded base clears unverifiable capabilities", async () => {
  const f = fixture();
  const saved = await f.provider.validateInstance!(
    {
      fields: { ...f.instance.settings, format: "chat" },
      previousData: {
        models: [
          {
            id: "model-a",
            manual: true,
            capabilities: { embeddingDimensions: 1024 },
          },
        ],
      },
      fetch: (_field, path, init) => f.fetch(path, init),
    },
    f.account,
  );
  assert.deepEqual(saved.data?.models, [{ id: "model-a", manual: true, capabilities: {} }]);
});

test("an unavailable catalog without cached or manual models rejects instead of reporting an empty list", async () => {
  const f = fixture();
  f.instance.data = {};
  f.setResponse(() => new Response("Unavailable", { status: 503 }));
  await assert.rejects(f.provider.listModels!(f.account), /catalog_unavailable/);
});

test("a failed uncached instance surfaces a partial catalog failure", async () => {
  const f = fixture();
  f.instances.push({ ...structuredClone(f.instance), id: "offline", data: {} });
  f.setResponse((_path, _init, instanceId) =>
    instanceId === "offline"
      ? new Response("Unavailable", { status: 503 })
      : Response.json({ data: [{ id: "model-a" }] }),
  );
  await assert.rejects(f.provider.listModels!(f.account), (error: unknown) => {
    assert.ok(error instanceof PartialModelCatalogError);
    assert.match(error.message, /catalog_unavailable/);
    assert.equal(error.stale, false);
    assert.deepEqual(
      error.models.map(({ id, instanceId }) => ({ id, instanceId })),
      [{ id: "model-a", instanceId: f.instance.id }],
    );
    return true;
  });
});

const storedCatalog = {
  vision: false,
  tools: false,
  imageOutput: false,
  contextWindow: 8192,
  source: "both",
  checkedAt: Date.now(),
};

function catalogFixture(capabilities: Record<string, unknown> = {}, catalog = storedCatalog) {
  const f = fixture();
  f.instance.data = {
    baseUrl: f.instance.settings.baseUrl,
    models: [{ id: "model-a", capabilities, catalog }],
    validated: true,
  };
  return f;
}

test("observed vision and tools win over the catalog", async () => {
  const f = catalogFixture({ vision: true, tools: true });
  const [model] = await f.provider.listModels!(f.account);
  assert.equal(model!.capabilities.vision, true);
  assert.equal(model!.capabilities.tools, true);
  assert.deepEqual(model!.capabilities.catalog, storedCatalog);
  const negative = catalogFixture(
    { vision: false, tools: false },
    { ...storedCatalog, vision: true, tools: true },
  );
  const [other] = await negative.provider.listModels!(negative.account);
  assert.equal(other!.capabilities.vision, false);
  assert.equal(other!.capabilities.tools, false);
});

test("a catalog no leaves vision and tools unknown for routing", async () => {
  const f = catalogFixture();
  const [model] = await f.provider.listModels!(f.account);
  assert.equal(model!.capabilities.vision, undefined);
  assert.equal(model!.capabilities.tools, undefined);
  assert.equal(model!.capabilities.catalog?.vision, false);
  const positive = catalogFixture({}, { ...storedCatalog, vision: true, tools: true });
  const [other] = await positive.provider.listModels!(positive.account);
  assert.equal(other!.capabilities.vision, true);
  assert.equal(other!.capabilities.tools, true);
});

test("image APIs stay declared whatever the catalog says", async () => {
  const f = catalogFixture();
  const [model] = await f.provider.listModels!(f.account);
  assert.equal(model!.capabilities.catalog?.imageOutput, false);
  assert.deepEqual(model!.capabilities.imageApis, ["images", "chat", "responses-tool"]);
});

test("the top-level context window takes the observed value, else the catalog", async () => {
  for (const [observed, expected] of [
    [4096, 4096],
    [0, 8192],
    [undefined, 8192],
  ]) {
    const f = catalogFixture({ contextWindow: observed });
    const [model] = await f.provider.listModels!(f.account);
    assert.equal(model!.capabilities.contextWindow, expected);
  }
});

test("test() probes tools for any model without an observed result", async () => {
  for (const observed of [undefined, true, false]) {
    const f = catalogFixture({ tools: observed });
    f.instance.settings.format = "responses";
    let probes = 0;
    f.setResponse((_path, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.tools) {
        probes++;
        return Response.json({
          output: [{ type: "function_call", name: "check" }],
        });
      }
      return Response.json({ output_text: "red" });
    });
    assert.equal(
      (await f.provider.test!(f.account, "thinking", "model-a", f.instance.id)).ok,
      observed !== false,
    );
    assert.equal(probes, observed === undefined ? 1 : 0);
    assert.equal((f.instance.data.models as any[])[0].capabilities.tools, observed ?? true);
  }
});

test("discovery and test keep the catalog field", async () => {
  const f = catalogFixture();
  await f.provider.listModels!(f.account);
  f.instance.settings.format = "responses";
  f.setResponse(() => Response.json({ output_text: "red" }));
  assert.equal((await f.provider.test!(f.account, "guard", "model-a", f.instance.id)).ok, true);
  assert.deepEqual((f.instance.data.models as any[])[0].catalog, storedCatalog);
});

test("a base URL change clears it", async () => {
  const f = catalogFixture();
  const previous = {
    ...f.instance.data,
    models: [{ id: "model-a", manual: true, capabilities: {}, catalog: storedCatalog }],
  };
  const unchanged = await f.provider.validateInstance!(
    {
      fields: { ...f.instance.settings, format: "chat" },
      previousData: previous,
      fetch: (_, path, init) => f.fetch(path, init),
    },
    f.account,
  );
  assert.deepEqual((unchanged.data!.models as any[])[0].catalog, storedCatalog);
  const result = await f.provider.validateInstance!(
    {
      fields: {
        ...f.instance.settings,
        baseUrl: "http://localhost:9000/v1",
        format: "chat",
      },
      previousData: previous,
      fetch: (_, path, init) => f.fetch(path, init),
    },
    f.account,
  );
  assert.equal((result.data!.models as any[])[0].catalog, undefined);
});

test("transient tool probe failures leave observed capabilities unchanged", async (t) => {
  const failures: Record<string, () => Response> = {
    "rate limit": () => new Response("", { status: 429 }),
    "server error": () => new Response("", { status: 503 }),
    "generic bad request": () =>
      Response.json({ error: { message: "Unsupported tool_choice" } }, { status: 400 }),
    "forced tool choice rejected": () =>
      Response.json(
        { error: { message: "Tools are not supported with this tool_choice" } },
        { status: 400 },
      ),
    "unreadable body": () => new Response("not JSON"),
    "invalid success body": () => Response.json({ error: "Unavailable" }),
    timeout: () => {
      throw new DOMException("Timed out", "TimeoutError");
    },
    abort: () => {
      throw new DOMException("Aborted", "AbortError");
    },
    "thrown error": () => {
      throw new TypeError("Network unavailable");
    },
  };
  for (const [name, fail] of Object.entries(failures)) {
    await t.test(name, async () => {
      const f = catalogFixture({ appendOnlyTools: true });
      f.instance.settings.format = "responses";
      f.setResponse((_path, init) => {
        const body = JSON.parse(String(init?.body));
        return body.tools ? fail() : Response.json({ output_text: "red" });
      });
      assert.equal(
        (await f.provider.test!(f.account, "thinking", "model-a", f.instance.id)).ok,
        true,
      );
      const caps = (f.instance.data.models as any[])[0].capabilities;
      assert.equal(caps.tools, undefined);
      assert.equal(caps.appendOnlyTools, true);
    });
  }
});

test("conclusive tool probe responses record false", async () => {
  for (const response of [
    Response.json({ output: [{ type: "message", content: [] }] }),
    Response.json({ error: { message: "This model does not support tools" } }, { status: 400 }),
    Response.json({ error: { code: "unsupported_tools" } }, { status: 422 }),
  ]) {
    const f = catalogFixture();
    f.instance.settings.format = "responses";
    f.setResponse((_path, init) =>
      JSON.parse(String(init?.body)).tools ? response : Response.json({ output_text: "red" }),
    );
    assert.equal(
      (await f.provider.test!(f.account, "thinking", "model-a", f.instance.id)).ok,
      false,
    );
    const caps = (f.instance.data.models as any[])[0].capabilities;
    assert.equal(caps.tools, false);
    assert.equal(caps.appendOnlyTools, false);
  }
});

test("the tool probe has its own timeout after the primary probe expires", async (t) => {
  const controllers: AbortController[] = [];
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    assert.equal(ms, 8_000);
    const controller = new AbortController();
    controllers.push(controller);
    return controller.signal;
  });
  const f = catalogFixture();
  f.instance.settings.format = "responses";
  let toolSignal: AbortSignal | undefined;
  f.setResponse((_path, init) => {
    const body = JSON.parse(String(init?.body));
    if (body.tools) {
      toolSignal = init?.signal;
      return Response.json({
        output: [{ type: "function_call", name: "check" }],
      });
    }
    if (Array.isArray(body.input)) controllers[0]!.abort();
    return Response.json({ output_text: "red" });
  });
  assert.equal((await f.provider.test!(f.account, "thinking", "model-a", f.instance.id)).ok, true);
  assert.ok(toolSignal);
  assert.equal(toolSignal.aborted, false);
  assert.equal(controllers.length, 2);
});

test("a chat tool probe cannot turn a successful HTTP error payload into a negative observation", async () => {
  const f = catalogFixture();
  f.instance.settings.format = "chat";
  f.setResponse((_path, init) =>
    JSON.parse(String(init?.body)).tools
      ? Response.json({ error: { message: "Temporarily unavailable" } })
      : Response.json({
          choices: [{ message: { content: "red" }, finish_reason: "stop" }],
        }),
  );
  assert.equal((await f.provider.test!(f.account, "thinking", "model-a", f.instance.id)).ok, true);
  assert.equal((f.instance.data.models as any[])[0].capabilities.tools, undefined);
});

test("a refusal keeps its status, wait and code but no part of a key", async () => {
  const calls: [string, string, Partial<PluginProviderCall>][] = [
    ["auto", "/v1/embeddings", { kind: "embeddings" }],
    ["auto", "/v1/images/generations", { kind: "images" }],
    [
      "auto",
      "/v1/images/edits",
      {
        kind: "images.edit",
        body: {
          prompt: "red",
          images: [{ mimeType: "image/png", base64: "iVBORw0KGgo=" }],
        },
      },
    ],
    ["auto", "/v1/chat/completions", { kind: "chat", body: { messages: [] } }],
    ["auto", "/v1/responses", {}],
    ["responses", "/v1/responses", {}],
    ["chat", "/v1/responses", { body: { input: "red", tools: [{ type: "image_generation" }] } }],
    ["chat", "/v1/chat/completions", {}],
  ];
  for (const [format, path, call] of calls) {
    const f = fixture();
    f.instance.settings.format = format;
    f.setResponse((asked) =>
      asked === path
        ? Response.json(
            {
              error: {
                code: "invalid_api_key",
                message: "Incorrect API key provided: sk-ab12****wxyz. See the site.",
              },
            },
            { status: 401, headers: { "retry-after": "7" } },
          )
        : new Response("", { status: 404 }),
    );
    const response = await f.call(call);
    const name = `${format} ${path}`;
    assert.equal(f.paths.at(-1), path, name);
    assert.equal(response.status, 401, name);
    assert.equal(response.headers.get("retry-after"), "7", name);
    const text = await response.text();
    assert.doesNotMatch(text, /ab12|wxyz/, name);
    const { error } = JSON.parse(text);
    assert.equal(error.code, "invalid_api_key", name);
    assert.match(error.message, /^Incorrect API .*See the site\.$/, name);
  }
});

test("a good answer is handed on before it has ended", async () => {
  for (const kind of ["responses", "chat", "images"] as const) {
    const f = fixture();
    f.instance.settings.format = "responses";
    const answer = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("data: 1\n\n"));
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
    f.setResponse(() => answer);
    const response = await f.call({ kind });
    assert.equal(response, answer, kind);
    assert.equal(response.bodyUsed, false, kind);
  }
});
