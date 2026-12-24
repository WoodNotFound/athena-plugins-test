import assert from "node:assert/strict";
import { test } from "node:test";

import { harness, KEY } from "../../test-support/harness";
import { linkTo, PLACEHOLDER_KEY, type VendorAddress } from "./fetch";

const secret = {
  key: "apiKey",
  name: "Authorization",
  prefix: "Bearer ",
} as const;
const fixed = () => "https://api.vendor.test/v1/";

function link(
  options: Parameters<typeof harness>[0] & {
    address?: VendorAddress;
    signal?: AbortSignal;
  } = {},
) {
  const { address = fixed, signal, ...rest } = options;
  const h = harness({
    secrets: { apiKey: KEY },
    answer: () => Response.json({}),
    ...rest,
  });
  return {
    ...h,
    ...linkTo({
      account: h.account,
      settings: h.settings,
      address,
      send: h.api.fetch,
      signal,
    }),
  };
}

const post = (headers: Record<string, string> = {}, body: BodyInit = "{}") => ({
  method: "POST",
  headers,
  body,
});

test("the real key takes the placeholder's place, and no other key goes along", async () => {
  const { context, requests } = link();
  assert.equal(context.baseUrl, "https://api.vendor.test/v1");
  await context.fetch(secret)(
    `${context.baseUrl}/chat`,
    post({
      authorization: `Bearer ${PLACEHOLDER_KEY}`,
      "x-api-key": "from-the-environment",
      "x-vercel-oidc-token": "from-the-environment",
      cookie: "a=b",
      "x-custom": `a ${PLACEHOLDER_KEY}`,
      "x-kept": "yes",
    }),
  );
  const [request] = requests;
  assert.equal(request!.url, "https://api.vendor.test/v1/chat");
  assert.deepEqual(Object.fromEntries(request!.headers), {
    authorization: `Bearer ${KEY}`,
    "x-kept": "yes",
  });
});

test("a header the SDK filled for the secret is not kept without a key", async () => {
  const { context, requests } = link({ secrets: {} });
  await context.fetch({ key: "apiKey", name: "X-Token", optional: true })(
    `${context.baseUrl}/chat`,
    post({ "x-token": "from-the-environment", "x-kept": "yes" }),
  );
  assert.deepEqual(Object.fromEntries(requests[0]!.headers), {
    "x-kept": "yes",
  });
});

test("an address the person typed gets its key, and none when there is none", async () => {
  const settings = { baseUrl: "http://localhost:11434/v1/" };
  for (const key of [KEY, undefined]) {
    const { context, requests } = link({
      settings,
      secrets: key ? { apiKey: key } : {},
      keyOrigin: "http://localhost:11434",
      address: { field: "baseUrl", path: "/v1" },
    });
    // The path is not doubled when the person typed it too.
    assert.equal(context.baseUrl, "http://localhost:11434/v1");
    await context.fetch({ ...secret, optional: true })(
      `${context.baseUrl}/chat?a=1`,
      post({ authorization: `Bearer ${PLACEHOLDER_KEY}` }),
    );
    assert.equal(requests[0]!.url, "http://localhost:11434/v1/chat?a=1");
    assert.equal(requests[0]!.headers.get("authorization"), key ? `Bearer ${key}` : null);
  }
});

test("a typed address gets the path it lacks, and must be there", async () => {
  const address = { field: "baseUrl", path: "v1" };
  const at = (baseUrl?: string) => link({ address, settings: { baseUrl } }).context.baseUrl;
  assert.equal(at("https://a.test"), "https://a.test/v1");
  assert.equal(at("https://a.test/api/?x=1"), "https://a.test/api/v1");
  assert.throws(() => at(undefined), { message: "instance_url_unavailable" });
  assert.throws(() => at("nonsense"), { message: "instance_url_unavailable" });
});

test("a picture somewhere else is fetched without the key or any header", async () => {
  const image = new Uint8Array([1, 2, 3]);
  const { context, requests } = link({
    answer: () => new Response(image, { headers: { "content-type": "image/png" } }),
  });
  const url = "https://files.other.test/a.png?signature=1";
  const response = await context.fetch(secret)(url, {
    headers: { authorization: `Bearer ${KEY}`, "x-other": "1" },
  });
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), image);
  assert.deepEqual(await context.download(url), {
    bytes: image,
    contentType: "image/png",
  });
  assert.equal(requests.length, 2);
  for (const request of requests) {
    assert.equal(request.url, url);
    assert.deepEqual(Object.fromEntries(request.headers), {});
  }
});

test("a file on the vendor's own address is downloaded without the key too", async () => {
  const settings = { baseUrl: "http://localhost:11434" };
  const { context, requests } = link({
    settings,
    keyOrigin: "http://localhost:11434",
    address: { field: "baseUrl" },
  });
  await context.download("http://localhost:11434/a.png");
  assert.equal(requests[0]!.headers.get("authorization"), null);
});

test("a download stops past 20 MB, with or without a length", async () => {
  const chunk = new Uint8Array(1024 * 1024);
  let sent = 0;
  let cancelled = false;
  const endless = () =>
    new Response(
      new ReadableStream({
        pull(controller) {
          sent++;
          controller.enqueue(chunk);
        },
        cancel() {
          cancelled = true;
        },
      }),
    );
  const file = "https://files.other.test/secret-path";
  const { context } = link({ answer: endless });
  await assert.rejects(context.download(file), {
    message: "download_too_large",
  });
  assert.ok(cancelled);
  assert.ok(sent < 25, `${sent} MB were read`);
  await assert.rejects(context.fetch(secret)(file), {
    message: "download_too_large",
  });
  const told = link({
    answer: () => new Response("x", { headers: { "content-length": "20971521" } }),
  });
  await assert.rejects(told.context.download(file), {
    message: "download_too_large",
  });
});

test("nothing else goes to another address", async () => {
  const { context, requests } = link();
  await assert.rejects(context.fetch(secret)("https://api.other.test/v1/chat", post()), {
    message: "vendor_address_forbidden",
  });
  // The same host on another port or scheme is another address.
  await assert.rejects(context.fetch(secret)("https://api.vendor.test:8443/v1/chat", post()), {
    message: "vendor_address_forbidden",
  });
  for (const read of [
    () => context.download("http://api.vendor.test/a.png"),
    () => context.fetch(secret)("http://api.vendor.test/a.png"),
  ])
    await assert.rejects(read(), { message: "download_address_forbidden" });
  await assert.rejects(context.fetch(secret)(new Request("https://api.vendor.test/v1/chat")), {
    message: "unsupported_request",
  });
  assert.equal(requests.length, 0);
});

test("a failed download says so", async () => {
  const { context } = link({
    answer: () => new Response("gone", { status: 404 }),
  });
  await assert.rejects(context.download("https://files.other.test/a.png"), {
    message: "download_http_404",
  });
});

test("a form arrives as a form", async () => {
  const { context, requests } = link();
  const form = new FormData();
  form.set("model", "some-model");
  form.set("file", new Blob(["sound"], { type: "audio/ogg" }), "a.ogg");
  await context.fetch(secret)(`${context.baseUrl}/audio`, {
    method: "POST",
    headers: { authorization: `Bearer ${PLACEHOLDER_KEY}` },
    body: form,
  });
  const [{ headers, bytes }] = requests as [(typeof requests)[number]];
  const got = await new Response(new Uint8Array(bytes), {
    headers: { "content-type": headers.get("content-type")! },
  }).formData();
  assert.equal(got.get("model"), "some-model");
  assert.equal(await (got.get("file") as File).text(), "sound");
  assert.equal(headers.get("authorization"), `Bearer ${KEY}`);
});

test("a request ends with the call's signal and with the SDK's", async () => {
  const run = async () => {
    const call = new AbortController();
    const sdk = new AbortController();
    const { context, requests } = link({ signal: call.signal });
    const url = `${context.baseUrl}/chat`;
    await context.fetch(secret)(url, { ...post(), signal: sdk.signal });
    await context.fetch(secret)(url, post());
    await context.download("https://files.other.test/a.png");
    const aborted = () => requests.map(({ signal }) => signal!.aborted);
    assert.deepEqual(aborted(), [false, false, false]);
    return { call, sdk, aborted };
  };
  const one = await run();
  one.call.abort();
  assert.deepEqual(one.aborted(), [true, true, true]);
  const other = await run();
  other.sdk.abort();
  assert.deepEqual(other.aborted(), [true, false, false]);
});

test("the error of a request is remembered, by itself and by its cause", async () => {
  const cause = Object.assign(new Error("refused"), { code: "ECONNREFUSED" });
  const failed = new TypeError("fetch failed", { cause });
  const { context, failures } = link({
    answer: () => {
      throw failed;
    },
  });
  await assert.rejects(context.fetch(secret)(`${context.baseUrl}/chat`, post()), failed);
  assert.equal(failures.get(failed), failed);
  assert.equal(failures.get(cause), failed);
});

test("for a stream, an error with status 200 becomes a refusal", async () => {
  const error = { error: { message: "No credit", code: 402 } };
  const { context, streaming } = link({ answer: () => Response.json(error) });
  const ask = (from: typeof context) => from.fetch(secret)(`${context.baseUrl}/chat`, post());
  assert.equal((await ask(context)).status, 200);
  const refused = await ask(streaming);
  assert.equal(refused.status, 402);
  assert.deepEqual(await refused.json(), error);
});
