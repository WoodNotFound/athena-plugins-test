import assert from "node:assert/strict";
import { test } from "node:test";
import { createTestApi } from "@phi-ai/athena-plugin-sdk/testing";
import { webSearchPlugin } from "./index";

const KEY = "test-key-Fx9Qr7Lm2Vz";

async function setup(answer: (body: Record<string, unknown>) => Response | Promise<Response>) {
  const requests: {
    url: string;
    method?: string;
    headers: Headers;
    body: Record<string, unknown>;
    signal?: AbortSignal | null;
  }[] = [];
  const { api, tools, account } = createTestApi({
    manifest: webSearchPlugin.manifest,
    secrets: { apiKey: KEY },
    fetch: async (url, init) => {
      const body = JSON.parse(String(init?.body));
      requests.push({
        url: String(url),
        method: init?.method,
        headers: new Headers(init?.headers),
        body,
        signal: init?.signal,
      });
      return answer(body);
    },
  });
  await webSearchPlugin.activate(api);
  const { signal } = new AbortController();
  return {
    requests,
    signal,
    search: (input: Record<string, unknown>) =>
      tools.get("search")!(input, { account, signal, language: "en" }),
  };
}

const found = (results: unknown[]) => Response.json({ query: "q", results });

test("a search is one basic request that carries the key", async () => {
  const { search, requests, signal } = await setup(() => found([]));
  await search({ query: "tide times Dover" });
  assert.equal(requests.length, 1);
  const [request] = requests;
  assert.equal(request!.url, "https://api.tavily.com/search");
  assert.equal(request!.method, "POST");
  assert.equal(request!.headers.get("authorization"), `Bearer ${KEY}`);
  assert.equal(request!.headers.get("content-type"), "application/json");
  assert.equal(request!.signal, signal);
  // "basic" is the depth that costs one credit, as the introduction says.
  assert.deepEqual(request!.body, {
    query: "tide times Dover",
    search_depth: "basic",
    include_published_date: true,
    max_results: 5,
  });
});

test("what the model narrows the search with is passed on", async () => {
  const { search, requests } = await setup(() => found([]));
  const input = {
    query: "rate decision",
    topic: "news",
    time_range: "week",
    include_domains: ["ecb.europa.eu"],
    max_results: 3,
  };
  await search(input);
  assert.deepEqual(requests[0]!.body, {
    ...input,
    search_depth: "basic",
    include_published_date: true,
  });
});

test("results are listed with their address, date and text", async () => {
  const { search } = await setup(() =>
    found([
      {
        title: "Tide tables",
        url: "https://tides.example.com/dover",
        content: "High water 04:12. [...] Low water 11:30.",
        published_date: "Tue, 11 Mar 2025 17:00:00 GMT",
        score: 0.8,
      },
      {
        title: "Dover",
        url: "https://dover.example.com/",
        content: "A port.",
        published_date: null,
      },
    ]),
  );
  assert.deepEqual(await search({ query: "tides" }), {
    text: `1. Tide tables
https://tides.example.com/dover
Published: Tue, 11 Mar 2025 17:00:00 GMT
High water 04:12. [...] Low water 11:30.

2. Dover
https://dover.example.com/
A port.`,
  });
});

test("no results are said to be none", async () => {
  const { search } = await setup(() => found([]));
  assert.deepEqual(await search({ query: "x" }), {
    text: "Nothing was found.",
  });
});

test("a refusal says what a person can do about it", async () => {
  const refusal = (error: string) => ({ detail: { error } });
  for (const [status, body, headers, message] of [
    [401, refusal("Unauthorized"), {}, /API key.*settings/],
    [429, refusal("Slow down"), { "retry-after": "60" }, /60 seconds/],
    [429, refusal("Slow down"), {}, /too many/i],
    [
      429,
      refusal("Slow down"),
      { "retry-after": "Wed, 21 Oct 2026 07:28:00 GMT" },
      /Try again later/,
    ],
    [432, refusal("Over the plan"), {}, /used up/],
    [433, refusal("Over the limit"), {}, /used up/],
    [400, refusal("Invalid topic."), {}, /400.*Invalid topic\./],
    [400, { detail: "Query is missing." }, {}, /400.*Query is missing\./],
    [422, { detail: [{ msg: "Input should be valid" }] }, {}, /422.*valid/],
    [500, "<html>", {}, /500/],
  ] as const) {
    const { search } = await setup(
      () =>
        new Response(typeof body === "string" ? body : JSON.stringify(body), {
          status,
          headers,
        }),
    );
    await assert.rejects(search({ query: "x" }), { message }, String(status));
  }
});

test("an answer that is no list of results is not taken for an empty one", async () => {
  for (const answer of [() => Response.json({ ok: true }), () => new Response("<html>")]) {
    const { search } = await setup(answer);
    await assert.rejects(search({ query: "x" }), /could not be read/);
  }
});

test("a search only reads, and is not used unasked", () => {
  const [tool] = webSearchPlugin.manifest.contributes.tools!;
  assert.equal(tool!.effect, "read");
  // It costs credits of the person's own account.
  assert.equal(tool!.investigation, undefined);
});
