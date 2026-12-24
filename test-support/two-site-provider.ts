import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { AthenaPluginApi, PluginProvider } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import {
  PartialModelCatalogError,
  type RequestKind,
} from "@phi-ai/athena-plugin-sdk/model-provider";
import { eventsIn, harness, KEY, sse, streamed, type VendorRequest } from "./harness";

import { providerErrorMessage } from "@phi-ai/athena-plugin-sdk/decisions-wire";

type Site = "cn" | "intl";
type Setup = ReturnType<typeof harness> & { provider: PluginProvider };
interface Vendor {
  name: string;
  create(api: AthenaPluginApi): PluginProvider;
  origins: Record<Site, string>;
  catalogs: Record<Site, string>;
  basePath: string;
  probePath: string;
  probeMethod: "GET" | "POST";
  probeSuccess: number;
  toolChoice: string;
  format: "schema" | "json-object" | "none";
  vision?: boolean;
  anthropic?: boolean;
  image?: "data" | "images";
  embeddings?: boolean;
  fixtures: URL;
}

const model = "fixture-model";
const tools = [
  {
    type: "function",
    name: "lookup",
    parameters: {
      type: "object",
      properties: { city: { type: "string" } },
      required: ["city"],
    },
  },
];
const schema = {
  type: "object",
  properties: { answer: { type: "string" } },
  required: ["answer"],
  additionalProperties: false,
};
const picture = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1]);
const pictureBase64 = Buffer.from(picture).toString("base64");

function chatStream(anthropic: boolean, tool = false, finish?: string, text = "hello") {
  if (anthropic) {
    return streamed(
      sse(
        {
          type: "message_start",
          message: {
            id: "msg_1",
            type: "message",
            role: "assistant",
            model,
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 5, output_tokens: 1 },
          },
        },
        {
          type: "content_block_start",
          index: 0,
          content_block: tool
            ? { type: "tool_use", id: "call_1", name: "lookup", input: {} }
            : { type: "text", text: "" },
        },
        {
          type: "content_block_delta",
          index: 0,
          delta: tool
            ? { type: "input_json_delta", partial_json: '{"city":"Paris"}' }
            : { type: "text_delta", text },
        },
        { type: "content_block_stop", index: 0 },
        {
          type: "message_delta",
          delta: {
            stop_reason: finish ?? (tool ? "tool_use" : "end_turn"),
            stop_sequence: null,
          },
          usage: { output_tokens: 3 },
        },
        { type: "message_stop" },
      ),
    );
  }
  return streamed(
    sse(
      {
        id: "c",
        object: "chat.completion.chunk",
        created: 1,
        model,
        choices: [
          {
            index: 0,
            delta: {
              role: "assistant",
              ...(tool
                ? {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_1",
                        type: "function",
                        function: {
                          name: "lookup",
                          arguments: '{"city":"Paris"}',
                        },
                      },
                    ],
                  }
                : { content: text }),
            },
            finish_reason: null,
          },
        ],
      },
      {
        id: "c",
        object: "chat.completion.chunk",
        created: 1,
        model,
        choices: [
          {
            index: 0,
            delta: {},
            finish_reason: finish ?? (tool ? "tool_calls" : "stop"),
          },
        ],
        usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
      },
      "[DONE]",
    ),
  );
}
function publicAnswer(
  request: VendorRequest,
  vendor: Vendor,
  site: Site,
  limit: number | undefined = 32000,
) {
  if (request.url === "https://models.dev/api.json")
    return Response.json({
      [vendor.catalogs[site]]: {
        models: {
          [model]: {
            id: model,
            tool_call: true,
            modalities: { input: ["text", "image"], output: ["text"] },
            limit: { output: limit },
          },
        },
      },
    });
  if (request.url === "https://openrouter.ai/api/v1/models?output_modalities=all")
    return Response.json({ data: [] });
}
export function twoSiteTests(vendor: Vendor) {
  const setup = (
    site: Site,
    answer: (request: VendorRequest) => Response | Promise<Response>,
    limit?: number,
  ): Setup => {
    const h = harness({
      settings: { site },
      secrets: { apiKey: KEY },
      keyOrigin: vendor.origins[site],
      answer: (request) => publicAnswer(request, vendor, site, limit) ?? answer(request),
    });
    return { ...h, provider: vendor.create(h.api) };
  };
  const call = (h: Setup, body: object, kind: RequestKind = "responses", id = model) =>
    h.provider.call!({
      kind,
      model: id,
      body,
      headers: new Headers(),
      signal: new AbortController().signal,
      account: h.account,
    });
  const auth = (request: VendorRequest, anthropic = false) => {
    assert.equal(
      request.headers.get(anthropic ? "x-api-key" : "authorization"),
      anthropic ? KEY : "Bearer " + KEY,
    );
    assert.equal(request.headers.get(anthropic ? "authorization" : "x-api-key"), null);
  };
  const chatPath = vendor.basePath + (vendor.anthropic ? "/messages" : "/chat/completions");
  for (const site of ["cn", "intl"] as const) {
    test(vendor.name + " " + site + " vendor refusal survives the SDK", async () => {
      const body = readFileSync(new URL("bad-key-" + site + ".body", vendor.fixtures), "utf8");
      const status = parseInt(
        readFileSync(new URL("bad-key-" + site + ".status", vendor.fixtures), "utf8"),
        10,
      );
      const parsed = JSON.parse(body);
      const message = parsed.error?.message ?? parsed.message;
      const h = setup(site, (request) => {
        assert.equal(request.url, vendor.origins[site] + chatPath);
        auth(request, vendor.anthropic);
        return new Response(body, {
          status,
          headers: { "content-type": "application/json" },
        });
      });
      const response = await call(h, { input: "hi" });
      assert.equal(response.status, status);
      assert.equal(providerErrorMessage(await response.json()), message);
      assert.equal(h.requests.filter((r) => r.url === vendor.origins[site] + chatPath).length, 1);
    });

    test(vendor.name + " " + site + " chat stream and whole", async () => {
      const h = setup(site, (request) => {
        assert.equal(request.url, vendor.origins[site] + chatPath);
        assert.equal(request.method, "POST");
        auth(request, vendor.anthropic);
        assert.equal(request.json().model, model);
        assert.equal(request.json().stream, true);
        return chatStream(!!vendor.anthropic);
      });
      const streamedAnswer = await call(h, {
        input: "hi",
        stream: true,
        temperature: 0.4,
        top_p: 0.5,
      });
      assert.equal((await eventsIn(streamedAnswer)).at(-1).type, "response.completed");
      const whole = await call(h, {
        input: "hi",
        stream: false,
        temperature: 0.4,
        top_p: 0.5,
      });
      assert.equal(whole.status, 200);
      const body = await whole.json();
      assert.equal(body.status, "completed");
      assert.equal(
        body.output.find((item: { type: string }) => item.type === "message").content[0].text,
        "hello",
      );
      assert.equal(h.requests.filter((r) => r.url === vendor.origins[site] + chatPath).length, 2);
    });
    test(vendor.name + " " + site + " validates a draft key", async () => {
      const status = parseInt(
        readFileSync(
          new URL("bad-key-" + site + (vendor.anthropic ? "-v1" : "") + ".status", vendor.fixtures),
          "utf8",
        ),
        10,
      );
      const body = readFileSync(
        new URL("bad-key-" + site + (vendor.anthropic ? "-v1" : "") + ".body", vendor.fixtures),
        "utf8",
      );
      let answer = new Response(body, {
        status,
        headers: { "content-type": "application/json" },
      });
      const saved = harness({
        settings: { site: site === "cn" ? "intl" : "cn" },
        answer: () => assert.fail("used saved fetch"),
      });
      const draft = setup(site, (request) => {
        assert.equal(request.url, vendor.origins[site] + vendor.probePath);
        assert.equal(request.method, vendor.probeMethod);
        auth(request);
        if (vendor.probeMethod === "POST") assert.deepEqual(request.json(), {});
        return answer;
      });
      const provider = vendor.create(saved.api);
      const check = () =>
        provider.validateSettings!(
          {
            settings: { site },
            fetch: draft.api.fetch,
            secret: () => assert.fail("asked for the key itself"),
          },
          saved.account,
        );
      const parsed = JSON.parse(body);
      await assert.rejects(check(), {
        code: "key_rejected",
        detail: parsed.error?.message ?? parsed.message,
      });
      answer = Response.json({}, { status: vendor.probeSuccess });
      await check();
      answer = Response.json({ error: { message: "wrong request" } }, { status: 404 });
      await assert.rejects(check(), { code: "vendor_refused" });
      // Too many requests, or no credit left, says nothing against the key.
      answer = Response.json({}, { status: 429 });
      await check();
      assert.equal(saved.requests.length, 0);
    });
    test(vendor.name + " " + site + " model list", async () => {
      const h = setup(site, (request) => {
        auth(request);
        assert.equal(request.method, "GET");
        assert.notEqual(vendor.name, "Zhipu", "Zhipu has no model list endpoint");
        assert.equal(
          new URL(request.url).origin + new URL(request.url).pathname,
          vendor.origins[site] + "/v1/models",
        );
        if (vendor.name === "SiliconFlow") {
          const subtype = new URL(request.url).searchParams.get("sub_type");
          assert.ok(["chat", "embedding", "text-to-image"].includes(subtype!));
          return Response.json({
            data: [
              {
                id: "fixture-" + (subtype === "text-to-image" ? "image" : subtype),
              },
            ],
          });
        }
        return Response.json({
          data: [{ id: model }, { id: "fixture-second" }],
        });
      });
      const models = await h.provider.listModels!(h.account, { asked: true });
      assert.ok(h.requests.some((r) => r.url === "https://models.dev/api.json"));
      const vendorRequests = h.requests.filter((r) => r.url.startsWith(vendor.origins[site] + "/"));
      assert.equal(
        vendorRequests.length,
        vendor.name === "Zhipu" ? 0 : vendor.name === "SiliconFlow" ? 3 : 1,
      );
      if (vendor.name === "SiliconFlow") {
        assert.deepEqual(
          models.map((m) => [m.id, m.kinds]),
          [
            ["fixture-chat", ["responses", "chat"]],
            ["fixture-embedding", ["embeddings"]],
            ["fixture-image", ["image"]],
          ],
        );
      } else {
        assert.deepEqual(models.find((m) => m.id === model)?.kinds, ["responses", "chat"]);
        if (vendor.name !== "Zhipu") assert.ok(models.some((m) => m.id === "fixture-second"));
      }
      if (vendor.name === "MiniMax" || vendor.name === "SiliconFlow")
        assert.ok(models.every((m) => m.capabilities.vision === false));
      if (vendor.image)
        assert.ok(
          models.some(
            (m) =>
              m.kinds?.includes("image") &&
              m.capabilities?.imageApis?.includes("native") &&
              !m.kinds.includes("chat"),
          ),
        );
      if (vendor.name === "Zhipu")
        assert.equal(
          models.some((m) => m.kinds?.includes("embeddings")),
          site === "cn",
        );
    });
    if (vendor.name === "Moonshot")
      test(vendor.name + " " + site + " v1 preserves sampling", async () => {
        const h = setup(site, (request) => {
          assert.equal(request.json().temperature, 0.4);
          assert.equal(request.json().top_p, 0.5);
          return chatStream(false);
        });
        const response = await call(
          h,
          { input: "hi", temperature: 0.4, top_p: 0.5 },
          "responses",
          "moonshot-v1-8k",
        );
        assert.equal(response.status, 200);
        const fixed = setup(site, (request) => {
          assert.equal(request.json().temperature, undefined);
          assert.equal(request.json().top_p, undefined);
          return chatStream(false);
        });
        assert.equal(
          (
            await call(
              fixed,
              { input: "hi", temperature: 0.4, top_p: 0.5 },
              "responses",
              "kimi-k2.5",
            )
          ).status,
          200,
        );
      });
    if (vendor.name === "SiliconFlow")
      test(vendor.name + " " + site + " retains successful subtypes", async () => {
        const h = setup(site, (request) => {
          const subtype = new URL(request.url).searchParams.get("sub_type");
          if (subtype === "embedding") return new Response(null, { status: 503 });
          return Response.json({ data: [{ id: subtype }] });
        });
        await assert.rejects(
          h.provider.listModels!(h.account, { asked: true }),
          (error: unknown) => {
            assert.ok(error instanceof PartialModelCatalogError);
            assert.equal(error.lacks, "models");
            assert.deepEqual(
              error.models.map((m) => m.id),
              ["chat", "text-to-image"],
            );
            return true;
          },
        );
      });
    if (vendor.image)
      test(vendor.name + " " + site + " image and download", async () => {
        const imageUrl = vendor.origins[site] + "/download/picture";
        const otherUrl = "https://cdn.fixture.test/picture";
        for (const url of [imageUrl, otherUrl]) {
          const h = setup(site, (request) => {
            if (request.url === url) {
              assert.equal(request.method, "GET");
              assert.equal(request.headers.get("authorization"), null);
              assert.equal(request.headers.get("x-api-key"), null);
              return new Response(picture, {
                headers: { "content-type": "image/png" },
              });
            }
            const path = vendor.name === "Zhipu" ? vendor.basePath : "/v1";
            assert.equal(request.url, vendor.origins[site] + path + "/images/generations");
            auth(request);
            assert.equal(request.method, "POST");
            assert.equal(request.json().prompt, "draw");
            assert.equal(request.json().model, model);
            if (vendor.name === "SiliconFlow") assert.equal(request.json().image_size, "1024x1024");
            if (vendor.name === "MiniMax") assert.equal(request.json().area, "1K");
            return Response.json({ [vendor.image!]: [{ url }] });
          });
          const result = await call(
            h,
            { prompt: "draw", imageSize: "1K", aspectRatio: "1:1" },
            "image",
          );
          assert.equal(result.status, 200);
          assert.deepEqual(await result.json(), {
            images: [{ mimeType: "image/png", base64: pictureBase64 }],
          });
          assert.equal(h.requests.length, 2);
        }
      });
    if (vendor.embeddings)
      test(vendor.name + " " + site + " embeddings", async () => {
        const h = setup(site, (request) => {
          assert.equal(request.url, vendor.origins[site] + vendor.basePath + "/embeddings");
          auth(request);
          assert.deepEqual(request.json().input, ["one"]);
          if (vendor.name === "Zhipu") assert.equal(request.json().dimensions, 1024);
          return Response.json({
            object: "list",
            data: [
              {
                object: "embedding",
                index: 0,
                embedding: Array(1024).fill(0.25),
              },
            ],
            usage: { prompt_tokens: 1, total_tokens: 1 },
          });
        });
        const result = await call(h, { input: "one" }, "embeddings");
        if (vendor.name === "Zhipu" && site === "intl") {
          assert.equal(result.status, 422);
          assert.match((await result.json()).error.message, /China/i);
          assert.equal(h.requests.length, 0);
        } else {
          assert.equal(result.status, 200);
          assert.deepEqual((await result.json()).data[0].embedding, Array(1024).fill(0.25));
        }
      });
  }
  test(vendor.name + " tool choice and tool round trip", async () => {
    let round = 0;
    const h = setup("cn", (request) => {
      const body = request.json();
      if (round === 0) {
        assert.equal(
          vendor.anthropic ? body.tool_choice?.type : body.tool_choice,
          vendor.toolChoice,
        );
        assert.ok(
          body.tools.some(
            (tool: { name?: string; function?: { name: string } }) =>
              (tool.name ?? tool.function?.name) === "lookup",
          ),
        );
      } else if (vendor.anthropic) {
        assert.ok(
          body.messages.some((m: { content: { type: string; id?: string; name?: string }[] }) =>
            m.content.some(
              (c) => c.type === "tool_use" && c.id === "call_1" && c.name === "lookup",
            ),
          ),
        );
        assert.ok(
          body.messages.some((m: { content: { type: string; tool_use_id?: string }[] }) =>
            m.content.some((c) => c.type === "tool_result" && c.tool_use_id === "call_1"),
          ),
        );
      } else {
        assert.ok(
          body.messages.some((m: { tool_calls?: { id: string }[] }) =>
            m.tool_calls?.some((c) => c.id === "call_1"),
          ),
        );
        assert.ok(
          body.messages.some(
            (m: { role: string; tool_call_id?: string }) =>
              m.role === "tool" && m.tool_call_id === "call_1",
          ),
        );
      }
      return chatStream(!!vendor.anthropic, round++ === 0);
    });
    const first = await call(h, {
      input: "lookup Paris",
      tools,
      tool_choice: "required",
    });
    assert.equal(first.status, 200);
    const result = await first.json();
    const tool = result.output.find((item: { type: string }) => item.type === "function_call");
    assert.equal(tool.call_id, "call_1");
    assert.equal(tool.name, "lookup");
    assert.equal(tool.arguments, '{"city":"Paris"}');
    const second = await call(h, {
      input: [
        { role: "user", content: "lookup Paris" },
        ...result.output,
        {
          type: "function_call_output",
          call_id: tool.call_id,
          output: "sunny",
        },
      ],
      tools,
    });
    assert.equal((await second.json()).status, "completed");
    assert.equal(round, 2);
  });
  test(vendor.name + " finish words", async () => {
    const cases = vendor.anthropic
      ? [
          ["max_tokens", "max_output_tokens"],
          ["refusal", "content_filter"],
          ["model_context_window_exceeded", "max_output_tokens"],
        ]
      : [
          ["length", "max_output_tokens"],
          ["content_filter", "content_filter"],
          ...(vendor.name === "Zhipu"
            ? [
                ["sensitive", "content_filter"],
                ["model_context_window_exceeded", "max_output_tokens"],
              ]
            : []),
        ];
    for (const [finish, reason] of cases) {
      const h = setup("cn", () => chatStream(!!vendor.anthropic, false, finish));
      const body = await (await call(h, { input: "hi" })).json();
      assert.equal(body.status, "incomplete", finish);
      assert.equal(body.incomplete_details.reason, reason, finish);
    }
  });
  if (vendor.name === "SiliconFlow")
    test("SiliconFlow preserves and redacts top-level error messages for all kinds", async () => {
      for (const kind of ["responses", "embeddings", "image"] as const) {
        const h = setup("cn", () =>
          Response.json(
            { code: 30014, message: "Token is invalid. " + KEY, data: null },
            { status: 401 },
          ),
        );
        const response = await call(
          h,
          kind === "image" ? { prompt: "draw" } : { input: "hi" },
          kind,
        );
        assert.equal(response.status, 401);
        const body = await response.json();
        assert.match(providerErrorMessage(body) ?? "", /Token is invalid/);
        assert.ok(!JSON.stringify(body).includes(KEY));
        assert.ok(!JSON.stringify(h.logs).includes(KEY));
      }
    });
  test(vendor.name + " JSON schema", async () => {
    const h = setup("intl", (request) => {
      const body = request.json();
      if (vendor.format === "schema")
        assert.deepEqual(body.response_format.json_schema.schema, schema);
      else {
        if (vendor.format === "json-object") assert.equal(body.response_format.type, "json_object");
        assert.match(JSON.stringify(body.system ?? body.messages), /JSON Schema/);
      }
      return chatStream(!!vendor.anthropic, false, undefined, '{"answer":"hello"}');
    });
    const response = await call(h, {
      input: "reply with JSON",
      text: { format: { type: "json_schema", name: "result", schema } },
    });
    const result = await response.json();
    assert.equal(result.status, "completed");
    const text = result.output.find((item: { type: string }) => item.type === "message").content[0]
      .text;
    assert.deepEqual(JSON.parse(text), { answer: "hello" });
  });
  if (vendor.vision)
    test(vendor.name + " vision", async () => {
      const h = setup("cn", (request) => {
        const content = request
          .json()
          .messages.find((m: { role: string }) => m.role === "user").content;
        assert.ok(
          content.some(
            (p: { type: string; image_url?: { url: string } }) =>
              p.type === "image_url" &&
              p.image_url?.url === "data:image/png;base64," + pictureBase64,
          ),
        );
        return chatStream(false);
      });
      assert.equal(
        (
          await (
            await call(h, {
              input: [
                {
                  role: "user",
                  content: [
                    {
                      type: "input_image",
                      image_url: "data:image/png;base64," + pictureBase64,
                    },
                    { type: "input_text", text: "what?" },
                  ],
                },
              ],
            })
          ).json()
        ).status,
        "completed",
      );
    });
  if (vendor.anthropic)
    test(vendor.name + " output limit comes from catalogue or explicit request", async () => {
      for (const [limit, explicit, expected] of [
        [32000, undefined, 32000],
        [32000, 1234, 1234],
        [0, undefined, 0],
      ] as const) {
        const h = setup(
          "cn",
          (request) => {
            assert.equal(request.json().max_tokens, expected);
            return chatStream(true);
          },
          limit,
        );
        if (expected === 0) {
          await assert.rejects(call(h, { input: "hi" }), /output_limit_unknown/);
          assert.equal(h.requests.filter((r) => r.url.endsWith("/messages")).length, 0);
        } else {
          assert.equal(
            (await (await call(h, { input: "hi", max_output_tokens: explicit })).json()).status,
            "completed",
          );
        }
      }
    });
}
