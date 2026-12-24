import assert from "node:assert/strict";
import { test } from "node:test";
import type { AthenaPlugin } from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { createTestApi } from "@phi-ai/athena-plugin-sdk/testing";
import { openRouterPlugin } from "../plugins/openrouter/src/index";
import { typeSafeJevPlugin } from "../plugins/typesafe/src/index";

const answer = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status });
const key = "sk-Fx9Qr7Lm2Vz";

/** A plugin whose settings are checked with the key a person just typed. */
async function checked(plugin: AthenaPlugin) {
  const requests: { url: string; method: string; key: string | null }[] = [];
  const vendor = { answer: async (): Promise<Response> => answer(200) };
  const { api, providers, account } = createTestApi({
    manifest: plugin.manifest,
    secrets: { apiKey: key },
    fetch: async (url, init) => {
      requests.push({
        url: String(url),
        method: init?.method ?? "GET",
        key: new Headers(init?.headers).get("authorization"),
      });
      return vendor.answer();
    },
  });
  await plugin.activate(api);
  const [provider] = providers.values();
  return {
    vendor,
    requests,
    check: () => provider!.validateSettings!({ settings: {}, fetch: api.fetch }, account),
  };
}

test("OpenRouter says why a key was not accepted", async () => {
  const f = await checked(openRouterPlugin);
  for (const [code, respond] of [
    ["key_rejected", async () => answer(401, { error: { message: "No" } })],
    [
      "address_unreachable",
      async () => {
        throw new TypeError("fetch failed");
      },
    ],
    [
      "address_unreachable",
      async () => {
        throw new Error("address_unavailable");
      },
    ],
    [
      "vendor_unavailable",
      async () => {
        throw new DOMException("late", "TimeoutError");
      },
    ],
    ["vendor_unavailable", async () => answer(500)],
    ["vendor_refused", async () => answer(404)],
  ] as [string, () => Promise<Response>][]) {
    f.vendor.answer = respond;
    await assert.rejects(f.check(), { code });
  }
  for (const status of [200, 429]) {
    f.vendor.answer = async () => answer(status);
    await f.check();
  }
  for (const request of f.requests)
    assert.deepEqual(request, {
      url: "https://openrouter.ai/api/v1/key",
      method: "GET",
      key: `Bearer ${key}`,
    });
});

test("TypeSafe accepts a key by refusing only the empty question", async () => {
  const f = await checked(typeSafeJevPlugin);
  for (const status of [400, 402, 404, 422, 429, 200]) {
    f.vendor.answer = async () => answer(status);
    await f.check();
  }
  for (const [status, code] of [
    [403, "key_rejected"],
    [500, "vendor_unavailable"],
  ] as const) {
    f.vendor.answer = async () => answer(status);
    await assert.rejects(f.check(), { code });
  }
  f.vendor.answer = async () =>
    answer(401, {
      detail: { error_type: "authentication_error", message: "Not valid" },
    });
  await assert.rejects(f.check(), {
    code: "key_rejected",
    detail: "Not valid",
  });
  assert.deepEqual(f.requests.at(-1), {
    url: "https://api.typesafe.ai/v1/systemone",
    method: "POST",
    key: `Bearer ${key}`,
  });
});
