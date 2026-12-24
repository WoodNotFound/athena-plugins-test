import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  AthenaPluginApi,
  PluginAccount,
  PluginProviderCall,
} from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { createJevEmulatorProvider, JevEmulatorError, JEV_EMULATOR_PROVIDER_ID } from "./provider";

const account = {
  settings: {
    async get() {
      return { base: { providerId: "other/provider", model: "base-model" } };
    },
    async set() {},
  },
  secrets: { async get() {} },
  instances: {
    async list() {
      return [];
    },
    async get() {
      return null;
    },
    async setData() {},
  },
} as unknown as PluginAccount;

const call = (body: unknown): PluginProviderCall => ({
  kind: "decisions",
  model: "ignored",
  body,
  headers: new Headers(),
  signal: new AbortController().signal,
  account,
});

function api(dispatch: AthenaPluginApi["providers"]["dispatch"], logs: string[] = []) {
  return {
    log: { warn: (message: string) => logs.push(message) },
    providers: { dispatch },
  } as AthenaPluginApi;
}

test("one structured request per call", async () => {
  const requests: unknown[] = [];
  const subject = createJevEmulatorProvider(
    api(async (_choice, request) => {
      requests.push(request);
      return Response.json({
        output: [
          {
            type: "message",
            content: [
              {
                type: "output_text",
                text: JSON.stringify({
                  answers: { ready: { type: "noul", noul: 0.8 } },
                }),
              },
            ],
          },
        ],
      });
    }),
  );
  const response = await subject.call(
    call({
      state: { page: "data" },
      questions: {
        ready: { type: "noul", instructions: "Is it ready?" },
      },
    }),
  );
  assert.equal(requests.length, 1);
  assert.equal((requests[0] as { kind: string }).kind, "responses");
  assert.equal((requests[0] as { category: string }).category, "decision");
  assert.deepEqual(await response.json(), {
    answers: { ready: { type: "noul", noul: 0.8, source: "emulated" } },
  });
});

test("dispatch forwards images as image parts without base64 text", async () => {
  let dispatched: unknown;
  const subject = createJevEmulatorProvider(
    api(async (_choice, request) => {
      dispatched = request;
      return Response.json({
        output_text: JSON.stringify({
          answers: { q: { type: "noul", noul: 0.5 } },
        }),
      });
    }),
  );
  await subject.call(
    call({
      state: { screenshot: "shot" },
      questions: { q: { type: "noul", instructions: "Judge screenshot" } },
      assets: {
        shot: { type: "image", format: "jpeg", data_base64: "BASE64_FIXTURE" },
      },
    }),
  );
  const body = (dispatched as { body: { input: Array<{ content: unknown }> } }).body;
  const content = body.input[1]?.content as Array<Record<string, unknown>>;
  assert.ok(content.some((part) => part.type === "input_image"));
  for (const part of content) {
    if (part.type === "input_text")
      assert.equal(String(part.text).includes("BASE64_FIXTURE"), false);
  }
});

test("cannot use itself as base", async () => {
  const self = {
    ...account,
    settings: {
      get: async () => ({
        base: { providerId: JEV_EMULATOR_PROVIDER_ID, model: "base" },
      }),
      set: async () => {},
    },
  } as PluginAccount;
  const subject = createJevEmulatorProvider(api(async () => assert.fail("dispatch called")));
  await assert.rejects(
    subject.call({
      ...call({ state: "x", questions: { q: { type: "noul" } } }),
      account: self,
    }),
    /base_self_reference/,
  );
});

test("base unset is a stable typed error", async () => {
  const subject = createJevEmulatorProvider(api(async () => assert.fail("dispatch called")));
  const unset = {
    ...account,
    settings: { get: async () => ({}), set: async () => {} },
  } as PluginAccount;
  await assert.rejects(
    subject.call({
      ...call({ state: "x", questions: { q: { type: "noul" } } }),
      account: unset,
    }),
    (error: unknown) => error instanceof JevEmulatorError && error.code === "base_not_configured",
  );
});

test("base error responses pass through unchanged", async () => {
  const subject = createJevEmulatorProvider(
    api(
      async () =>
        new Response("base failed", {
          status: 502,
          headers: { "x-base": "yes" },
        }),
    ),
  );
  const response = await subject.call(call({ state: "x", questions: { q: { type: "noul" } } }));
  assert.equal(response.status, 502);
  assert.equal(response.headers.get("x-base"), "yes");
  assert.equal(await response.text(), "base failed");
});

test("a base image capability error becomes base_cannot_see_images", async () => {
  const subject = createJevEmulatorProvider(
    api(async () => {
      const error = new Error("model_cannot_see_images") as Error & {
        code?: string;
      };
      error.code = "model_cannot_see_images";
      throw error;
    }),
  );
  await assert.rejects(
    subject.call(
      call({
        state: { screenshot: "shot" },
        questions: {
          target: { type: "box", instructions: "Locate `screenshot`" },
        },
        assets: { shot: { type: "image", format: "png", data_base64: "AAAA" } },
      }),
    ),
    (error: unknown) =>
      error instanceof JevEmulatorError && error.code === "base_cannot_see_images",
  );
});

test("box answers are normalized per referenced image and ambiguous pixel boxes are unanswered", async () => {
  const subject = createJevEmulatorProvider(
    api(async () =>
      Response.json({
        output_text: JSON.stringify({
          answers: {
            first: {
              type: "box",
              box: { left: 10, top: 10, right: 20, bottom: 20 },
            },
            second: {
              type: "box",
              box: { left: 10, top: 10, right: 20, bottom: 20 },
            },
            ambiguous: {
              type: "box",
              box: { left: 10, top: 10, right: 20, bottom: 20 },
            },
          },
        }),
      }),
    ),
  );
  const response = await subject.call(
    call({
      state: { firstImage: "one", secondImage: "two" },
      questions: {
        first: { type: "box", instructions: "Locate `firstImage`" },
        second: { type: "box", instructions: "Locate `secondImage`" },
        ambiguous: { type: "box", instructions: "Locate an image" },
      },
      assets: {
        one: {
          type: "image",
          format: "png",
          data_base64: Buffer.from(
            Uint8Array.from([
              0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52,
              0, 0, 0, 100, 0, 0, 0, 100,
            ]),
          ).toString("base64"),
        },
        two: {
          type: "image",
          format: "png",
          data_base64: Buffer.from(
            Uint8Array.from([
              0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52,
              0, 0, 0, 200, 0, 0, 0, 200,
            ]),
          ).toString("base64"),
        },
      },
    }),
  );
  const body = await response.json();
  assert.deepEqual(body.answers.first.box, {
    left: 0.1,
    top: 0.1,
    right: 0.2,
    bottom: 0.2,
  });
  assert.deepEqual(body.answers.second.box, {
    left: 0.05,
    top: 0.05,
    right: 0.1,
    bottom: 0.1,
  });
  assert.equal(Object.hasOwn(body.answers, "ambiguous"), false);
});

test("passes base usage and warns without state when every answer is invalid", async () => {
  const logs: string[] = [];
  const subject = createJevEmulatorProvider(
    api(
      async () =>
        Response.json({
          model: "base-model",
          usage: { input_tokens: 12, output_tokens: 3 },
          output_text: "not JSON",
        }),
      logs,
    ),
  );
  const response = await subject.call(
    call({
      state: { secret: "do not log" },
      questions: { q: { type: "noul" } },
    }),
  );
  assert.deepEqual(await response.json(), {
    model: "base-model",
    usage: { input_tokens: 12, output_tokens: 3 },
    answers: {},
  });
  assert.equal(logs.length, 1);
  assert.equal(logs[0]?.includes("do not log"), false);
});

for (const [name, output] of [
  ["fenced JSON", '```json\n{"answers":{"q":{"type":"noul","noul":0.4}}}\n```'],
  [
    "chat completions output",
    JSON.stringify({
      choices: [
        {
          message: {
            content: JSON.stringify({
              answers: { q: { type: "noul", noul: 0.6 } },
            }),
          },
        },
      ],
    }),
  ],
] as const) {
  test(`accepts ${name}`, async () => {
    const subject = createJevEmulatorProvider(
      api(async () => Response.json({ output_text: output })),
    );
    const response = await subject.call(call({ state: "x", questions: { q: { type: "noul" } } }));
    const body = await response.json();
    assert.equal(body.answers.q.source, "emulated");
  });
}

test("non-JSON output leaves every question unanswered", async () => {
  const subject = createJevEmulatorProvider(
    api(async () => Response.json({ output_text: "refusal" })),
  );
  const response = await subject.call(call({ state: "x", questions: { q: { type: "noul" } } }));
  assert.deepEqual((await response.json()).answers, {});
});

test("answers refused by the wire parser are discarded", async () => {
  const services = api(async () =>
    Response.json({
      output_text: JSON.stringify({
        answers: { ready: { type: "noul", noul: 1.8 } },
      }),
    }),
  );
  const subject = createJevEmulatorProvider(services);
  const response = await subject.call(
    call({
      state: {},
      questions: { ready: { type: "noul" } },
    }),
  );
  assert.deepEqual((await response.json()).answers, {});
});
